import { InvalidArgumentError } from "commander";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { MANAGED_RUNTIME_LABELS, antigravityAuthSchema, claudeAuthSchema, claudeKeysSchema, codexAuthSchema, cursorAuthSchema, keyRuntimeSchema, opencodeAuthSchema } from "../../lib/config/credentials/validators.js";
import { z } from "zod";
import type { DiscoveredRepo } from "../../lib/git/index.js";

export const projectRegistrationSchema = z.object({
  identity: z.string().regex(/^[a-f0-9]{64}$/),
  path: z.string(),
  uid: z.number().int().min(20000),
  active: z.boolean(),
  clone: z.string().nullable().optional(),
  status: z.enum(["pending", "stopped", "removed"]).optional(),
});
export const projectEnvironmentSchema = z.object({
  capabilities: z.array(z.string()).optional(),
  workspace: z.string(),
  registrations: z.array(projectRegistrationSchema),
});
export type ProjectEnvironment = z.infer<typeof projectEnvironmentSchema>;
/** Runtimes the project launcher can log in; it runs each one's own login command. */
export const loginRuntimeSchema = keyRuntimeSchema;
export type LoginRuntime = z.infer<typeof loginRuntimeSchema>;
export const loginRuntimeLabels: Record<LoginRuntime, string> = MANAGED_RUNTIME_LABELS;
/** Typed `profiles.<key>.concurrency`: a whole number from 1 to 50, else undefined. */
export const parseConcurrency = (value: string) => /^\d{1,2}$/.test(value) && +value >= 1 && +value <= 50 ? +value : undefined;
/** The same for an option that also takes `default`. */
export const parseConcurrencyOption = (value: string) => {
  const parsed = value === "default" ? value : parseConcurrency(value);
  if (parsed === undefined) throw new InvalidArgumentError("Use a whole number from 1 to 50, or default.");
  return parsed;
};
/** Each runtime's own login, run as this account in a shared environment. */
export const LOGIN_COMMANDS: Record<LoginRuntime, string> = {
  codex: "codex login --device-auth", "claude-code": "claude auth login", cursor: "NO_OPEN_BROWSER=1 cursor-agent login", opencode: "opencode auth login",
  antigravity: "agy acp --login",
};
/** Without the `NAME=value` prefix, which cmd.exe and PowerShell can't run. */
export const windowsLoginCommand = (runtime: LoginRuntime) => LOGIN_COMMANDS[runtime].replace(/^\S+=\S+ /, "");
const runtimeFactsSchema = z.object({ state: z.enum(["ready", "untrusted", "missing"]), home: z.boolean(), loggedIn: z.boolean() }).strict();
/** The launcher's read-only `check` answer. Spec: docs/specs/cli-project-isolation.md#failure-reasons-and-project-check-cli-01110-os-2161-os-2162 */
export const launcherCheckSchema = z.object({
  sandbox: z.string().max(4096).nullable(),
  holder: z.enum(["service", "connect", "shell", "login", "registration", "unknown"]).nullable(),
  // Launchers before CLI 0.117.0 report no Cursor, before 0.118.0 no OpenCode, before 0.159.0 no Antigravity.
  runtimes: z.object({ codex: runtimeFactsSchema, "claude-code": runtimeFactsSchema, cursor: runtimeFactsSchema.optional(), opencode: runtimeFactsSchema.optional(),
    antigravity: runtimeFactsSchema.optional() }).strict(),
}).strict();
export type LauncherCheck = z.infer<typeof launcherCheckSchema>;
export const projectCheckSchema = z.object({
  profile: z.string(),
  checks: z.array(z.object({ id: z.string(), status: z.enum(["pass", "fail", "skip"]), label: z.string(), fix: z.string().optional() }).strict()).max(32),
}).strict();
export type ProjectCheck = z.infer<typeof projectCheckSchema>;

export function assertDeploymentUrl(url: string): URL {
  const deployment = new URL(url);
  if (deployment.protocol !== "https:" || deployment.username || deployment.password || deployment.search || deployment.hash) {
    throw new Error("Project deployments must use HTTPS without embedded credentials, query or fragment.");
  }
  return deployment;
}

/** Who a team environment's workspace runs as: a member, or the project's service account (OS-2922). Unknown kinds fail to parse. */
export const executionIdentitySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("member"), userId: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("project"), projectId: z.string().min(1), userId: z.string().min(1) }).strict(),
]);
export type ExecutionIdentity = z.infer<typeof executionIdentitySchema>;
/** `project_isolation.execution_identity` as saved in config. */
export type SavedExecutionIdentity = { kind: "member"; user_id: string } | { kind: "project"; project_id: string; user_id: string };

/** A team workspace runs only under the machine key that minted it, so one naming none never runs. */
export function isUnsourcedTeamRegistration(isolation: { execution_identity?: unknown; environment_key_id?: string }): boolean {
  return isolation.execution_identity !== undefined && !isolation.environment_key_id;
}

/** A registration's execution identity, from its `project_isolation`; none for a user environment's. */
export function executionIdentityOf(isolation?: { execution_identity?: SavedExecutionIdentity }): ExecutionIdentity | undefined {
  const saved = isolation?.execution_identity;
  if (!saved) return undefined;
  return saved.kind === "project" ? { kind: "project", projectId: saved.project_id, userId: saved.user_id } : { kind: "member", userId: saved.user_id };
}

/** The identity in its saved config shape. */
export function savedExecutionIdentity(identity: ExecutionIdentity): SavedExecutionIdentity {
  return identity.kind === "project" ? { kind: "project", project_id: identity.projectId, user_id: identity.userId } : { kind: "member", user_id: identity.userId };
}

/** Whether two execution identities name the same workspace; two absent ones (a user environment's) do. */
export function sameExecutionIdentity(a?: ExecutionIdentity, b?: ExecutionIdentity): boolean {
  return JSON.stringify(a && identityParts(a)) === JSON.stringify(b && identityParts(b));
}

// A member's parts stay [kind, userId], so existing Spaces keep their sandbox identity.
const identityParts = (identity: ExecutionIdentity) =>
  identity.kind === "project" ? [identity.kind, identity.projectId, identity.userId] : [identity.kind, identity.userId];

/** The launcher's sandbox identity; a team environment adds the execution identity, so each member's workspace is its own (OS-2685). */
export function projectIdentity(url: string, organizationId: string, projectId: string, identity?: ExecutionIdentity): string {
  const deployment = assertDeploymentUrl(url);
  return createHash("sha256")
    .update(JSON.stringify([deployment.href.replace(/\/$/, ""), organizationId, projectId, ...(identity ? identityParts(identity) : [])]))
    .digest("hex");
}

/** Identity of an isolated or shared registration; undefined for an ordinary profile. */
export function registrationIdentity(profile: { url: string; project_id: string; project_isolation?: { identity: string }; project_mode?: "shared"; project_organization?: string }): string | undefined {
  if (profile.project_isolation) return profile.project_isolation.identity;
  return profile.project_mode && profile.project_organization ? projectIdentity(profile.url, profile.project_organization, profile.project_id) : undefined;
}

export function requireProjectScope(
  scope: { kind: string; organizationId?: string; projectIds?: string[] } | null,
  organizationId: string,
  projectId: string,
): void {
  if (scope?.kind !== "organization" || scope.organizationId !== organizationId ||
      scope.projectIds?.length !== 1 || scope.projectIds[0] !== projectId) {
    throw new ProjectAddError("key-scope", "Use an API key restricted to this one project. Create it in Convoy settings; an account-wide or organization-wide key cannot be given to an isolated worker.");
  }
}

/** Shared mode accepts any key that can see the project: unscoped, organization-wide or scoped to it. */
export function requireVisibleProject(
  scope: { kind: string; organizationId?: string; projectIds?: string[] } | null,
  organizationId: string,
  projectId: string,
): void {
  if (scope?.kind === "unscoped") return;
  if (scope?.kind !== "organization" || scope.organizationId !== organizationId || (scope.projectIds?.length && !scope.projectIds.includes(projectId))) {
    throw new ProjectAddError("key-scope", "This API key cannot see the project. Use a key for its organization or for this project.");
  }
}

export const profileKeySchema = z.string().regex(/^[a-z][a-z0-9_-]{0,79}$/);
export function validateProfileKey(key: string): void {
  if (!profileKeySchema.safeParse(key).success) {
    throw new Error("Invalid profile key. Use at most 80 lowercase letters, digits, underscores or hyphens, starting with a letter.");
  }
}

export const workerConfigSchema = z.object({
  convexUrl: z.string().url(), apiKey: z.string().min(1), projectId: z.string().min(1),
  organizationId: z.string().min(1), projectIdentity: z.string(),
  /** A team environment's workspace, part of the identity; the worker refuses native sign-in and gets no Convoy MCP (OS-2685). */
  executionIdentity: executionIdentitySchema.optional(),
  paths: z.array(z.string()).length(1), profileKey: profileKeySchema,
  connectionName: z.string().optional(), force: z.boolean().optional(),
  concurrency: z.number().int().min(1).max(50).optional(),
  partialStreaming: z.boolean().optional(), isolated: z.boolean().optional(),
  codexAuth: codexAuthSchema.optional(), claudeAuth: claudeAuthSchema.optional(), claudeKeys: claudeKeysSchema.optional(), cursorAuth: cursorAuthSchema.optional(), antigravityAuth: antigravityAuthSchema.optional(), opencodeAuth: opencodeAuthSchema.optional(),
  codexAppServer: z.boolean().optional(), jsonEvents: z.boolean().optional(),
  /** Set by the service for a shared worker it spawns itself. Spec: docs/specs/cli-shared-environments.md#execution */
  mode: z.literal("shared").optional(),
  /** Report the runtimes this shared worker would register, then exit: no lease, no session. */
  detectOnly: z.boolean().optional(),
  /** The service that runs this shared worker; Convoy refuses it once another service holds the environment. */
  serviceInstanceId: z.string().max(128).optional(),
  /** The service gives each run (`RunPermits`), because it limits all its projects together. */
  runPermits: z.boolean().optional(),
}).strict();
export const workerLaunchConfigSchema = workerConfigSchema.omit({ paths: true, projectIdentity: true, detectOnly: true });
export type WorkerConfig = z.infer<typeof workerConfigSchema>;
export type WorkerLaunchConfig = z.infer<typeof workerLaunchConfigSchema>;

export const projectAddResultSchema = z.object({
  ok: z.boolean(), projectId: z.string().optional(), registered: z.boolean(),
  applied: z.boolean(), retrySafe: z.boolean(),
  reason: z.enum(["environment-unavailable", "target-incompatible", "path", "profile-conflict", "workspace-overlap", "project-unavailable", "key-scope", "clone-mismatch"]).optional(),
  phase: z.enum(["validation", "creation", "preparation", "key", "registration", "complete"]),
}).strict();
export type ProjectAddResult = z.infer<typeof projectAddResultSchema>;

export class ProjectAddError extends Error {
  constructor(readonly reason: NonNullable<ProjectAddResult["reason"]>, message: string) { super(message); }
}

export function unavailableProjectResult(): ProjectAddResult {
  return { ok: false, registered: false, applied: false, retrySafe: true, phase: "validation", reason: "environment-unavailable" };
}

export function assertNoTraversal(directory: string): void {
  if (!directory || directory.split(/[\\/]/).some(part => part === "." || part === "..")) {
    throw new ProjectAddError("path", "Project paths cannot contain traversal components.");
  }
}

/** A shared Docker project sits under `/workspace` or a mount; a mount root only as a multi-repo folder. Spec: docs/specs/cli-shared-environments.md#projects */
export function assertManagedPath(target: string, mounts: string[], gitRepo = false): void {
  if (mounts.includes(target) && gitRepo) {
    throw new ProjectAddError("path", `${target} is a mounted folder and a git repo. Mount its parent instead, so the project's worktrees stay on the host.`);
  }
  if (mounts.includes(target)) return;
  if (!["/workspace", ...mounts].some(root => target.startsWith(root + "/"))) {
    throw new ProjectAddError("path", `Use a folder under /workspace or a mounted folder (${mounts.join(", ") || "none"}). A rebuild deletes anything else.`);
  }
}

export function assertChildPath(directory: string, workspace?: string): string {
  assertNoTraversal(directory);
  if (!directory || (!path.isAbsolute(directory) && path.dirname(directory) !== ".")) {
    throw new ProjectAddError("path", "Project path must be a direct child of the workspace.");
  }
  const target = workspace ? path.resolve(workspace, directory) : directory;
  if (workspace && path.dirname(target) !== workspace) throw new ProjectAddError("path", "Project path must be a direct child of the workspace.");
  return target;
}

/** `project repos --json` output, read back from a managed environment; not strict, so a newer container CLI may add fields. */
export const discoveredReposSchema: z.ZodType<DiscoveredRepo[]> = z.array(z.object({
  path: z.string(), relativePath: z.string(), gitRemoteUrl: z.string().optional(), branch: z.string().optional(),
}));

const nativeAccountSchema = z.object({
  status: z.enum(["signed-in", "signed-out", "unknown"]),
  method: z.enum(["ChatGPT", "API key"]).optional(),
  account: z.string().max(254).optional(),
});
export const projectAccountsSchema = z.object({ codex: nativeAccountSchema, "claude-code": nativeAccountSchema });
export type ProjectAccounts = z.infer<typeof projectAccountsSchema>;
/** A shared project's runtimes, read in-process. Spec: docs/specs/cli-shared-environments.md#runtimes-and-logins */
export type SharedRuntimeStates = Record<LoginRuntime, {
  installed: boolean; login: z.infer<typeof nativeAccountSchema>["status"];
  /** Why the worker would not advertise an installed runtime, e.g. "1.5.11 is older than Convoy supports" (Antigravity only). */
  unusable?: string;
}>;
export interface SharedCheck { holder: string | null; runtimes: SharedRuntimeStates }
