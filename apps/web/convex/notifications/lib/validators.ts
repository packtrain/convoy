import { v, type Infer } from "convex/values";
import { eventSubjectValidator } from "../../lib/contracts/appEvents";
import { attributionValidator } from "../../lib/contracts/attribution";
import {
  notificationSnapshotValidator,
  notificationTypeValidator,
} from "../../lib/contracts/notifications";

/**
 * What one read covers: a project, or without `projectId` the whole organization.
 * No caller in the app reads the organization scope since OS-3305. Keep it anyway:
 * it is meant to come back (docs/specs/notifications.md#scope).
 */
export const notificationScopeValidator = v.object({
  organizationId: v.id("organizations"),
  projectId: v.optional(v.id("projects")),
});

export type NotificationScope = Infer<typeof notificationScopeValidator>;

const notificationRowFields = {
  _id: v.id("notifications"),
  _creationTime: v.number(),
  userId: v.id("users"),
  type: notificationTypeValidator,
  actorUserId: v.optional(v.id("users")),
  attribution: v.optional(attributionValidator),
  organizationId: v.optional(v.id("organizations")),
  projectId: v.id("projects"),
  subject: eventSubjectValidator,
  read: v.boolean(),
  readAt: v.optional(v.number()),
  snapshot: notificationSnapshotValidator,
  sourceCreatedAt: v.optional(v.number()),
};

/** Full notifications row as returned by the inbox queries. */
export const notificationItemValidator = v.object(notificationRowFields);

/**
 * Inbox feed item: the row plus live navigation/render context resolved at
 * read time (task deep link needs org slug + project alias; avatar is live,
 * unlike the frozen snapshot). orgSlug/projectAlias are absent when the
 * recipient can no longer view the project — the client renders those rows
 * as "No access" without a link.
 */
export const notificationFeedItemValidator = v.object({
  ...notificationRowFields,
  orgSlug: v.optional(v.string()),
  projectAlias: v.optional(v.string()),
  actorAvatarUrl: v.optional(v.string()),
});
