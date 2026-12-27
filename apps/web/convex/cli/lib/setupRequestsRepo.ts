import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";

type Ctx = QueryCtx | MutationCtx;

/** One request per environment, project and user: its projects on a user environment, its projects' members on a team one. */
const MAX_REQUESTS = 512;

export async function getSetupRequestById(ctx: Ctx, requestId: Id<"setupRequests">): Promise<Doc<"setupRequests"> | null> {
  return ctx.db.get("setupRequests", requestId);
}

export async function findSetupRequest(ctx: Ctx, environmentId: Id<"environments">, projectId: Id<"projects">, userId: Id<"users">): Promise<Doc<"setupRequests"> | null> {
  return ctx.db
    .query("setupRequests")
    .withIndex("by_environmentId_and_projectId_and_userId", (q) => q.eq("environmentId", environmentId).eq("projectId", projectId).eq("userId", userId))
    .first();
}

export async function listSetupRequestsByEnvironment(ctx: Ctx, environmentId: Id<"environments">): Promise<Doc<"setupRequests">[]> {
  return ctx.db
    .query("setupRequests")
    .withIndex("by_environmentId_and_projectId_and_userId", (q) => q.eq("environmentId", environmentId))
    .take(MAX_REQUESTS);
}

export async function listSetupRequestsByStatus(ctx: Ctx, environmentId: Id<"environments">, status: Doc<"setupRequests">["status"]): Promise<Doc<"setupRequests">[]> {
  return ctx.db
    .query("setupRequests")
    .withIndex("by_environmentId_and_status", (q) => q.eq("environmentId", environmentId).eq("status", status))
    .take(MAX_REQUESTS);
}

export async function listSetupRequestsByUserAndProject(ctx: Ctx, userId: Id<"users">, projectId: Id<"projects">): Promise<Doc<"setupRequests">[]> {
  return ctx.db
    .query("setupRequests")
    .withIndex("by_userId_and_projectId", (q) => q.eq("userId", userId).eq("projectId", projectId))
    .take(MAX_REQUESTS);
}

export async function listSetupRequestsByUser(ctx: Ctx, userId: Id<"users">): Promise<Doc<"setupRequests">[]> {
  return ctx.db
    .query("setupRequests")
    .withIndex("by_userId_and_projectId", (q) => q.eq("userId", userId))
    .take(MAX_REQUESTS);
}

export async function insertSetupRequest(
  ctx: MutationCtx,
  props: Pick<Doc<"setupRequests">, "environmentId" | "userId" | "projectId" | "profileKey" | "folder" | "source" | "cloneUrl" | "executionKind">
): Promise<Id<"setupRequests">> {
  return ctx.db.insert("setupRequests", { ...props, status: "pending" });
}

export async function patchSetupRequest(
  ctx: MutationCtx,
  requestId: Id<"setupRequests">,
  patch: Partial<Pick<Doc<"setupRequests">, "profileKey" | "folder" | "source" | "cloneUrl" | "status" | "error" | "workerKeyId">>
): Promise<void> {
  await ctx.db.patch("setupRequests", requestId, patch);
}

/** A request that brings a disconnected Desktop project back; one for another folder, or that failed, does not. */
export function isReconnect(request: Doc<"setupRequests"> | null): boolean {
  return request?.source === "managed" && request.status === "pending";
}

export async function deleteSetupRequest(ctx: MutationCtx, requestId: Id<"setupRequests">): Promise<void> {
  await ctx.db.delete("setupRequests", requestId);
}
