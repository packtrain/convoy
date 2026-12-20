import type { PaginationOptions, PaginationResult } from "convex/server";
import { internal } from "../../_generated/api";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import type { Attribution } from "../../lib/contracts/attribution";
import type { ArtifactVersionReason } from "./validators";

type Ctx = QueryCtx | MutationCtx;

/** A person's saves inside this window of their version's start collapse into it (docs/specs/project-artifacts.md#versions). */
export const ARTIFACT_VERSION_SESSION_MS = 10 * 60_000;

export async function getArtifactVersionById(ctx: Ctx, versionId: Id<"artifactVersions">): Promise<Doc<"artifactVersions"> | null> {
  return ctx.db.get("artifactVersions", versionId);
}

/** The newest version: the artifact's current content. */
export async function getLatestArtifactVersion(ctx: Ctx, artifactId: Id<"artifacts">): Promise<Doc<"artifactVersions"> | null> {
  return ctx.db
    .query("artifactVersions")
    .withIndex("by_artifact_and_createdAt", (q) => q.eq("artifactId", artifactId))
    .order("desc")
    .first();
}

export async function paginateArtifactVersions(
  ctx: Ctx,
  artifactId: Id<"artifacts">,
  paginationOpts: PaginationOptions
): Promise<PaginationResult<Doc<"artifactVersions">>> {
  return ctx.db
    .query("artifactVersions")
    .withIndex("by_artifact_and_createdAt", (q) => q.eq("artifactId", artifactId))
    .order("desc")
    .paginate(paginationOpts);
}

function getVersionContentRow(ctx: Ctx, versionId: Id<"artifactVersions">) {
  return ctx.db
    .query("artifactVersionContents")
    .withIndex("by_version", (q) => q.eq("versionId", versionId))
    .unique();
}

/** A closed version's body; null when it has none. The current (newest) version never has one: read the artifact. */
export async function readClosedVersionContent(ctx: Ctx, versionId: Id<"artifactVersions">): Promise<string | null> {
  return (await getVersionContentRow(ctx, versionId))?.content ?? null;
}

/** Inserts a version; without `content` it is open, the newest, and the artifact holds its content. */
export async function insertArtifactVersion(
  ctx: MutationCtx,
  fields: Omit<Doc<"artifactVersions">, "_id" | "_creationTime">,
  content?: string
): Promise<Id<"artifactVersions">> {
  const versionId = await ctx.db.insert("artifactVersions", fields);
  if (content !== undefined) await ctx.db.insert("artifactVersionContents", { versionId, content });
  return versionId;
}

export type ArtifactContentWrite = {
  userId: Id<"users">;
  attribution?: Attribution;
  reason: ArtifactVersionReason;
  /** The content and name before the write, which the version it closes keeps. */
  previousContent: string;
  /** The read copy before the write: the newest version's content as of the last save. Equal to `previousContent`
   * unless typing no save covered moved the live doc past it. */
  readCopy: string;
  previousName: string;
  /** The name after the write. */
  name: string;
};

/**
 * Records a content write. A person's save inside their open session changes nothing; any other write closes the
 * current version with the content it replaced and opens a new one, so an agent write always keeps what it overwrote.
 * Typing no save covered (`previousContent` past `readCopy`) gets a closed `edit` version of its own between them.
 */
export async function recordArtifactVersion(ctx: MutationCtx, artifact: Doc<"artifacts">, write: ArtifactContentWrite): Promise<void> {
  const now = Date.now();
  const latest = await getLatestArtifactVersion(ctx, artifact._id);
  if (
    latest &&
    write.reason === "edit" &&
    latest.reason === "edit" &&
    latest.createdBy === write.userId &&
    now - latest.createdAt < ARTIFACT_VERSION_SESSION_MS
  ) {
    return;
  }
  // Inside a person's open session that typing is likely theirs, so it stays in the session's version.
  const sessionOpen = latest?.reason === "edit" && now - latest.createdAt < ARTIFACT_VERSION_SESSION_MS;
  const missedTyping = write.previousContent !== write.readCopy && !sessionOpen;
  if (latest) {
    await ctx.db.insert("artifactVersionContents", { versionId: latest._id, content: missedTyping ? write.readCopy : write.previousContent });
    if (latest.name !== write.previousName) await ctx.db.patch("artifactVersions", latest._id, { name: write.previousName });
  } else {
    // Saved before versions existed: its last save becomes the first version. Only an agent's write left
    // attribution, so an API-key write outside a thread reads as an edit.
    const fields = {
      artifactId: artifact._id,
      name: write.previousName,
      createdBy: artifact.updatedBy,
      attribution: artifact.updatedAttribution,
      reason: artifact.updatedAttribution ? ("agent" as const) : ("edit" as const),
      createdAt: artifact.updatedAt,
    };
    await insertArtifactVersion(ctx, fields, write.readCopy);
  }
  // ponytail: credited to this write's member; the steps' own authors would need the sync component's client IDs.
  if (missedTyping) {
    const fields = { artifactId: artifact._id, name: write.previousName, createdBy: write.userId, reason: "edit" as const, createdAt: now };
    await insertArtifactVersion(ctx, fields, write.previousContent);
  }
  await insertArtifactVersion(ctx, {
    artifactId: artifact._id,
    name: write.name,
    createdBy: write.userId,
    attribution: write.attribution,
    reason: write.reason,
    createdAt: now,
  });
}

// Bodies are up to 1 MB each, so a batch stays well under a transaction's read limit.
const DELETE_BATCH_SIZE = 8;

/** Deletes a batch of a deleted artifact's versions and their bodies; true when none are left. */
export async function deleteArtifactVersionsBatch(ctx: MutationCtx, artifactId: Id<"artifacts">): Promise<boolean> {
  const versions = await ctx.db
    .query("artifactVersions")
    .withIndex("by_artifact_and_createdAt", (q) => q.eq("artifactId", artifactId))
    .take(DELETE_BATCH_SIZE);
  for (const version of versions) {
    const body = await getVersionContentRow(ctx, version._id);
    if (body) await ctx.db.delete("artifactVersionContents", body._id);
    await ctx.db.delete("artifactVersions", version._id);
  }
  return versions.length < DELETE_BATCH_SIZE;
}

/** A deleted artifact's history goes in scheduled batches: a long one can't fit one transaction's reads. */
export async function scheduleArtifactVersionsDelete(ctx: MutationCtx, artifactId: Id<"artifacts">): Promise<void> {
  await ctx.scheduler.runAfter(0, internal.artifacts.artifacts.deleteArtifactVersions, { artifactId });
}
