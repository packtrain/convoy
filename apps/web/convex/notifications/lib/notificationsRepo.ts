import type { PaginationOptions, PaginationResult } from "convex/server";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import type { NotificationType } from "../../lib/contracts/notifications";
import type { NotificationScope } from "./validators";

type Ctx = QueryCtx | MutationCtx;

/**
 * `organizationId` is optional in the schema (legacy rows) but required here:
 * an organization-scoped read never finds a row written without one.
 */
export async function insertNotification(
  ctx: MutationCtx,
  row: Omit<Doc<"notifications">, "_id" | "_creationTime"> & { organizationId: Id<"organizations"> }
): Promise<Id<"notifications">> {
  return await ctx.db.insert("notifications", row);
}

export async function getNotificationById(
  ctx: Ctx,
  id: Id<"notifications">
): Promise<Doc<"notifications"> | null> {
  return await ctx.db.get("notifications", id);
}

/** Coalescing lookup: unread notifications for one (recipient, type, subject). */
export async function listUnreadByUserTypeAndSubject(
  ctx: Ctx,
  userId: Id<"users">,
  type: NotificationType,
  subjectId: Doc<"notifications">["subject"]["id"]
): Promise<Doc<"notifications">[]> {
  return await ctx.db
    .query("notifications")
    .withIndex("by_user_and_type_and_subjectId_and_read", (q) =>
      q.eq("userId", userId).eq("type", type).eq("subject.id", subjectId).eq("read", false)
    )
    .collect();
}

function notificationsInScope(ctx: Ctx, userId: Id<"users">, { organizationId, projectId }: NotificationScope) {
  const rows = ctx.db.query("notifications");
  return projectId
    ? rows.withIndex("by_user_and_org_and_project", (q) =>
        q.eq("userId", userId).eq("organizationId", organizationId).eq("projectId", projectId)
      )
    : rows.withIndex("by_user_and_org", (q) => q.eq("userId", userId).eq("organizationId", organizationId));
}

function unreadInScope(ctx: Ctx, userId: Id<"users">, { organizationId, projectId }: NotificationScope) {
  const rows = ctx.db.query("notifications");
  return projectId
    ? rows.withIndex("by_user_and_org_and_project_and_read", (q) =>
        q.eq("userId", userId).eq("organizationId", organizationId).eq("projectId", projectId).eq("read", false)
      )
    : rows.withIndex("by_user_and_org_and_read", (q) => q.eq("userId", userId).eq("organizationId", organizationId).eq("read", false));
}

/** Newest rows regardless of read state (toast channel) — bounded by `limit`. */
export async function takeRecentByUser(
  ctx: Ctx,
  userId: Id<"users">,
  scope: NotificationScope,
  limit: number
): Promise<Doc<"notifications">[]> {
  return await notificationsInScope(ctx, userId, scope).order("desc").take(limit);
}

/** Bounded unread read (badge count, mark-all batches) — never scans past `limit` rows. */
export async function takeUnreadByUser(
  ctx: Ctx,
  userId: Id<"users">,
  scope: NotificationScope,
  limit: number
): Promise<Doc<"notifications">[]> {
  return await unreadInScope(ctx, userId, scope).take(limit);
}

/** Newest first; unreadOnly switches to the read-flag index. */
export async function paginateNotificationsByUser(
  ctx: Ctx,
  userId: Id<"users">,
  scope: NotificationScope,
  unreadOnly: boolean,
  paginationOpts: PaginationOptions
): Promise<PaginationResult<Doc<"notifications">>> {
  const rows = unreadOnly ? unreadInScope(ctx, userId, scope) : notificationsInScope(ctx, userId, scope);
  return await rows.order("desc").paginate(paginationOpts);
}

export async function markNotificationRead(ctx: MutationCtx, id: Id<"notifications">): Promise<void> {
  await ctx.db.patch("notifications", id, { read: true, readAt: Date.now() });
}

export async function markNotificationUnread(ctx: MutationCtx, id: Id<"notifications">): Promise<void> {
  await ctx.db.patch("notifications", id, { read: false, readAt: undefined });
}

export async function listNotificationsOlderThan(
  ctx: Ctx,
  cutoff: number,
  limit: number
): Promise<Doc<"notifications">[]> {
  return await ctx.db
    .query("notifications")
    .withIndex("by_creation_time", (q) => q.lt("_creationTime", cutoff))
    .take(limit);
}

export async function deleteNotification(ctx: MutationCtx, id: Id<"notifications">): Promise<void> {
  await ctx.db.delete("notifications", id);
}
