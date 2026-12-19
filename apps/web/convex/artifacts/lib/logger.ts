import type { MutationCtx } from "../../_generated/server";
import { internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import type { Attribution } from "../../lib/contracts/attribution";

type Entry = { taskId: Id<"tasks">; userId: Id<"users">; attribution?: Attribution; artifactId: Id<"artifacts">; fileName: string };
type EventType = "artifact_added" | "artifact_updated" | "artifact_removed";

/** Logs an artifact change on its task's activity feed. */
export async function logArtifactActivity(ctx: MutationCtx, eventType: EventType, { taskId, userId, attribution, artifactId, fileName }: Entry) {
  await ctx.scheduler.runAfter(0, internal.tasks.activity.logActivity, {
    taskId,
    userId,
    attribution,
    eventType,
    changeDetails: { type: "artifact", fileName, artifactId },
  });
}
