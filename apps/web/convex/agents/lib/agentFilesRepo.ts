import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { ThreadAgentFiles } from "../../lib/contracts/agentFiles";
import { AGENT_MEMORY_PATH, AGENT_SOUL_PATH } from "./normalize";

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

/** The files every thread's prompt carries; empty ones are left out (docs/specs/agent-files.md#snapshot). */
export async function getProjectAgentPromptFiles(ctx: Ctx, projectAgentId: Id<"projectAgents">): Promise<Omit<ThreadAgentFiles, "agentName">> {
  const [soul, memory] = await Promise.all([AGENT_SOUL_PATH, AGENT_MEMORY_PATH].map((path) => getProjectAgentFileByPath(ctx, projectAgentId, path)));
  const nonEmpty = (row: Doc<"agentFiles"> | null) => (row?.content.trim() ? row.content : undefined);
  return { soul: nonEmpty(soul), memory: nonEmpty(memory) };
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
