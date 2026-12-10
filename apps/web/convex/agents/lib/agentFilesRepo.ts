import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { ThreadAgentFiles } from "../../lib/contracts/agentFiles";
import { AGENT_MEMORY_PATH, AGENT_SOUL_PATH, MAX_AGENT_FILES, isReservedAgentFilePath, withHeading } from "./normalize";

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

// ponytail: thread creation, list and every write read all of an agent's content (≤1 MB); a per-file summary table if bandwidth shows it.
/** All of an agent's files, by path. One row past the cap is read, so a set that ever overflows fails the next write's count check. */
export async function listProjectAgentFiles(ctx: Ctx, projectAgentId: Id<"projectAgents">): Promise<Doc<"agentFiles">[]> {
  return ctx.db
    .query("agentFiles")
    .withIndex("by_projectAgentId_and_path", (q) => q.eq("projectAgentId", projectAgentId))
    .take(MAX_AGENT_FILES + 1);
}

/** Soul and memory in full, other files as a list; empty parts are left out (docs/specs/agent-files.md#snapshot). */
export async function getProjectAgentPromptFiles(ctx: Ctx, projectAgentId: Id<"projectAgents">): Promise<Omit<ThreadAgentFiles, "agentName">> {
  const rows = await listProjectAgentFiles(ctx, projectAgentId);
  const nonEmpty = (path: string) => {
    const content = rows.find((row) => row.path === path)?.content;
    return content?.trim() ? content : undefined;
  };
  const files = rows.filter((row) => !isReservedAgentFilePath(row.path)).map((row) => withHeading(row.path, row.content));
  return { soul: nonEmpty(AGENT_SOUL_PATH), memory: nonEmpty(AGENT_MEMORY_PATH), ...(files.length > 0 && { files }) };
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

export async function deleteProjectAgentFile(ctx: MutationCtx, row: Doc<"agentFiles">): Promise<void> {
  await ctx.db.delete("agentFiles", row._id);
}
