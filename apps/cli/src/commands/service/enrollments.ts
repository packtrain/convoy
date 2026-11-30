import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { normalizeConvexUrl } from "../../lib/url.js";
import { createConvexClient, createConvexHttpClient } from "../../lib/config/convex-client.js";
import { api } from "../../convex/_generated/api.js";
import type { FunctionReturnType } from "convex/server";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { readLocalEnvironment } from "../environment/paths.js";
import type { Enrollment } from "../environment/validators.js";
import type { EnrollmentStatus } from "./validators.js";
import { addProject } from "../project/workflow.js";
import type { ProjectAddResult } from "../project/validators.js";
import { managedMounts } from "../environment/resolution.js";

const HEARTBEAT_MS = 30_000;
type HeartbeatResult = FunctionReturnType<typeof api.cli.environments.heartbeatByKey>;
export type HeartbeatSend = (url: string, apiKey: string, args: { instanceId: string; previousInstanceId?: string }) => Promise<HeartbeatResult>;

/** One mutation call per heartbeat (OS-2551); the HTTP client times out after 15 s. */
const sendHeartbeat: HeartbeatSend = (url, apiKey, args) =>
  createConvexHttpClient({ url, apiKey }).mutation(api.cli.environments.heartbeatByKey, args);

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
  private beating?: Promise<void>;
  private timer?: ReturnType<typeof setInterval>;
  /** Called after each heartbeat round. */
  onBeat?: () => void;

  constructor(private home = homedir(), private send: HeartbeatSend = sendHeartbeat,
    private instancesFile = join(home, ".convoy", "service", "environment-instances.json")) {}

  private read(): Enrollment[] {
    try { return readLocalEnvironment(this.home)?.enrollments ?? []; } catch { return []; }
  }

  /** Backend URL → key for its shared registrations; null keeps them stopped (not yet accepted, deleted, or in use elsewhere). */
  keys(): Map<string, string | null> {
    const keys = new Map<string, string | null>();
    let unseen = false;
    for (const enrollment of this.read()) {
      const state = this.states.get(enrollment.apiKey);
      if (!state) unseen = true;
      keys.set(normalizeConvexUrl(enrollment.url), state?.state === "online" ? enrollment.apiKey : null);
    }
    if (unseen) void this.beat();
    return keys;
  }

  /** Deleted or in use elsewhere: this backend's running workers stop now. Awaiting a first heartbeat only withholds new ones. */
  revoked(url: string): boolean {
    const enrollment = this.read().find(item => normalizeConvexUrl(item.url) === normalizeConvexUrl(url));
    const state = enrollment && this.states.get(enrollment.apiKey)?.state;
    return state === "deleted" || state === "conflict";
  }

  /** Enrollments whose last heartbeat was accepted. */
  accepted(): Enrollment[] {
    return this.read().filter(item => this.states.get(item.apiKey)?.state === "online");
  }

  status(): EnrollmentStatus[] {
    return this.read().map(({ url, environmentId, apiKey, name }) => ({ url, environmentId, ...this.states.get(apiKey) ?? { state: "connecting" as const, name } }));
  }

  beat(): Promise<void> {
    this.beating ??= Promise.all(this.read().filter(item => this.states.get(item.apiKey)?.state !== "deleted").map(item => this.beatOne(item)))
      .then(() => {}).finally(() => { this.beating = undefined; this.onBeat?.(); });
    return this.beating;
  }

  private async beatOne(enrollment: Enrollment) {
    const previousInstanceId = readInstances(this.instancesFile)[enrollment.url];
    let result;
    try {
      result = await this.send(normalizeConvexUrl(enrollment.url), enrollment.apiKey, { instanceId: this.instanceId, ...(previousInstanceId ? { previousInstanceId } : {}) });
    } catch { return; }
    const name = enrollment.name;
    if (result.status === "ok") {
      this.states.set(enrollment.apiKey, { state: "online", name: result.name.slice(0, 100) });
      if (previousInstanceId !== this.instanceId) this.saveInstance(enrollment.url);
    } else if (result.status === "unauthorized") {
      this.states.set(enrollment.apiKey, { state: "deleted", name });
    } else if (result.status === "conflict") {
      const hostname = result.hostname?.slice(0, 100);
      this.states.set(enrollment.apiKey, { state: "conflict", name, ...(hostname ? { hostname } : {}) });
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

  stop() { clearInterval(this.timer); }
}

export type PendingSetup = FunctionReturnType<typeof api.cli.setupRequests.listPendingByKey>[number];
/** True once registered (the profile's register then deletes the request); false after a failure. */
export type SetupRun = (url: string, apiKey: string, request: PendingSetup) => Promise<boolean>;
export type SetupSubscribe = (url: string, apiKey: string, onUpdate: (requests: PendingSetup[]) => void, onError: (error: Error) => void) => () => void;
type SetupReport = (url: string, apiKey: string, requestId: PendingSetup["_id"], error: string) => Promise<void>;

const subscribePending: SetupSubscribe = (url, apiKey, onUpdate, onError) => {
  const client = createConvexClient({ url: normalizeConvexUrl(url), apiKey, quiet: true });
  const unsubscribe = client.subscribe(api.cli.setupRequests.listPendingByKey, {}, { onUpdate, onError });
  return () => { unsubscribe(); void client.close(); };
};

const reportFailure: SetupReport = async (url, apiKey, requestId, error) => {
  await createConvexHttpClient({ url: normalizeConvexUrl(url), apiKey }).mutation(api.cli.setupRequests.failByKey, { apiKey, requestId, error });
};

/** What a request's `~/` means: the account's home, or `/workspace` in a shared managed Docker environment. */
export function setupRoot(mounts = managedMounts(), home = homedir()): string {
  return mounts ? "/workspace" : home;
}

/** First use from the web: the shared `project add` path, with the request's folder and profile key, cloning when asked. */
export async function runSetupRequest(url: string, apiKey: string, request: PendingSetup,
  { add = addProject, report = reportFailure, root = setupRoot() }: { add?: typeof addProject; report?: SetupReport; root?: string } = {}): Promise<boolean> {
  let failure: unknown;
  // A newer backend may ask for a source this CLI predates; never set up an empty folder instead.
  if (request.source !== "empty" && !(request.source === "clone" && request.cloneUrl)) {
    failure = new Error(`This CLI can't set up from "${String(request.source)}". Update the CLI on the environment, then retry.`);
  } else {
    const folder = request.folder.startsWith("~/") ? join(root, request.folder.slice(2)) : request.folder;
    const result: ProjectAddResult = { ok: false, registered: false, applied: false, retrySafe: true, phase: "validation" };
    try {
      await add(folder, { url, apiKey, project: request.projectId, profileKey: request.profileKey, nonInteractive: true, mode: "shared",
        ...(request.source === "clone" && { clone: request.cloneUrl }) }, result);
      return true;
    } catch (error) { failure = error; }
  }
  // An unreported failure stays pending; the watcher runs it again at the next heartbeat round.
  await report(url, apiKey, request._id, failure instanceof Error ? failure.message : String(failure)).catch(() => {});
  return false;
}

type Subscription = { url: string; latest: PendingSetup[]; close: () => void };

/**
 * One subscription per accepted enrollment to its pending set-up requests. Requests run one at a time, each
 * once per process unless it failed; one canceled while queued is skipped.
 * Spec: docs/specs/cli-user-environments.md#first-use-in-a-project
 */
export class SetupRequestWatcher {
  private subscriptions = new Map<string, Subscription>();
  private started = new Set<string>();
  private warned = new Set<string>();
  private queue = Promise.resolve();

  constructor(private run: SetupRun = runSetupRequest, private subscribe: SetupSubscribe = subscribePending,
    private log: (message: string) => void = message => console.error(message)) {}

  /** Called after each heartbeat round: opens and closes subscriptions, and retries failures it could not report. */
  sync(enrollments: Pick<Enrollment, "url" | "apiKey">[]) {
    const wanted = new Set(enrollments.map(item => item.apiKey));
    for (const [apiKey, subscription] of this.subscriptions) {
      if (!wanted.has(apiKey)) { subscription.close(); this.subscriptions.delete(apiKey); }
    }
    for (const { url, apiKey } of enrollments) {
      const subscription = this.subscriptions.get(apiKey);
      if (subscription) this.enqueue(apiKey, subscription); else this.open(url, apiKey);
    }
  }

  private open(url: string, apiKey: string) {
    const subscription: Subscription = { url, latest: [], close: () => {} };
    this.subscriptions.set(apiKey, subscription);
    subscription.close = this.subscribe(url, apiKey, requests => {
      subscription.latest = requests;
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
        return current ? this.run(subscription.url, apiKey, request) : false;
      }).then(registered => { if (!registered) this.started.delete(request._id); }, () => { this.started.delete(request._id); });
    }
  }

  /** Resolves when every queued setup has finished. */
  idle(): Promise<void> { return this.queue; }

  stop() {
    for (const subscription of this.subscriptions.values()) subscription.close();
    this.subscriptions.clear();
  }
}
