import { ConvexError } from "convex/values";
import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import {
  apiKeyScopeAllowsProject,
  getPrincipalUserId,
  hasProjectAccess,
  requireAuthorizedProject,
  requireProjectRunGrant,
  type AuthenticatedAccess,
  type ProjectAccessPrincipal,
  type TeamWorker,
} from "../../lib/access/permissions";
import { ProjectPermission } from "../../../lib/authz/permissions";
import { ensure } from "../../lib/shared/ensure";
import { checkApiKey } from "../../lib/access/auth";
import { verifyThreadContext, type AttributionCaller } from "../../lib/access/threadContext";
import { hashApiKey } from "../../lib/access/apiKeys";
import { findApiKeyByHash } from "../../apiKeys/lib/apiKeysRepo";
import { getProjectById } from "../../projects/lib/projectsRepo";
import { getActiveTaskById } from "../../tasks/lib/tasksRepo";
import { getVisibleArtifactById } from "../../artifacts/lib/artifactsRepo";
import { MAX_MESSAGE_ARTIFACTS, type CliMessageArtifact } from "../../lib/contracts/validators";
import { getMessageById } from "./cliMessagesRepo";
import { getCliProfileById } from "./cliProfilesRepo";
import { getSessionById } from "./cliSessionsRepo";
import { getThreadAccess, getThreadById, type ThreadAccess } from "../threads/lib/cliThreadsRepo";
import { errors } from "../errors";
import { assertThreadClaimedBySession } from "./claims";
import { isContainerThread } from "./watchStatus";
import { getEnvironmentById, isConnectedTeamEnvironment } from "./environmentsRepo";

type Ctx = QueryCtx | MutationCtx;

/** Gate workspace reads and writes on the live claim. Spec: cli-worktrees.md. */
export async function requireThreadClaimedBySession(
  ctx: Ctx,
  principal: ProjectAccessPrincipal,
  threadId: Id<"cliThreads">,
  sessionId: Id<"cliSessions">,
  /** For the steps of a started turn, which outlives the permission and the profile. */
  { started = false }: { started?: boolean } = {},
) {
  const userId = getPrincipalUserId(principal);
  const thread = await ensure(getThreadById(ctx, threadId)).notDeleted(errors.THREAD_NOT_FOUND);
  const { session, profile } = await (started ? requireRunSession(ctx, principal, thread, sessionId) : requireAuthorizedSession(ctx, principal, thread, sessionId));
  ensure(thread.userId).eq(userId, errors.NOT_AUTHORIZED);
  ensure(thread.profileId).eq(session.profileId, errors.SESSION_PROFILE_MISMATCH);
  await assertThreadClaimedBySession(ctx, thread, sessionId);
  await requireTeamConnection(ctx, session, thread.projectId);
  // A project run stops at its next call once its Automation's grants are gone (docs/specs/automations.md#run-as-project).
  if (typeof principal !== "string" && principal.serviceProjectId) await requireProjectRunGrant(ctx, thread, { kind: "run" });
  return { thread, session, profile };
}


/**
 * A member's worker on a team environment runs only while the environment is live, allowed and connected in the
 * project. One point read, for an environment's session only. Spec: docs/specs/cli-team-environments.md
 */
export async function requireTeamConnection(ctx: Ctx, session: Doc<"cliSessions">, projectId: Id<"projects">): Promise<void> {
  if (!session.environmentId) return;
  const environment = await getEnvironmentById(ctx, session.environmentId);
  if (environment?.scope !== "team") return;
  ensure(isConnectedTeamEnvironment(environment, projectId)).isTrue(errors.TEAM_ENVIRONMENT_NOT_CONNECTED);
}

/** The thread, if Convoy can queue a message in it for its owner. Null when it or its profile is gone, or the owner lost access. */
export async function getReachableThread(ctx: Ctx, threadId: Id<"cliThreads">): Promise<Doc<"cliThreads"> | null> {
  const thread = await getThreadById(ctx, threadId);
  const profile = thread && !thread.isDeleted ? await getCliProfileById(ctx, thread.profileId) : null;
  if (!thread || !profile || profile.isDeleted) return null;
  return (await hasProjectAccess(ctx, { userId: thread.userId, apiKeyScope: null }, thread.projectId, ProjectPermission.CLI_THREAD)) ? thread : null;
}

export async function getAccessibleThread(
  ctx: Ctx,
  owner: ProjectAccessPrincipal,
  threadId: Id<"cliThreads">
): Promise<Doc<"cliThreads"> | null> {
  const thread = await getThreadById(ctx, threadId);
  if (!thread || thread.isDeleted) {
    return null;
  }
  if (thread.userId !== getPrincipalUserId(owner)) {
    return null;
  }
  return (await isProfileOfKey(ctx, owner, thread.profileId)) ? thread : null;
}

/**
 * A team worker key reaches only its member's profiles on its own environment, so other machines and teammates stay
 * out of its reach. One profile and one environment read, for a team worker only. Spec: docs/specs/cli-team-environments.md#spaces
 */
export async function isProfileOfKey(ctx: Ctx, owner: ProjectAccessPrincipal, profileId: Id<"cliProfiles">): Promise<boolean> {
  const teamWorker = typeof owner === "string" ? undefined : owner.teamWorker;
  if (!teamWorker) return true;
  const profile = await getCliProfileById(ctx, profileId);
  // A teammate's Space on the same machine is not this key's (CR OS-2685 round 2 #5).
  if (profile?.userId !== getPrincipalUserId(owner)) return false;
  const environment = profile.environmentId ? await getEnvironmentById(ctx, profile.environmentId) : null;
  return environment?.apiKeyId === teamWorker.sourceKeyId;
}

/** For a team worker key, the session must be one it registered; a no-op for any other key. */
export async function requireSessionOfKey(ctx: Ctx, owner: ProjectAccessPrincipal, sessionId: Id<"cliSessions">): Promise<void> {
  const teamWorker = typeof owner === "string" ? undefined : owner.teamWorker;
  if (teamWorker) ensure((await getSessionById(ctx, sessionId))?.apiKeyId).eq(teamWorker.apiKeyId, errors.NOT_AUTHORIZED);
}

/**
 * Who may end a run or ask for it: the thread's owner, with a key that reaches its project, from the key's own session.
 * Never the project role or the profile: a turn outlives both. Callers check the claim.
 * Spec: docs/specs/cli-user-environments.md#losing-access
 */
export async function requireRunOwner(ctx: Ctx, principal: AuthenticatedAccess, thread: Pick<Doc<"cliThreads">, "userId" | "projectId">, sessionId: Id<"cliSessions">): Promise<void> {
  await requireSessionOfKey(ctx, principal, sessionId);
  ensure(thread.userId).eq(principal.userId, errors.NOT_AUTHORIZED);
  const project = await ensure(getProjectById(ctx, thread.projectId)).notNull(errors.NOT_AUTHORIZED);
  ensure(apiKeyScopeAllowsProject(principal.apiKeyScope, project)).isTrue(errors.NOT_AUTHORIZED);
  ensure(principal.serviceProjectId ?? project._id).eq(project._id, errors.NOT_AUTHORIZED);
}

/**
 * The session and profile a thread's call comes from. Before the turn starts the owner needs the project permission and
 * the profile. A started turn outlives both, so it can still make its worktree and read where it runs.
 */
export async function requireRunSession(ctx: Ctx, principal: ProjectAccessPrincipal, thread: Doc<"cliThreads">, sessionId: Id<"cliSessions">) {
  if (typeof principal !== "string" && thread.claimedBySessionId === sessionId && thread.processingState === "streaming") {
    await requireRunOwner(ctx, principal, thread, sessionId);
    const session = await ensure(getSessionById(ctx, sessionId)).notNull("Session not found");
    return { session, profile: await ensure(getCliProfileById(ctx, session.profileId)).notNull(errors.PROFILE_NOT_FOUND) };
  }
  return requireAuthorizedSession(ctx, principal, thread, sessionId);
}

async function requireAuthorizedSession(ctx: Ctx, principal: ProjectAccessPrincipal, thread: Doc<"cliThreads">, sessionId: Id<"cliSessions">) {
  const found = await requireSessionWithProfile(ctx, principal, sessionId);
  await requireAuthorizedProject(ctx, principal, thread.projectId, ProjectPermission.CLI_THREAD);
  return found;
}

export async function requireProfileOfKey(ctx: Ctx, owner: ProjectAccessPrincipal, profileId: Id<"cliProfiles">): Promise<void> {
  ensure(await isProfileOfKey(ctx, owner, profileId)).isTrue(errors.NOT_AUTHORIZED);
}

/** `getAccessibleThread` on the access row, for queries that need no hot field (OS-2615). */
export async function getAccessibleThreadAccess(
  ctx: Ctx,
  userId: Id<"users">,
  threadId: Id<"cliThreads">
): Promise<ThreadAccess | null> {
  const thread = await getThreadAccess(ctx, threadId);
  return thread && !thread.isDeleted && thread.userId === userId ? thread : null;
}

/**
* Resolve a thread the caller may *read*: the owner, or a project teammate with `CLI_THREAD`
* once shared (OS-1574). A group is shared as a unit (OS-1579) — `sharedAt` sits on the
* container and covers every child. Read paths only; writes stay on `getAccessibleThread` /
* `requireThreadOwnership`, which keeps sharing read-only.
*
* The check order is load-bearing: the shared gate precedes the project check so an unshared
* thread costs a stranger no membership lookup, and the container read is last and only for a
* non-owner.
*
* Takes a `ProjectAccessPrincipal`, not a user id, so an API key's scope reaches the project
* check. Bare-`user._id` call sites are legacy and enforce nothing; narrow the parameter to
* `AuthenticatedAccess` once all are converted.
*/
export async function getViewableThread(
  ctx: Ctx,
  principal: ProjectAccessPrincipal,
  threadId: Id<"cliThreads">
): Promise<{ thread: Doc<"cliThreads">; isOwner: boolean } | null> {
  return resolveViewable(ctx, principal, await getThreadById(ctx, threadId));
}

/** `getViewableThread` on the access row, for queries that need no hot field (OS-2615). */
export async function getViewableThreadAccess(
  ctx: Ctx,
  principal: ProjectAccessPrincipal,
  threadId: Id<"cliThreads">
): Promise<{ thread: ThreadAccess; isOwner: boolean } | null> {
  return resolveViewable(ctx, principal, await getThreadAccess(ctx, threadId));
}

async function resolveViewable<T extends ThreadAccess>(
  ctx: Ctx,
  principal: ProjectAccessPrincipal,
  thread: T | null
): Promise<{ thread: T; isOwner: boolean } | null> {
  if (!thread || thread.isDeleted) {
    return null;
  }

  const isOwner = thread.userId === getPrincipalUserId(principal);
  if (!isOwner && !(await isSharedForViewer(ctx, thread))) {
    return null;
  }

  const hasAccess = await hasProjectAccess(ctx, principal, thread.projectId, ProjectPermission.CLI_THREAD);
  if (!hasAccess) {
    return null;
  }

  return { thread, isOwner };
}

/**
 * Is this thread covered by a share — its own, or its group's? A deleted or
 * missing container fails closed, so dissolving a group revokes its links.
 * The container is read from its access row, which its children's writes never touch.
 *
 * Plain groups only. `share` already rejects run containers (OS-1366), but this
 * is the single seam deciding cross-user reads, so it re-checks rather than
 * leaning on a mutation-side invariant. An Inline fork is covered by its parent's share.
 */
export async function isSharedForViewer(ctx: Ctx, thread: Pick<ThreadAccess, "sharedAt" | "parentThreadId" | "inlineForkOf">): Promise<boolean> {
  if (thread.inlineForkOf) {
    const parent = await getThreadAccess(ctx, thread.inlineForkOf);
    return !!parent && !parent.isDeleted && !parent.inlineForkOf && isSharedForViewer(ctx, parent);
  }
  if (thread.sharedAt !== undefined) {
    return true;
  }
  if (!thread.parentThreadId) {
    return false;
  }
  const container = await getThreadAccess(ctx, thread.parentThreadId);
  return (
    !!container &&
    !container.isDeleted &&
    container.kind === "group" &&
    container.workflowRunId === undefined &&
    container.sharedAt !== undefined
  );
}

/**
 * `sentBy` names a live thread of the caller in the target's project, so the badge
 * (OS-1631) links somewhere real. Self-reported; the caller decides if self is allowed.
 */
export async function requireThreadSender(
  ctx: Ctx,
  userId: Id<"users">,
  target: Doc<"cliThreads">,
  senderThreadId: Id<"cliThreads">
): Promise<void> {
  // Missing and not-yours share one message: both are unactionable, and splitting
  // them would answer "is this thread alive?" about a thread the caller can't read.
  const sender = await ensure(getThreadById(ctx, senderThreadId)).notDeleted(errors.SOURCE_THREAD_NOT_FOUND);
  ensure(sender.userId).eq(userId, errors.SOURCE_THREAD_NOT_FOUND);
  // Same project as the target, so one project authorization covers both and
  // provenance stays where its reader can follow it.
  ensure(sender.projectId).eq(target.projectId, errors.SOURCE_THREAD_CROSS_PROJECT);
  // A container never runs an agent, so it cannot be the thread that spoke.
  ensure(isContainerThread(sender)).isFalse(errors.SOURCE_THREAD_IS_CONTAINER);
}

export async function requireThreadOwnership(
  ctx: Ctx,
  owner: ProjectAccessPrincipal,
  threadId: Id<"cliThreads">
): Promise<Doc<"cliThreads">> {
  const thread = await getThreadById(ctx, threadId);
  if (!thread || thread.isDeleted) {
    throw new ConvexError("Thread not found");
  }
  if (thread.userId !== getPrincipalUserId(owner) || !(await isProfileOfKey(ctx, owner, thread.profileId))) {
    throw new ConvexError("Not authorized");
  }
  return thread;
}

export async function requireMessageOwnership(
  ctx: Ctx,
  userId: Id<"users">,
  messageId: Id<"cliMessages">
): Promise<{ message: Doc<"cliMessages">; thread: Doc<"cliThreads"> }> {
  const message = await getMessageById(ctx, messageId);
  if (!message) {
    throw new ConvexError("Message not found");
  }

  const thread = await getThreadById(ctx, message.threadId);
  if (!thread || thread.isDeleted) {
    throw new ConvexError("Thread not found");
  }

  if (thread.userId !== userId) {
    throw new ConvexError("Not authorized");
  }

  return { message, thread };
}

export async function requireSessionOwnership(
  ctx: Ctx,
  owner: ProjectAccessPrincipal,
  sessionId: Id<"cliSessions">
): Promise<Doc<"cliSessions">> {
  const { session } = await requireSessionWithProfile(ctx, owner, sessionId);
  return session;
}

/** A team worker key acts only through the sessions it registered (cli-team-environments.md#spaces). */
async function requireSessionWithProfile(
  ctx: Ctx,
  owner: ProjectAccessPrincipal,
  sessionId: Id<"cliSessions">
) {
  const session = await getSessionById(ctx, sessionId);
  if (!session) {
    throw new ConvexError("Session not found");
  }

  const profile = await getCliProfileById(ctx, session.profileId);
  if (!profile || profile.isDeleted) {
    throw new ConvexError("Profile not found");
  }

  const teamWorker = typeof owner === "string" ? undefined : owner.teamWorker;
  if (profile.userId !== getPrincipalUserId(owner) || (teamWorker && session.apiKeyId !== teamWorker.apiKeyId)) {
    throw new ConvexError("Not authorized");
  }

  return { session, profile };
}

export function assertThreadOwnedByUser(
  thread: Doc<"cliThreads">,
  userId: Id<"users">
): void {
  if (thread.userId !== userId) {
    throw new ConvexError("Not authorized");
  }
}

export async function requireMessageClaimedBySession(
  ctx: Ctx,
  messageId: Id<"cliMessages">,
  sessionId: Id<"cliSessions">
): Promise<Doc<"cliMessages">> {
  return assertMessageClaimedBySession(await getMessageById(ctx, messageId), sessionId);
}

function assertMessageClaimedBySession(
  message: Doc<"cliMessages"> | null,
  sessionId: Id<"cliSessions">
): Doc<"cliMessages"> {
  if (!message) {
    throw new ConvexError("Message not found");
  }
  if (message.claimedBySessionId !== sessionId) {
    throw new ConvexError("Message not claimed by this session");
  }
  return message;
}

/** The run's claimed message, or one Stop just took from this session's run, open briefly for its last output (OS-3224). */
export async function requireMessageAppendableBySession(
  ctx: Ctx,
  messageId: Id<"cliMessages">,
  sessionId: Id<"cliSessions">,
  now: number
): Promise<{ message: Doc<"cliMessages">; stopped: boolean }> {
  const message = await getMessageById(ctx, messageId);
  if (message && message.claimedBySessionId === undefined && message.stopDrain?.sessionId === sessionId && now < message.stopDrain.until) {
    return { message, stopped: true };
  }
  return { message: assertMessageClaimedBySession(message, sessionId), stopped: false };
}

/**
 * `principal` takes a bare user id or an authenticated access pair (OS-1162).
 * API-key callers must pass the pair: this authorizes a second project
 * permission, so a bare id would resolve the key's scope and then not apply it.
 */
export async function requireAccessibleCliTask(
  ctx: MutationCtx,
  principal: ProjectAccessPrincipal,
  taskId: Id<"tasks">,
  expectedProjectId: Id<"projects">,
): Promise<Doc<"tasks">> {
  const task = await getActiveTaskById(ctx, taskId);
  if (!task || task.isDeleted || task.projectId !== expectedProjectId) {
    throw new ConvexError("Task not found");
  }

  await requireAuthorizedProject(
    ctx,
    principal,
    expectedProjectId,
    ProjectPermission.TASK_VIEW,
    { convexErrorMessage: "Task not found" },
  );

  return task;
}

/** A message's artifacts (OS-3036): each once, of the thread's project the principal can view; a task artifact's task must be live. */
export async function requireMessageArtifacts(
  ctx: MutationCtx,
  principal: ProjectAccessPrincipal,
  artifactIds: Id<"artifacts">[] | undefined,
  expectedProjectId: Id<"projects">,
): Promise<CliMessageArtifact[]> {
  const uniqueIds = [...new Set(artifactIds ?? [])];
  if (uniqueIds.length === 0) return [];
  ensure(uniqueIds.length <= MAX_MESSAGE_ARTIFACTS).isTrue(errors.TOO_MANY_MESSAGE_ARTIFACTS);
  await requireAuthorizedProject(ctx, principal, expectedProjectId, ProjectPermission.TASK_VIEW, {
    convexErrorMessage: errors.MESSAGE_ARTIFACT_NOT_FOUND,
  });
  const userId = getPrincipalUserId(principal);
  const fetched = await Promise.all(uniqueIds.map((artifactId) => getVisibleArtifactById(ctx, artifactId, userId)));
  const artifacts = fetched.filter((artifact): artifact is Doc<"artifacts"> => artifact?.projectId === expectedProjectId);
  ensure(artifacts.length === uniqueIds.length).isTrue(errors.MESSAGE_ARTIFACT_NOT_FOUND);
  // Mirrors artifacts/lib/permissions getReadableArtifact, batched: several artifacts of one task share its read.
  const taskIds = [...new Set(artifacts.flatMap((artifact) => (artifact.taskId ? [artifact.taskId] : [])))];
  const tasks = await Promise.all(taskIds.map((taskId) => getActiveTaskById(ctx, taskId)));
  ensure(tasks.every((task) => task && !task.isDeleted)).isTrue(errors.MESSAGE_ARTIFACT_NOT_FOUND);
  return artifacts.map((artifact) => ({ artifactId: artifact._id, name: artifact.name }));
}

/** A live agent-bridge key (not an MCP OAuth token), or null; `teamWorker` when a team environment's machine minted it. */
export async function findValidAgentKey(ctx: QueryCtx | MutationCtx, apiKey: string): Promise<(Doc<"apiKeys"> & { teamWorker?: TeamWorker }) | null> {
  const key = await findApiKeyByHash(ctx, await hashApiKey(apiKey));
  if (!key || key.kind === "mcp-oauth") return null;
  const checked = await checkApiKey(ctx, key);
  return checked.valid ? { ...key, ...(checked.teamWorker && { teamWorker: checked.teamWorker }) } : null;
}

/** The caller's own thread, from its run's signed context; null for a person, a bad token, or the MCP endpoint's own. */
export async function resolveCallerThread(
  ctx: MutationCtx,
  caller: AttributionCaller,
  attributionToken: string | undefined
): Promise<Doc<"cliThreads"> | null> {
  const attribution = await verifyThreadContext(attributionToken, caller);
  return attribution?.kind === "thread" ? await getThreadById(ctx, attribution.threadId) : null;
}
