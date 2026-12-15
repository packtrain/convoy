import { Migrations } from "@convex-dev/migrations";
import { components, internal } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import schema from "./schema";
import { mergeThreadStreamMetadata, syncThreadAccess } from "./cli/threads/lib/cliThreadsRepo";
import { toThreadStreamMetadata } from "./lib/contracts/validators";
import { deleteSyncedDoc, readSyncedDoc } from "./lib/collaboration/sync";
import { artifactContentCodec } from "./lib/contracts/taskDescription";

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

/** OS-2991: copy each taskArtifacts row into artifacts and artifactContents, under a new ID, and repoint its comments. */
export const moveTaskArtifacts = migrations.define({
  table: "taskArtifacts",
  migrateOne: async (ctx, old) => {
    if (old.migratedTo) return;
    const task = await ctx.db.get("tasks", old.taskId);
    if (!task) return;
    const { _id, _creationTime, content, contentType = "markdown", migratedTo, ...fields } = old;
    void _creationTime;
    void migratedTo;
    const artifactId = await ctx.db.insert("artifacts", { ...fields, projectId: task.projectId, contentType });
    // The live doc can be ahead of the read copy; the new artifact starts a fresh one from the body.
    const codec = artifactContentCodec();
    const live = contentType === "markdown" ? await readSyncedDoc(ctx, _id, codec.schema) : null;
    await ctx.db.insert("artifactContents", { artifactId, content: live ? codec.serialize(live) : content });
    if (live) await deleteSyncedDoc(ctx, _id);
    const comments = await ctx.db
      .query("artifactComments")
      .withIndex("by_artifact_and_createdAt", (q) => q.eq("artifactId", _id))
      .collect();
    for (const comment of comments) await ctx.db.patch("artifactComments", comment._id, { artifactId });
    return { migratedTo: artifactId };
  },
});

/** OS-2991: point check results at the artifact moveTaskArtifacts made; one with no copy loses its artifact. */
export const repointCheckResultArtifacts = migrations.define({
  table: "checkResults",
  migrateOne: async (ctx, result) => {
    const oldId = result.artifactId && ctx.db.normalizeId("taskArtifacts", result.artifactId);
    if (!oldId) return;
    return { artifactId: (await ctx.db.get("taskArtifacts", oldId))?.migratedTo };
  },
});

const RUN_ALL = [
  internal.migrations.backfillThreadAccess,
  internal.migrations.moveThreadStreamMetadata,
  internal.migrations.moveTaskArtifacts,
  internal.migrations.repointCheckResultArtifacts,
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
