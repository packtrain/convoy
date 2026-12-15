import { Migrations } from "@convex-dev/migrations";
import { components, internal } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import schema from "./schema";
import { insertHeartbeat } from "./cli/lib/cliSessionsRepo";
import { ONLINE_THRESHOLD_MS } from "./cli/lib/constants";
import {
  getAgentThreadWorkByThread,
  insertAgentThreadWork,
  replaceAgentThreadWork,
} from "./tasks/lib/agentThreadWorkRepo";
import {
  extendThreadClaimLease,
  getThreadById,
  getThreadClaimLeaseExpiresAt,
  getThreadCodexUsageCursor,
  mergeThreadStreamMetadata,
  setThreadCodexUsageCursor,
  syncThreadAccess,
} from "./cli/threads/lib/cliThreadsRepo";
import { toThreadStreamMetadata } from "./lib/contracts/validators";

/** Define data migrations here with `migrations.define` and list them in `runAll`. */
export const migrations = new Migrations<DataModel, typeof schema>(components.migrations, {
  internalMutation,
  schema,
});

/**
 * OS-2579: move `tasks.agentThreadWork` arrays into the `agentThreadWork` table,
 * skipping threads deleted or moved since. A row synced after the deploy keeps its
 * fresher status; the legacy snapshots (source, createdAt, names) win, since the
 * sync could only guess them. Back in `runAll` for installs that never ran it (OS-2995).
 */
export const moveAgentThreadWorkToTable = migrations.define({
  table: "tasks",
  migrateOne: async (ctx, task) => {
    if (task.agentThreadWork === undefined) {
      return;
    }
    for (const legacy of task.agentThreadWork) {
      // A thread deleted or moved since the deploy already dropped or moved its row.
      const thread = await getThreadById(ctx, legacy.threadId);
      if (!thread || thread.isDeleted || thread.associatedTaskId !== task._id) {
        continue;
      }
      const snapshot = { ...legacy, createdAt: legacy.createdAt ?? legacy.updatedAt };
      const row = await getAgentThreadWorkByThread(ctx, legacy.threadId);
      if (!row) {
        await insertAgentThreadWork(ctx, { ...snapshot, projectId: task.projectId, taskId: task._id });
      } else if (row.taskId === task._id) {
        const { _id, _creationTime, ...current } = row;
        void _creationTime;
        await replaceAgentThreadWork(ctx, _id, {
          ...current,
          source: snapshot.source,
          createdAt: snapshot.createdAt,
          userName: snapshot.userName,
          ...(snapshot.agentName !== undefined ? { agentName: snapshot.agentName } : {}),
        });
      }
    }
    return { agentThreadWork: undefined };
  },
});

/**
 * OS-2549: legacy sessions predate stored online state. A fresh one moves its heartbeat into
 * `cliSessionHeartbeats` and goes online; a stale one goes offline as of its last heartbeat, so
 * the sweep deletes it. Clears the legacy `lastHeartbeatAt` so a follow-up can drop the field.
 */
export const migrateLegacySessionHeartbeats = migrations.define({
  table: "cliSessions",
  migrateOne: async (ctx, session) => {
    if (session.isOnline !== undefined) {
      return session.lastHeartbeatAt === undefined ? undefined : { lastHeartbeatAt: undefined };
    }
    const lastHeartbeatAt = session.lastHeartbeatAt ?? session.startedAt;
    if (lastHeartbeatAt > Date.now() - ONLINE_THRESHOLD_MS) {
      await insertHeartbeat(ctx, session._id, lastHeartbeatAt);
      return { isOnline: true, lastHeartbeatAt: undefined };
    }
    return { isOnline: false, offlineAt: lastHeartbeatAt, lastHeartbeatAt: undefined };
  },
});

/**
 * OS-2550: move a live claim's lease and the Codex usage cursor off `cliThreads` into their own
 * rows, and clear the legacy fields so a follow-up can drop them. An unclaimed thread's lease is dropped.
 */
export const moveThreadClaimLeases = migrations.define({
  table: "cliThreads",
  migrateOne: async (ctx, thread) => {
    if (thread.claimedAt === undefined && thread.claimLeaseExpiresAt === undefined && thread.codexUsageCursor === undefined) {
      return undefined;
    }
    // Both getters prefer an existing row, so a renewal made since the deploy is kept.
    const expiresAt = await getThreadClaimLeaseExpiresAt(ctx, thread);
    if (thread.claimedBySessionId && expiresAt !== undefined) {
      await extendThreadClaimLease(ctx, thread._id, expiresAt);
    }
    const cursor = await getThreadCodexUsageCursor(ctx, thread);
    if (cursor) {
      await setThreadCodexUsageCursor(ctx, thread._id, cursor);
    }
    return { claimedAt: undefined, claimLeaseExpiresAt: undefined, codexUsageCursor: undefined };
  },
});

/** OS-2615: give every thread its `cliThreadAccess` row; readers fall back to the thread row until then. */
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
  internal.migrations.moveAgentThreadWorkToTable,
  internal.migrations.migrateLegacySessionHeartbeats,
  internal.migrations.moveThreadClaimLeases,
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
