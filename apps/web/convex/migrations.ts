import { Migrations } from "@convex-dev/migrations";
import { components, internal } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import schema from "./schema";
import { mergeThreadStreamMetadata, syncThreadAccess } from "./cli/threads/lib/cliThreadsRepo";
import { toThreadStreamMetadata } from "./lib/contracts/validators";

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

const RUN_ALL = [
  internal.migrations.backfillThreadAccess,
  internal.migrations.moveThreadStreamMetadata,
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
