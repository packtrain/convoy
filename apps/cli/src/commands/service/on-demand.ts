import { hostname } from "node:os";
import type { Enrollment } from "../environment/validators.js";
import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";
import { createConvexHttpClient } from "../../lib/config/convex-client.js";
import { getGitRemoteUrl } from "../../lib/git/index.js";
import { normalizeConvexUrl } from "../../lib/url.js";
import { getCliVersion } from "../../lib/version.js";
import { desktopProfileKey } from "../environment/paths.js";
import { detectSharedRuntimes, watchSharedLogins, type Detection } from "../project/launcher.js";
import { loginRuntimeSchema } from "../project/validators.js";
import { markDisconnected } from "../project/workflow.js";
import type { ServiceProfile } from "./validators.js";

/** `cli.onDemand.listWorkByKey` and `publishByKey`; the CLI's `api` is untyped. */
export type Work = { profileId: string; queuedAt: number }[];
type Published = { status: "ok"; profileId: string } | { status: "not_accepted" | "unsupported" | "disconnected" | "no_access" };
type Owner = Pick<Enrollment, "url" | "apiKey" | "environmentId" | "scope">;
/** What names a published project to Convoy, even when its answer never came. */
type Target = { url: string; apiKey: string; projectId: string; profileKey: string };
export interface OnDemandCalls {
  detect(entry: ServiceProfile, signal: AbortSignal): Promise<Detection | undefined>;
  publish(entry: ServiceProfile, instanceId: string, availableClis: Detection["availableClis"], refreshes: { profileId: string; configChanged: boolean } | undefined): Promise<Published>;
  withdraw(target: Target, instanceId: string): Promise<unknown>;
  repair(entry: ServiceProfile, instanceId: string, profileId: string): Promise<"ok" | "disconnected" | "no_access" | null>;
  /** The user disconnected this project in the web app: its registration here becomes inactive. */
  disconnected(entry: ServiceProfile): void;
  watchLogins: typeof watchSharedLogins;
}

const RETRY_MS = 5_000;
/** A project that can't be on demand now: its worker runs as before, and we ask again this much later. */
const UNSUPPORTED_RETRY_MS = 10 * 60_000;
/** A backend without the call is asked again, and a ready project's work rows are repaired, this often. */
const HOUR_MS = 60 * 60_000;
/** Projects published together share one detection. */
const DETECTION_MS = 10 * 60_000;
const MAX_FAILURES = 3;

const calls: OnDemandCalls = {
  detect: detectSharedRuntimes,
  async publish({ config, path }, instanceId, availableClis, refreshes) {
    const gitRemoteUrl = (await getGitRemoteUrl(path!)) ?? undefined;
    return createConvexHttpClient({ url: normalizeConvexUrl(config.convexUrl), apiKey: config.apiKey }).mutation(api.cli.onDemand.publishByKey, {
      apiKey: config.apiKey, instanceId, projectId: config.projectId as Id<"projects">, profileKey: config.profileKey,
      hostname: hostname(), name: hostname(), paths: [{ path: path!, ...(gitRemoteUrl && { gitRemoteUrl }) }],
      availableClis, appVersion: getCliVersion(), ...(refreshes && { refreshes: refreshes.profileId as Id<"cliProfiles">, configChanged: refreshes.configChanged }),
    });
  },
  withdraw: ({ url, apiKey, projectId, profileKey }, instanceId) => createConvexHttpClient({ url: normalizeConvexUrl(url), apiKey })
    .mutation(api.cli.onDemand.withdrawByKey, { apiKey, instanceId, projectId: projectId as Id<"projects">, profileKey }),
  repair: ({ config }, instanceId, profileId) => createConvexHttpClient({ url: normalizeConvexUrl(config.convexUrl), apiKey: config.apiKey })
    .mutation(api.cli.onDemand.repairWorkByKey, { apiKey: config.apiKey, instanceId, profileId: profileId as Id<"cliProfiles"> }),
  disconnected: ({ key }) => markDisconnected(key),
  watchLogins: watchSharedLogins,
};

type Project = {
  /** The newest registration; `fingerprint` is what a publish of it depends on. */
  entry: ServiceProfile; fingerprint: string;
  state: "publishing" | "ready" | "unsupported" | "no_access"; profileId?: string; detection?: Detection;
  /** One call at a time. */
  busy?: boolean;
  /** Its worker was ended during that call, whose answer may be from before. */
  recheck?: boolean;
  /** Set before a publish is sent: Convoy may hold the project from then on, until a withdraw. */
  reached?: Target; withdrawAt: number;
  /** The published profile. */
  refreshes?: string;
  /** Setups that ran for it, and times it was gone: an answer to a call from before the last one is outdated. */
  setups: number;
  /** Repairs without an answer yet. Until then it stays here, so that `setups` counts on. */
  repairs: number;
  /** Since that publish the keys or the folder changed, so the usage limits Convoy knows may be another key's. */
  configChanged?: boolean;
  /** Ready, but to publish again: `stale` detects the runtimes first, `again` does not. */
  stale?: boolean; again?: boolean; retryAt: number; repairAt: number; failures: number;
};

/**
 * Which Desktop projects sleep until work arrives. Each is published to Convoy instead of started, and its worker starts
 * once the enrollment's work feed names it. Spec: docs/specs/cli-user-environments.md#on-demand-projects
 */
export class OnDemandProjects {
  private projects = new Map<string, Project>();
  private waiting = new Map<string, Map<string, number>>();
  /** Keys whose work feed is broken, logged once until it answers. */
  private broken = new Set<string>();
  private detections = new Map<string, { at: number; result: Promise<Detection | undefined> }>();
  /** The accepted enrollments at the last sync. */
  private owners?: Owner[];
  /** The projects of the last sync: one that left meanwhile is not published any more. */
  private wanted = new Set<string>();
  /** `wanted`, and the ones that stay registered here though nothing may start them. */
  private registered = new Set<string>();
  private stopWatch?: () => void;
  private stopping = new AbortController();
  /** Called when a project may have to start. */
  onChange?: () => void;

  constructor(readonly instanceId: string, private accepted: () => Owner[], private log: (message: string) => void = message => console.error(message), private call = calls) {}

  /** `publishing`: not started yet. `ready`: starts for work. Undefined: always on, as any registration Desktop did not make. */
  state(entry: ServiceProfile): "publishing" | "ready" | undefined {
    const state = this.projects.get(entry.identity)?.state ?? (this.owner(entry) ? "publishing" : undefined);
    return state === "unsupported" ? undefined : state === "no_access" ? "publishing" : state;
  }

  /** Why Convoy lets it start nothing now. */
  problem(entry: ServiceProfile): string | undefined {
    return this.projects.get(entry.identity)?.state === "no_access" ? "You no longer have permission to run threads in this project. Ask a project admin; Convoy checks again every 10 minutes." : undefined;
  }

  /** Its worker could not start or was ended: ask Convoy why now, not at the hourly check. */
  recheck(entry: ServiceProfile) {
    const project = this.projects.get(entry.identity);
    if (project?.busy) { project.recheck = true; return; }
    if (project?.state === "ready" && project.profileId) void this.repair(project, project.profileId);
    // Convoy has no such answer for one it doesn't let sleep, so publish it again.
    else if (project?.state === "unsupported") void this.publish(project);
  }

  /** The next hour tries again after a failure. */
  private async repair(project: Project, profileId: string) {
    const { entry, fingerprint, setups } = project;
    project.repairs++;
    const answer = await this.call.repair(entry, this.instanceId, profileId).catch(() => null);
    project.repairs--;
    // Removed meanwhile, also when it was added again since: this answer is about the old one.
    if (this.stopping.signal.aborted || !this.registered.has(entry.identity) || project.fingerprint !== fingerprint || project.setups !== setups) return;
    if (answer === "no_access" || answer === "disconnected") this.refused(project, answer);
  }

  /** Nothing starts here until Convoy allows it again, or the user reconnects the project. */
  private refused(project: Project, status: "no_access" | "disconnected") {
    Object.assign(project, { state: status === "no_access" ? "no_access" : "publishing", profileId: undefined, retryAt: Date.now() + UNSUPPORTED_RETRY_MS, failures: 0 });
    if (status === "disconnected") {
      this.log(`${project.entry.key} was disconnected in Convoy`);
      try { this.call.disconnected(project.entry); } catch { /* config.toml is busy or broken: the next publish gets the same answer */ }
    }
    this.onChange?.();
  }

  /** When its oldest waiting item was queued; undefined without work. */
  queuedAt(entry: ServiceProfile): number | undefined {
    const project = this.projects.get(entry.identity);
    return project?.profileId === undefined ? undefined : this.waiting.get(project.entry.config.apiKey)?.get(project.profileId);
  }

  /** The runtimes and logins a sleeping project shows; a new object after each detection. */
  detected(entry: ServiceProfile): Detection | undefined { return this.projects.get(entry.identity)?.detection; }

  /** The whole current feed of one enrollment. */
  setWork(apiKey: string, work: Work) {
    this.broken.delete(apiKey);
    this.waiting.set(apiKey, new Map(work.map(row => [row.profileId, row.queuedAt])));
    this.onChange?.();
  }

  /** The feed broke; the subscription opens again on its own. An older backend has none, and then no project needs it. */
  workFailed(apiKey: string, error: Error) {
    this.waiting.delete(apiKey);
    if (this.broken.has(apiKey) || ![...this.projects.values()].some(project => project.profileId && project.entry.config.apiKey === apiKey)) return;
    this.broken.add(apiKey);
    this.log(`Sleeping projects can't start for new work until Convoy answers again; retrying every minute: ${error.message}`);
  }

  /** A setup ran for this project, so it is published again: that is what completes the request. */
  republish(url: string, projectId: string) {
    for (const project of this.projects.values()) {
      const { config } = project.entry;
      if (config.projectId === projectId && normalizeConvexUrl(config.convexUrl) === normalizeConvexUrl(url)) Object.assign(project, { again: true, refreshes: undefined, retryAt: 0, setups: project.setups + 1 });
    }
  }

  stop() { this.stopping.abort(); this.stopWatch?.(); }

  /** The registrations that may run now, at each reconcile: publishes new ones and withdraws the ones that left. `blocked` ones are neither. */
  sync(entries: ServiceProfile[], blocked: ServiceProfile[] = []) {
    const accepted = this.owners = this.accepted(), now = Date.now();
    const wanted = this.wanted = new Set<string>();
    for (const entry of entries) {
      if (!this.owner(entry)) continue;
      wanted.add(entry.identity);
      const fingerprint = JSON.stringify([entry.config.convexUrl, entry.config.apiKey, entry.path, entry.auth]);
      let project = this.projects.get(entry.identity);
      if (!project) this.projects.set(entry.identity, project = { entry, fingerprint, state: "publishing", withdrawAt: 0, retryAt: 0, repairAt: 0, failures: 0, setups: 0, repairs: 0 });
      else if (project.fingerprint !== fingerprint) {
        // Another environment key means another environment, whose profile this is not.
        const refreshes = project.entry.config.apiKey === entry.config.apiKey ? project.refreshes : undefined;
        Object.assign(project, { fingerprint, state: "publishing", profileId: undefined, refreshes, configChanged: true, detection: undefined, retryAt: 0, failures: 0 });
      }
      project.entry = entry;
      if (project.busy) continue;
      if (project.state !== "ready" || project.stale || project.again) { if (now >= project.retryAt) void this.publish(project); }
      else if (now >= project.repairAt) {
        project.repairAt = now + HOUR_MS;
        void this.repair(project, project.profileId!);
      }
    }
    this.registered = new Set([...wanted, ...blocked.map(entry => entry.identity)]);
    for (const [identity, project] of this.projects) {
      const leaving = !wanted.has(identity);
      if (!this.registered.has(identity)) project.setups++;
      if (project.busy || !leaving && project.state !== "unsupported") continue;
      // An enrollment that is gone or held elsewhere needs no call; coming back, it publishes again.
      if (project.reached && accepted.some(item => item.apiKey === project.reached!.apiKey)) { if (now >= project.withdrawAt) void this.withdraw(project, project.reached); }
      else if (leaving && !project.repairs) this.projects.delete(identity);
    }
  }

  /** The Desktop enrollment that made this registration: its key and profile key both match, unlike a hand-made one on the same key. */
  private owner({ key, config }: ServiceProfile): Owner | undefined {
    this.owners ??= this.accepted();
    return this.owners.find(item => item.scope !== "team" && item.apiKey === config.apiKey && key === desktopProfileKey(item.url, item.environmentId, config.projectId));
  }

  private async publish(project: Project) {
    const { entry, fingerprint } = project, { convexUrl: url, apiKey, projectId, profileKey } = entry.config;
    // A result for a registration that changed meanwhile is dropped; the next sync publishes the new one.
    const gone = () => this.stopping.signal.aborted || !this.registered.has(entry.identity) || project.fingerprint !== fingerprint;
    const outdated = () => gone() || !this.wanted.has(entry.identity);
    const { setups } = project;
    project.busy = true; project.stale = project.again = false;
    try {
      // A setup waits for its answer, so the last runtimes known have to do.
      const detection = await this.detect(entry) ?? (project.refreshes ? undefined : project.detection);
      // A blocked project still asks why its worker was ended.
      if (gone()) return;
      if (!detection && project.state === "ready") { Object.assign(project, { stale: true, retryAt: Date.now() + UNSUPPORTED_RETRY_MS }); return; }
      project.detection = detection?.availableClis.length ? detection : undefined;
      // Its worker says what is missing, as for any always-on project.
      if (!project.detection) { this.unsupported(project, detection ? "no runtime was found" : "its runtimes could not be detected"); return; }
      project.reached = { url, apiKey, projectId, profileKey };
      const result = await this.call.publish(entry, this.instanceId, project.detection.availableClis,
        project.refreshes ? { profileId: project.refreshes, configChanged: project.configChanged === true } : undefined);
      if (result.status === "disconnected" ? gone() : outdated()) return;
      project.failures = 0;
      if (result.status === "ok") {
        Object.assign(project, { state: "ready", profileId: result.profileId, configChanged: false, retryAt: 0, repairAt: Date.now() + HOUR_MS });
        // Not when a setup asked again meanwhile.
        if (!project.again) project.refreshes = result.profileId;
        this.watchLogins(project.detection);
      } else if (result.status === "unsupported") this.unsupported(project, "Convoy can't start this project on demand");
      else if (result.status === "no_access" || result.status === "disconnected") { if (project.setups === setups) this.refused(project, result.status); }
      else Object.assign(project, { again: true, retryAt: Date.now() + RETRY_MS });
    } catch (error) {
      if (outdated()) return;
      const reason = error instanceof Error ? error.message : String(error);
      if (reason.includes("Could not find public function")) {
        project.reached = undefined;
        this.unsupported(project, "this Convoy server is older than on-demand projects", HOUR_MS);
        return;
      }
      const givingUp = ++project.failures >= MAX_FAILURES;
      Object.assign(project, { again: true, retryAt: Date.now() + (givingUp ? UNSUPPORTED_RETRY_MS : RETRY_MS) });
      if (givingUp && project.state !== "ready") this.unsupported(project, reason);
      // It keeps sleeping on what Convoy has; only the change waits.
      else if (project.failures === MAX_FAILURES) this.log(`Could not update ${project.entry.key} in Convoy; retrying every 10 minutes: ${reason}`);
    } finally {
      this.done(project);
      if (!this.stopping.signal.aborted) this.onChange?.();
    }
  }

  private unsupported(project: Project, reason: string, retryMs = UNSUPPORTED_RETRY_MS) {
    if (project.state !== "unsupported") this.log(`${project.entry.key} stays connected instead of sleeping: ${reason}`);
    Object.assign(project, { state: "unsupported", profileId: undefined, retryAt: Date.now() + retryMs, failures: 0 });
  }

  /** The next sync drops it, or publishes it again if it came back. */
  private async withdraw(project: Project, target: Target) {
    project.busy = true;
    if (project.state === "ready") Object.assign(project, { state: "publishing", profileId: undefined, retryAt: 0 });
    try { await this.call.withdraw(target, this.instanceId); project.reached = undefined; }
    catch { project.withdrawAt = Date.now() + RETRY_MS; }
    this.done(project);
  }

  /** The project's call ended. */
  private done(project: Project) {
    const { recheck } = project;
    project.busy = project.recheck = false;
    if (recheck && !this.stopping.signal.aborted && this.registered.has(project.entry.identity)) this.recheck(project.entry);
  }

  /** A sleeping worker can't report a login change, so the service publishes its projects again (one watch for all). */
  private watchLogins({ logins }: Detection) {
    this.stopWatch ??= this.call.watchLogins(loginRuntimeSchema.options.filter(name => logins[name] === "signed-out"), () => {
      this.detections.clear();
      for (const project of this.projects.values()) project.stale = true;
    });
  }

  private detect(entry: ServiceProfile) {
    const key = JSON.stringify(entry.auth ?? null);
    const found = this.detections.get(key);
    if (found && Date.now() - found.at < DETECTION_MS) return found.result;
    const result = this.call.detect(entry, this.stopping.signal).catch(() => undefined);
    this.detections.set(key, { at: Date.now(), result });
    // A failed one is not kept: the next project asks again.
    void result.then(value => { if (!value && this.detections.get(key)?.result === result) this.detections.delete(key); });
    return result;
  }
}
