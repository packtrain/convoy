import { v, type Infer } from "convex/values";
import type { Doc, Id } from "../../_generated/dataModel";
import { AGENT_COLOR_PALETTE } from "@/lib/colors/palette";
import { withoutRemoteCredentials } from "./normalize";
import {
  cliThreadWorktreeValidator,
  cliMessageSentByValidator,
  cliMessageStatusValidator,
  cliTypeValidator,
  cliThreadStatusValidator,
  cliThreadProcessingStateValidator,
  cliThreadKindValidator,
  cliThreadAggregateStatusValidator,
  cliCatalogModelValidator,
  cliThreadContextWindowValidator,
  cliEffortValidator,
  cliModelValidator,
  cliMessageContextValidator,
  cliMessageAttachmentMetadataValidator,
  cliMessageArtifactValidator,
  cliMessageThreadSenderValidator,
  cliRunFailureReasonValidator,
  cliRunDiffSummaryPreviewValidator,
  cliScriptRequestValidator,
  cliScriptResultValidator,
  configuredPathOf,
  folderRepos,
  isConfiguredPath,
  isWorktreeParent,
  relativePathInside,
  type CliMessageAttachmentMetadata,
  type CliRunDiffRepo,
  type CliRunDiffRepoPreview,
  type CliRunDiffSummary,
  type CliRunDiffSummaryPreview,
  type CliThreadContextWindow,
} from "../../lib/contracts/validators";
import { taskSummaryValidator, type TaskSummary } from "../../lib/contracts/taskSummaries";
import { resolvePathInfo } from "./paths";
import { attachedIssueValidator, attachedPullRequestValidator } from "../../lib/contracts/github";
import { isThreadDone } from "./watchStatus";

/**
 * The `cli` domain's shared shapes: each `v.object`, its `Infer`-ed type, and its
 * `to*` projection, kept out of the loaders so importing a type pulls in no repo.
 *
 * The summary tier (threads and messages) is specified in
 * `docs/specs/mcp-server.md` under "The summary tier", which is authoritative;
 * the loaders live in `threadSummaries.ts` / `messageSummaries.ts`.
 */

/** One question of an agent's open question request, as another thread's agent reads it (docs/specs/thread-subscriptions.md#which-waits-are-questions). */
export const agentQuestionValidator = v.object({
  id: v.optional(v.string()),
  header: v.optional(v.string()),
  question: v.string(),
  options: v.array(v.object({ label: v.string(), description: v.optional(v.string()) })),
  multiSelect: v.boolean(),
  /** False when only one of the options is accepted. */
  allowsOther: v.boolean(),
});
export type AgentQuestion = Infer<typeof agentQuestionValidator>;

export const openQuestionValidator = v.object({
  requestId: v.string(),
  askedAt: v.number(),
  questions: v.array(agentQuestionValidator),
});

/** What the next run resumes; `forkTurnId` when Codex must fork another thread's session (OS-2073). */
/** Who a team environment's workspace runs as: a member, or the project's service account (docs/specs/cli-team-environments.md#the-projects-service-account). */
export const executionIdentityValidator = v.union(
  v.object({ kind: v.literal("member"), userId: v.id("users") }),
  v.object({ kind: v.literal("project"), projectId: v.id("projects"), userId: v.id("users") })
);
export type ExecutionIdentity = Infer<typeof executionIdentityValidator>;

export const cliResumeHandleValidator = v.object({
  continuationId: v.string(),
  claudeResumeFallbacks: v.optional(v.array(v.union(v.string(), v.null()))),
  forkTurnId: v.optional(v.string()),
});
export type CliResumeHandle = Infer<typeof cliResumeHandleValidator>;

export const precheckResultValidator = v.object({
  exitCode: v.optional(v.number()),
  error: v.optional(v.string()),
});
export type PrecheckResult = Infer<typeof precheckResultValidator>;

export const cliWorkspaceNoticeValidator = v.object({
  previousPath: v.string(),
  path: v.string(),
});
export type CliWorkspaceNotice = Infer<typeof cliWorkspaceNoticeValidator>;

export const cliExecutionWorkspaceValidator = v.object({
  pathId: v.string(),
  path: v.string(),
  worktree: v.optional(cliThreadWorktreeValidator),
  previousPath: v.optional(v.string()),
  movedByAgent: v.optional(v.literal(true)),
  /** The thread's repo left its folder, so the run moves to the folder. */
  repoRemoved: v.optional(v.literal(true)),
  /** The multi-repo folder a repo or repo-worktree thread can reach (cli-multi-repo-projects.md#folder-access). */
  projectFolder: v.optional(v.string()),
});
export type CliExecutionWorkspace = Infer<typeof cliExecutionWorkspaceValidator>;

/** A project Convoy Desktop registered: one folder, and its key names one computer and one project (`desktopProfileKey` in the CLI). */
export function isDesktopProfile(profile: { profileKey?: string; environmentId?: Id<"environments"> }): boolean {
  return profile.environmentId !== undefined && /^desktop-[0-9a-f]{32}$/.test(profile.profileKey ?? "");
}

/** Its one folder may move, and everything in it moves along: each Desktop project, and a workspace whose worker said so. */
export function hasOneFolder(profile: { profileKey?: string; environmentId?: Id<"environments">; oneFolder?: boolean }): boolean {
  return profile.oneFolder === true || isDesktopProfile(profile);
}

/** Preserve parent snapshots after discovery prunes a worktree. Spec: cli-worktrees.md. */
export function toExecutionWorkspace(
  thread: Doc<"cliThreads">,
  profile: Doc<"cliProfiles">,
): CliExecutionWorkspace {
  const entry = profile.paths.find((path) => path.id === thread.pathId);
  const worktree = thread.git?.worktree ?? (entry?.kind === "worktree" && entry.parentPathId && entry.branch
    ? { parentPathId: entry.parentPathId, branch: entry.branch, status: "created" as const }
    : undefined);
  const parent = profile.paths.find((path) => path.id === worktree?.parentPathId && isWorktreeParent(profile.paths, path));
  // Its folder may have moved, so the old path of what it no longer holds can be anyone's
  // (docs/specs/cli-user-environments.md#a-moved-folder).
  const oneFolder = hasOneFolder(profile);
  const gone = oneFolder ? !parent && (!entry || entry.kind === "worktree") : !entry && !worktree;
  if (gone) {
    // Spec: docs/specs/cli-multi-repo-projects.md#vanished-repo
    // The nearest configured path holding it: the longest.
    const folder = profile.paths
      .filter((path) => isConfiguredPath(path) && (oneFolder || relativePathInside(path.path, thread.path) !== undefined))
      .reduce<(typeof profile.paths)[number] | undefined>((best, path) => (best && best.path.length >= path.path.length ? best : path), undefined);
    if (folder) return { pathId: folder.id, path: folder.path, previousPath: thread.path, repoRemoved: true };
  }
  const parentRemote = worktree?.parentGitRemoteUrl ?? parent?.gitRemoteUrl;
  const folder = configuredPathOf(profile.paths, thread.pathId);
  const projectFolder = folder && folder !== entry && folderRepos(profile.paths, folder.id).length > 0 ? folder.path : undefined;
  return {
    pathId: thread.pathId,
    path: entry?.path ?? thread.path,
    worktree: worktree ? {
      ...worktree,
      // The live one first: the folder may have moved since the thread saved it, so it uses no other.
      parentPath: parent?.path ?? (oneFolder ? undefined : worktree.parentPath),
      parentGitRemoteUrl: parentRemote && withoutRemoteCredentials(parentRemote),
    } : undefined,
    previousPath: thread.git?.previousWorkingDirectory,
    movedByAgent: thread.git?.movedByAgent,
    ...(projectFolder ? { projectFolder } : {}),
  };
}

/**
 * Two disjoint field sets discriminated by `kind`: a container has no transcript
 * and no runtime target, so every thread-only field is absent — a field is absent
 * for exactly one reason. Inventing a target would invite a caller to send it a
 * message, which the domain rejects.
 *
 * One validator, not a narrower list variant, so `targetOnline: undefined` can't
 * mean "not a thread" from one query and "we didn't look" from the other.
 */
export const cliThreadSummaryValidator = v.object({
  threadId: v.id("cliThreads"),
  // Both branches carry it: `--attach` uploads authorize on a project, and a
  // thread's own is the only right one (OS-1634).
  projectId: v.id("projects"),
  title: v.string(),
  isDone: v.boolean(),
  createdAt: v.number(),
  lastActivityAt: v.number(),
  associatedTaskId: v.optional(v.id("tasks")),
  // Service pages resolve the reference; other summary readers omit it.
  associatedTaskRef: v.optional(v.string()),
  attachedPullRequest: v.optional(attachedPullRequestValidator),
  attachedIssue: v.optional(attachedIssueValidator),
  // The thread whose agent spawned this one, and the container it belongs to.
  // `parentThreadId` lets an agent drill from a child up to its group; the
  // members come from `list_threads(containerId)`, not from here.
  spawnedByThreadId: v.optional(v.id("cliThreads")),
  parentThreadId: v.optional(v.id("cliThreads")),
  // Container-only, all read straight off the container doc — no group scan.
  kind: v.optional(cliThreadKindValidator),
  childCount: v.optional(v.number()),
  aggregateStatus: v.optional(cliThreadAggregateStatusValidator),
  originThreadId: v.optional(v.id("cliThreads")),
  // Identifies a workflow container, including before it has lane threads.
  workflowRunId: v.optional(v.id("workflowRuns")),
  // Thread-only: the runtime target, what its queue is doing, and `status` —
  // which a container omits.
  status: v.optional(cliThreadStatusValidator),
  profileId: v.optional(v.id("cliProfiles")),
  pathId: v.optional(v.string()),
  path: v.optional(v.string()),
  cliType: v.optional(cliTypeValidator),
  // From `metadata.cli`; `null` means the machine's default (OS-2556).
  cliModel: v.optional(v.union(v.string(), v.null())),
  cliEffort: v.optional(v.union(v.string(), v.null())),
  processingState: v.optional(cliThreadProcessingStateValidator),
  hasPendingUserMessages: v.optional(v.boolean()),
  hasPendingInteraction: v.optional(v.boolean()),
  queueHeldAt: v.optional(v.number()),
  // `getSummary` only: when a failed thread continues by itself (OS-3486).
  continuesAt: v.optional(v.number()),
  profileName: v.optional(v.string()),
  // Whether the target machine has a live session right now. Informational: a
  // thread on an offline target stays pending until that CLI connects.
  targetOnline: v.optional(v.boolean()),
  // Last stored snapshot; absent until a runtime reports a max (OS-2664).
  contextWindow: v.optional(v.object({
    ...cliThreadContextWindowValidator.fields,
    usedPercentage: v.number(),
  })),
});

export type CliThreadSummary = Infer<typeof cliThreadSummaryValidator>;

/** The fields both branches carry, container or not. */
function threadSummaryShared(thread: Doc<"cliThreads">) {
  return {
    threadId: thread._id,
    projectId: thread.projectId,
    title: thread.title,
    isDone: isThreadDone(thread),
    createdAt: thread.createdAt,
    lastActivityAt: thread.lastActivityAt,
    associatedTaskId: thread.associatedTaskId,
    attachedPullRequest: thread.attachedPullRequest,
    attachedIssue: thread.attachedIssue,
    spawnedByThreadId: thread.spawnedByThreadId,
  };
}

/**
 * A container's summary: group metadata, and none of the target tuple.
 *
 * `aggregateStatus` goes out **raw**, never through `containerItemStatus`. And no
 * `status`: a container's is a stored constant, so emitting it would put a
 * permanent `"completed"` beside an `aggregateStatus` of `"running"`.
 */
export function toContainerSummary(thread: Doc<"cliThreads">): CliThreadSummary {
  return {
    ...threadSummaryShared(thread),
    kind: thread.kind,
    childCount: thread.childCount,
    aggregateStatus: thread.aggregateStatus,
    originThreadId: thread.originThreadId,
    workflowRunId: thread.workflowRunId,
  };
}

/**
 * An ordinary thread's summary: `status`, the runtime target, and queue state.
 *
 * The caller resolves `profile`, `session` and `contextWindow` — one at a time or batched —
 * because how they load is a cost decision and this only owns the shape. A missing profile
 * still yields a row via the thread's path snapshot.
 */
export function toThreadSummary(
  thread: Doc<"cliThreads">,
  profile: Doc<"cliProfiles"> | null,
  targetOnline: boolean,
  contextWindow?: CliThreadContextWindow
): CliThreadSummary {
  const { pathString } = resolvePathInfo(thread, profile);
  return {
    ...threadSummaryShared(thread),
    status: thread.status,
    parentThreadId: thread.parentThreadId,
    profileId: thread.profileId,
    pathId: thread.pathId,
    path: pathString,
    cliType: thread.cliType,
    cliModel: thread.metadata?.cli?.lastUsedModel ?? null,
    cliEffort: thread.metadata?.cli?.lastUsedEffort ?? null,
    processingState: thread.processingState,
    hasPendingUserMessages: thread.hasPendingUserMessages,
    hasPendingInteraction: thread.hasPendingInteraction ?? false,
    queueHeldAt: thread.queueHeldAt,
    profileName: profile?.name ?? "Unknown",
    targetOnline,
    contextWindow: toContextWindowSummary(contextWindow),
  };
}

/** Adds `usedPercentage`, rounded to one decimal, to the stored snapshot. */
function toContextWindowSummary(window: CliThreadContextWindow | undefined) {
  return window && {
    ...window,
    usedPercentage: Math.round((window.usedTokens / window.maxTokens) * 1000) / 10,
  };
}

/** Names one file on one reply, for `convoy threads attach --reuse`. `resolveReusedAttachments` reads it back. */
export function replyFileRef(messageId: Id<"cliMessages">, storageId: Id<"_storage">): string {
  return `${messageId}:${storageId}`;
}

/** A file on an agent reply, with its reference. */
export const cliReplyFileValidator = v.object({ fileName: v.string(), ref: v.string() });
export type CliReplyFile = Infer<typeof cliReplyFileValidator>;

export function toReplyFiles(message: Pick<Doc<"cliMessages">, "_id" | "role" | "attachments">): CliReplyFile[] {
  if (message.role !== "assistant") return [];
  return (message.attachments ?? []).map(({ fileName, storageId }) => ({ fileName, ref: replyFileRef(message._id, storageId) }));
}

/**
 * One validator, not one per role: a role variant would make `errorMessage:
 * undefined` mean "not an assistant" in one row and "ran clean" in another.
 */
export const cliMessageSummaryValidator = v.object({
  messageId: v.id("cliMessages"),
  role: v.union(v.literal("user"), v.literal("assistant")),
  // A user message is `completed` the moment it is stored — its status describes
  // the row, not a run. `streaming` on an assistant row means the text below is
  // whatever had arrived when the read ran.
  status: cliMessageStatusValidator,
  createdAt: v.number(),
  /** Composed from `text` chunks only — see `messages/agentText.ts`. */
  text: v.string(),
  /** Text was cut by a cap. Absent means the whole message is here. */
  truncated: v.optional(v.boolean()),
  // Present when another thread's agent queued this message rather than a human
  // (OS-1621). Absent is the pre-existing meaning: a person typed it.
  sentBy: v.optional(cliMessageSentByValidator),
  // Assistant-only in practice, though not by type: `fail` records the CLI's
  // reason on the message it was running.
  errorMessage: v.optional(v.string()),
  /** An agent reply's files. Absent when it has none, and on user messages. */
  files: v.optional(v.array(cliReplyFileValidator)),
});

export type CliMessageSummary = Infer<typeof cliMessageSummaryValidator>;

/** Shape one message around its already-composed text (shaping is not loading). */
export function toMessageSummary(
  message: Doc<"cliMessages">,
  text: { text: string; truncated: boolean }
): CliMessageSummary {
  const files = toReplyFiles(message);
  return {
    messageId: message._id,
    role: message.role,
    status: message.status,
    createdAt: message.createdAt,
    text: text.text,
    // Direct assignment for every optional, as in the thread summary above —
    // Convex drops `undefined` fields, so mixing styles would imply a difference.
    truncated: text.truncated ? true : undefined,
    sentBy: message.sentBy,
    errorMessage: message.errorMessage,
    files: files.length > 0 ? files : undefined,
  };
}

/**
 * One profile's stored model catalog for one runtime (OS-1721). Read per profile by
 * the surfaces that offer models — see `docs/specs/cli-opencode-runtime.md`.
 */
export const cliRuntimeCatalogValidator = v.object({
  profileId: v.id("cliProfiles"),
  cliType: cliTypeValidator,
  models: v.array(cliCatalogModelValidator),
});

export type CliRuntimeCatalog = Infer<typeof cliRuntimeCatalogValidator>;

export function toRuntimeCatalog(catalog: Doc<"cliRuntimeCatalogs">): CliRuntimeCatalog {
  return {
    profileId: catalog.profileId,
    cliType: catalog.cliType,
    models: catalog.models,
  };
}

/**
 * Resolved display for a thread's immutable Project agent binding (OS-1138).
 * Agents that no longer resolve fail soft to the deleted-agent placeholder;
 * resolution itself lives in `threadAgents.ts`.
 */
export const cliThreadAgentValidator = v.object({
  projectAgentId: v.id("projectAgents"),
  name: v.string(),
  color: v.string(),
  isDeleted: v.boolean(),
});

export type CliThreadAgent = Infer<typeof cliThreadAgentValidator>;

const DELETED_THREAD_AGENT_NAME = "Deleted agent";
const DELETED_THREAD_AGENT_COLOR = AGENT_COLOR_PALETTE[0];

/** Shape one binding; a null or soft-deleted agent yields the placeholder. */
export function toThreadAgent(
  projectAgentId: Id<"projectAgents">,
  projectAgent: Doc<"projectAgents"> | null
): CliThreadAgent {
  const active = projectAgent !== null && !projectAgent.isDeleted;
  return {
    projectAgentId,
    name: active ? projectAgent.name : DELETED_THREAD_AGENT_NAME,
    color: active ? projectAgent.appearance.color : DELETED_THREAD_AGENT_COLOR,
    isDeleted: !active,
  };
}

export const serviceRunValidator = v.object({
  messageId: v.id("cliMessages"), threadId: v.id("cliThreads"), runId: v.optional(v.string()),
  status: cliMessageStatusValidator, createdAt: v.number(), updatedAt: v.number(),
});
export type ServiceRun = Infer<typeof serviceRunValidator>;
export function toServiceRun(message: Doc<"cliMessages">): ServiceRun {
  return { messageId: message._id, threadId: message.threadId, runId: message.runId,
    status: message.status, createdAt: message.createdAt, updatedAt: message.updatedAt };
}

const DIFF_SUMMARY_PREVIEW_FILES = 5;

function toRepoPreview(repo: CliRunDiffRepo, files: CliRunDiffSummary["files"]): CliRunDiffRepoPreview {
  const own = files.filter((file) => file.repo === repo.path);
  return {
    ...repo,
    fileCount: own.length,
    additions: own.reduce((sum, file) => sum + file.additions, 0),
    deletions: own.reduce((sum, file) => sum + file.deletions, 0),
  };
}

function toDiffSummaryPreview(summary: CliRunDiffSummary): CliRunDiffSummaryPreview {
  let additions = 0;
  let deletions = 0;
  for (const file of summary.files) {
    additions += file.additions;
    deletions += file.deletions;
  }
  return {
    preRef: summary.preRef,
    postRef: summary.postRef,
    files: summary.files.slice(0, DIFF_SUMMARY_PREVIEW_FILES),
    fileCount: summary.files.length,
    additions,
    deletions,
    ...(summary.truncated !== undefined ? { truncated: summary.truncated } : {}),
    ...(summary.repos ? { repos: summary.repos.map((repo) => toRepoPreview(repo, summary.files)) } : {}),
  };
}

export const cliMessageEnvelopeValidator = v.object({
  _id: v.id("cliMessages"),
  threadId: v.id("cliThreads"),
  role: v.union(v.literal("user"), v.literal("assistant")),
  profileId: v.id("cliProfiles"),
  cliType: cliTypeValidator,
  cliMode: v.optional(v.string()),
  cliModel: v.optional(cliModelValidator),
  resolvedCliModel: v.optional(v.string()),
  cliEffort: v.optional(cliEffortValidator),
  cliVersion: v.optional(v.string()),
  cliContext: v.optional(cliMessageContextValidator),
  task: v.optional(taskSummaryValidator),
  pullRequest: v.optional(attachedPullRequestValidator),
  issue: v.optional(attachedIssueValidator),
  artifacts: v.optional(v.array(cliMessageArtifactValidator)),
  // Metadata only — signed URLs resolve lazily (OS-1600).
  attachments: v.array(cliMessageAttachmentMetadataValidator),
  status: cliMessageStatusValidator,
  claimedBySessionId: v.optional(v.id("cliSessions")),
  claimedAt: v.optional(v.number()),
  processedAt: v.optional(v.number()),
  processedBySessionId: v.optional(v.id("cliSessions")),
  runId: v.optional(v.string()),
  steerRequestedAt: v.optional(v.number()),
  steeredAt: v.optional(v.number()),
  runtimeCommand: v.optional(v.boolean()),
  queueFirst: v.optional(v.boolean()),
  scriptRequest: v.optional(cliScriptRequestValidator),
  scriptResult: v.optional(cliScriptResultValidator),
  sentBy: v.optional(cliMessageSentByValidator),
  stoppedBy: v.optional(cliMessageThreadSenderValidator),
  errorMessage: v.optional(v.string()),
  failureReason: v.optional(cliRunFailureReasonValidator),
  errorDiagnostics: v.optional(v.string()),
  // Compact preview — the full file list loads on demand (OS-1600).
  diffSummary: v.optional(cliRunDiffSummaryPreviewValidator),
  chunkCount: v.number(),
  hasLegacyContent: v.boolean(),
  createdAt: v.number(),
  updatedAt: v.number(),
});

export type CliMessageEnvelope = Infer<typeof cliMessageEnvelopeValidator>;

/** Slim message projection for transcript views: metadata only, no attachment URLs or full diff file list (OS-1600). */
export function toMessageEnvelope(msg: Doc<"cliMessages">, task?: TaskSummary): CliMessageEnvelope {
  const attachments = (msg.attachments ?? []).map((attachment): CliMessageAttachmentMetadata => ({
    storageId: attachment.storageId,
    fileName: attachment.fileName,
    fileSize: attachment.fileSize,
    contentType: attachment.contentType,
    uploadedAt: attachment.uploadedAt,
    dimensions: attachment.dimensions,
    display: attachment.display,
    caption: attachment.caption,
    annotation: attachment.annotation,
  }));
  return {
    _id: msg._id,
    threadId: msg.threadId,
    role: msg.role,
    profileId: msg.profileId,
    cliType: msg.cliType,
    cliMode: msg.cliMode,
    cliModel: msg.cliModel,
    resolvedCliModel: msg.role === "assistant" ? msg.codexModelState?.model : undefined,
    cliEffort: msg.cliEffort,
    cliVersion: msg.cliVersion,
    cliContext: msg.cliContext,
    ...(task ? { task } : {}),
    ...(msg.pullRequest ? { pullRequest: msg.pullRequest } : {}),
    ...(msg.issue ? { issue: msg.issue } : {}),
    ...(msg.artifacts ? { artifacts: msg.artifacts } : {}),
    attachments,
    status: msg.status,
    claimedBySessionId: msg.claimedBySessionId,
    claimedAt: msg.claimedAt,
    processedAt: msg.processedAt,
    processedBySessionId: msg.processedBySessionId,
    runId: msg.runId,
    steerRequestedAt: msg.steerRequestedAt,
    steeredAt: msg.steeredAt,
    runtimeCommand: msg.runtimeCommand,
    queueFirst: msg.queueFirst,
    scriptRequest: msg.scriptRequest,
    scriptResult: msg.scriptResult,
    sentBy: msg.sentBy,
    stoppedBy: msg.stoppedBy,
    errorMessage: msg.errorMessage,
    failureReason: msg.failureReason,
    errorDiagnostics: msg.errorDiagnostics,
    diffSummary: msg.diffSummary ? toDiffSummaryPreview(msg.diffSummary) : undefined,
    chunkCount: msg.nextChunkOrder ?? 0,
    hasLegacyContent: msg.content.length > 0,
    createdAt: msg.createdAt,
    updatedAt: msg.updatedAt,
  };
}
