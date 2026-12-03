import type { Doc, Id } from "../../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../../_generated/server";
import type { WithoutSystemFields } from "convex/server";

type Ctx = QueryCtx | MutationCtx;

export type RecurrenceInsertFields = Omit<WithoutSystemFields<Doc<"taskRecurrences">>, "createdAt" | "updatedAt">;
export type RecurrencePatch = Partial<Omit<RecurrenceInsertFields, "projectId" | "taskId">>;

export async function getRecurrenceByTaskId(ctx: Ctx, taskId: Id<"tasks">): Promise<Doc<"taskRecurrences"> | null> {
  return ctx.db
    .query("taskRecurrences")
    .withIndex("by_taskId", (q) => q.eq("taskId", taskId))
    .unique();
}

export async function insertRecurrence(ctx: MutationCtx, fields: RecurrenceInsertFields): Promise<Id<"taskRecurrences">> {
  const now = Date.now();
  return ctx.db.insert("taskRecurrences", { ...fields, createdAt: now, updatedAt: now });
}

/** Stamps `updatedAt`. */
export async function patchRecurrence(ctx: MutationCtx, id: Id<"taskRecurrences">, patch: RecurrencePatch): Promise<void> {
  await ctx.db.patch("taskRecurrences", id, { ...patch, updatedAt: Date.now() });
}

export async function deleteRecurrence(ctx: MutationCtx, id: Id<"taskRecurrences">): Promise<void> {
  await ctx.db.delete("taskRecurrences", id);
}

/** For a task's hard delete. */
export async function deleteRecurrenceByTaskId(ctx: MutationCtx, taskId: Id<"tasks">): Promise<void> {
  const row = await getRecurrenceByTaskId(ctx, taskId);
  if (row) await deleteRecurrence(ctx, row._id);
}
