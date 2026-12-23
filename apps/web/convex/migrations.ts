import { Migrations } from "@convex-dev/migrations";
import { components, internal } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import schema from "./schema";
import { mergeThreadStreamMetadata, syncThreadAccess } from "./cli/threads/lib/cliThreadsRepo";
import { toThreadStreamMetadata } from "./lib/contracts/validators";
import { isClosedStatus } from "@/lib/tasks/status-policy";
import { readDerivedArtifactPreview } from "./artifacts/lib/artifactsRepo";

/** Define data migrations here with `migrations.define` and list them in `runAll`. */
export const migrations = new Migrations<DataModel, typeof schema>(components.migrations, {
  internalMutation,
  schema,
});

/** OS-2615: give every thread its `cliThreadAccess` row. Kept in `runAll` to repair missing rows. */
export const backfillThreadAccess = migrations.define({
  table: "cliThreads",
  migrateOne: async (ctx, thread) => {
    await syncThreadAccess(ctx, thread._id);
  },
});

/** OS-2624: move stream-folded `metadata` into `cliThreadStreamMetadata`, leaving only `cli` on the thread. */
export const moveThreadStreamMetadata = migrations.define({
  table: "cliThreads",
  migrateOne: async (ctx, thread) => {
    if (Object.keys(toThreadStreamMetadata(thread.metadata)).length === 0) {
      return undefined;
    }
    // Seeds a row from the legacy fields only when none exists; an existing row is newer.
    await mergeThreadStreamMetadata(ctx, thread, () => ({}));
    return { metadata: thread.metadata?.cli ? { cli: thread.metadata.cli } : undefined };
  },
});

/** OS-2860: derive `preview` for Markdown artifacts saved before previews existed. */
export const backfillArtifactPreviews = migrations.define({
  table: "artifacts",
  // Each row reads its whole body (up to 1 MiB), so small batches keep a batch inside the read limit.
  batchSize: 8,
  migrateOne: async (ctx, artifact) => {
    if (artifact.contentType !== "markdown" || artifact.preview !== undefined) return undefined;
    return { preview: await readDerivedArtifactPreview(ctx, artifact) };
  },
});

/** OS-2860: copy each comment's project from its artifact, the permission anchor that replaces `taskId`. */
export const backfillArtifactCommentProjects = migrations.define({
  table: "artifactComments",
  // A comment holds its full selection and body, so batches stay small too.
  batchSize: 8,
  migrateOne: async (ctx, comment) => {
    if (comment.projectId !== undefined) return undefined;
    const artifact = await ctx.db.get("artifacts", comment.artifactId);
    return artifact ? { projectId: artifact.projectId } : undefined;
  },
});

/** OS-922: start the auto-archive timer of tasks closed before it existed. No `closedAt` means no known date, so no timer. */
export const backfillAutoArchiveFrom = migrations.define({
  table: "tasks",
  // A task can be close to 1 MiB and is read twice, so 7 fit in the 16 MiB a transaction may read.
  batchSize: 7,
  migrateOne: async (_ctx, task) => {
    if (task.autoArchiveFrom !== undefined || task.closedAt === undefined || !isClosedStatus(task.status)) return undefined;
    return { autoArchiveFrom: task.closedAt };
  },
});

const RUN_ALL = [
  internal.migrations.backfillThreadAccess,
  internal.migrations.moveThreadStreamMetadata,
  internal.migrations.backfillArtifactPreviews,
  internal.migrations.backfillArtifactCommentProjects,
  internal.migrations.backfillAutoArchiveFrom,
];

/** Every deploy calls this (docs/specs/automatic-migrations.md). An empty list throws, so keep one entry. */
export const runAll = migrations.runner(RUN_ALL);

/** The state of each `runAll` migration, in order; one not started yet is `unknown`. `start.sh` waits on it. */
export const runAllStatus = internalQuery({
  args: {},
  returns: v.array(
    v.object({
      name: v.string(),
      isDone: v.boolean(),
      state: v.union(
        v.literal("inProgress"),
        v.literal("success"),
        v.literal("failed"),
        v.literal("canceled"),
        v.literal("unknown"),
      ),
      processed: v.number(),
      error: v.optional(v.string()),
    }),
  ),
  handler: async (ctx) => {
    const statuses = await migrations.getStatus(ctx, { migrations: RUN_ALL });
    return statuses.map(({ name, isDone, state, processed, error }) => ({ name, isDone, state, processed, error }));
  },
});
