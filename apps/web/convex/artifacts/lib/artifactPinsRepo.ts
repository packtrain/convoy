import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";

type Ctx = QueryCtx | MutationCtx;

export const MAX_PINNED_ARTIFACTS = 20;

/** The project's pins, oldest first, at most `limit` (docs/specs/project-artifacts.md#pins). */
export async function listArtifactPinsByProject(ctx: Ctx, projectId: Id<"projects">, limit: number): Promise<Doc<"artifactPins">[]> {
  return ctx.db
    .query("artifactPins")
    .withIndex("by_project_and_pinnedAt", (q) => q.eq("projectId", projectId))
    .take(limit);
}

export async function getArtifactPin(ctx: Ctx, artifactId: Id<"artifacts">): Promise<Doc<"artifactPins"> | null> {
  return ctx.db
    .query("artifactPins")
    .withIndex("by_artifact", (q) => q.eq("artifactId", artifactId))
    .unique();
}

async function insertArtifactPin(ctx: MutationCtx, artifact: Doc<"artifacts">, userId: Id<"users">): Promise<void> {
  await ctx.db.insert("artifactPins", {
    projectId: artifact.projectId,
    artifactId: artifact._id,
    name: artifact.name,
    contentType: artifact.contentType,
    pinnedAt: Date.now(),
    pinnedBy: userId,
  });
}

/** Pins a Team project artifact, unless it is pinned. False when the project has no room for another pin. */
export async function addArtifactPin(ctx: MutationCtx, artifact: Doc<"artifacts">, userId: Id<"users">): Promise<boolean> {
  if (await getArtifactPin(ctx, artifact._id)) return true;
  if ((await listArtifactPinsByProject(ctx, artifact.projectId, MAX_PINNED_ARTIFACTS)).length >= MAX_PINNED_ARTIFACTS) return false;
  await insertArtifactPin(ctx, artifact, userId);
  return true;
}

/** Unpins: on request, and when the artifact goes private, into a task, or away. */
export async function deleteArtifactPin(ctx: MutationCtx, artifactId: Id<"artifacts">): Promise<void> {
  const pin = await getArtifactPin(ctx, artifactId);
  if (pin) await ctx.db.delete("artifactPins", pin._id);
}

/** Keeps the pin's copy of the name in step with a rename. */
export async function renameArtifactPin(ctx: MutationCtx, artifactId: Id<"artifacts">, name: string): Promise<void> {
  const pin = await getArtifactPin(ctx, artifactId);
  if (pin && pin.name !== name) await ctx.db.patch("artifactPins", pin._id, { name });
}
