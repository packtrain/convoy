import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { ThreadAgentFiles } from "../../lib/contracts/agentFiles";
import type { AgentFileOwner } from "./validators";
import { AGENT_MEMORY_PATH, AGENT_SOUL_PATH, MAX_AGENT_FILES, isReservedAgentFilePath, withHeading } from "./normalize";

type Ctx = QueryCtx | MutationCtx;

/** The owner's rows, or with `path` its one row at that path. */
function queryOwnerFiles(ctx: Ctx, owner: AgentFileOwner, path?: string) {
  return "agentId" in owner
    ? ctx.db
        .query("agentFiles")
        .withIndex("by_agentId_and_path", (q) =>
          path === undefined ? q.eq("agentId", owner.agentId) : q.eq("agentId", owner.agentId).eq("path", path)
        )
    : ctx.db
        .query("agentFiles")
        .withIndex("by_projectAgentId_and_path", (q) =>
          path === undefined ? q.eq("projectAgentId", owner.projectAgentId) : q.eq("projectAgentId", owner.projectAgentId).eq("path", path)
        );
}

export async function getAgentFileByPath(ctx: Ctx, owner: AgentFileOwner, path: string): Promise<Doc<"agentFiles"> | null> {
  return queryOwnerFiles(ctx, owner, path).unique();
}

// ponytail: thread creation, list and every write read all of an agent's content (≤1 MB); a per-file summary table if bandwidth shows it.
/** All of an owner's files, by path. One row past the cap is read, so a set that ever overflows fails the next write's count check. */
export async function listAgentFiles(ctx: Ctx, owner: AgentFileOwner): Promise<Doc<"agentFiles">[]> {
  return queryOwnerFiles(ctx, owner).take(MAX_AGENT_FILES + 1);
}

/** Soul and memory in full, other files as a list; empty parts are left out (docs/specs/agent-files.md#snapshot). */
export async function getProjectAgentPromptFiles(ctx: Ctx, projectAgentId: Id<"projectAgents">): Promise<Omit<ThreadAgentFiles, "agentName">> {
  const rows = await listAgentFiles(ctx, { projectAgentId });
  const nonEmpty = (path: string) => {
    const content = rows.find((row) => row.path === path)?.content;
    return content?.trim() ? content : undefined;
  };
  const files = rows.filter((row) => !isReservedAgentFilePath(row.path)).map((row) => withHeading(row.path, row.content));
  return { soul: nonEmpty(AGENT_SOUL_PATH), memory: nonEmpty(AGENT_MEMORY_PATH), ...(files.length > 0 && { files }) };
}

export async function upsertAgentFile(
  ctx: MutationCtx,
  existing: Doc<"agentFiles"> | null,
  owner: AgentFileOwner,
  file: Pick<Doc<"agentFiles">, "path" | "content" | "updatedBy" | "updatedAttribution">
): Promise<void> {
  const row = { ...owner, ...file, updatedAt: Date.now() };
  if (existing) {
    await ctx.db.replace("agentFiles", existing._id, row);
  } else {
    await ctx.db.insert("agentFiles", row);
  }
}

export async function deleteAgentFile(ctx: MutationCtx, row: Doc<"agentFiles">): Promise<void> {
  await ctx.db.delete("agentFiles", row._id);
}
