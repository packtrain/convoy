import { v, type Infer } from "convex/values";
import { cliTypeValidator, statusValidator } from "./validators";

/**
 * Notification types are the bus event types plus the derived
 * `task.completed` (status change to Done/Canceled) — "completed" is
 * user-facing on its own later (dedicated preference, immediate email), so it
 * is distinct from day one. See docs/specs/notifications.md.
 */
export const notificationTypeValidator = v.union(
  v.literal("task.created"),
  v.literal("task.status_changed"),
  v.literal("task.completed"),
  v.literal("task.assignee_changed"),
  v.literal("task.deleted"),
  v.literal("task.archived"),
  v.literal("task.comment_added"),
  v.literal("thread.completed"),
  v.literal("thread.failed"),
  v.literal("thread.waiting_input"),
  v.literal("automation.paused"),
  v.literal("automation.list_unavailable"),
  v.literal("artifact.commented")
);
export type NotificationType = Infer<typeof notificationTypeValidator>;

/**
 * `inApp` and `toast` are independent: fan-out creates a row when either is
 * on (toast-only rows are born read); `email` delivery ships in OS-1126.
 */
export const notificationChannelValidator = v.union(
  v.literal("inApp"),
  v.literal("toast"),
  v.literal("email")
);
export type NotificationChannel = Infer<typeof notificationChannelValidator>;

/**
 * Channel defaults per (type, channel): toast on, email off (opt-in), in-app
 * on — except agent-run (`thread.*`) types, which default to toast-only so
 * runs don't pile up in the inbox. Only overrides that differ from these are
 * stored in notificationPreferences.
 */
export function channelDefault(type: NotificationType, channel: NotificationChannel): boolean {
  if (channel === "email") {
    return false;
  }
  if (channel === "inApp") {
    return !type.startsWith("thread.");
  }
  return true;
}

// Enumerations of the unions above for iteration (preferences matrix).
// `satisfies Record<..., true>` makes them compile-enforced exhaustive: a
// validator literal missing here (or an extra key) fails the build.
const NOTIFICATION_TYPE_SET = {
  "task.created": true,
  "task.status_changed": true,
  "task.completed": true,
  "task.assignee_changed": true,
  "task.deleted": true,
  "task.archived": true,
  "task.comment_added": true,
  "thread.completed": true,
  "thread.failed": true,
  "thread.waiting_input": true,
  "automation.paused": true,
  "automation.list_unavailable": true,
  "artifact.commented": true,
} satisfies Record<NotificationType, true>;
export const NOTIFICATION_TYPES = Object.keys(NOTIFICATION_TYPE_SET) as readonly NotificationType[];

const NOTIFICATION_CHANNEL_SET = {
  inApp: true,
  toast: true,
  email: true,
} satisfies Record<NotificationChannel, true>;
export const NOTIFICATION_CHANNELS = Object.keys(NOTIFICATION_CHANNEL_SET) as readonly NotificationChannel[];

/**
 * Render data copied from the live docs at fan-out time so the inbox renders without
 * joins. Frozen: a later task rename doesn't rewrite existing snapshots. One shape for
 * every subject kind, each filling its own optional fields; the client picks by `subject.kind`.
 */
export const notificationSnapshotValidator = v.object({
  taskRef: v.optional(v.string()),
  taskTitle: v.optional(v.string()),
  taskTypeKey: v.optional(v.string()),
  threadTitle: v.optional(v.string()),
  threadCliType: v.optional(cliTypeValidator),
  threadMessage: v.optional(v.string()),
  /** The thread is an Inline fork: the row opens the thread it shows in (docs/specs/cli-thread-fork.md#inline-forks). */
  inlineForkOf: v.optional(v.id("cliThreads")),
  actorName: v.optional(v.string()),
  newStatus: v.optional(statusValidator),
  /** `thread.failed` from an agent's stop (OS-2875): rendered as a stop, not a failure. */
  threadStoppedByAgent: v.optional(v.literal(true)),
  /** `automation.paused`: the runs it had in that hour, which can pass a lowered limit. The Automation's name is `actorName`. */
  automationRuns: v.optional(v.number()),
  /** `artifact.commented`: the artifact's name and the newest comment, which the row opens on. */
  artifactName: v.optional(v.string()),
  artifactCommentId: v.optional(v.id("artifactComments")),
});
export type NotificationSnapshot = Infer<typeof notificationSnapshotValidator>;
