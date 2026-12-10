import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { AGENT_MEMORY_PATH } from "./normalize";

type Ctx = QueryCtx | MutationCtx;

export async function getProjectAgentFileByPath(
  ctx: Ctx,
  projectAgentId: Id<"projectAgents">,
  path: string
): Promise<Doc<"agentFiles"> | null> {
  return ctx.db
    .query("agentFiles")
    .withIndex("by_projectAgentId_and_path", (q) => q.eq("projectAgentId", projectAgentId).eq("path", path))
    .unique();
}

export async function getProjectAgentMemory(ctx: Ctx, projectAgentId: Id<"projectAgents">): Promise<Doc<"agentFiles"> | null> {
  return getProjectAgentFileByPath(ctx, projectAgentId, AGENT_MEMORY_PATH);
}

export async function upsertProjectAgentFile(
  ctx: MutationCtx,
  existing: Doc<"agentFiles"> | null,
  file: Pick<Doc<"agentFiles">, "projectAgentId" | "path" | "content" | "updatedBy" | "updatedAttribution">
): Promise<void> {
  const row = { ...file, updatedAt: Date.now() };
  if (existing) {
    await ctx.db.replace("agentFiles", existing._id, row);
  } else {
    await ctx.db.insert("agentFiles", row);
  }
}
