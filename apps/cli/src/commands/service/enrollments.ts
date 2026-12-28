import { randomUUID } from "node:crypto";
import { ServiceStartupError } from "./errors.js";
import { homedir } from "node:os";
import { normalizeConvexUrl } from "../../lib/url.js";
import { createConvexClient, createConvexHttpClient, type ConvoyClient } from "../../lib/config/convex-client.js";
import { api } from "../../convex/_generated/api.js";
import type { FunctionReturnType } from "convex/server";
import { lstatSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { z } from "zod";
import { desktopProfileKey, readLocalEnvironment } from "../environment/paths.js";
import { mutateConfig, readConfig } from "../../lib/config/toml.js";
import type { ConfigFile } from "../../lib/config/types.js";
import type { Enrollment } from "../environment/validators.js";
import type { Work } from "./on-demand.js";
import { memberKeySchema, type EnrollmentStatus, type FailedWorker } from "./validators.js";
import { startFailure } from "../project/formatters.js";
import { addProject, desktopProjectProblem, newManagedFolder } from "../project/workflow.js";
import type { ProjectAddResult } from "../project/validators.js";
import { environmentMode, managedMounts } from "../environment/resolution.js";
import type { EnvironmentMode } from "../environment/validators.js";
import type { Id } from "../../convex/_generated/dataModel.js";
import { inspectProjectEnvironmentAsync } from "../project/launcher.js";
import { executionIdentityOf, executionIdentitySchema, projectIdentity, sameExecutionIdentity } from "../project/validators.js";
import { applyTeamBindings, dropTeamBindings, teamDefaultRuntimes } from "../../lib/config/credentials/resolution.js";
import { CredentialStore } from "../../lib/config/credentials/store.js";
import type { ManagedRuntime } from "../../lib/config/credentials/validators.js";
import { toUserFacingError } from "../../lib/convex-error.js";
import type { Load, LoadReport } from "./load/index.js";

const HEARTBEAT_MS = 30_000;
type HeartbeatResult = FunctionReturnType<typeof api.cli.environments.heartbeatByKey>;
export type HeartbeatSend = (url: string, apiKey: string, args: { instanceId: string; previousInstanceId?: string; load?: LoadReport }) => Promise<HeartbeatResult>;

/** One mutation call per heartbeat (OS-2551); the HTTP client times out after 15 s. */
const sendHeartbeat: HeartbeatSend = (url, apiKey, args) =>
  createConvexHttpClient({ url, apiKey }).mutation(api.cli.environments.heartbeatByKey, args);

/** The machine's team default keys (`convoy keys use --team`), reported to a team environment's backend when they differ (OS-2690). */
export type TeamKeys = { runtimes: () => ManagedRuntime[] | undefined; report: (url: string, apiKey: string, runtimes: ManagedRuntime[]) => Promise<unknown> };
const machineTeamKeys: TeamKeys = {
  // Undefined when the store can't be read: nothing is reported, rather than "no key".
  runtimes: () => {
    try { return teamDefaultRuntimes(new CredentialStore().read()); } catch { return undefined; }
  },
  report: (url, apiKey, runtimes) => createConvexHttpClient({ url, apiKey }).mutation(api.cli.environments.reportTeamKeysByKey, { runtimes }),
};

/** Backend URL → the service instance it last accepted; only the service writes it. */
function readInstances(file: string): Record<string, string> {
  try { return z.record(z.string(), z.string().max(100)).parse(JSON.parse(readFileSync(file, "utf8"))); } catch { return {}; }
}

/**
 * One environment heartbeat per enrollment, and which key each backend's shared registrations run on.
 * Only an accepted heartbeat releases a key. Spec: docs/specs/cli-user-environments.md#online-idle-and-offline
 */
export class EnrollmentMonitor {
  readonly instanceId = randomUUID();
  /** By key, so enrolling again starts fresh. */
  private states = new Map<string, Omit<EnrollmentStatus, "url" | "environmentId">>();
  /** By key: its id, which an older backend's heartbeat leaves out. */
  private keyIds = new Map<string, string>();
  private beating?: Promise<void>;
  private timer?: ReturnType<typeof setInterval>;
  /** Called after each heartbeat round. */
  onBeat?: () => void;
  /** Samples the machine once per round (docs/specs/cli-environment-load.md). */
  sampleLoad?: () => Promise<Load | undefined>;
  /** By key: backends that said they take load. An older one refuses the argument, and with it the heartbeat. */
  private takesLoad = new Set<string>();

  constructor(private home = homedir(), private send: HeartbeatSend = sendHeartbeat,
    private instancesFile = join(home, ".convoy", "service", "environment-instances.json"), private teamKeys: TeamKeys = machineTeamKeys) {}

  /** Why the last read failed; heartbeats then send nothing. */
  private unreadable?: Error;

  /** The last enrollments read, so a confirmed revocation survives a record that later can't be read. */
  private trusted: Enrollment[] = [];

  private read(): Enrollment[] {
    try { const enrollments = readLocalEnvironment(this.home)?.enrollments ?? []; this.unreadable = undefined; this.trusted = enrollments; return enrollments; }
    catch (error) { this.unreadable = error instanceof Error ? error : new Error("Cannot read the environment record."); return []; }
  }

  /** Backend URL → key for its shared registrations; null keeps them stopped (not yet accepted, deleted, or in use elsewhere). */
  keys(): Map<string, string | null> {
    const enrollments = this.refresh();
    // An unreadable record keeps the running workers, and reconcile logs why, instead of moving them to their own keys.
    if (this.unreadable) throw new ServiceStartupError(this.unreadable.message);
    // A team key runs no registrations yet; leftovers from a user enrollment stay stopped.
    return new Map(enrollments.map(item => [normalizeConvexUrl(item.url), this.states.get(item.apiKey)?.state === "online" && item.scope !== "team" ? item.apiKey : null]));
  }

  /** Heartbeats now when an enrollment is new, instead of at the next 30 s round. */
  private refresh(): Enrollment[] {
    const enrollments = this.read();
    if (enrollments.some(item => !this.states.has(item.apiKey))) void this.beat();
    return enrollments;
  }

  /**
   * Whether an isolated registration minted from an environment key may run: its backend's enrollment is accepted, and
   * on a team one the key that minted it is the current one, so a user enrollment's leftovers stay stopped (OS-2685).
   */
  released(): (url: string, environmentKeyId: string, team: boolean) => boolean {
    const enrollments = this.refresh();
    return (url, environmentKeyId, team) => {
      const enrollment = enrollments.find(item => normalizeConvexUrl(item.url) === normalizeConvexUrl(url));
      if (!enrollment || this.states.get(enrollment.apiKey)?.state !== "online") return false;
      // A team workspace runs only on its own team enrollment's key; a personal registration never on a team one.
      return team ? enrollment.scope === "team" && this.keyIds.get(enrollment.apiKey) === environmentKeyId : enrollment.scope !== "team";
    };
  }

  /** Deleted or in use elsewhere: this backend's running workers stop now. Awaiting a first heartbeat only withholds new ones. */
  revoked(url: string): boolean {
    const enrollments = this.read();
    const enrollment = (this.unreadable ? this.trusted : enrollments).find(item => normalizeConvexUrl(item.url) === normalizeConvexUrl(url));
    const state = enrollment && this.states.get(enrollment.apiKey)?.state;
    return state === "deleted" || state === "conflict";
  }

  /** Enrollments whose last heartbeat was accepted. */
  accepted(): Enrollment[] {
    return this.read().filter(item => this.states.get(item.apiKey)?.state === "online");
  }

  /** The accepted enrollment on this backend and its key's id: the key that mints worker keys now. A team key mints none yet. */
  current(url: string): { apiKey: string; keyId: string } | undefined {
    const enrollment = this.accepted().find(item => normalizeConvexUrl(item.url) === normalizeConvexUrl(url) && item.scope !== "team");
    const keyId = enrollment && this.keyIds.get(enrollment.apiKey);
    return enrollment && keyId ? { apiKey: enrollment.apiKey, keyId } : undefined;
  }

  status(): EnrollmentStatus[] {
    return this.read().map(({ url, environmentId, apiKey, name }) => ({ url, environmentId, ...this.states.get(apiKey) ?? { state: "connecting" as const, name } }));
  }

  beat(): Promise<void> {
    if (this.beating) return this.beating;
    const enrollments = this.read().filter(item => this.states.get(item.apiKey)?.state !== "deleted");
    // Sampled before any backend takes it too: CPU needs an earlier sample to compare with.
    const load = enrollments.length ? this.sampleLoad?.() : undefined;
    this.beating = Promise.all(enrollments.map(item => this.beatOne(item, load)))
      .then(() => {}).finally(() => { this.beating = undefined; this.onBeat?.(); });
    return this.beating;
  }

  private async beatOne(enrollment: Enrollment, sampled?: Promise<Load | undefined>) {
    const previousInstanceId = readInstances(this.instancesFile)[enrollment.url];
    const load = this.takesLoad.has(enrollment.apiKey) ? (await sampled)?.(enrollment.url) : undefined;
    let result;
    try {
      result = await this.send(normalizeConvexUrl(enrollment.url), enrollment.apiKey, { instanceId: this.instanceId, ...(previousInstanceId ? { previousInstanceId } : {}), ...(load ? { load } : {}) });
    } catch { this.takesLoad.delete(enrollment.apiKey); return; }
    const name = enrollment.name;
    if (result.status === "ok") {
      this.states.set(enrollment.apiKey, { state: "online", name: result.name.slice(0, 100) });
      if (result.apiKeyId) this.keyIds.set(enrollment.apiKey, result.apiKeyId);
      if (result.acceptsLoad) this.takesLoad.add(enrollment.apiKey);
      if (previousInstanceId !== this.instanceId) this.saveInstance(enrollment.url);
      // An older backend sends no `teamKeyRuntimes`, and is never asked.
      if (enrollment.scope === "team" && result.teamKeyRuntimes !== undefined) await this.reportKeys(enrollment, result.teamKeyRuntimes);
    } else if (result.status === "unauthorized") {
      this.states.set(enrollment.apiKey, { state: "deleted", name });
    } else if (result.status === "conflict") {
      const hostname = result.hostname?.slice(0, 100);
      this.states.set(enrollment.apiKey, { state: "conflict", name, ...(hostname ? { hostname } : {}) });
    }
  }

  /** By backend: the last report failure logged, without its request ID, so a backend that keeps refusing logs once. */
  private reportErrors = new Map<string, string>();

  /** Sends the team default keys when the backend's copy differs; a failure retries at the next heartbeat. */
  private async reportKeys(enrollment: Enrollment, reported: string[] | null) {
    const runtimes = this.teamKeys.runtimes();
    if (!runtimes || JSON.stringify(runtimes) === JSON.stringify(reported)) return;
    const url = normalizeConvexUrl(enrollment.url);
    try {
      await this.teamKeys.report(url, enrollment.apiKey, runtimes);
      this.reportErrors.delete(url);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const reason = message.replace(/\[Request ID: [^\]]*\]\s*/g, "");
      if (this.reportErrors.get(url) !== reason) { this.reportErrors.set(url, reason); console.error(`Team keys not reported to ${url}: ${message}`); }
    }
  }

  /** The service lock makes this the only writer. */
  private saveInstance(url: string) {
    try {
      const temporary = `${this.instancesFile}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify({ ...readInstances(this.instancesFile), [url]: this.instanceId }) + "\n", { mode: 0o600 });
      renameSync(temporary, this.instancesFile);
    } catch { /* retried at the next accepted heartbeat */ }
  }

  start() {
    void this.beat();
    this.timer = setInterval(() => void this.beat(), HEARTBEAT_MS);
    this.timer.unref?.();
  }

  /** A heartbeat still on its way must not reopen what the caller closes next. */
  stop() { clearInterval(this.timer); this.onBeat = undefined; }
}

export type WorkerMint = (url: string, apiKey: string, projectId: string) => Promise<{ id: string; key: string; environmentKeyId?: string }>;
const mintWorkerKey: WorkerMint = (url, apiKey, projectId) =>
  createConvexHttpClient({ url: normalizeConvexUrl(url), apiKey }).mutation(api.apiKeys.core.createProjectKey, { projectId: projectId as Id<"projects"> });

/** Moves the project's isolated profiles on this backend that still hold `previous` (aliases share it) to the new key. */
export function applyWorkerKey(profiles: ConfigFile["profiles"], identity: string, url: string, previous: { apiKey: string; environmentKeyId: string },
  key: string, environmentKeyId: string): number {
  return Object.values(profiles).filter(profile => {
    const isolation = profile.project_isolation;
    // A profile changed during the mint (`project add`, a newer renewal) keeps its own key.
    if (isolation?.identity !== identity || normalizeConvexUrl(profile.url) !== normalizeConvexUrl(url) ||
        profile.api_key !== previous.apiKey || isolation.environment_key_id !== previous.environmentKeyId) return false;
    profile.api_key = key; isolation.environment_key_id = environmentKeyId;
    return true;
  }).length;
}

type WorkerKeySave = (identity: string, url: string, previous: { apiKey: string; environmentKeyId: string }, key: string, environmentKeyId: string) => number;
const saveWorkerKey: WorkerKeySave = (...args) => mutateConfig(config => applyWorkerKey(config.profiles, ...args));

/**
 * A rejected isolated worker key that an earlier environment key minted gets a new one from the current key. Undefined
 * leaves it failed: a manual key, one the current key minted (deleted on purpose), or a current key not known yet.
 * Spec: docs/specs/cli-user-environments.md#isolated-worker-keys-after-re-enrolling
 */
export async function renewWorkerKey(entry: { key: string; config: { apiKey: string } }, current: (url: string) => { apiKey: string; keyId: string } | undefined,
  { mint = mintWorkerKey, profiles = () => readConfig().profiles, save = saveWorkerKey }:
  { mint?: WorkerMint; profiles?: () => ConfigFile["profiles"]; save?: WorkerKeySave } = {}): Promise<string | undefined> {
  const profile = profiles()[entry.key];
  const isolation = profile?.project_isolation;
  // A profile already on another key was renewed and waits for the next reconcile. A team workspace is never renewed
  // from a personal enrollment; its machine key mints a new one only through a setup (OS-2685).
  if (!isolation?.environment_key_id || isolation.execution_identity || profile.api_key !== entry.config.apiKey) return undefined;
  const enrollment = current(profile.url);
  if (!enrollment || enrollment.keyId === isolation.environment_key_id) return undefined;
  const issued = await mint(profile.url, enrollment.apiKey, profile.project_id);
  let saved = 0;
  const previous = { apiKey: profile.api_key, environmentKeyId: isolation.environment_key_id };
  try { saved = save(isolation.identity, profile.url, previous, issued.key, issued.environmentKeyId ?? enrollment.keyId); } catch { /* reported below */ }
  if (!saved) throw new Error(`Issued worker key ${issued.id} but could not save it: the registration changed or config.toml is unreadable. Delete it in Convoy API Keys.`);
  return `Renewed the worker key from the current environment key: ${issued.id}.`;
}

export type PendingSetup = FunctionReturnType<typeof api.cli.setupRequests.listPendingByKey>[number];
/** True once registered (the profile's register then deletes the request); false after a failure. */
export type SetupRun = (url: string, apiKey: string, request: PendingSetup, scope: "user" | "team") => Promise<boolean>;
export type SetupSubscribe = (url: string, apiKey: string, onUpdate: (requests: PendingSetup[]) => void, onError: (error: Error) => void) => () => void;
/** `registered`: a team workspace that couldn't start keeps its worker key, so it is ready if it starts late. */
type SetupReport = (url: string, apiKey: string, requestId: PendingSetup["_id"], error: string, registered?: boolean) => Promise<void>;

const subscribePending: SetupSubscribe = (url, apiKey, onUpdate, onError) => subscribeEnrollment()(url, apiKey, onUpdate, onError);

const WORK_RETRY_MS = 60_000;

/** Set-up requests and, with `work`, the on-demand projects with queued work, over one connection per enrollment. */
export function subscribeEnrollment(work?: { instanceId: string; onUpdate: (apiKey: string, work: Work) => void; onError: (apiKey: string, error: Error) => void },
  connect: (options: { url: string; apiKey: string; quiet: boolean }) => Pick<ConvoyClient, "subscribe" | "close"> = createConvexClient): SetupSubscribe {
  return (url, apiKey, onUpdate, onError) => {
    const client = connect({ url: normalizeConvexUrl(url), apiKey, quiet: true });
    // Its owner closes the connection then, and the work list would stay as it was.
    const stopSetups = client.subscribe(api.cli.setupRequests.listPendingByKey, {}, { onUpdate, onError: error => { onError(error); work?.onError(apiKey, error); } });
    let unsubscribe: (() => void) | undefined, retry: ReturnType<typeof setTimeout> | undefined;
    // Once each: the client throws on a second unsubscribe.
    const stopWork = () => { clearTimeout(retry); const stop = unsubscribe; unsubscribe = undefined; stop?.(); };
    // On its own, so a broken work feed never closes the set-up one.
    const openWork = () => {
      unsubscribe = client.subscribe(api.cli.onDemand.listWorkByKey, { instanceId: work!.instanceId }, { onUpdate: rows => work!.onUpdate(apiKey, rows), onError: error => {
        stopWork();
        retry = setTimeout(openWork, WORK_RETRY_MS);
        work!.onError(apiKey, error);
      } });
    };
    if (work) openWork();
    return () => { stopSetups(); stopWork(); void client.close(); };
  };
}

const reportFailure: SetupReport = async (url, apiKey, requestId, error, registered) => {
  await createConvexHttpClient({ url: normalizeConvexUrl(url), apiKey }).mutation(api.cli.setupRequests.failByKey, { apiKey, requestId, error, ...(registered && { registered }) });
};

type CloneToken = (url: string, apiKey: string, requestId: PendingSetup["_id"]) => Promise<string | null>;
// The action waits on GitHub, which has its own 15 s timeout.
const fetchCloneToken: CloneToken = async (url, apiKey, requestId) =>
  (await createConvexHttpClient({ url: normalizeConvexUrl(url), apiKey, timeoutMs: 30_000 }).action(api.integrations.github.cloneTokens.mintByKey, { apiKey, requestId }))?.token ?? null;

type TeamClones = (url: string, apiKey: string, requestId: PendingSetup["_id"]) => Promise<Array<{ url: string; folder: string; token: string }> | null>;
/** A team setup's clones: each repository the project links, with its own read-only token (OS-2687). */
const fetchTeamClones: TeamClones = (url, apiKey, requestId) =>
  createConvexHttpClient({ url: normalizeConvexUrl(url), apiKey, timeoutMs: 60_000 }).action(api.integrations.github.cloneTokens.mintTeamByKey, { apiKey, requestId });

const LAUNCHER_PREDATES_CLONES = "This environment's project launcher predates clones from the web. Rerun install.py with the same arguments, or for a managed Docker environment run convoy environment update on the host, then retry.";

type MemberKey = (url: string, apiKey: string, requestId: PendingSetup["_id"]) => Promise<FunctionReturnType<typeof api.cli.setupRequests.createWorkerKeyByKey>>;
/** A team request's worker key, minted by the backend for that member and project from the machine key. */
const mintMemberKey: MemberKey = (url, apiKey, requestId) =>
  createConvexHttpClient({ url: normalizeConvexUrl(url), apiKey }).mutation(api.cli.setupRequests.createWorkerKeyByKey, { apiKey, requestId });

/** Isolated launcher refusals (launcher.py `add`), reworded for the popup, which names the folder by the profile key. A team setup has no popup. */
function popupError(message: string, profileKey: string, team = false): string {
  if (/^(Folder exists|Workspace or worktree path already reserved|Worktree directory already exists)/.test(message)) {
    return team ? `The folder ${profileKey} already exists on this environment. An organization admin removes it on the machine, then retry.`
      : `The folder ${profileKey} already exists in this environment's workspace. Under Advanced, choose another profile key, then retry.`;
  }
  if (message.startsWith("Service supports at most 128 project identities")) {
    return "This environment runs at most 128 workspaces, and it is full. An organization admin frees one, then retry.";
  }
  if (message.startsWith("Project already exists with a different clone source")) {
    return "This project is already cloned on this environment from another URL. Retry with that URL, or discard this setup.";
  }
  if (message.startsWith("This project already has a different workspace")) {
    return "This project already has a folder on this environment under another profile key. Retry with that key under Advanced, or discard this setup.";
  }
  return message;
}

/**
 * Windows: a web setup folder is `~/` and plain names, and resolves inside the profile with links followed. Checked on
 * the same `join` the setup then uses. Spec: docs/specs/cli-windows.md#projects
 */
function insideProfile(folder: string | undefined, root: string): boolean {
  if (!folder?.startsWith("~/")) return false;
  const suffix = folder.slice(2);
  if (/^[\\/]/.test(suffix) || suffix.split(/[\\/]/).some(part => part === "." || part === ".." || part.includes(":"))) return false;
  const base = resolvedPath(root), target = resolvedPath(join(root, suffix));
  if (!base || !target) return false;
  const step = relative(base, target);
  return Boolean(step) && step !== ".." && !step.startsWith(`..${sep}`) && !isAbsolute(step);
}

/** Links resolved through the deepest existing ancestor; undefined when a component is there but can't be resolved. */
function resolvedPath(target: string): string | undefined {
  const missing: string[] = [];
  for (let existing = target; ; existing = dirname(existing)) {
    try { return join(realpathSync.native(existing), ...missing); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || dirname(existing) === existing) return undefined;
      // A dangling link is there, but resolves nowhere.
      try { if (lstatSync(existing, { throwIfNoEntry: false })) return undefined; } catch { return undefined; }
      missing.unshift(basename(existing));
    }
  }
}

/** What a request's `~/` means: the account's home, or `/workspace` in a shared managed Docker environment. */
export function setupRoot(mounts = managedMounts(), home = homedir()): string {
  return mounts ? "/workspace" : home;
}

/**
 * A managed request's folder and profile key: the project's registration on this machine, from Desktop onboarding or an
 * earlier setup, else a new folder. Spec: docs/specs/cli-user-environments.md#managed-setup
 */
export function managedTarget(apiKey: string, request: Pick<PendingSetup, "projectId" | "projectName">, profiles: ConfigFile["profiles"], home = homedir()): { folder: string; profileKey: string } {
  const enrollment = readLocalEnvironment(home)?.enrollments?.find(item => item.apiKey === apiKey);
  if (!enrollment) throw new Error("This computer is no longer connected. Open Convoy Desktop on it, then retry.");
  const profileKey = desktopProfileKey(enrollment.url, enrollment.environmentId, request.projectId);
  const saved = profiles[profileKey]?.paths[0];
  if (saved !== undefined) {
    const problem = desktopProjectProblem(profileKey, undefined, home, { profiles });
    if (problem) throw new Error(problem.message);
    return { folder: saved, profileKey };
  }
  return { folder: newManagedFolder(request.projectName ?? "", profiles, home), profileKey };
}

/**
 * First use from the web: `project add` in the environment's mode, with the request's folder and profile key, cloning
 * when asked. Isolated, the key names a new folder under the launcher's workspace root and the worker key is minted.
 */
export async function runSetupRequest(url: string, apiKey: string, request: PendingSetup,
  { add = addProject, report = reportFailure, root = setupRoot(), mode = environmentMode(), profiles = () => readConfig().profiles, token = fetchCloneToken,
    launcher = inspectProjectEnvironmentAsync, memberKey = mintMemberKey, teamKeys = applyTeamBindings, dropTeamKeys = dropTeamBindings, scope = "user",
    teamClones = fetchTeamClones, target = managedTarget }:
  { add?: typeof addProject; report?: SetupReport; root?: string; mode?: EnvironmentMode; profiles?: () => ConfigFile["profiles"]; token?: CloneToken; teamClones?: TeamClones; target?: typeof managedTarget;
    launcher?: () => Promise<{ capabilities?: string[] }>; memberKey?: MemberKey; teamKeys?: (identity: string) => void; dropTeamKeys?: (identity: string) => void;
    /** The local enrollment's scope, which decides a team request, never the request's own shape (OS-2685). */
    scope?: "user" | "team" } = {}): Promise<boolean> {
  let failure: unknown;
  // Undefined for a user environment's request; null for an identity this CLI doesn't know.
  const identity = request.executionIdentity === undefined ? undefined : executionIdentitySchema.safeParse(request.executionIdentity).data ?? null;
  const team = scope === "team";
  // Isolated: a project already registered here under another key pins its folder, which the popup can't change. A team
  // environment has one registration per workspace identity.
  const handAdded = mode === "isolated" ? Object.entries(profiles()).find(([key, profile]) => key !== request.profileKey &&
    profile.project_isolation && profile.project_id === request.projectId && normalizeConvexUrl(profile.url) === normalizeConvexUrl(url) &&
    sameExecutionIdentity(executionIdentityOf(profile.project_isolation), identity ?? undefined))?.[0] : undefined;
  // A newer backend may ask for a source this CLI predates; never set up an empty folder instead.
  // A team request's "clone" names no URL: it means the project's linked repositories.
  const managed = request.source === "managed";
  if (identity === null || (managed ? team || mode !== "shared" : request.source !== "empty" && !(request.source === "clone" && Boolean(request.cloneUrl) !== team))) {
    failure = new Error(`This CLI can't set up this workspace. Update the CLI on the environment, then retry.`);
  } else if (team !== (identity !== undefined)) {
    // A personal enrollment never takes a team request, nor a team one a personal request, so team keys stay in team workspaces.
    failure = new Error(team ? "This request names no workspace member, so this team environment set up nothing."
      : "This request is for a team workspace, but this machine is a personal environment on this backend. Nothing was set up.");
  } else if (identity?.kind === "project" && identity.projectId !== request.projectId) {
    failure = new Error("This request names another project's service account. Nothing was set up.");
  } else if (team && mode !== "isolated") {
    failure = new Error("Team environments need an isolated machine. Delete the environment in Convoy and enroll an isolated one.");
  } else if (handAdded) {
    // `project remove` keeps the launcher's workspace, so removing it would not make a retry work.
    failure = new Error(team ? `${identity?.kind === "project" ? "The project's workspace" : "This member's workspace for this project"} is already on this machine as ${handAdded}. An organization admin removes it on the machine, then retry.`
      : `This project is already registered on this machine as ${handAdded}. Keep using that profile; setting it up again from the web isn't supported yet, so discard this setup.`);
  } else if (mode === "shared" && !managed && !request.folder) {
    // The backend reads the mode from the environment row, the CLI from this machine.
    failure = new Error("This setup has no folder, but this environment is shared. Delete the environment in Convoy and enroll it again.");
  } else if (process.platform === "win32" && mode === "shared" && !managed && !insideProfile(request.folder, root)) {
    // A leading / is the drive root, where other accounts may create folders. Spec: docs/specs/cli-windows.md#projects
    failure = new Error("On Windows, the project folder must start with ~/, inside your profile. Retry with a folder such as ~/convoy/app.");
  } else {
    let profileKey = request.profileKey;
    const requested = mode === "isolated" ? request.profileKey : request.folder ?? "";
    let folder = mode === "shared" && requested.startsWith("~/") ? join(root, requested.slice(2)) : requested;
    const result: ProjectAddResult = { ok: false, registered: false, applied: false, retrySafe: true, phase: "validation" };
    let sandbox: string | undefined;
    try {
      if (managed) ({ folder, profileKey } = target(apiKey, request, profiles()));
      const isolatedClone = mode === "isolated" && request.source === "clone" && !team;
      // An older launcher keeps a failed clone pinned to its URL and drops the token.
      if (isolatedClone && !(await launcher()).capabilities?.includes("clone-v2")) throw new Error(LAUNCHER_PREDATES_CLONES);
      // A team workspace clones every repository the project links (OS-2687).
      const repositories = team ? await teamClones(url, apiKey, request._id) : undefined;
      if (repositories === null) throw new Error("This setup no longer runs on this environment. Nothing was set up.");
      if (repositories?.length && !(await launcher()).capabilities?.includes("clone-repositories-v1")) throw new Error(LAUNCHER_PREDATES_CLONES);
      // A private GitHub repository clones with a token the backend mints for this request only.
      const cloneToken = isolatedClone ? await token(url, apiKey, request._id) : null;
      // A team workspace runs on its own worker key, in a sandbox of its own, on the team's default keys.
      const worker = identity ? memberKeySchema.safeParse(await memberKey(url, apiKey, request._id)).data : undefined;
      if (identity && (!worker || !sameExecutionIdentity(worker.executionIdentity, identity) || worker.projectId !== request.projectId)) {
        throw new Error(`Convoy issued a worker key for another workspace. Nothing was set up; delete that key in API Keys.`);
      }
      if (worker && identity) teamKeys(sandbox = projectIdentity(url, worker.organizationId, request.projectId, identity));
      await add(folder, { url, apiKey: worker?.key ?? apiKey, project: request.projectId, profileKey, nonInteractive: true, mode,
        ...(worker && identity && { team: { identity, environmentKeyId: worker.environmentKeyId } }),
        ...(request.cloneUrl && { clone: request.cloneUrl }), ...(cloneToken && { cloneToken }),
        ...(repositories?.length && { repositories }) }, result);
      return true;
    } catch (error) {
      // A workspace that never registered gives back the default's copies, so failed setups don't fill the store.
      if (sandbox && !result.registered) { try { dropTeamKeys(sandbox); } catch { /* the retry's teamKeys rewrites them */ } }
      failure = mode === "isolated" ? new Error(popupError(toUserFacingError(error), request.profileKey, team)) : error;
    }
  }
  // An unreported failure stays pending; the watcher runs it again at the next heartbeat round.
  await report(url, apiKey, request._id, toUserFacingError(failure)).catch(() => {});
  return false;
}

type Subscription = { url: string; scope: "user" | "team"; latest: PendingSetup[]; close: () => void };

/**
 * One subscription per accepted enrollment to its pending set-up requests. Requests run one at a time, each
 * once per process unless it failed; one canceled while queued is skipped.
 * Spec: docs/specs/cli-user-environments.md#first-use-in-a-project
 */
export class SetupRequestWatcher {
  private subscriptions = new Map<string, Subscription>();
  private started = new Set<string>();
  /** Set up here, but its worker has not registered with Convoy yet. */
  private registered = new Map<PendingSetup["_id"], { apiKey: string; request: PendingSetup }>();
  /** The service's workers that can't stay up. */
  failedWorkers: () => FailedWorker[] = () => [];
  private warned = new Set<string>();
  private queue = Promise.resolve();

  constructor(private run: SetupRun = (url, apiKey, request, scope) => runSetupRequest(url, apiKey, request, { scope }), private subscribe: SetupSubscribe = subscribePending,
    private log: (message: string) => void = message => console.error(message), private report: SetupReport = reportFailure) {}

  /** Called after each heartbeat round: opens and closes subscriptions, and retries failures it could not report. */
  sync(enrollments: Pick<Enrollment, "url" | "apiKey" | "scope">[]) {
    const wanted = new Set(enrollments.map(item => item.apiKey));
    for (const [apiKey, subscription] of this.subscriptions) {
      if (!wanted.has(apiKey)) { subscription.close(); this.subscriptions.delete(apiKey); }
    }
    for (const { url, apiKey, scope } of enrollments) {
      const subscription = this.subscriptions.get(apiKey);
      if (subscription) this.enqueue(apiKey, subscription); else this.open(url, apiKey, scope ?? "user");
    }
    void this.reportFailed();
  }

  /**
   * Fails each set-up workspace whose worker gave up before it registered, so the web offers Retry. One it could not
   * report is reported at the next sync. Spec: docs/specs/cli-user-environments.md#a-worker-that-cant-start
   */
  async reportFailed() {
    const failed = this.failedWorkers();
    await Promise.all([...this.registered].map(async ([id, setup]) => {
      const { apiKey, request } = setup;
      const subscription = this.subscriptions.get(apiKey);
      const worker = failed.find(({ entry: { config } }) => config.projectId === request.projectId && subscription !== undefined &&
        normalizeConvexUrl(config.convexUrl) === normalizeConvexUrl(subscription.url) && sameExecutionIdentity(config.executionIdentity, request.executionIdentity));
      if (!worker || !subscription?.latest.some(item => item._id === id)) return;
      this.registered.delete(id);
      const team = subscription.scope === "team";
      const error = startFailure(worker.reason, team ? "team" : request.source === "managed" ? "managed" : "user", worker.entry.key);
      try { await this.report(subscription.url, apiKey, id, error, team); this.started.delete(id); }
      catch { this.registered.set(id, setup); }
    }));
  }

  private open(url: string, apiKey: string, scope: "user" | "team") {
    const subscription: Subscription = { url, scope, latest: [], close: () => {} };
    this.subscriptions.set(apiKey, subscription);
    subscription.close = this.subscribe(url, apiKey, requests => {
      subscription.latest = requests;
      // Ready, canceled or failed: a Retry brings it back as a new run.
      for (const [id, setup] of this.registered) {
        if (setup.apiKey === apiKey && !requests.some(item => item._id === id)) { this.registered.delete(id); this.started.delete(id); }
      }
      this.enqueue(apiKey, subscription);
    }, error => {
      // An older backend has no setup requests; try again at the next sync.
      if (this.subscriptions.get(apiKey) === subscription) { subscription.close(); this.subscriptions.delete(apiKey); }
      if (!this.warned.has(apiKey)) { this.warned.add(apiKey); this.log(`Setup requests unavailable on ${url}: ${error.message}`); }
    });
  }

  private enqueue(apiKey: string, subscription: Subscription) {
    for (const request of subscription.latest) {
      if (this.started.has(request._id)) continue;
      this.started.add(request._id);
      this.queue = this.queue.then(() => {
        const current = this.subscriptions.get(apiKey) === subscription && subscription.latest.some(item => item._id === request._id);
        return current ? this.run(subscription.url, apiKey, request, subscription.scope) : false;
      }).then(registered => {
        if (!registered || !subscription.latest.some(item => item._id === request._id)) { this.started.delete(request._id); return; }
        this.registered.set(request._id, { apiKey, request });
        void this.reportFailed();
      }, () => { this.started.delete(request._id); });
    }
  }

  /** Resolves when every queued setup has finished. */
  idle(): Promise<void> { return this.queue; }

  stop() {
    for (const subscription of this.subscriptions.values()) subscription.close();
    this.subscriptions.clear();
  }
}
