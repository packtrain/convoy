import { projectAccounts, sharedRuntimeStates, sharedShell } from "./launcher.js";
import { createHash } from "node:crypto";
import * as path from "node:path";
import { confirm } from "@inquirer/prompts";
import { serviceEndpoint, serviceRequest } from "../service/client.js";
import { leasePath, lockHolder, servicePaths, verifyPrivateRecord, foldersInUse } from "../service/paths.js";
import { REGISTRATION_CHANGED, ServiceUnavailableError } from "../service/errors.js";
import { hasDesktopProject, serviceSnapshot, sharedServiceSnapshot, threadsAtOnce } from "../service/resolution.js";
import { chooseEnvironmentMode, environmentMode, managedMounts, refuseSavedOnWindows } from "../environment/resolution.js";
import type { Enrollment, EnvironmentMode } from "../environment/validators.js";
import { createManagedFolder, desktopProfileKey, folderIdentity, folderProblem, isDesktopProfileKey, isSameFolder, pausedDesktop, readLocalEnvironment, type FolderProblem } from "../environment/paths.js";
import type { Id } from "../../convex/_generated/dataModel.js";
import { homedir } from "node:os";
import { spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, statSync } from "node:fs";
import { DEFAULT_MAX_CONCURRENT_CHATS } from "../../agent/app/runtime-config.js";
import { canonicalPath } from "../../lib/paths.js";
import { isAvailable, statusLabel, type ProjectRegistration, type ServiceResponse } from "../service/validators.js";
import { api } from "../../convex/_generated/api.js";
import { createConvexClient, createConvexHttpClient } from "../../lib/config/convex-client.js";
import { ConvexError } from "convex/values";
import type { ConfigFile, Profile } from "../../lib/config/types.js";
import { getConfigPath, mutateConfig, readConfig, readRegistrationConfig, requireHonoredOnWindows } from "../../lib/config/toml.js";
import { normalizeConvexUrl } from "../../lib/url.js";
import { resolveSetupProject, validateProjectSelection, type ProjectSelectionOptions } from "../setup/resolution.js";
import { promptApiKey, promptProfileKey, promptUrl } from "../setup/prompts.js";
import { checkLauncher, inspectProjectEnvironment, inspectProjectEnvironmentAsync, isProjectEnvironment, prepareProject, projectRequest, projectShell } from "./launcher.js";
import { ProjectAddError, assertChildPath, assertManagedPath, assertNoTraversal, assertDeploymentUrl, validateProfileKey, projectIdentity, executionIdentityOf, savedExecutionIdentity, type ExecutionIdentity, registrationIdentity, requireProjectScope, requireVisibleProject, loginRuntimeLabels, type LoginRuntime, type ProjectAccounts, type ProjectEnvironment, type ProjectAddResult, type ProjectCheck } from "./validators.js";
import { DEFAULT_CONCURRENCY_LABEL, projectChecks, repoLines, sharedProjectChecks, type BackendProbe } from "./formatters.js";
import { discoverRepositories, listRepositoryPaths, type DiscoveredRepo } from "../../lib/git/index.js";
import { runGit } from "../../lib/git/exec.js";
import { authDescriptor } from "../../lib/config/credentials/resolution.js";
import { CredentialStore } from "../../lib/config/credentials/store.js";

export interface ProjectAddOptions extends ProjectSelectionOptions {
  url?: string;
  apiKey?: string;
  project?: string;
  profileKey?: string;
  reuse?: boolean;
  clone?: string;
  /** Isolated clone only: a short-lived token the launcher hands to this one clone, never saved. */
  cloneToken?: string;
  /** A team workspace's clones, each with its own short-lived token: one at the folder, or each in a subfolder (OS-2687). */
  repositories?: Array<{ url: string; folder: string; token: string }>;
  nonInteractive?: boolean;
  /** Convoy Desktop: the `folderIdentity` of the folder the user chose before the project existed. */
  folderId?: string;
  /** Only while the environment's mode is still open; spec: docs/specs/cli-shared-environments.md#choosing-the-mode-on-local-and-ssh-targets */
  mode?: EnvironmentMode;
  /** A team environment's workspace: `apiKey` is its worker key, minted from `environmentKeyId` (cli-team-environments.md#spaces). */
  team?: { identity: ExecutionIdentity; environmentKeyId: string };
}

export async function addProjectGuided(directory: string, options: ProjectAddOptions): Promise<ProjectAddResult> {
  const result: ProjectAddResult = { ok: false, registered: false, applied: false, retrySafe: true, phase: "validation" };
  try { await addProject(directory, { ...options, nonInteractive: true }, result); result.ok = true; result.phase = "complete"; }
  catch (error) { if (error instanceof ProjectAddError) result.reason = error.reason; }
  return result;
}

export async function addProject(directory: string, options: ProjectAddOptions, result?: ProjectAddResult): Promise<void> {
  const log = result ? () => {} : (message: string) => console.log(message);
  const interactive = !options.nonInteractive && Boolean(process.stdin.isTTY);
  const shared = await chooseEnvironmentMode(options.mode, interactive) === "shared";
  if (shared) requireSharedConfig(readRegistrationConfig());
  if (shared) assertNoTraversal(directory); else assertChildPath(directory);
  // Async: the service runs this beside its heartbeats, and a busy registry waits up to 10 s.
  const environment = shared ? undefined : await inspectProjectEnvironmentAsync();
  validateProjectSelection(options, interactive);
  if (!interactive && (!options.url || !options.apiKey || (!options.project && !options.create) || !options.profileKey)) {
    throw new Error("Non-interactive add requires --url, --api-key, --project (or --create with creation inputs) and --profile-key.");
  }
  // Spec: docs/specs/cli-shared-environments.md#registration
  const mounts = shared ? managedMounts() : undefined;
  const target = projectTarget(directory, environment, mounts);
  if (mounts) assertManagedPath(target, mounts, Boolean(options.clone) || existsSync(path.join(target, ".git")));
  if (options.profileKey) validateProfileKey(options.profileKey);
  // The folder the user or the set-up chose, before anything below takes time.
  const chosen = shared && options.profileKey && isDesktopProfileKey(options.profileKey) && existsSync(target) ? options.folderId ?? folderIdentity(target) : undefined;

  const url = normalizeConvexUrl(options.url ?? await promptUrl());
  assertDeploymentUrl(url);
  const apiKey = options.apiKey ?? await promptApiKey();
  const client = createConvexClient({ url, apiKey, quiet: Boolean(result) });
  try {
    let profileKey = options.profileKey;
    let sourceChecked = false;
    const selection = { ...options };
    const project = await resolveSetupProject(client, selection, interactive, undefined, async () => {
      profileKey ??= await promptProfileKey(path.basename(target).toLowerCase());
      if (!options.profileKey) validateProfileKey(profileKey);
      selection.profileKey = profileKey;
      const config = readConfig();
      if (config.profiles[profileKey]) throw new ProjectAddError("profile-conflict", "Profile already exists. Choose another profile key before creating a project.");
      validateWorkspaceOverlap(config, target);
      if (!shared) await client.query(api.apiKeys.core.validateWorkerSetupKey, {});
      sourceChecked = true;
    }, { log, creating: () => { if (result) { result.phase = "creation"; result.retrySafe = false; } } });
    if (result) { result.projectId = project._id; result.phase = "validation"; result.retrySafe = true; }
    const scope = await client.query(api.apiKeys.core.currentScope, {});
    const broadScope = !shared && (scope?.kind === "unscoped" || (scope?.kind === "organization" && scope.projectIds.length === 0));
    if (shared) requireVisibleProject(scope, project.organizationId, project._id);
    else if (!broadScope) requireProjectScope(scope, project.organizationId, project._id);
    if (options.team && (shared || broadScope)) throw new Error("A team workspace needs an isolated machine and the member's project worker key.");
    const identity = projectIdentity(url, project.organizationId, project._id, options.team?.identity);
    const promptedAfterSelection = !profileKey;
    profileKey ??= await promptProfileKey(project.alias.toLowerCase());
    if (promptedAfterSelection) validateProfileKey(profileKey);
    const profile: ProjectRegistration["profile"] = {
      name: options.profileName?.trim() || project.name, url, api_key: apiKey, project_id: project._id, paths: [target],
      ...(shared ? { project_mode: "shared" as const, project_organization: project.organizationId, ...(chosen && { folder_id: chosen }) }
        : { project_isolation: { identity, organization_id: project.organizationId,
          ...(options.team && { execution_identity: savedExecutionIdentity(options.team.identity),
            environment_key_id: options.team.environmentKeyId }) } }),
    };
    const registration = { key: profileKey, profile };
    const existing = validateRegistration(readConfig(), registration);
    if (broadScope && !sourceChecked) await client.query(api.apiKeys.core.validateWorkerSetupKey, {});
    if (result) result.phase = "preparation";
    if (!environment) {
      if (!existing) await prepareSharedFolder(target, options.clone);
    } else {
      const ready = environment.registrations.find((entry) => entry.identity === identity && entry.path === target && entry.status !== "pending" && entry.status !== "removed");
      if (ready && options.clone && ready.clone !== options.clone) throw new ProjectAddError("clone-mismatch", "Project already exists with a different clone source.");
      if (!ready) {
        const prepared = await prepareProject({ identity, path: target, reuse: options.reuse ?? false, clone: options.clone, ...(options.cloneToken && { token: options.cloneToken }),
          ...(options.repositories && { repositories: options.repositories }) });
        if (prepared.path !== target) throw new Error("Launcher returned a different workspace path.");
      }
    }
    // Information only; the worker reports the list to Convoy. Spec: docs/specs/cli-multi-repo-projects.md#when-it-runs
    if (!result) await discoverRepositories(target).then(repos => { for (const line of repoLines(repos)) log(line); }, () => {});
    if (result) result.phase = "key";
    let workerKey = apiKey;
    if (broadScope) {
      const candidates = Object.values(readConfig().profiles).filter(saved =>
        saved.project_isolation?.identity === identity && saved.url === url && saved.project_id === project._id);
      let reusable: (typeof candidates)[number] | undefined;
      for (const saved of candidates) {
        if (await client.query(api.apiKeys.core.canReuseProjectKey, {
          projectId: project._id, keyHash: createHash("sha256").update(saved.api_key).digest("hex"),
        })) { reusable = saved; break; }
      }
      // Slice 2 (OS-2669) tells a worker key the environment minted from a manual one by this id.
      let environmentKeyId: string | undefined;
      if (reusable) {
        workerKey = reusable.api_key;
        environmentKeyId = reusable.project_isolation?.environment_key_id;
      } else {
        if (result) result.retrySafe = false;
        const issued = await client.mutation(api.apiKeys.core.createProjectKey, { projectId: project._id });
        workerKey = issued.key;
        environmentKeyId = issued.environmentKeyId;
        log(`Issued project worker key ${issued.id}. Manage it in Convoy API Keys; it is retained if registration fails.`);
      }
      const workerClient = createConvexClient({ url, apiKey: workerKey, quiet: Boolean(result) });
      try { requireProjectScope(await workerClient.query(api.apiKeys.core.currentScope, {}), project.organizationId, project._id); }
      finally { await workerClient.close(); }
      if (environmentKeyId && profile.project_isolation) profile.project_isolation.environment_key_id = environmentKeyId;
    }
    profile.api_key = workerKey;
    const save = async () => saveProjectRegistration(registration, environment ? await inspectProjectEnvironmentAsync() : "shared");
    if (result) {
      await save();
      result.registered = true; result.retrySafe = true; result.phase = "registration";
    }
    const response = await serviceRequest(servicePaths(undefined, false).socket, { op: "project.add", registration })
      .catch(async (error) => {
        if (!(error instanceof ServiceUnavailableError)) throw error;
        await save();
        return undefined;
      });
    if (result) result.applied = Boolean(response?.applied);
    const logins = shared ? "Runtimes use this account's own logins." : "Runtime authentication belongs in this project's private HOME.";
    log(response
      ? `Registered ${profileKey}. ${response.applied ? "Service applied the registration; inspect project list for connection status." : "Service application is pending; inspect project list and service status."} ${logins}`
      : `Registered ${profileKey} offline. Run convoy service start -b or convoy connect --profile ${profileKey}. ${logins}`);
  } finally {
    await client.close();
  }
}

/** The folder `project add <directory>` registers. */
function projectTarget(directory: string, environment: ProjectEnvironment | undefined, mounts: string[] | undefined): string {
  return environment ? assertChildPath(directory, environment.workspace) : canonicalPath(path.resolve(mounts ? "/workspace" : ".", directory));
}

/** The repos `project add <directory>` would list, without registering. Spec: docs/specs/cli-multi-repo-projects.md#when-it-runs */
export async function projectRepos(directory: string): Promise<DiscoveredRepo[]> {
  const shared = environmentMode() === "shared";
  if (shared) assertNoTraversal(directory); else assertChildPath(directory);
  return discoverRepositories(projectTarget(directory, shared ? undefined : inspectProjectEnvironment(), shared ? managedMounts() : undefined));
}

function overlaps(left: string, right: string): boolean {
  // Windows folders match whatever their case. ponytail: JavaScript's upcase, not NTFS's table; differs on rare letters.
  const fold = (value: string) => process.platform === "win32" ? path.resolve(value).toUpperCase() : path.resolve(value);
  // Relative, not a prefix: a root's trailing separator would hide every folder below it.
  const inside = (child: string, parent: string) => { const step = path.relative(parent, child); return step !== ".." && !step.startsWith(`..${path.sep}`) && !path.isAbsolute(step); };
  const a = fold(left), b = fold(right);
  return inside(a, b) || inside(b, a);
}

function registrationStatus(registration?: ProjectEnvironment["registrations"][number]): string {
  if (!registration) return "missing";
  if (registration.active) return "running";
  return registration.status ?? "stopped";
}

export async function listProjects(json: boolean): Promise<void> {
  const live = await serviceRequest(servicePaths(undefined, false).socket, { op: "status" }).catch((error) => {
    if (!(error instanceof ServiceUnavailableError)) throw error;
    return undefined;
  });
  const environment = environmentMode() === "shared" ? { workspace: "", registrations: [] } : inspectProjectEnvironment();
  const profiles = readRegistrationConfig().profiles;
  const rows = Object.entries(profiles).flatMap(([key, profile]) => {
    const identity = registrationIdentity(profile);
    if (!identity) return [];
    const registration = environment.registrations.find((item) => item.identity === identity);
    const worker = live?.profiles?.find((item) => item.identity === identity || item.profile === key);
    return [{ profile: key, path: profile.paths[0], uid: registration?.uid,
      status: profile.disconnected ? "disconnected" : worker ? statusLabel(worker) : (profile.project_mode ? "stopped" : registrationStatus(registration)), service: Boolean(live),
      activeRuns: worker?.activeRuns, pending: worker?.pending, configurationError: live?.configurationError }];
  });
  for (const registration of environment.registrations) {
    if (Object.values(profiles).some((profile) => profile.project_isolation?.identity === registration.identity)) continue;
    rows.push({ profile: "(no profile)", path: registration.path, uid: registration.uid,
      status: registrationStatus(registration), service: Boolean(live), activeRuns: undefined, pending: undefined, configurationError: live?.configurationError });
  }
  if (json) console.log(JSON.stringify(rows));
  else if (!rows.length) console.log("No registered projects.");
  else console.table(rows);
}

export async function removeProject(key: string, yes: boolean, interrupt = false): Promise<void> {
  if (!yes && (!process.stdin.isTTY || !await confirm({ message: `Unregister ${key}? Files and private state will remain.`, default: false }))) {
    throw new Error("Removal cancelled. Use --yes for non-interactive removal.");
  }
  const response = await serviceRequest(servicePaths(undefined, false).socket, { op: "project.remove", profile: key, interrupt })
    .catch((error) => {
      if (!(error instanceof ServiceUnavailableError)) throw error;
      unregisterProject(key);
      return undefined;
    });
  if (response && !response.applied) throw new Error("Registration removed; service application is pending. Inspect service status.");
  console.log(`Unregistered ${key}. Workspace, worktrees and private state retained.`);
}

/** The launcher's private shell, or for a shared registration `$SHELL` in its folder; with a runtime, only its login. */
export async function openProjectShell(key: string, expectedIdentity?: string, signal?: AbortSignal, login?: LoginRuntime): Promise<void> {
  const profile = runnableProfile(key);
  const identity = profile && registrationIdentity(profile);
  if (!identity) throw new Error("No registered project with that profile key.");
  if (expectedIdentity && expectedIdentity !== identity) throw new Error("Project registration changed. Inspect status before opening its shell.");
  await (profile.project_mode ? sharedShell(profile.paths[0], signal, login) : projectShell(identity, signal, login));
}

/** Pause the project in a running service, run only the runtime login, then reload and wait for online. A shared login skips the pause and reload. */
export async function loginProject(key: string, runtime: LoginRuntime, interrupt: boolean, timeout = 60_000, interval = 1000): Promise<void> {
  const profile = runnableProfile(key);
  const label = loginRuntimeLabels[runtime];
  if (profile?.project_mode) {
    await sharedShell(profile.paths[0], undefined, runtime);
    console.log(`Logged in to ${label}. The login applies to every project in this environment. Running projects were not restarted; if one does not pick it up, run convoy service reload --profile <key> --interrupt.`);
    return;
  }
  const identity = profile?.project_isolation?.identity;
  if (!identity) throw new Error("No isolated registration with that profile key.");
  const socket = servicePaths(undefined, false).socket;
  const status = await serviceRequest(socket, { op: "status" }).catch((error) => {
    if (!(error instanceof ServiceUnavailableError)) throw error;
    return undefined;
  });
  const worker = status?.profiles?.find((profile) => profile.profile === key);
  if (worker && !worker.paused) {
    if (worker.activeRuns && !interrupt) throw new Error(`${key} has ${worker.activeRuns} active runs. Add --interrupt to stop them and log in.`);
    await serviceRequest(socket, { op: "reconcile", profile: key, interrupt: true, pause: true });
  }
  try { await projectShell(identity, undefined, runtime); }
  catch (error) {
    if (worker) await serviceRequest(socket, { op: "reconcile", profile: key, interrupt: true });
    throw error;
  }
  if (!worker) { console.log(`Logged in to ${label}. Start ${key} with convoy connect --profile ${key} or convoy service start -b.`); return; }
  await serviceRequest(socket, { op: "reconcile", profile: key, interrupt: true });
  for (const deadline = Date.now() + timeout; ;) {
    const current = (await serviceRequest(socket, { op: "status" })).profiles?.find((profile) => profile.profile === key);
    if (isAvailable(current)) { console.log(`Logged in to ${label}. ${key} is online.`); return; }
    // A runtime notice can arrive while connecting; only a warning on a later status ends the wait.
    if (!current || (current.warning && current.status !== "connecting") || ["failed", "blocked"].includes(current.status) || Date.now() >= deadline) {
      throw new Error(`Logged in to ${label}, but ${key} is ${current?.status ?? "not registered"}${current?.warning ? `: ${current.warning}` : "."} Inspect convoy service status.`);
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}

/** Read-only preconditions of one project; never prints or returns its key. */
export async function checkProject(key: string): Promise<ProjectCheck> {
  const profile = runnableProfile(key);
  const identity = profile && registrationIdentity(profile);
  if (!profile || !identity) throw new Error("No registered project with that profile key.");
  if (profile.project_mode) {
    const holder = lockHolder(leasePath(identity, undefined, false)) ?? null;
    const [runtimes, backend] = await Promise.all([sharedRuntimeStates(), probeBackend(profile.url, profile.api_key)]);
    return { profile: key, checks: sharedProjectChecks(key, { holder, runtimes }, backend) };
  }
  const auth = authDescriptor(new CredentialStore().read(), identity);
  const [facts, backend] = await Promise.all([checkLauncher(identity), probeBackend(profile.url, profile.api_key)]);
  return { profile: key, checks: projectChecks(key, facts, backend, {
    codex: !auth || auth.mode === "native", "claude-code": !auth?.claude || auth.claude.mode === "native", cursor: !auth?.cursor || auth.cursor.mode === "native",
    antigravity: !auth?.antigravity || auth.antigravity.mode === "native", opencode: !auth?.opencode,
  }) };
}

/** The key's own scope: a ConvexError means rejected; fetch throws TypeError or a timeout DOMException. */
async function probeBackend(url: string, apiKey: string): Promise<BackendProbe> {
  try {
    await createConvexHttpClient({ url, apiKey, timeoutMs: 10_000 }).query(api.apiKeys.core.currentScope, {});
    return "ok";
  } catch (error) {
    if (error instanceof ConvexError) return "rejected";
    return error instanceof TypeError || error instanceof DOMException ? "unreachable" : "error";
  }
}

type ProjectProblem = { reason: FolderProblem | "relocated" | "overlap"; message: string };
const PROBLEMS: Record<ProjectProblem["reason"], (repair: string) => string> = {
  missing: repair => `The project folder is missing. Put it back, or ${repair}`,
  unusable: repair => `The project folder is a link, or this account can't write in it. Correct that, or ${repair}`,
  replaced: repair => `There is another folder where the project folder was. Put the project's own back, or ${repair}`,
  overlap: repair => `The project folder overlaps another project's. Move one of them away, or ${repair}`,
  relocated: () => "The project moved to another folder. Its next run starts there.",
};

/**
 * Why a workspace can't run in its saved folder now; `folder` is where the caller would run it. The service asks before
 * each start and the worker before each turn. A registration from the CLI has none until Desktop checked its folder once.
 * Spec: docs/specs/cli-user-environments.md#a-moved-folder
 */
export function desktopProjectProblem(key: string, folder?: string, home = homedir(), config: Pick<ConfigFile, "profiles"> = readConfig()): ProjectProblem | undefined {
  const profile = config.profiles[key];
  if (!profile || !(isDesktopProfileKey(key) ? profile.project_mode : folderIdOf(config.profiles, key))) return undefined;
  const saved = profile.paths[0];
  const reason = folder !== undefined && folder !== saved ? "relocated" : problemReason(config, key, home);
  return reason && problemOf(reason, key, saved);
}

function problemReason(config: Pick<ConfigFile, "profiles">, key: string, home: string): ProjectProblem["reason"] | undefined {
  const profile = config.profiles[key], folder = profile.paths[0], problem = folderProblem(folder, home, folderIdOf(config.profiles, key));
  if (problem) return problem;
  try { validateWorkspaceOverlap(config, folder, { key, profile }); } catch { return "overlap"; }
}

/**
 * What a person should repair: also what is wrong before the folder was ever checked, which the service leaves alone. The
 * CLI allows folders that Desktop doesn't, such as the home folder, so only a link or a file is unusable then.
 */
function registeredProblem(key: string, home: string, config: Pick<ConfigFile, "profiles"> = readConfig()): ProjectProblem | undefined {
  const folder = config.profiles[key].paths[0], known = desktopProjectProblem(key, undefined, home, config);
  if (known || isDesktopProfileKey(key) || folderIdOf(config.profiles, key)) return known;
  const reason = problemReason(config, key, home);
  return reason && !(reason === "unusable" && isRealFolder(folder)) ? problemOf(reason, key, folder) : undefined;
}

function isRealFolder(folder: string) {
  try { return canonicalPath(folder) === path.resolve(folder) && lstatSync(folder).isDirectory(); } catch { return false; }
}

/** Whether this profile's one folder decides where it runs, so Convoy moves its threads along. */
export function hasOneFolder(key: string): boolean {
  try { const { profiles } = readConfig(); return profiles[key]?.paths.length === 1 && (isDesktopProfileKey(key) || folderIdOf(profiles, key) !== undefined); }
  catch { return isDesktopProfileKey(key); }
}

/** Saved by `convoy setup` before there were registrations; only `convoy connect` runs it. */
const isOlderProfile = (profile: Profile) => !profile.project_mode && !profile.project_isolation;

/** Whether an older profile runs this same workspace: its server, its project, and its folder alone. */
const isOlderName = (older: Profile, { url, project_id, paths: [folder] }: Profile) => isOlderProfile(older) && older.project_id === project_id &&
  normalizeConvexUrl(older.url) === normalizeConvexUrl(url) && older.paths.length === 1 && canonicalPath(older.paths[0]) === canonicalPath(folder);

/** Every profile of the workspace behind `key`, itself included, from any of them: they share its folder and are disconnected together. */
function namesOf(profiles: ConfigFile["profiles"], key: string): [string, Profile][] {
  const profile = profiles[key], all = Object.entries(profiles);
  const owner = profile && (registrationIdentity(profile) ? profile : all.find(([, other]) => registrationIdentity(other) && isOlderName(profile, other))?.[1]);
  const identity = owner && registrationIdentity(owner);
  return all.filter(([name, other]) => name === key || identity && (registrationIdentity(other) === identity || isOlderName(other, owner)));
}

/** The one folder identity all names of the workspace are checked against: Desktop's, else its own, else another name's. */
function folderIdOf(profiles: ConfigFile["profiles"], key: string): string | undefined {
  const names = namesOf(profiles, key);
  return (names.find(([name, { folder_id }]) => folder_id && isDesktopProfileKey(name))?.[1] ?? profiles[key])?.folder_id ?? names.find(([, { folder_id }]) => folder_id)?.[1].folder_id;
}

const problemOf = (reason: ProjectProblem["reason"], key: string, folder: string): ProjectProblem =>
  ({ reason, message: `${PROBLEMS[reason](`run convoy project locate ${key} <folder>, or convoy project recreate ${key} for an empty one.`)} Folder: ${folder}` });

/** `desktopProjectProblem` for a process that lives on: each call reads config.toml once, and while that is broken the last valid one still counts. */
export function folderWatch(home = homedir(), seen?: ReadonlyMap<string, string>) {
  let config: ConfigFile | undefined;
  return () => {
    try { config = readConfig(); } catch { /* the service reports it */ }
    return (key: string, folder: string): string | undefined => {
      // `seen`: identities that `saveFolderIdentities` couldn't save yet.
      const unsaved = isDesktopProfileKey(key) && !config?.profiles[key]?.folder_id ? seen?.get(folder) : undefined;
      if (unsaved && folderProblem(folder, home, unsaved) === "replaced") return problemOf("replaced", key, folder).message;
      if (config) return desktopProjectProblem(key, folder, home, config)?.message;
      const broken = isDesktopProfileKey(key) ? folderProblem(folder, home) : undefined;
      return broken && problemOf(broken, key, folder).message;
    };
  };
}

/**
 * Registrations from before folder identities get theirs when the service starts. False asks for another try with the
 * same `seen`: it keeps each folder as it was first found, so one replaced in between is noticed. Never throws.
 */
export function saveFolderIdentities(home: string, seen: Map<string, string>): boolean {
  try {
    const config = readConfig();
    const missing = Object.entries(config.profiles).filter(([key, profile]) => isDesktopProfileKey(key) && profile.project_mode && !profile.folder_id);
    for (const [key, { paths: [folder] }] of missing) {
      try { if (!seen.has(folder) && !desktopProjectProblem(key, undefined, home, config)) seen.set(folder, folderIdentity(folder)); } catch { /* it went away just now */ }
    }
    const found = missing.filter(([, profile]) => seen.has(profile.paths[0]));
    if (found.length) mutateConfig(({ profiles }) => { for (const [key] of found) if (profiles[key]) profiles[key].folder_id ??= seen.get(profiles[key].paths[0]); });
    return found.length === missing.length;
  } catch { return false; /* config.toml is busy or broken */ }
}

/** No folder has it, so only one that the user confirms passes. */
const UNCONFIRMED_FOLDER = "0:0:0";

/** Folder identities for what the CLI registered, once Desktop shows it: from then on a folder that was replaced is noticed. */
function watchFolders(keys: string[], home: string, config: ConfigFile) {
  const found = keys.filter(key => !folderIdOf(config.profiles, key)).flatMap(key => {
    const reason = registeredProblem(key, home, config)?.reason, folder = config.profiles[key].paths[0];
    if (reason === "missing" || !reason && folderProblem(folder, home)) return [];
    try { return [[key, folder, folderProblem(folder, home) ? UNCONFIRMED_FOLDER : folderIdentity(folder)] as const]; } catch { return []; }
  });
  if (!found.length) return;
  try { mutateConfig(({ profiles }) => { for (const [key, folder, identity] of found) if (profiles[key]?.paths[0] === folder) profiles[key].folder_id ??= identity; }); }
  catch { /* config.toml is busy: the next list tries again */ }
}

/** A workspace on this computer under any of its profile keys: Desktop's registration decides, when it has one, and brings the enrollment whose key it uses. */
export function requireWorkspace(name: string, home = homedir()) {
  const enrollments = (readLocalEnvironment(home)?.enrollments ?? []).filter(item => item.scope !== "team");
  const found = runnableProfile(name);
  const enrolled = found && !found.project_isolation && namesOf(readConfig().profiles, name).flatMap(([key, profile]) => {
    const enrollment = enrollments.find(item => key === desktopProfileKey(item.url, item.environmentId, profile.project_id));
    return enrollment ? [{ key, profile, enrollment }] : [];
  })[0];
  if (!found || found.project_isolation || !enrolled && isDesktopProfileKey(name)) throw new Error("This computer has no such workspace. It may have been removed.");
  // An older profile stands for the registration it belongs to.
  const registered = isOlderProfile(found) ? namesOf(readConfig().profiles, name).filter(([, profile]) => profile.project_mode).sort(([a], [b]) => a.localeCompare(b))[0] : undefined;
  const workspace = enrolled || { key: registered?.[0] ?? name, profile: registered?.[1] ?? found, enrollment: undefined };
  return { ...workspace, folder: workspace.profile.paths[0] };
}

/** A running service applies a changed registration within seconds by itself; this only makes it sooner. False when it refused. */
const applyRegistrations = () => serviceRequest(servicePaths(undefined, false).socket, { op: "reconcile" }).then(() => true, (error: unknown) => error instanceof ServiceUnavailableError);

/**
 * What the CLI registered is stopped and moved here alone, and a service from before 0.295.0 lets its busy worker go on.
 * Convoy itself refuses new starts for a disconnected Desktop project. Spec: docs/specs/cli-user-environments.md#projects-the-cli-registered
 */
async function requireCurrentService(key: string, profile: Profile) {
  if (isDesktopProfileKey(key) || !profile.project_mode) return;
  const live = await liveStatus();
  if (live === null) throw new Error("The Convoy service on this computer doesn't answer. Try again.");
  if (live && !live.capabilities?.includes("workspace-v1")) throw new Error("Restart this computer first, so that the updated Convoy service runs.");
}

const isSameProject = (a: Pick<Profile, "url" | "project_id">, b: Pick<Profile, "url" | "project_id">) => a.project_id === b.project_id && normalizeConvexUrl(a.url) === normalizeConvexUrl(b.url);

/** A folder is another workspace's until its last connection there ended, whatever is registered by now. Asked under the config lock. */
function requireUnusedFolder(folder: string, workspace: Pick<Profile, "url" | "project_id">, home: string) {
  if (foldersInUse(home).some(use => !isSameProject(use, workspace) && use.folders.some(root => [root, `${root}-worktrees`].some(held => overlaps(held, folder)) || overlaps(root, `${folder}-worktrees`))))
    throw new Error("Another workspace's connection still uses this folder. Try again once its running turn has finished.");
}

/** Points the workspace at `folder`, unless its registration changed since `seen` was read. */
async function mapFolder(key: string, seen: Profile, folder: string, home: string, identity = folderIdentity(folder)) {
  mutateConfig(config => {
    const profile = config.profiles[key];
    if (!profile || profile.paths[0] !== seen.paths[0] || !isSameProject(profile, seen)) throw new Error(REGISTRATION_CHANGED);
    if (folderProblem(folder, home, identity)) throw new Error("That folder changed meanwhile. Choose it again.");
    validateWorkspaceOverlap(config, folder, { key, profile });
    requireUnusedFolder(folder, profile, home);
    // Only an older profile has more folders than its workspace's.
    for (const [, item] of namesOf(config.profiles, key)) {
      item.paths = [folder, ...item.paths.slice(1).filter(other => other !== folder)];
      item.folder_id = identity;
    }
    sharedServiceSnapshot(config);
  });
  await applyRegistrations();
}

/** Refuses while the saved folder works: a repair never moves a healthy project. */
export function requireBrokenProject(name: string, home = homedir()) {
  const project = requireWorkspace(name, home);
  const problem = registeredProblem(project.key, home);
  if (!problem) throw new Error(`This project's folder is in place: ${project.folder}`);
  return { ...project, problem };
}

/**
 * The project's folder is now `picked`. Saves only a folder whose `identity` the user confirmed; otherwise it reports
 * that identity, and whether it is the folder the project used (`same`).
 */
export async function locateProject(name: string, picked: string, confirmed?: string, home = homedir(), previous?: string): Promise<{ folder: string; same: boolean; identity: string; saved: boolean }> {
  const { key, profile, folder: from } = previous === undefined ? requireBrokenProject(name, home) : requireWorkspace(name, home);
  if (previous !== undefined && previous !== from) throw new Error(REGISTRATION_CHANGED);
  const folder = path.resolve(picked);
  if (folderProblem(folder, home)) throw new Error("Choose an existing folder that is no link and doesn't hold other projects.");
  validateWorkspaceOverlap(readConfig(), folder, { key, profile });
  const identity = folderIdentity(folder), known = folderIdOf(readConfig().profiles, key), same = known !== undefined && isSameFolder(identity, known);
  if (confirmed !== identity) return { folder, same, identity, saved: false };
  await requireCurrentService(key, profile);
  await repairWorktrees(folder);
  await mapFolder(key, profile, folder, home, identity);
  return { folder, same, identity, saved: true };
}

/** Best effort: worktrees beside a repo that moved point at its old place until git repairs them. No file in them changes. */
async function repairWorktrees(folder: string) {
  for (const repo of await listRepositoryPaths(folder).catch(() => [])) {
    const beside = `${repo}-worktrees`;
    try { await runGit(repo, ["worktree", "repair", ...(existsSync(beside) ? readdirSync(beside).map(name => path.join(beside, name)) : [])]); }
    catch { /* the other repos still get theirs */ }
  }
}

/** A new empty folder for a project whose own is gone: at the saved path when nothing is there, else in Documents/Convoy. */
export async function recreateProject(name: string, home = homedir()): Promise<{ folder: string }> {
  const { key, profile, folder: from, problem } = requireBrokenProject(name, home);
  await requireCurrentService(key, profile);
  let folder = from;
  try {
    if (problem.reason !== "missing") throw new Error(problem.message);
    // Fails when something appeared there, or when its parent is a link or gone too, such as an unplugged disk.
    if (realpathSync(path.dirname(from)) !== path.dirname(from)) throw new Error(problem.message);
    mkdirSync(from, { mode: 0o700 });
  } catch { folder = newManagedFolder(profile.name, readConfig().profiles, home); }
  await mapFolder(key, profile, folder, home);
  return { folder };
}

/** `createManagedFolder`, away from every registered folder and its worktrees. */
export function newManagedFolder(name: string, profiles: ConfigFile["profiles"], home = homedir()): string {
  const used = new Set(Object.values(profiles).flatMap(profile => profile.paths.flatMap(folder => [folder, `${folder}-worktrees`])));
  return createManagedFolder(name, folder => used.has(canonicalPath(folder)) || used.has(canonicalPath(`${folder}-worktrees`)), home);
}

/** Desktop's registration tells Convoy first, which refuses new starts from then on. Any other is only stopped here, so its queue waits as for an offline computer. */
export async function disconnectProject(name: string, home = homedir()): Promise<void> {
  const { key, profile, enrollment } = requireWorkspace(name, home);
  await requireCurrentService(key, profile);
  if (enrollment) await createConvexHttpClient({ url: enrollment.url, apiKey: enrollment.apiKey })
    .mutation(api.cli.onDemand.disconnectByKey, { apiKey: enrollment.apiKey, projectId: profile.project_id as Id<"projects">, profileKey: key });
  markDisconnected(key);
  await applyRegistrations();
}

/** Under every name, so no other profile of the workspace goes on taking its work. */
export function markDisconnected(key: string) {
  mutateConfig(({ profiles }) => { for (const [, profile] of namesOf(profiles, key)) profile.disconnected = true; });
}

/** Lets the service register the workspace again in its saved folder; for Desktop's, Convoy takes it back first. */
export async function reconnectProject(name: string, home = homedir()): Promise<void> {
  const { key, profile, enrollment, folder } = requireWorkspace(name, home);
  // Another workspace may have its folder by now.
  validateWorkspaceOverlap(readConfig(), folder, { key, profile });
  const problem = registeredProblem(key, home);
  if (problem) throw new Error(problem.message);
  requireUnusedFolder(folder, profile, home);
  if (enrollment) await requestReconnect(enrollment, profile.project_id, key);
  mutateConfig(({ profiles }) => { for (const [, item] of namesOf(profiles, key)) delete item.disconnected; });
  await applyRegistrations();
}

/** Whether the user disconnected this profile here, itself or as another name of its workspace; an unreadable config.toml says nothing. */
export function isDisconnected(key: string): boolean {
  try { const { profiles } = readConfig(); return profiles[key]?.disconnected === true || namesOf(profiles, key).some(([, profile]) => profile.project_mode && profile.disconnected); } catch { return false; }
}

export async function requestReconnect({ url, apiKey }: Pick<Enrollment, "url" | "apiKey">, projectId: string, profileKey: string) {
  const answer = await createConvexHttpClient({ url, apiKey }).mutation(api.cli.onDemand.reconnectByKey, { apiKey, projectId: projectId as Id<"projects">, profileKey });
  if (answer === "no_access") throw new Error("You no longer have permission to run threads in this project. Ask a project admin, then reconnect.");
}

/** The shared registrations on this server that aren't this enrollment's Desktop ones, by key: the first of a project's names runs. */
export function cliProjects({ url, environmentId }: Pick<Enrollment, "url" | "environmentId">, profiles: ConfigFile["profiles"] = readConfig().profiles) {
  return Object.entries(profiles).filter(([key, profile]) => profile.project_mode && normalizeConvexUrl(profile.url) === normalizeConvexUrl(url) &&
    key !== desktopProfileKey(url, environmentId, profile.project_id)).sort(([a], [b]) => a.localeCompare(b));
}

export type DesktopProject = { profileKey: string; projectId: string; /** Only the CLI registered it, so it stays when Desktop signs out. */ source?: "cli"; /** The CLI registered it too, under another name that stays when Desktop's goes. */ hasCliProfile?: true;
  /** Older `convoy connect` profiles of this same workspace. Desktop runs those itself and shows one row. */
  older?: string[]; name: string; folder: string; status: string; activeRuns: number;
  /** The folder's, or `access`; the user repairs the first here and asks an admin for the second. */
  problem?: ProjectProblem["reason"] | "access" };

/** This computer's workspaces, for Desktop's Settings; with `enrolled`, only that enrollment's and the CLI's on its server. */
export async function listDesktopProjects(home = homedir(), enrolled?: Pick<Enrollment, "url" | "environmentId">): Promise<{ projects: DesktopProject[]; concurrency?: number; applied: boolean }> {
  const live = await liveStatus();
  const enrollments = (readLocalEnvironment(home)?.enrollments ?? []).filter(item => item.scope !== "team" && (!enrolled || item.url === enrolled.url && item.environmentId === enrolled.environmentId));
  const config = readConfig();
  const own = Object.entries(config.profiles).filter(([profileKey, profile]) =>
    enrollments.some(item => profileKey === desktopProfileKey(item.url, item.environmentId, profile.project_id)));
  const listed = new Set(own.map(([, profile]) => profile.project_id));
  const byCli = !enrolled || !enrollments.length ? [] : cliProjects(enrolled, config.profiles);
  const aliased = new Set(byCli.filter(([, profile]) => !profile.disconnected).map(([, profile]) => profile.project_id));
  const added = byCli.filter(([, { project_id }]) => !listed.has(project_id) && listed.add(project_id));
  watchFolders(added.map(([key]) => key), home, config);
  // The service gives a project its worker once the enrollment's first heartbeat is accepted.
  const starting = enrolled && pausedDesktop(home)?.url !== enrolled.url && live?.enrollments?.some(item => item.url === enrolled.url && item.environmentId === enrolled.environmentId && ["connecting", "online"].includes(item.state));
  const projects = [...own, ...added].map(([profileKey, profile], index): DesktopProject => {
    const worker = live?.profiles?.find(item => item.profile === profileKey);
    const problem = registeredProblem(profileKey, home, config);
    const older = Object.keys(config.profiles).filter(key => isOlderName(config.profiles[key], profile));
    return { profileKey, projectId: profile.project_id, ...(older.length && { older }), ...(index >= own.length ? { source: "cli" } : aliased.has(profile.project_id) && { hasCliProfile: true }), name: profile.name, folder: profile.paths[0], activeRuns: worker?.activeRuns ?? 0,
      status: profile.disconnected ? "disconnected" : worker?.paused ? "paused" : worker ? statusLabel(worker) : starting && !problem ? "connecting" : "stopped",
      ...(problem ? { problem: problem.reason } : worker?.problem === "access" && { problem: "access" as const }) };
  });
  // With only the CLI's projects each has its own limit, so this number would do nothing.
  return { projects, concurrency: added.length && !hasDesktopProject(config) ? undefined : config.settings?.concurrency ?? DEFAULT_MAX_CONCURRENT_CHATS, applied: isLimitApplied(config, live) };
}

/** Undefined without a service, null for one that gave no answer. */
const liveStatus = () => serviceRequest(servicePaths(undefined, false).socket, { op: "status" }).catch((error: unknown) => error instanceof ServiceUnavailableError ? undefined : null);

/** Whether the running service, if any, uses the saved number. One that gave no answer, can't read config.toml or is older than the setting doesn't. */
const isLimitApplied = (config: ConfigFile, live: ServiceResponse | null | undefined) => live === undefined || !hasDesktopProject(config) || live?.concurrency === threadsAtOnce(config);

/** `own`: the workspace that would use `target`, whose other names share its folder. */
function validateWorkspaceOverlap(config: Pick<ConfigFile, "profiles">, target: string, own?: { key: string; profile: Profile }) {
  const names = new Set(own && namesOf({ ...config.profiles, [own.key]: own.profile }, own.key).map(([name]) => name));
  for (const [key, entry] of Object.entries(config.profiles)) {
    if (names.has(key)) continue;
    // Nothing runs an older profile once it was disconnected, and reconnecting it asks here again.
    if (entry.disconnected && isOlderProfile(entry)) continue;
    for (const root of entry.paths) {
      // Name the profile and folder so the user can fix it (OS-2298).
      const clash = overlaps(root, target) || overlaps(root, `${target}-worktrees`) ? `${root}, the folder of profile "${key}"`
        : overlaps(`${root}-worktrees`, target) ? `${root}-worktrees, where profile "${key}" keeps its worktrees` : null;
      if (clash) throw new ProjectAddError("workspace-overlap", `This folder overlaps ${clash}. Choose another folder, or remove that profile with convoy project remove ${key}.`);
    }
  }
}

export function validateRegistration(config: ConfigFile, registration: ProjectRegistration) {
  const { key: profileKey, profile } = registration;
  const identity = registrationIdentity(profile);
  const target = profile.paths[0];
  if (Buffer.byteLength(JSON.stringify(profile)) > 32768) throw new Error("Project registration is too large.");
  const existing = config.profiles[profileKey];
  if (existing && (registrationIdentity(existing) !== identity || Boolean(existing.project_mode) !== Boolean(profile.project_mode) || existing.paths.length !== 1 || existing.paths[0] !== target)) {
    throw new ProjectAddError("profile-conflict", `Profile "${profileKey}" already belongs to a different registration.`);
  }
  // Aliases of one project share its checkout; another folder would silently switch the worker.
  const alias = Object.entries(config.profiles).find(([key, other]) => key !== profileKey && identity && registrationIdentity(other) === identity);
  if (alias && (alias[1].paths.length !== 1 || alias[1].paths[0] !== target)) {
    throw new ProjectAddError("workspace-overlap", `This project is already registered at ${alias[1].paths[0]} as ${alias[0]}. Use that folder for another profile key.`);
  }
  validateWorkspaceOverlap(config, target, registration);
  return existing;
}

export function saveProjectRegistration(registration: ProjectRegistration, environment: ProjectEnvironment | "shared" = inspectProjectEnvironment()): void {
  const { profile, key } = registration;
  if (environment === "shared") {
    if (!profile.project_mode || profile.project_isolation || profile.paths.length !== 1 || !path.isAbsolute(profile.paths[0])) {
      throw new Error("Registration changed or preparation is incomplete. Repeat project add.");
    }
    // Windows: the folder that will hold the key exists and passes its check before the write. Spec: docs/specs/cli-windows.md#private-records
    if (process.platform === "win32") {
      mkdirSync(path.dirname(getConfigPath()), { recursive: true, mode: 0o700 });
      verifyPrivateRecord(getConfigPath());
    }
    mutateConfig((config) => {
      const existing = validateRegistration(config, registration);
      requireUnusedFolder(profile.paths[0], profile, homedir());
      config.profiles[key] = { ...existing, ...profile };
      // The user chose this project just now. Another folder at a path saved before needs Locate's confirmation.
      if (isDesktopProfileKey(key)) {
        const folder_id = existing?.folder_id ?? profile.folder_id ?? folderIdentity(profile.paths[0]);
        if (!existing?.folder_id && !isSameFolder(folderIdentity(profile.paths[0]), folder_id)) throw new ProjectAddError("path", "That folder changed meanwhile. Set the project up again.");
        config.profiles[key].folder_id = folder_id;
      }
      // Adding it again reconnects it, but only Desktop undoes Desktop's disconnect, which Convoy knows about too.
      const names = namesOf(config.profiles, key);
      if (!isDesktopProfileKey(key) && names.some(([name, item]) => isDesktopProfileKey(name) && item.disconnected)) config.profiles[key].disconnected = true;
      else for (const [, item] of names) delete item.disconnected;
      sharedServiceSnapshot(config);
    });
    return;
  }
  const isolation = profile.project_isolation;
  const ready = environment.registrations.find((entry) => entry.identity === isolation?.identity);
  if (!isolation || projectIdentity(profile.url, isolation.organization_id, profile.project_id, executionIdentityOf(isolation)) !== isolation.identity ||
      profile.paths.length !== 1 || !ready || ready.status === "pending" || ready.status === "removed" ||
      ready.path !== profile.paths[0] || path.dirname(ready.path) !== environment.workspace || profile.provider_key || profile.codex_provider_key) {
    throw new Error("Registration changed or preparation is incomplete. Repeat project add.");
  }
  mutateConfig((config) => {
    const existing = validateRegistration(config, registration);
    config.profiles[key] = { ...existing, ...profile };
    serviceSnapshot(config, environment);
  });
}

export function projectRemoval(key: string) {
  const config = readConfig();
  const identity = config.profiles[key] && registrationIdentity(config.profiles[key]);
  if (!identity) throw new Error("No registered project with that profile key.");
  return { identity, last: !Object.entries(config.profiles).some(([otherKey, other]) =>
    otherKey !== key && registrationIdentity(other) === identity) };
}

export function unregisterProject(key: string, expectedIdentity?: string): void {
  mutateConfig((config) => {
    const profile = config.profiles[key];
    const identity = profile && registrationIdentity(profile);
    if (!identity) throw new Error("No registered project with that profile key.");
    if (expectedIdentity && expectedIdentity !== identity) throw new Error(REGISTRATION_CHANGED);
    const hasOtherProfile = Object.entries(config.profiles).some(([otherKey, other]) =>
      otherKey !== key && registrationIdentity(other) === identity);
    // Without the launcher registry there is no entry to disable, so removal stays possible for recovery.
    if (!hasOtherProfile && profile.project_isolation && isProjectEnvironment()) projectRequest({ action: "remove", identity });
    const folderId = folderIdOf(config.profiles, key);
    if (folderId) for (const [, other] of namesOf(config.profiles, key)) other.folder_id ??= folderId;
    delete config.profiles[key];
    if (config.settings?.default_profile === key) delete config.settings.default_profile;
  });
}

/** Writes `profiles.<key>.concurrency`; null clears it, so the default applies. */
export function configureProject(key: string, concurrency: number | null, expectedIdentity?: string): void {
  mutateConfig((config) => {
    const profile = config.profiles[key];
    if (!profile) throw new Error("Unknown service profile. Inspect project list.");
    if (expectedIdentity && registrationIdentity(profile) !== expectedIdentity) throw new Error(REGISTRATION_CHANGED);
    if (concurrency === null) delete profile.concurrency; else profile.concurrency = concurrency;
  });
}

/** Saves through the service; without one, a local config is written directly. Spec: docs/specs/cli-tui.md#project-concurrency-cli-01840-os-2612 */
export async function setProjectConcurrency(key: string, concurrency: number | null, interrupt: boolean, local = true): Promise<string> {
  const response = await serviceRequest(serviceEndpoint(), { op: "project.configure", profile: key, concurrency, interrupt }).catch((error) => {
    if (!local || !(error instanceof ServiceUnavailableError)) throw error;
    configureProject(key, concurrency);
    return undefined;
  });
  const saved = `Saved concurrency ${concurrency ?? DEFAULT_CONCURRENCY_LABEL} for ${key}.`;
  if (!response) return `${saved} It applies when the project next connects.`;
  if (!response.applied) return `${saved} Active runs keep the old limit until convoy service reload --profile ${key} --interrupt.`;
  return interrupt ? `${saved} The project reloaded with it.` : saved;
}

/** Writes `settings.concurrency`; null clears it. `applied` is false while the running service uses another number; `desktop`, whether the number counts here yet. Spec: docs/specs/cli-user-environments.md#threads-at-once */
export async function setConcurrency(concurrency: number | null): Promise<{ applied: boolean; desktop: boolean }> {
  mutateConfig((config) => {
    const { concurrency: _previous, ...settings } = config.settings ?? {};
    config.settings = { ...settings, ...(concurrency !== null && { concurrency }) };
  });
  await applyRegistrations();
  const config = readConfig();
  return { applied: isLimitApplied(config, await liveStatus()), desktop: hasDesktopProject(config) };
}

export async function readProjectAccounts(key: string, expectedIdentity: string): Promise<ProjectAccounts> {
  const profile = runnableProfile(key);
  const identity = profile && registrationIdentity(profile);
  if (!identity || identity !== expectedIdentity) throw new Error("Project registration changed. Refresh before checking accounts.");
  if (!profile.project_mode) return projectAccounts(identity);
  const { codex, "claude-code": claude } = await sharedRuntimeStates();
  return { codex: { status: codex.login }, "claude-code": { status: claude.login } };
}

/** Guard: a shared environment never runs isolated registrations. Spec: docs/specs/cli-shared-environments.md#mode */
/** A registration to run or open; on Windows a saved sandbox or isolated registration refuses before anything runs. */
function runnableProfile(key: string) {
  const profile = readRegistrationConfig().profiles[key];
  if (profile) refuseSavedOnWindows(profile);
  return profile;
}

/** `config` from `readRegistrationConfig`, so on Windows it was checked before anything is prepared. */
function requireSharedConfig(config: ConfigFile): void {
  // A sandbox Windows can't honor refuses here too, before the backend. Spec: docs/specs/cli-windows.md#enrollment
  for (const profile of Object.values(config.profiles)) if (profile.project_mode) requireHonoredOnWindows(profile);
  if (Object.values(config.profiles).some(profile => profile.project_isolation)) {
    throw new Error("This environment is shared, but config.toml holds isolated registrations, which need the project launcher. Reinstall the launcher, or remove them with convoy project remove <profile>.");
  }
}

/** Shared registration uses the folder as this account: reuse it, create it, or clone into it over HTTPS. */
async function prepareSharedFolder(target: string, clone?: string): Promise<void> {
  if (clone) {
    const source = new URL(clone);
    if (source.protocol !== "https:" || source.username || source.password) throw new ProjectAddError("path", "Clone sources must be HTTPS URLs without embedded credentials.");
    if (existsSync(target) && readdirSync(target).length) throw new ProjectAddError("path", "The clone target already exists and is not empty.");
    mkdirSync(path.dirname(target), { recursive: true });
    // Async: the service runs this beside its heartbeats.
    const cloned = await new Promise<boolean>(resolve => {
      const git = spawn("git", ["clone", "--", source.href, target], { stdio: "ignore", timeout: 300_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
      git.on("error", () => resolve(false));
      git.on("close", code => resolve(code === 0));
    });
    if (!cloned) throw new ProjectAddError("path", "git clone failed. Check the URL, and that this account can read the repository: run gh auth login or set up git credentials, then retry.");
    return;
  }
  if (existsSync(target)) {
    if (!statSync(target).isDirectory()) throw new ProjectAddError("path", "The project path exists and is not a folder.");
    return;
  }
  mkdirSync(target, { recursive: true });
}
