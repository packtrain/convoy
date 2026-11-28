import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { normalizeConvexUrl } from "../../lib/url.js";
import { createConvexHttpClient } from "../../lib/config/convex-client.js";
import { api } from "../../convex/_generated/api.js";
import type { FunctionReturnType } from "convex/server";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { readLocalEnvironment } from "../environment/paths.js";
import type { Enrollment } from "../environment/validators.js";
import type { EnrollmentStatus } from "./validators.js";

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

  status(): EnrollmentStatus[] {
    return this.read().map(({ url, environmentId, apiKey, name }) => ({ url, environmentId, ...this.states.get(apiKey) ?? { state: "connecting" as const, name } }));
  }

  beat(): Promise<void> {
    this.beating ??= Promise.all(this.read().filter(item => this.states.get(item.apiKey)?.state !== "deleted").map(item => this.beatOne(item)))
      .then(() => {}).finally(() => { this.beating = undefined; });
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
