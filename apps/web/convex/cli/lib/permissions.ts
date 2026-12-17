import { ConvexError } from "convex/values";
import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import {
  getPrincipalUserId,
  hasProjectAccess,
  requireAuthorizedProject,
  type ProjectAccessPrincipal,
} from "../../lib/access/permissions";
import { ProjectPermission } from "../../../lib/authz/permissions";
import { ensure } from "../../lib/shared/ensure";
import { isApiKeyValid } from "../../lib/access/auth";
import { hashApiKey } from "../../lib/access/apiKeys";
import { findApiKeyByHash } from "../../apiKeys/lib/apiKeysRepo";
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

type Ctx = QueryCtx | MutationCtx;

/** Gate workspace reads and writes on the live claim. Spec: cli-worktrees.md. */
export async function requireThreadClaimedBySession(
  ctx: Ctx,
  principal: ProjectAccessPrincipal,
  threadId: Id<"cliThreads">,
  sessionId: Id<"cliSessions">,
) {
  const userId = getPrincipalUserId(principal);
  const { session, profile } = await requireSessionWithProfile(ctx, userId, sessionId);
  const thread = await ensure(getThreadById(ctx, threadId)).notDeleted(errors.THREAD_NOT_FOUND);
  ensure(thread.userId).eq(userId, errors.NOT_AUTHORIZED);
  ensure(thread.profileId).eq(session.profileId, errors.SESSION_PROFILE_MISMATCH);
  await assertThreadClaimedBySession(ctx, thread, sessionId);
  await requireAuthorizedProject(ctx, principal, thread.projectId, ProjectPermission.CLI_THREAD);
  return { thread, session, profile };
}

export async function getAccessibleThread(
  ctx: Ctx,
  userId: Id<"users">,
  threadId: Id<"cliThreads">
): Promise<Doc<"cliThreads"> | null> {
  const thread = await getThreadById(ctx, threadId);
  if (!thread || thread.isDeleted) {
    return null;
  }
  if (thread.userId !== userId) {
    return null;
  }
  return thread;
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
 * leaning on a mutation-side invariant.
 */
export async function isSharedForViewer(ctx: Ctx, thread: Pick<ThreadAccess, "sharedAt" | "parentThreadId">): Promise<boolean> {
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
  userId: Id<"users">,
  threadId: Id<"cliThreads">
): Promise<Doc<"cliThreads">> {
  const thread = await getThreadById(ctx, threadId);
  if (!thread || thread.isDeleted) {
    throw new ConvexError("Thread not found");
  }
  if (thread.userId !== userId) {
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
  userId: Id<"users">,
  sessionId: Id<"cliSessions">
): Promise<Doc<"cliSessions">> {
  const { session } = await requireSessionWithProfile(ctx, userId, sessionId);
  return session;
}

async function requireSessionWithProfile(
  ctx: Ctx,
  userId: Id<"users">,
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

  if (profile.userId !== userId) {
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
  const message = await getMessageById(ctx, messageId);
  if (!message) {
    throw new ConvexError("Message not found");
  }

  if (message.claimedBySessionId !== sessionId) {
    throw new ConvexError("Message not claimed by this session");
  }

  return message;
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

/** A live agent-bridge key (not an MCP OAuth token), or null. */
export async function findValidAgentKey(ctx: QueryCtx | MutationCtx, apiKey: string): Promise<Doc<"apiKeys"> | null> {
  const key = await findApiKeyByHash(ctx, await hashApiKey(apiKey));
  return key && key.kind !== "mcp-oauth" && (await isApiKeyValid(ctx, key)) ? key : null;
}
