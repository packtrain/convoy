import { executionIdentitySchema, loginRuntimeSchema, profileKeySchema, type LoginRuntime, type WorkerLaunchConfig } from "../project/validators.js";
import { ProfileSchema } from "../../lib/config/types.js";
import { authResultSchema, authDescriptorSchema, credentialMutationSchema, type AuthDescriptor, type CredentialMutation } from "../../lib/config/credentials/validators.js";
import { environmentModeSchema, type EnvironmentMode } from "../environment/validators.js";
import type { ConnectFailureReason } from "../../lib/connect-events.js";
import { z } from "zod";
import type { OnDemandProjects } from "./on-demand.js";

/** A team Space's minted worker key (`createWorkerKeyByKey`), checked before the service uses it. */
export const memberKeySchema = z.object({
  id: z.string().min(1), key: z.string().min(1), environmentKeyId: z.string().min(1), organizationId: z.string().min(1),
  projectId: z.string().min(1), executionIdentity: executionIdentitySchema,
});

export const requestSchema = z.object({
  v: z.literal(1), id: z.string().min(1).max(80),
  op: z.enum(["status", "inspect", "logs", "update", "stop", "reconcile", "project.remove", "project.add", "credentials.mutate", "project.configure", "hello", "subscribe", "outcome", "runs.list", "runs.get", "runs.history", "runs.logs", "runs.cancel"]),
  version: z.string().max(80).optional(),
  online: z.array(profileKeySchema).max(128).optional(),
  epoch: z.string().uuid().optional(),
  requestId: z.string().min(1).max(80).optional(),
  threadId: z.string().min(1).max(256).optional(), runId: z.string().min(1).max(256).optional(),
  messageId: z.string().min(1).max(256).optional(),
  pageCursor: z.string().max(8192).optional(), limit: z.number().int().min(1).max(50).optional(),
  rawLogs: z.boolean().optional(),
  chunkBefore: z.number().int().nonnegative().optional(),
  eventOrder: z.number().int().nonnegative().optional(),
  eventOffset: z.number().int().nonnegative().optional(),
  chunkAfter: z.number().int().min(-1).optional(),
  credentials: credentialMutationSchema.optional(),
  interrupt: z.boolean().optional(), pause: z.boolean().optional(),
  registration: z.object({ key: profileKeySchema, profile: ProfileSchema }).optional(),
  after: z.number().int().nonnegative().optional(),
  profile: profileKeySchema.optional(),
  /** The registration the caller confirmed under `profile`; another one there refuses the change. Needs `project-identity-v1`. */
  identity: z.string().min(1).max(200).optional(),
  /** `project.configure`: null clears the key, so the default applies. */
  concurrency: z.number().int().min(1).max(50).nullable().optional(),
}).strict();
export type ServiceRequest = z.infer<typeof requestSchema>;
/** Windows: the service's private record of its pipe, renamed each start, and the key both ends prove they hold. */
export const pipeEndpointSchema = z.object({
  pipe: z.string().regex(/^\\\\\.\\pipe\\convoy-service-[0-9a-f]{32}$/), key: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();
export type PipeEndpoint = z.infer<typeof pipeEndpointSchema>;
export const statusSchema = z.enum(["connecting", "online", "retrying", "blocked", "failed", "stopped"]);
export type WorkerStatus = z.infer<typeof statusSchema>;
export const logSchema = z.object({
  seq: z.number().int().positive(), ts: z.number(), profile: z.string().max(80), message: z.string().max(256),
});
export type LogEntry = z.infer<typeof logSchema>;
/** A per-runtime record without unknown runtime names, so a newer worker's runtime cannot fail the parse. */
const runtimeRecord = <T extends z.ZodTypeAny>(value: T) => z.record(z.string().max(80), value)
  .refine(record => Object.keys(record).length <= 16)
  .transform(record => Object.fromEntries(Object.entries(record).filter(([name]) => loginRuntimeSchema.safeParse(name).success)) as Partial<Record<LoginRuntime, z.infer<T>>>);
export const runtimeLoginSchema = z.enum(["signed-in", "signed-out", "unknown"]).catch("unknown");
export type RuntimeLogin = z.infer<typeof runtimeLoginSchema>;
export const runtimeVersionsSchema = runtimeRecord(z.string().max(40));
export const runtimeLoginsSchema = runtimeRecord(runtimeLoginSchema);
export const memoryPressureSchema = z.enum(["warning", "critical"]);
export const workerStateSchema = z.object({
  memoryPressure: memoryPressureSchema.optional(),
  cliVersion: z.string().max(80).optional(),
  authResult: authResultSchema.optional(),
  auth: authDescriptorSchema.optional(), desiredAuth: authDescriptorSchema.optional(),
  displayName: z.string().max(100).optional(),
  profile: profileKeySchema, status: statusSchema, attempts: z.number().int().nonnegative(),
  exitCode: z.number().int().optional(),
  identity: z.string().optional(), activeRuns: z.number().int().nonnegative().optional(),
  pending: z.boolean().optional(), paused: z.boolean().optional(),
  /** With `stopped`: an on-demand project whose worker starts when work arrives. */
  sleeping: z.boolean().optional(),
  /** Its threads wait until a run is free, and it has none. */
  queued: z.boolean().optional(),
  /** With `stopped`: the project may not start until its folder is repaired, or its owner may run threads in it again. */
  problem: z.enum(["folder", "access"]).optional(),
  /** Runtimes the launcher detected at the last worker start; kept while paused. Unknown names are dropped; a TUI before CLI 0.158.0 rejects them. */
  runtimes: z.array(z.string().max(80)).max(16)
    .transform(names => names.filter((name): name is LoginRuntime => loginRuntimeSchema.safeParse(name).success)).optional(),
  /** Versions from the worker's last registration and native logins from its last start (OS-2502). Spec: docs/specs/cli-tui.md#runtimes-in-details-cli-01690-os-2502 */
  versions: runtimeVersionsSchema.optional(), logins: runtimeLoginsSchema.optional(),
  /** Service-owned guidance for the latest failed attempt; never worker text. */
  warning: z.string().max(256).optional(),
});
export type WorkerState = z.infer<typeof workerStateSchema>;
/** Convoy can run the project: its worker is connected, or sleeps until work arrives. */
export const isAvailable = (worker: Pick<WorkerState, "status" | "sleeping"> | undefined) => worker?.status === "online" || worker?.sleeping === true;
/** The status as people read it. */
export const statusLabel = (worker: Pick<WorkerState, "status" | "sleeping" | "queued" | "problem">) => worker.problem ? `no ${worker.problem}` : worker.queued ? "queued" : worker.sleeping ? "sleeping" : worker.status;
export const serviceInspectionSchema = z.object({
  nodeVersion: z.string(), mode: environmentModeSchema.optional(),
  profiles: z.array(z.object({
    profile: profileKeySchema, projectId: z.string(), endpoint: z.string(), mode: environmentModeSchema.optional(),
    concurrency: z.number().optional(), isolated: z.boolean().optional(),
    streaming: z.boolean().optional(),
  })).max(128),
});
export type ServiceInspection = z.infer<typeof serviceInspectionSchema>;
export function toServiceInspection(entries: ServiceProfile[], mode?: EnvironmentMode): ServiceInspection {
  return { nodeVersion: process.version, mode, profiles: entries.map(({ key, config }) => ({
    profile: key, projectId: config.projectId,
    endpoint: new URL(config.convexUrl).origin, mode: config.mode ?? "isolated",
    concurrency: config.concurrency, isolated: config.isolated, streaming: config.partialStreaming,
  })) };
}
/** One backend's enrollment as the service sees it. Spec: docs/specs/cli-user-environments.md#deleting */
export const enrollmentStatusSchema = z.object({
  url: z.string().max(512), environmentId: z.string().max(100), name: z.string().max(100).optional(),
  state: z.enum(["connecting", "online", "conflict", "deleted"]), hostname: z.string().max(100).optional(),
  /** Runs of every project this service has on the server. */
  activeRuns: z.number().int().nonnegative().optional(),
});
export type EnrollmentStatus = z.infer<typeof enrollmentStatusSchema>;
export const responseSchema = z.object({
  v: z.literal(1), id: z.string().min(1).max(80), ok: z.boolean(), error: z.string().max(512).optional(),
  code: z.string().max(80).optional(), epoch: z.string().uuid().optional(),
  event: z.enum(["snapshot", "change", "heartbeat"]).optional(),
  result: z.unknown().optional(),
  outcome: z.enum(["pending", "complete", "unknown"]).optional(),
  installation: z.string().optional(),
  capabilities: z.array(z.string()).optional(), version: z.string().max(80).optional(),
  registered: z.boolean().optional(), applied: z.boolean().optional(),
  configurationError: z.boolean().optional(),
  /** With Convoy Desktop: how many threads run at once across all projects. */
  concurrency: z.number().int().positive().optional(),
  pendingVersion: z.string().max(80).optional(),
  pid: z.number().int().positive().optional(), stopping: z.boolean().optional(),
  mode: environmentModeSchema.optional(),
  profiles: z.array(workerStateSchema).max(128).optional(),
  enrollments: z.array(enrollmentStatusSchema).max(16).optional(),
  entries: z.array(logSchema).max(100).optional(), cursor: z.number().int().nonnegative().optional(), gap: z.boolean().optional(),
});
export type ServiceResponse = z.infer<typeof responseSchema>;
export const startupFailureSchema = z.object({ error: z.string().min(1).max(512) }).strict();
export const FRAME_LIMIT = 65536;
export const RESPONSE_LIMIT = 262144;

export interface ServiceProfile {
  key: string;
  displayName?: string;
  identity: string;
  config: WorkerLaunchConfig;
  /** Project folder of a shared registration; isolated workers get theirs from the launcher. */
  path?: string;
  auth?: AuthDescriptor;
}

/** A worker the service gave up on, and the known reason its last attempt named. */
export interface FailedWorker { entry: ServiceProfile; reason?: ConnectFailureReason }

export type ProjectRegistration = NonNullable<ServiceRequest["registration"]>;
export interface ServiceManagement {
  /** Reported by status, subscribe and inspect. */
  mode?: EnvironmentMode;
  /** `accounted`: identities of live workers whose applied auth does not name a removed entry. */
  credentials?(request: CredentialMutation, accounted?: string[]): void | Promise<void>;
  snapshot(): ServiceProfile[] | Promise<ServiceProfile[]>;
  register?(registration: ProjectRegistration): void | Promise<void>;
  removal?(profile: string): { identity: string; last: boolean };
  remove?(profile: string, identity: string): void;
  /** Writes `profiles.<key>.concurrency`; null clears it. `identity` refuses another registration under that key. */
  configure?(profile: string, concurrency: number | null, identity?: string): void | Promise<void>;
  /** How many threads all projects of a Convoy Desktop computer run at once, as the last snapshot read it; undefined for the default. */
  concurrency?(): number | undefined;
  /** Reported by status and subscribe. */
  enrollments?(): EnrollmentStatus[];
  /** A worker whose environment was deleted or is in use elsewhere stops now, not when idle. */
  revoked?(entry: ServiceProfile): boolean;
  /** Desktop paused it: a busy worker takes no new thread, where one whose registration was removed goes on until it is idle. */
  paused?(entry: ServiceProfile): boolean;
  /** The user disconnected it here: its busy worker leaves the same way. */
  disconnected?(entry: ServiceProfile): boolean;
  /** This service process, which its shared workers name when they register. */
  instanceId?: string;
  /** Which registrations sleep until work arrives; without it every worker is always on. */
  onDemand?: Pick<OnDemandProjects, "state" | "queuedAt" | "detected" | "sync" | "problem" | "recheck" | "onChange">;
  /** Reads the registrations once, then says why a project can't run in its folder now. */
  folders?(): (key: string, folder: string) => string | undefined;
  /** Convoy rejected this worker's key: mint a new one when re-enrolling replaced its source. Resolves to a log line, or undefined. */
  renew?(entry: ServiceProfile): Promise<string | undefined>;
  /** The service gave up on a worker; `failed()` lists it. */
  workerFailed?(): void;
}
