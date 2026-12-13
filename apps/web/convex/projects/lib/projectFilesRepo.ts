import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";

export async function insertProjectFile(
  ctx: MutationCtx,
  row: Omit<Doc<"projectFiles">, "_id" | "_creationTime" | "createdAt">
): Promise<Id<"projectFiles">> {
  return ctx.db.insert("projectFiles", { ...row, createdAt: Date.now() });
}

/** The file behind a `/files/<id>` link; null for an ID that isn't one. */
export async function getProjectFileByUnsafeId(ctx: QueryCtx, fileId: string): Promise<Doc<"projectFiles"> | null> {
  const id = ctx.db.normalizeId("projectFiles", fileId);
  return id ? ctx.db.get("projectFiles", id) : null;
}
