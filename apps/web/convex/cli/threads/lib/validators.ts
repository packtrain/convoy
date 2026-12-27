import { v, type Infer } from "convex/values";
import type { Doc } from "../../../_generated/dataModel";
import { taskSummaryValidator, type TaskSummary } from "../../../lib/contracts/taskSummaries";
import { attachedPullRequestValidator, pullRequestChecksRunValidator } from "../../../lib/contracts/github";
import {
  type CliThreadWatchStatus,
  cliTypeValidator,
  cliEffortValidator,
  cliModelValidator,
  cliThreadStatusValidator,
  cliThreadProcessingStateValidator,
  cliThreadKindValidator,
  cliThreadAggregateStatusValidator,
  cliMessageAttachmentInputValidator,
  cliThreadWorktreeSpecValidator,
  cliThreadWorktreeValidator,
  cliThreadPullRequestValidator,
  cliThreadRepoBranchValidator,
  cliThreadRepoPullRequestValidator,
  cliThreadForkedFromValidator,
} from "../../../lib/contracts/validators";
import { slashCommandComposerDocumentValidator } from "../../../lib/contracts/slashCommands";
import { agentThreadWorkSourceValidator } from "../../../lib/contracts/agentThreadWork";
import { withoutRemoteCredentials } from "../../lib/normalize";
import { cliThreadAgentValidator, type CliThreadAgent } from "../../lib/validators";

/**
 * The bound run's workflow identity (OS-1875), list-enriched: tints and labels
 * the run row's glyph and links it to the workflow editor.
 */
export const cliThreadWorkflowValidator = v.object({
  _id: v.id("workflows"),
  name: v.string(),
  color: v.optional(v.string()),
});

export type CliThreadWorkflow = Infer<typeof cliThreadWorkflowValidator>;

/** Return validator for a single chat item, shared by `core.get` and the list queries. */
/** Why a background thread exists (OS-2513), for its row badge. */
export const cliThreadBackgroundValidator = v.union(v.literal("guide"), v.literal("checks"), v.literal("automation"), v.literal("recurrence"));
export type CliThreadBackground = Infer<typeof cliThreadBackgroundValidator>;

/** Derived, not stored. Guide is the fallback because a Retry clears `pullRequestGuide` (OS-2513). */
function toThreadBackground(chat: Doc<"cliThreads">): CliThreadBackground | undefined {
  if (chat.isBackground !== true) return undefined;
  if (chat.automationId) return "automation";
  if (chat.recurrenceId) return "recurrence";
  return chat.pullRequestChecks ? "checks" : "guide";
}

export const cliThreadItemValidator = v.object({
  _id: v.id("cliThreads"),
  userId: v.id("users"),
  projectId: v.id("projects"),
  profileId: v.id("cliProfiles"),
  pathId: v.string(),
  pathLabel: v.string(),
  pathString: v.string(),
  branch: v.optional(v.string()),
  cliType: cliTypeValidator,
  title: v.string(),
  status: cliThreadStatusValidator,
  // Mid-run approval/question parked on the thread; the list UI renders
  // streaming/pending + pending interaction as "waiting for input".
  hasPendingInteraction: v.boolean(),
  processingState: cliThreadProcessingStateValidator,
  hasPendingUserMessages: v.boolean(),
  // Queue held after a Stop (OS-1374): messages stay queued but the CLI
  // won't pick them up until the user's next send.
  queueHeldAt: v.optional(v.number()),
  claimedBySessionId: v.optional(v.id("cliSessions")),
  activeAssistantMessageId: v.optional(v.id("cliMessages")),
  linesAdded: v.optional(v.number()),
  linesRemoved: v.optional(v.number()),
  // Last-known PR snapshot for the thread's branch (OS-1370).
  pullRequest: v.optional(cliThreadPullRequestValidator),
  // A multi-repo folder's branches while they differ, and its repos' PRs (OS-2523).
  repoBranches: v.optional(v.array(cliThreadRepoBranchValidator)),
  repoPullRequests: v.optional(v.array(cliThreadRepoPullRequestValidator)),
  readAt: v.optional(v.number()),
  createdAt: v.number(),
  lastActivityAt: v.number(),
  isDeleted: v.boolean(),
  isPinned: v.boolean(),
  pinnedAt: v.optional(v.number()),
  // Set while the thread is shared read-only with project teammates (OS-1574).
  sharedAt: v.optional(v.number()),
  background: v.optional(cliThreadBackgroundValidator),
  // Container fields (OS-1364): set only on group/workflowRun rows. The list card
  // has no consumer for `childCount`/`aggregateStatus` (projected into `status`
  // server-side) — they're for the tabs view / run navigator, don't wire cards to them.
  kind: v.optional(cliThreadKindValidator),
  // Set on group children; the detail route uses it to resolve
  // the container for the tabs view and sidebar highlight (OS-1477).
  parentThreadId: v.optional(v.id("cliThreads")),
  // Set on an Inline fork: the thread it shows in (OS-3069).
  inlineForkOf: v.optional(v.id("cliThreads")),
  // Set on a Workflow run's container and its lane threads (OS-1366): gates
  // group-only actions (share, move out) and resolves the Run view.
  workflowRunId: v.optional(v.id("workflowRuns")),
  childCount: v.optional(v.number()),
  aggregateStatus: v.optional(cliThreadAggregateStatusValidator),
  worktree: v.optional(cliThreadWorktreeValidator),
  // Set on forked threads (OS-1397); drives the history above and the "Forked from" divider.
  forkedFrom: v.optional(cliThreadForkedFromValidator),
  // Enriched fields
  profileName: v.string(),
  gitRemoteUrl: v.optional(v.string()),
  hasUnread: v.boolean(),
  requiresAttention: v.boolean(),
  // Explicitly marked done after the latest activity (OS-1382).
  isDone: v.boolean(),
  // The watched PR's checks still run, so a settled row shows as working (docs/specs/pull-request-watch.md).
  pullRequestChecksRunning: v.boolean(),
  // It watches its PR, or a group's thread does: the eye on a settled row.
  pullRequestWatched: v.boolean(),
  associatedTask: v.optional(taskSummaryValidator),
  attachedPullRequest: v.optional(attachedPullRequestValidator),
  // Resolved Project agent binding display (OS-1138); deleted agents fail
  // soft to the placeholder inside the resolver.
  agent: v.optional(cliThreadAgentValidator),
  workflow: v.optional(cliThreadWorkflowValidator),
});

/** Watch Tower exposes only summary fields; execution details stay owner-only. */
export const watchTowerThreadItemValidator = v.object({
  _id: cliThreadItemValidator.fields._id,
  title: v.string(),
  cliType: cliTypeValidator,
  status: cliThreadStatusValidator,
  processingState: cliThreadProcessingStateValidator,
  hasPendingInteraction: v.boolean(),
  lastActivityAt: v.number(),
  hasUnread: v.boolean(),
  requiresAttention: v.boolean(),
  isDone: v.boolean(),
  pullRequestChecksRunning: cliThreadItemValidator.fields.pullRequestChecksRunning,
  pullRequestWatched: cliThreadItemValidator.fields.pullRequestWatched,
  kind: cliThreadItemValidator.fields.kind,
  workflowRunId: cliThreadItemValidator.fields.workflowRunId,
  childCount: cliThreadItemValidator.fields.childCount,
  branch: cliThreadItemValidator.fields.branch,
  linesAdded: cliThreadItemValidator.fields.linesAdded,
  linesRemoved: cliThreadItemValidator.fields.linesRemoved,
  pullRequest: cliThreadItemValidator.fields.pullRequest,
  repoBranches: cliThreadItemValidator.fields.repoBranches,
  repoPullRequests: cliThreadItemValidator.fields.repoPullRequests,
  associatedTask: cliThreadItemValidator.fields.associatedTask,
  agent: cliThreadItemValidator.fields.agent,
  workflow: cliThreadItemValidator.fields.workflow,
  isOwner: v.boolean(),
  ownerName: v.optional(v.string()),
  location: v.object({ projectAlias: v.string(), projectName: v.string() }),
});

export type WatchTowerThreadItem = Infer<typeof watchTowerThreadItemValidator>;

const WATCH_TOWER_ITEM_STATUS: Record<CliThreadWatchStatus, Doc<"cliThreads">["status"]> = {
  running: "streaming",
  waiting_input: "waiting_input",
  failed: "failed",
  needs_review: "completed",
  done: "completed",
};

export function toWatchTowerThreadItem(
  thread: Doc<"cliThreads">,
  location: WatchTowerThreadItem["location"],
  section: CliThreadWatchStatus,
  ownItem?: Infer<typeof cliThreadItemValidator>,
  ownerName?: string,
): WatchTowerThreadItem {
  // A group Running only on PR checks reads as settled, like the thread list row.
  const containerStatus = section === "running" && thread.pullRequestChecksRunning === true ? "completed" : WATCH_TOWER_ITEM_STATUS[section];
  return {
    _id: thread._id,
    title: thread.title,
    cliType: thread.cliType,
    status: thread.kind === undefined ? thread.status : containerStatus,
    processingState: thread.processingState,
    hasPendingInteraction: thread.hasPendingInteraction ?? false,
    lastActivityAt: thread.lastActivityAt,
    hasUnread: ownItem?.hasUnread ?? false,
    requiresAttention: section === "failed" || section === "waiting_input",
    isDone: thread.kind === undefined ? ownItem?.isDone ?? section === "done" : section === "done",
    pullRequestChecksRunning: thread.pullRequestChecksRunning === true,
    pullRequestWatched: thread.pullRequestWatched === true,
    kind: thread.kind,
    workflowRunId: thread.workflowRunId,
    childCount: thread.childCount,
    isOwner: ownItem !== undefined,
    location,
    ...(ownerName !== undefined ? { ownerName } : {}),
    ...(ownItem ? {
      branch: ownItem.branch,
      linesAdded: ownItem.linesAdded,
      linesRemoved: ownItem.linesRemoved,
      pullRequest: ownItem.pullRequest,
      repoBranches: ownItem.repoBranches,
      repoPullRequests: ownItem.repoPullRequests,
      associatedTask: ownItem.associatedTask,
      agent: ownItem.agent,
      workflow: ownItem.workflow,
    } : {}),
  };
}

/** Pick only the fields the validator expects (strips _creationTime etc.) */
export function toThreadItem(
  chat: Doc<"cliThreads">,
  extra: {
    profileName: string;
    pathLabel: string;
    pathString: string;
    gitRemoteUrl?: string;
    branch?: string;
    /** Explicit per-caller: the list projects container status, `get` passes the raw one. */
    status: Doc<"cliThreads">["status"];
    hasUnread: boolean;
    requiresAttention: boolean;
    isDone: boolean;
    associatedTask?: TaskSummary;
    agent?: CliThreadAgent;
    workflow?: CliThreadWorkflow;
  }
) {
  const worktree = chat.git?.worktree;
  return {
    _id: chat._id,
    userId: chat.userId,
    projectId: chat.projectId,
    profileId: chat.profileId,
    pathId: chat.pathId,
    pathLabel: extra.pathLabel,
    pathString: extra.pathString,
    branch: extra.branch,
    cliType: chat.cliType,
    title: chat.title,
    status: extra.status,
    hasPendingInteraction: chat.hasPendingInteraction ?? false,
    processingState: chat.processingState,
    hasPendingUserMessages: chat.hasPendingUserMessages,
    queueHeldAt: chat.queueHeldAt,
    claimedBySessionId: chat.claimedBySessionId,
    activeAssistantMessageId: chat.activeAssistantMessageId,
    linesAdded: chat.git?.linesAdded,
    linesRemoved: chat.git?.linesRemoved,
    pullRequest: chat.git?.pullRequest,
    repoBranches: chat.git?.repoBranches,
    repoPullRequests: chat.git?.repoPullRequests,
    attachedPullRequest: chat.attachedPullRequest,
    readAt: chat.readAt,
    createdAt: chat.createdAt,
    lastActivityAt: chat.lastActivityAt,
    isDeleted: chat.isDeleted,
    isPinned: chat.isPinned ?? false,
    pinnedAt: chat.pinnedAt,
    sharedAt: chat.sharedAt,
    background: toThreadBackground(chat),
    kind: chat.kind,
    parentThreadId: chat.parentThreadId,
    inlineForkOf: chat.inlineForkOf,
    workflowRunId: chat.workflowRunId,
    childCount: chat.childCount,
    aggregateStatus: chat.aggregateStatus,
    // Stored when the thread was created, maybe before remotes were cleaned.
    worktree: worktree?.parentGitRemoteUrl ? { ...worktree, parentGitRemoteUrl: withoutRemoteCredentials(worktree.parentGitRemoteUrl) } : worktree,
    forkedFrom: chat.forkedFrom,
    profileName: extra.profileName,
    gitRemoteUrl: extra.gitRemoteUrl,
    hasUnread: extra.hasUnread,
    requiresAttention: extra.requiresAttention,
    isDone: extra.isDone,
    pullRequestChecksRunning: chat.pullRequestChecksRunning === true,
    pullRequestWatched: chat.pullRequestWatched === true,
    ...(extra.associatedTask ? { associatedTask: extra.associatedTask } : {}),
    ...(extra.agent ? { agent: extra.agent } : {}),
    ...(extra.workflow ? { workflow: extra.workflow } : {}),
  };
}

/** A new thread's selection — everything but its first message. Alone, it births an empty workflow lane thread (OS-1920). */
export const threadSelectionArgs = {
  profileId: v.id("cliProfiles"),
  pathId: v.string(),
  /** Display hint from the local checkout scan; the first execution report replaces or clears it. */
  initialBranch: v.optional(v.string()),
  cliType: cliTypeValidator,
  cliMode: v.optional(v.string()),
  cliModel: v.optional(cliModelValidator),
  cliEffort: v.optional(cliEffortValidator),
  taskId: v.optional(v.id("tasks")),
  // How the task attachment was initiated (assignment automation vs manual);
  // recorded on the thread's agentThreadWork row. Only meaningful with taskId.
  agentWorkSource: v.optional(agentThreadWorkSourceValidator),
  /** A github.com PR URL: the message's and thread's Attached pull request. */
  pullRequestUrl: v.optional(v.string()),
  /** A github.com issue URL: the message's and thread's Attached issue. */
  issueUrl: v.optional(v.string()),
  /** Run the project's Pull request checks on that PR at this head, which must still be its stored one (OS-2400). */
  pullRequestChecks: v.optional(pullRequestChecksRunValidator),
  // Immutable Project agent binding (OS-1138). The agent's prompt is
  // snapshotted onto the thread at creation; no update path exists.
  projectAgentId: v.optional(v.id("projectAgents")),
  title: v.optional(v.string()),
  worktree: v.optional(cliThreadWorktreeSpecValidator),
};

/** Args shared by `core.create` and `groups.addThreadToGroup` (both spread extras on top). */
export const createThreadArgs = {
  ...threadSelectionArgs,
  content: v.string(),
  composerDocument: v.optional(slashCommandComposerDocumentValidator),
  // Open the thread on the target runtime's own command ("/security-review"),
  // delivered raw instead of as prose. Spec: `docs/specs/cli-runtime-commands.md`.
  runtimeCommand: v.optional(v.boolean()),
  attachments: v.optional(v.array(cliMessageAttachmentInputValidator)),
  /** The first message's artifacts, by ID (docs/specs/task-artifacts.md, OS-3036). */
  artifactIds: v.optional(v.array(v.id("artifacts"))),
  /** Write a Guide of the attached PR at this head, which must still be its stored one (OS-2412). `retryGuideId` rewrites a failed one (OS-2413). */
  // `guidePrompt`: the project's Guide prompt the composer was seeded with; unset is the built-in default.
  // `baseGuideId`: Update guide's base, a ready Guide of the PR (OS-2417).
  pullRequestGuide: v.optional(
    v.object({
      headSha: v.string(),
      retryGuideId: v.optional(v.id("integrationPullRequestGuides")),
      guidePrompt: v.optional(v.string()),
      baseGuideId: v.optional(v.id("integrationPullRequestGuides")),
    })
  ),
};
