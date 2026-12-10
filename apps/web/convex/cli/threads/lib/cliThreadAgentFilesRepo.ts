import type { Id } from "../../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../../_generated/server";
import type { ThreadAgentFiles } from "../../../lib/contracts/agentFiles";

export async function getThreadAgentFiles(ctx: QueryCtx | MutationCtx, threadId: Id<"cliThreads">): Promise<ThreadAgentFiles | null> {
  const row = await ctx.db
    .query("cliThreadAgentFiles")
    .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
    .unique();
  return row ? { agentName: row.agentName, memory: row.memory } : null;
}

export async function insertThreadAgentFiles(ctx: MutationCtx, threadId: Id<"cliThreads">, snapshot: ThreadAgentFiles): Promise<void> {
  await ctx.db.insert("cliThreadAgentFiles", { threadId, ...snapshot });
}
