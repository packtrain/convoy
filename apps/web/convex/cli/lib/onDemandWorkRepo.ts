import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";

type WorkSourceId = Doc<"onDemandWork">["sourceId"];

/** Projects one service hosts at most (its worker limit). */
const MAX_WAITING_PROFILES = 128;

/** One repair reads at most this many rows; the next one goes on. */
const REPAIR_ROWS = 1024;

/**
 * A thread, precheck or operation became runnable: in the same transaction, its on-demand profile gets a work row.
 * Any other profile writes nothing. Spec: docs/specs/cli-user-environments.md#on-demand-projects
 */
export async function addOnDemandWork(ctx: MutationCtx, sourceId: WorkSourceId, profileId: Id<"cliProfiles">): Promise<void> {
  const profile = await ctx.db.get("cliProfiles", profileId);
  if (!profile?.onDemand || !profile.environmentId || profile.isDeleted || await findWork(ctx, sourceId)) return;
  await ctx.db.insert("onDemandWork", { environmentId: profile.environmentId, instanceId: profile.onDemand.instanceId, profileId, projectId: profile.projectId, sourceId });
}

/** Claimed, held, settled or deleted: nothing waits for a worker there now. */
export async function removeOnDemandWork(ctx: MutationCtx, sourceId: WorkSourceId): Promise<void> {
  const row = await findWork(ctx, sourceId);
  if (row) await ctx.db.delete("onDemandWork", row._id);
}

function findWork(ctx: QueryCtx, sourceId: WorkSourceId) {
  return ctx.db.query("onDemandWork").withIndex("by_sourceId", (q) => q.eq("sourceId", sourceId)).unique();
}

/**
 * A row a queue change missed would keep the worker awake, or asleep, for good: adds rows for these items and, when they
 * are all that waits, drops the others. Rows an earlier service left move to `instanceId`, which publishes the profile now.
 */
export async function repairOnDemandWork(ctx: MutationCtx, { profileId, instanceId }: Pick<Doc<"onDemandWork">, "profileId" | "instanceId">, sourceIds: WorkSourceId[], complete: boolean): Promise<void> {
  const waiting = new Set(sourceIds);
  const rows = ctx.db.query("onDemandWork").withIndex("by_profileId", (q) => q.eq("profileId", profileId));
  for (const row of await rows.take(REPAIR_ROWS)) {
    if (!waiting.delete(row.sourceId) && complete) await ctx.db.delete("onDemandWork", row._id);
    else if (row.instanceId !== instanceId) await ctx.db.patch("onDemandWork", row._id, { instanceId });
  }
  for (const sourceId of waiting) await addOnDemandWork(ctx, sourceId, profileId);
}

function listWorkByProfile(ctx: QueryCtx, profileId: Id<"cliProfiles">) {
  return ctx.db.query("onDemandWork").withIndex("by_profileId", (q) => q.eq("profileId", profileId)).collect();
}

export async function deleteOnDemandWorkByProfile(ctx: MutationCtx, profileId: Id<"cliProfiles">): Promise<void> {
  for (const row of await listWorkByProfile(ctx, profileId)) {
    await ctx.db.delete("onDemandWork", row._id);
  }
}

/** The oldest row of each profile with work for this service: one indexed read per profile, however much it queued. */
export async function listOldestOnDemandWork(ctx: QueryCtx, environmentId: Id<"environments">, instanceId: string): Promise<Doc<"onDemandWork">[]> {
  const rows: Doc<"onDemandWork">[] = [];
  while (rows.length < MAX_WAITING_PROFILES) {
    const last = rows.at(-1)?.profileId;
    const next = await ctx.db.query("onDemandWork").withIndex("by_environmentId_and_instanceId_and_profileId", (q) => {
      const own = q.eq("environmentId", environmentId).eq("instanceId", instanceId);
      return last ? own.gt("profileId", last) : own;
    }).first();
    if (!next) break;
    rows.push(next);
  }
  return rows;
}
