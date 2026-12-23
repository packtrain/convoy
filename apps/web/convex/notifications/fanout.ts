import type { Id } from "../_generated/dataModel";
import { isProjectRunThread } from "../lib/access/permissions";
import type { MutationCtx } from "../_generated/server";
import type { DispatchedEvent, EventHandler } from "../lib/eventRegistry";
import type { NotificationSnapshot, NotificationType } from "../lib/contracts/notifications";
import { getTaskById } from "../tasks/lib/tasksRepo";
import { getProjectById } from "../projects/lib/projectsRepo";
import { getUserById } from "../users/lib/usersRepo";
import { getAutomationById } from "../automations/lib/automationsRepo";
import { getArtifactById, isArtifactVisibleTo } from "../artifacts/lib/artifactsRepo";
import { getArtifactCommentById, listArtifactCommentRepliesByParent } from "../artifacts/lib/artifactComments/artifactCommentsRepo";
import { getAuthorLabel, getThreadActorLabel, getThreadById } from "../cli/threads/lib/cliThreadsRepo";
import { expandCliNormalizedEvent } from "../cli/lib/chunks/normalizedEvents";
import { isForeignNarrativeSource } from "../lib/contracts/validators";
import { listLatestStoredChunksByMessage } from "../cli/lib/cliMessageChunksRepo";
import { listInteractionRequestsByThreadAndStatus } from "../cli/lib/cliInteractionRequestsRepo";
import { describeInteractionRequest } from "../lib/interactionPreview";
import { clampChars } from "../lib/shared/strings";
import { listPreferencesByUser } from "./lib/notificationPreferencesRepo";
import { isChannelEnabled } from "./lib/preferences";
import {
  deleteNotification,
  insertNotification,
  listUnreadByUserTypeAndSubject,
} from "./lib/notificationsRepo";

type TaskEvent = Extract<DispatchedEvent, { subject: { kind: "task" } }>;
type ThreadEvent = Extract<DispatchedEvent, { subject: { kind: "thread" } }>;
type AutomationEvent = Extract<DispatchedEvent, { subject: { kind: "automation" } }>;
type ArtifactEvent = Extract<DispatchedEvent, { subject: { kind: "artifact" } }>;
/** The events notifications handle: GitHub events go to Automations only. */
type NotifiedEvent = TaskEvent | ThreadEvent | AutomationEvent | ArtifactEvent;

// TS narrows unions only on top-level discriminants, not `subject.kind`.
function isTaskEvent(event: NotifiedEvent): event is TaskEvent {
  return event.subject.kind === "task";
}

function isAutomationEvent(event: NotifiedEvent): event is AutomationEvent {
  return event.subject.kind === "automation";
}

function isArtifactEvent(event: NotifiedEvent): event is ArtifactEvent {
  return event.subject.kind === "artifact";
}

/** Status changes to Done/Canceled surface as their own "completed" type. */
function toNotificationType(event: NotifiedEvent): NotificationType {
  if (event.type === "task.status_changed") {
    const status = event.payload.newStatus;
    if (status === "Done" || status === "Canceled") {
      return "task.completed";
    }
  }
  return event.type;
}

/**
 * Insert per-recipient rows for one event: preference check, then coalescing
 * (rapid same-type events on one subject collapse into a single unread row
 * from the newest source write; read rows are never touched).
 */
async function insertForRecipients(
  ctx: MutationCtx,
  event: NotifiedEvent,
  args: {
    recipients: Set<Id<"users">>;
    organizationId: Id<"organizations">;
    projectId: Id<"projects">;
    type: NotificationType;
    snapshot: NotificationSnapshot;
    /** When the source write happened; defaults to the emit time. */
    sourceCreatedAt?: number;
  }
): Promise<void> {
  const sourceCreatedAt = args.sourceCreatedAt ?? event.emittedAt;
  for (const userId of args.recipients) {
    const preferences = await listPreferencesByUser(ctx, userId);
    const inApp = isChannelEnabled(preferences, args.type, "inApp");
    if (!inApp && !isChannelEnabled(preferences, args.type, "toast")) {
      continue;
    }
    const unread = await listUnreadByUserTypeAndSubject(ctx, userId, args.type, event.subject.id);
    // Ingests can land out of order (OS-3089): an older write never replaces a newer row. Ties keep dispatch order.
    const newer = (row: (typeof unread)[number]) =>
      sourceCreatedAt !== undefined && row.sourceCreatedAt !== undefined && row.sourceCreatedAt > sourceCreatedAt;
    if (unread.some(newer)) continue;
    for (const stale of unread) {
      await deleteNotification(ctx, stale._id);
    }
    // inApp off but toast on → the row is born read (no readAt: nobody read
    // it): it feeds the toaster and shows in the inbox's "all" view, but
    // never the badge or unread view.
    await insertNotification(ctx, {
      userId,
      type: args.type,
      actorUserId: event.actorUserId,
      attribution: event.attribution,
      organizationId: args.organizationId,
      projectId: args.projectId,
      subject: event.subject,
      read: !inApp,
      snapshot: args.snapshot,
      ...(sourceCreatedAt !== undefined ? { sourceCreatedAt } : {}),
    });
  }
}

/**
 * Task events: recipients are task creator + current assignee, minus the
 * actor (self-actions never notify). No permission checks here — the inbox
 * filters at read time (OS-1124).
 */
async function fanOutTaskEvent(ctx: MutationCtx, event: TaskEvent): Promise<void> {
  // Soft-deleted tasks still resolve, so deleted/archived events notify.
  const task = await getTaskById(ctx, event.subject.id);
  if (!task) {
    return;
  }

  const recipients = new Set<Id<"users">>([task.createdBy]);
  if (task.assigneeId) {
    recipients.add(task.assigneeId);
  }
  if (event.actorUserId) {
    recipients.delete(event.actorUserId);
  }
  if (recipients.size === 0) {
    return;
  }

  const project = await getProjectById(ctx, task.projectId);
  if (!project) {
    return;
  }
  const actor = event.actorUserId ? await getUserById(ctx, event.actorUserId) : null;

  await insertForRecipients(ctx, event, {
    recipients,
    organizationId: project.organizationId,
    projectId: task.projectId,
    type: toNotificationType(event),
    snapshot: {
      taskRef: `${project.alias}-${task.refNumber}`,
      taskTitle: task.name,
      ...(task.taskTypeKey !== undefined ? { taskTypeKey: task.taskTypeKey } : {}),
      ...(actor ? { actorName: getAuthorLabel(actor.name, event.attribution) } : {}),
      ...(event.type === "task.status_changed" ? { newStatus: event.payload.newStatus } : {}),
    },
  });
}

const THREAD_MESSAGE_PREVIEW_CHARS = 240;
/** Exported so the OS-1673 regression test sizes its fixture from the real cap. */
export const THREAD_MESSAGE_PREVIEW_CHUNK_SCAN = 40;

/** Last root text or completed plan, using normalized source labels. */
// ponytail: bounded tail scan — a run whose last 40 stored chunks are all tool
// traffic just yields no preview.
async function getThreadMessagePreview(
  ctx: MutationCtx,
  threadId: Id<"cliThreads">,
  messageId: Id<"cliMessages">
): Promise<string | undefined> {
  const chunks = await listLatestStoredChunksByMessage(
    ctx,
    threadId,
    messageId,
    THREAD_MESSAGE_PREVIEW_CHUNK_SCAN
  );
  for (const chunk of chunks) {
    for (const event of expandCliNormalizedEvent(chunk.normalizedEvent).reverse()) {
      if (event.kind !== "text" && !(event.kind === "proposed-plan" && event.phase === "completed"))
        continue;
      if (event.kind === "text" && isForeignNarrativeSource(event.source)) continue;
      const text = event.text.trim();
      if (text) return clampChars(text, THREAD_MESSAGE_PREVIEW_CHARS);
    }
  }
  return undefined;
}

/**
 * `waiting_input` preview: the prompt the user must answer, read from the request row.
 * The run is still streaming when this dispatches, so scanning that message's chunks
 * would overlap `appendRunContent`'s inserts and force write-conflict retries of
 * `events/core:ingest` — and the prompt is the better excerpt anyway.
 */
async function getWaitingInputPreview(
  ctx: MutationCtx,
  threadId: Id<"cliThreads">,
  messageId: Id<"cliMessages">
): Promise<string | undefined> {
  const pending = await listInteractionRequestsByThreadAndStatus(ctx, threadId, "pending");
  // Newest wins: a run can park on several prompts, and the freshly emitted one is
  // what this notification is about. Already answered means no preview; the row lands.
  const request = pending
    .filter((row) => row.messageId === messageId)
    .sort((a, b) => b.createdAt - a.createdAt)[0];

  const preview = request ? describeInteractionRequest(request) : undefined;
  return preview === undefined ? undefined : clampChars(preview, THREAD_MESSAGE_PREVIEW_CHARS);
}

/**
 * Thread lifecycle events (OS-1243): the only recipient is the thread owner.
 * CLI-driven transitions carry no actor, so the owner is notified;
 * browser-driven ones (cancel, delete) set the actor and self-suppress here.
 * `actorName` is the agent/runtime label — the "who" the inbox shows.
 */
async function fanOutThreadEvent(ctx: MutationCtx, event: ThreadEvent): Promise<void> {
  const thread = await getThreadById(ctx, event.subject.id);
  if (!thread || thread.isDeleted) {
    return;
  }
  // A project run's owner is the project's service account, which reads no inbox.
  if (event.actorUserId === thread.userId || (await isProjectRunThread(ctx, thread))) {
    return;
  }
  // Rows are read per organization (docs/specs/notifications.md), so a thread
  // whose project is gone has nowhere to be shown.
  const project = await getProjectById(ctx, thread.projectId);
  if (!project) {
    return;
  }

  const threadMessage =
    event.payload.messageId === undefined
      ? undefined
      : event.type === "thread.waiting_input"
        ? await getWaitingInputPreview(ctx, thread._id, event.payload.messageId)
        : await getThreadMessagePreview(ctx, thread._id, event.payload.messageId);
  await insertForRecipients(ctx, event, {
    recipients: new Set([thread.userId]),
    organizationId: project.organizationId,
    projectId: thread.projectId,
    type: toNotificationType(event),
    snapshot: {
      threadTitle: thread.title,
      threadCliType: thread.cliType,
      actorName: await getThreadActorLabel(ctx, thread),
      ...(threadMessage !== undefined ? { threadMessage } : {}),
      ...(thread.inlineForkOf ? { inlineForkOf: thread.inlineForkOf } : {}),
      ...(event.payload.stoppedByAgent ? { threadStoppedByAgent: true as const } : {}),
    },
  });
}

/**
 * The run limit paused an Automation, or its first run skipped for a gone List: its Acting user is told
 * (docs/specs/automations.md#the-run-limit, #a-list-an-automation-uses-is-archived-or-deleted).
 */
async function fanOutAutomationEvent(ctx: MutationCtx, event: AutomationEvent): Promise<void> {
  const automation = await getAutomationById(ctx, event.subject.id);
  const project = automation && (await getProjectById(ctx, automation.projectId));
  if (!automation || !project) return;
  await insertForRecipients(ctx, event, {
    recipients: new Set([event.payload.actingUserId]),
    organizationId: project.organizationId,
    projectId: project._id,
    type: event.type,
    snapshot: { actorName: automation.name, ...(event.type === "automation.paused" ? { automationRuns: event.payload.runs } : {}) },
  });
}

/**
 * A comment on a Team project artifact: its owner plus everyone who commented in that comment thread, minus the actor.
 * Made private before dispatch, it reaches only those who can still see it (docs/specs/notifications.md#artifact-comments).
 */
async function fanOutArtifactEvent(ctx: MutationCtx, event: ArtifactEvent): Promise<void> {
  const [artifact, comment] = await Promise.all([
    getArtifactById(ctx, event.subject.id),
    getArtifactCommentById(ctx, event.payload.commentId),
  ]);
  if (!artifact || !comment) return;
  // Participants are who commented before this one: a root has none, and a later reply joins with its own comment.
  // ponytail: reads the whole thread per reply, so a thread costs O(n²) reads overall; store participants if threads grow long.
  const [root, replies] = comment.parentId
    ? await Promise.all([getArtifactCommentById(ctx, comment.parentId), listArtifactCommentRepliesByParent(ctx, comment.parentId)])
    : [null, []];
  const earlier = [root, ...replies.filter((reply) => reply._creationTime < comment._creationTime)];
  const recipients = new Set([artifact.createdBy, ...earlier.flatMap((row) => (row ? [row.authorId] : []))]);
  for (const userId of recipients) {
    if (userId === event.actorUserId || !isArtifactVisibleTo(artifact, userId)) recipients.delete(userId);
  }
  if (recipients.size === 0) return;
  const project = await getProjectById(ctx, artifact.projectId);
  if (!project) return;
  const actor = event.actorUserId ? await getUserById(ctx, event.actorUserId) : null;
  await insertForRecipients(ctx, event, {
    recipients,
    organizationId: project.organizationId,
    projectId: project._id,
    type: event.type,
    snapshot: {
      artifactName: artifact.name,
      artifactCommentId: comment._id,
      ...(actor ? { actorName: getAuthorLabel(actor.name, event.attribution) } : {}),
    },
    sourceCreatedAt: comment._creationTime,
  });
}

/**
 * Bus fan-out handler (docs/specs/notifications.md): event → per-recipient
 * notification rows with a frozen render snapshot.
 */
export const notificationsFanout: EventHandler<NotifiedEvent["type"]> = {
  name: "notifications",
  handle: async (ctx, event) => {
    if (isTaskEvent(event)) {
      return fanOutTaskEvent(ctx, event);
    }
    if (isAutomationEvent(event)) {
      return fanOutAutomationEvent(ctx, event);
    }
    if (isArtifactEvent(event)) {
      return fanOutArtifactEvent(ctx, event);
    }
    return fanOutThreadEvent(ctx, event);
  },
};
