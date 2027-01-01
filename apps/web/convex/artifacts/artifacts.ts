import { ConvexError, v } from "convex/values";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { internalMutation, mutation, query } from "../_generated/server";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { AGENT, getAuthenticatedAccess, getOptionalAuthenticatedAccess, getOptionalAuthenticatedUser } from "../lib/access/auth";
import { filterProjectsByAccess, hasProjectAccess, requireAuthorizedProject } from "../lib/access/permissions";
import { getOrgMembership } from "../lib/accessRepo";
import { listUnarchivedProjectsByOrganization } from "../projects/lib/projectsRepo";
import { ProjectPermission } from "../../lib/authz/permissions";
import { exactReplace } from "../lib/shared/strings";
import { editSyncedDocMarkdown } from "../lib/collaboration/sync";
import { ensure } from "../lib/shared/ensure";
import { buildPatch, mapClearable, mapDefined } from "../lib/shared/patch";
import { logArtifactActivity } from "./lib/logger";
import { attributionTokenArgs, verifyThreadContext } from "../lib/access/threadContext";
import { attributionValidator, type Attribution } from "../lib/contracts/attribution";
import { getThreadAccess } from "../cli/threads/lib/cliThreadsRepo";
import { getActiveTaskById, getTaskById, patchTask, transferTaskResourceCount } from "../tasks/lib/tasksRepo";
import {
  deleteArtifact,
  getArtifactById,
  insertArtifact,
  listArtifactsByTaskNewestFirst,
  moveArtifact,
  normalizeArtifactId,
  paginateProjectArtifacts,
  readArtifactContent,
  readArtifactMarkdown,
  readArtifactVersion,
  setArtifactFolder,
  setArtifactVisibility,
  toArtifactFileName,
  updateArtifact,
  type TaskArtifactPatch,
} from "./lib/artifactsRepo";
import { artifactContentCodec } from "../lib/contracts/taskDescription";
import {
  ensureNoNewDataImage,
  normalizeArtifactName,
  normalizeArtifactPreview,
  normalizeArtifactRunId,
  normalizeArtifactSearch,
} from "./lib/normalize";
import {
  artifactContentTypeValidator,
  artifactFolderRefValidator,
  artifactListSortValidator,
  artifactOwnerFilterValidator,
  artifactVersionValidator,
  artifactVisibilityValidator,
  canHaveLiveDoc,
  pinnedArtifactsEntryValidator,
  taskArtifactSummaryValidator,
  taskArtifactValidator,
  toTaskArtifact,
  toArtifactFolderRef,
  toArtifactVersion,
  toPinnedArtifact,
  toTaskArtifactSummary,
} from "./lib/validators";
import { exactReplaceResultValidator, type ExactReplaceResult } from "../lib/contracts/validators";
import { errors as taskErrors } from "../tasks/errors";
import { getReadableArtifact, requireArtifactAccess, requireArtifactFolderIn, requireWritableArtifact } from "./lib/permissions";
import { getArtifactFoldersByIds, getVisibleArtifactFolderById, normalizeArtifactFolderId } from "./lib/artifactFoldersRepo";
import { deleteArtifactPin, getArtifactPin, insertArtifactPin, listArtifactPinsByProject } from "./lib/artifactPinsRepo";
import { errors } from "./errors";
import { join } from "../lib/shared/join";
import { getUsersByIds } from "../users/lib/usersRepo";
import {
  deleteArtifactVersionsBatch,
  getArtifactVersionById,
  getLatestArtifactVersion,
  paginateArtifactVersions,
  readClosedVersionContent,
  scheduleArtifactVersionsDelete,
} from "./lib/artifactVersionsRepo";

/**
 * View access: empty/null when unauthenticated, the task is missing or
 * deleted, or the principal lacks TASK_VIEW (access semantics, not errors).
 */
async function getViewableArtifacts(
  ctx: QueryCtx,
  taskId: Id<"tasks">,
  apiKey: string | undefined
): Promise<Doc<"artifacts">[]> {
  const auth = await getOptionalAuthenticatedAccess(ctx, apiKey, AGENT);
  if (!auth) {
    return [];
  }

  const task = await getActiveTaskById(ctx, taskId);
  if (!task) {
    return [];
  }

  const hasAccess = await hasProjectAccess(ctx, auth.principal, task.projectId, ProjectPermission.TASK_VIEW);
  if (!hasAccess) {
    return [];
  }

  return listArtifactsByTaskNewestFirst(ctx, taskId);
}

/** Applies `edit` to the live doc's Markdown and returns the content to store, or null when there is no doc. */
async function editLiveContent(ctx: MutationCtx, artifact: Doc<"artifacts">, edit: (markdown: string) => string) {
  if (!canHaveLiveDoc(artifact)) return null;
  const codec = artifactContentCodec();
  const doc = await editSyncedDocMarkdown(ctx, artifact._id, codec, edit);
  return doc ? codec.serialize(doc) : null;
}

async function getViewableArtifact(
  ctx: QueryCtx,
  artifactId: Id<"artifacts">,
  apiKey: string | undefined,
  { live }: { live: boolean }
): Promise<ReturnType<typeof toTaskArtifact> | null> {
  const auth = await getOptionalAuthenticatedAccess(ctx, apiKey, AGENT);
  if (!auth) {
    return null;
  }

  const artifact = (await getReadableArtifact(ctx, auth.principal, await getArtifactById(ctx, artifactId)))?.artifact;
  if (!artifact) {
    return null;
  }

  const content = live ? await readArtifactMarkdown(ctx, artifact) : await readArtifactContent(ctx, artifact);
  return toTaskArtifact(artifact, content);
}

/** The artifact at one of its versions: that version's name and content. Null when the version is another artifact's. */
async function getViewableArtifactVersion(
  ctx: QueryCtx,
  artifactId: Id<"artifacts">,
  versionId: Id<"artifactVersions">,
  apiKey: string | undefined
) {
  const auth = await getOptionalAuthenticatedAccess(ctx, apiKey);
  const artifact = auth && (await getReadableArtifact(ctx, auth.principal, await getArtifactById(ctx, artifactId)))?.artifact;
  const version = artifact ? await getArtifactVersionById(ctx, versionId) : null;
  if (!artifact || version?.artifactId !== artifactId) return null;
  const read = await readArtifactVersion(ctx, artifact, version);
  if (!read) return null;
  const [author] = await getUsersByIds(ctx, [version.createdBy]);
  return { ...toTaskArtifact(artifact, read.content), name: read.name, version: { ...toArtifactVersion(version, author), name: read.name } };
}

export const listTaskArtifactsByTask = query({
  args: {
    taskId: v.id("tasks"),
    apiKey: v.optional(v.string()),
  },
  returns: v.array(taskArtifactSummaryValidator),
  handler: async (ctx, args) => {
    const artifacts = await getViewableArtifacts(ctx, args.taskId, args.apiKey);
    return artifacts.map(toTaskArtifactSummary);
  },
});

/** The project's own artifacts the caller can see, a page at a time, without content (docs/specs/project-artifacts.md#artifacts-page). */
export const listProjectArtifacts = query({
  args: {
    projectId: v.id("projects"),
    paginationOpts: paginationOptsValidator,
    /** Default `anyone`: the team's artifacts and the caller's private ones. */
    owner: v.optional(artifactOwnerFilterValidator),
    /** Default `updatedAt`, the only one without a `folderId`. A search ignores it. */
    sort: v.optional(artifactListSortValidator),
    contentType: v.optional(artifactContentTypeValidator),
    /** Covers the whole project, whatever `folderId` says. */
    search: v.optional(v.string()),
    /** Adds `folderName` to search results, at a read for each folder they are in. */
    withFolderNames: v.optional(v.boolean()),
    /** Only what is directly in this folder, or at the root for null. Without one, the whole project. */
    folderId: v.optional(v.union(v.string(), v.null())),
    apiKey: v.optional(v.string()),
  },
  returns: paginationResultValidator(taskArtifactSummaryValidator),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    // A string that is no folder ID comes from a bad link, so it lists nothing instead of throwing.
    const folderId = args.folderId == null ? args.folderId : normalizeArtifactFolderId(ctx, args.folderId);
    const isBadFolder = args.folderId != null && folderId === null;
    if (!auth || isBadFolder || !(await hasProjectAccess(ctx, auth.principal, args.projectId, ProjectPermission.TASK_VIEW))) {
      return { page: [], isDone: true, continueCursor: "" };
    }
    const search = normalizeArtifactSearch(args.search);
    const sort = args.sort ?? "updatedAt";
    ensure(search !== undefined || folderId !== undefined || sort === "updatedAt").isTrue(errors.ARTIFACT_SORT_NEEDS_FOLDER);
    const result = await paginateProjectArtifacts(
      ctx,
      {
        projectId: args.projectId,
        folderId,
        userId: auth.user._id,
        owner: args.owner ?? "anyone",
        sort,
        contentType: args.contentType,
        search,
      },
      args.paginationOpts
    );
    if (!search || !args.withFolderNames) return { ...result, page: result.page.map(toTaskArtifactSummary) };
    // Whoever sees a file sees its folder: a private folder holds only its owner's files.
    const page = await join(result.page)
      .on((artifact) => artifact.folderId)
      .with((ids) => getArtifactFoldersByIds(ctx, ids))
      .selectAll((artifact, folder) => ({ ...toTaskArtifactSummary(artifact), ...(folder && { folderName: folder.name }) }));
    return { ...result, page };
  },
});

export const getTaskArtifact = query({
  args: {
    artifactId: v.id("artifacts"),
    /** One of its versions instead of the current content (docs/specs/project-artifacts.md#versions). */
    versionId: v.optional(v.id("artifactVersions")),
    apiKey: v.optional(v.string()),
  },
  returns: v.union(taskArtifactValidator, v.null()),
  handler: async (ctx, args) => {
    if (args.versionId) return await getViewableArtifactVersion(ctx, args.artifactId, args.versionId, args.apiKey);
    return await getViewableArtifact(ctx, args.artifactId, args.apiKey, { live: true });
  },
});

/** An artifact's versions, newest (the current content) first, without content. Empty without read access. */
export const listArtifactVersions = query({
  args: {
    artifactId: v.id("artifacts"),
    paginationOpts: paginationOptsValidator,
    apiKey: v.optional(v.string()),
  },
  returns: paginationResultValidator(artifactVersionValidator),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    const readable = auth && (await getReadableArtifact(ctx, auth.principal, await getArtifactById(ctx, args.artifactId)));
    if (!readable) return { page: [], isDone: true, continueCursor: "" };
    const result = await paginateArtifactVersions(ctx, args.artifactId, args.paginationOpts);
    const page = await join(result.page)
      .on((version) => version.createdBy)
      .with((ids) => getUsersByIds(ctx, ids))
      .selectAll(toArtifactVersion);
    // The first page starts with the current version, which a rename alone doesn't touch.
    if (args.paginationOpts.cursor === null && page[0]) page[0] = { ...page[0], name: readable.artifact.name };
    return { ...result, page };
  },
});

/**
 * Makes an earlier version's content the current content, as a new `restore` version; history isn't rewritten.
 * It goes through the live doc, so open editors take it as an edit. Restoring the current version changes nothing.
 */
export const restoreArtifactVersion = mutation({
  args: {
    artifactId: v.id("artifacts"),
    versionId: v.id("artifactVersions"),
    apiKey: v.optional(v.string()),
    ...attributionTokenArgs,
  },
  /** False when nothing changed: the version is the current one, or holds the current content. */
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const { user, principal, artifact } = await requireWritableArtifact(ctx, args.artifactId, args.apiKey);
    const version = await getArtifactVersionById(ctx, args.versionId);
    ensure(version?.artifactId === artifact._id).isTrue(errors.ARTIFACT_VERSION_NOT_FOUND);
    if ((await getLatestArtifactVersion(ctx, artifact._id))?._id === args.versionId) return false;
    const restored = await ensure(readClosedVersionContent(ctx, args.versionId)).notNull(errors.ARTIFACT_VERSION_NOT_FOUND);

    const { content, previousContent } = await replaceContent(ctx, artifact, restored);
    // An older version can hold today's content (A, B, A): nothing to write, stamp, or log.
    if (content === previousContent) return false;
    const attribution = await verifyThreadContext(args.attributionToken, principal);
    await updateArtifact(ctx, artifact, {}, user._id, attribution, { content, reason: "restore", previousContent });

    if (artifact.taskId) {
      await logArtifactActivity(ctx, "artifact_updated", { taskId: artifact.taskId, userId: user._id, attribution, artifactId: artifact._id, fileName: artifact.fileName });
    }
    return true;
  },
});

const artifactPersonValidator = v.object({ name: v.string(), avatarUrl: v.union(v.string(), v.null()) });
const toArtifactPerson = (user: Doc<"users"> | null) => ({ name: user?.name ?? "Unknown", avatarUrl: user?.avatarUrl ?? null });

export const getTaskArtifactSafe = query({
  args: {
    artifactId: v.string(),
    apiKey: v.optional(v.string()),
  },
  returns: v.union(
    v.object({
      ...taskArtifactValidator.fields,
      // The details sidebar's Owner and Updated rows; the last write's agent picks its avatar (docs/specs/project-artifacts.md#artifact-sidebar).
      createdByUser: artifactPersonValidator,
      updatedByUser: v.object({ ...artifactPersonValidator.fields, attribution: v.optional(attributionValidator) }),
      /** The folder it is in, for the page's way back; null at the root and on a task. */
      folder: v.union(artifactFolderRefValidator, v.null()),
    }),
    v.null()
  ),
  handler: async (ctx, args) => {
    const artifactId = normalizeArtifactId(ctx, args.artifactId);
    if (!artifactId) {
      return null;
    }
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    const artifact = auth && (await getReadableArtifact(ctx, auth.principal, await getArtifactById(ctx, artifactId)))?.artifact;
    if (!artifact) {
      return null;
    }
    // The web's subscription: the read copy, so it doesn't rerun on every keystroke batch.
    const [content, [createdBy, updatedBy], folder] = await Promise.all([
      readArtifactContent(ctx, artifact),
      getUsersByIds(ctx, [artifact.createdBy, artifact.updatedBy]),
      artifact.folderId ? getVisibleArtifactFolderById(ctx, artifact.folderId, auth.user._id) : null,
    ]);
    return {
      ...toTaskArtifact(artifact, content),
      createdByUser: toArtifactPerson(createdBy),
      updatedByUser: { ...toArtifactPerson(updatedBy), attribution: artifact.updatedAttribution },
      folder: folder && toArtifactFolderRef(folder),
    };
  },
});

/**
 * Where an artifact with no explicit target goes (docs/specs/project-artifacts.md#agent-defaults): the thread's
 * attached task, else a private artifact of the thread's project. Null outside a thread.
 */
async function resolveDefaultTarget(ctx: MutationCtx, attribution: Attribution | undefined) {
  if (attribution?.kind !== "thread") return null;
  const thread = await getThreadAccess(ctx, attribution.threadId);
  const task = thread?.associatedTaskId ? await getActiveTaskById(ctx, thread.associatedTaskId) : null;
  return task ? { task, visibility: undefined } : { task: null, projectId: thread?.projectId ?? attribution.projectId, visibility: "private" as const };
}

/**
 * Creates a task artifact, or a project artifact when `projectId` is given instead of `taskId` (Team unless
 * `visibility` or a private folder says otherwise). A `folderId` alone means its project. With none, an agent in a thread gets the agent default.
 */
export const createTaskArtifact = mutation({
  args: {
    taskId: v.optional(v.id("tasks")),
    projectId: v.optional(v.id("projects")),
    /** Project artifacts only; `private` on a task is rejected. */
    visibility: v.optional(artifactVisibilityValidator),
    /** Project artifacts only; the root without one. */
    folderId: v.optional(v.id("artifactFolders")),
    name: v.string(),
    content: v.optional(v.string()),
    contentType: v.optional(artifactContentTypeValidator),
    preview: v.optional(v.string()),
    runId: v.optional(v.string()),
    apiKey: v.optional(v.string()),
    ...attributionTokenArgs,
  },
  returns: v.id("artifacts"),
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey, AGENT);
    ensure(args.taskId === undefined || args.projectId === undefined).isTrue(errors.ARTIFACT_TARGET_AMBIGUOUS);
    ensure(args.taskId === undefined || args.visibility !== "private").isTrue(errors.ARTIFACT_PRIVATE_PROJECT_ONLY);
    ensure(args.taskId === undefined || args.folderId === undefined).isTrue(errors.ARTIFACT_FOLDER_PROJECT_ONLY);
    const attribution = await verifyThreadContext(args.attributionToken, principal);

    const folder = args.folderId
      ? await ensure(getVisibleArtifactFolderById(ctx, args.folderId, user._id)).notNull(errors.ARTIFACT_FOLDER_NOT_FOUND)
      : null;
    const explicitProjectId = args.projectId ?? folder?.projectId;
    const explicitTask = args.taskId ? await ensure(getTaskById(ctx, args.taskId)).notDeleted(taskErrors.TASK_NOT_FOUND) : null;
    const target =
      explicitTask || explicitProjectId
        ? { task: explicitTask, projectId: explicitProjectId, visibility: args.visibility }
        : await ensure(args.visibility === undefined ? resolveDefaultTarget(ctx, attribution) : null).notNull(errors.ARTIFACT_TARGET_REQUIRED);
    const { task } = target;
    const projectId = task?.projectId ?? target.projectId!;

    await requireAuthorizedProject(ctx, principal, projectId, ProjectPermission.TASK_UPDATE);
    if (folder) ensure(folder.projectId).eq(projectId, errors.ARTIFACT_FOLDER_NOT_FOUND);
    const isInPrivateFolder = folder?.visibility === "private";
    ensure(isInPrivateFolder && args.visibility === "team").isFalse(errors.ARTIFACT_FOLDER_PRIVATE);

    const name = normalizeArtifactName(args.name);
    // No length cap: Convex's 1 MB document limit bounds the row, and the sync component's bounds a live doc.
    const content = args.content ?? "";
    const contentType = args.contentType ?? "markdown";
    ensureNoNewDataImage(content, "", contentType);
    const preview = mapDefined(args.preview, (raw) => normalizeArtifactPreview(raw, contentType));
    const runId = normalizeArtifactRunId(args.runId);
    const owner = task ? { projectId, taskId: task._id } : { projectId, folderId: folder?._id };
    const fileName = toArtifactFileName(name, contentType);

    const artifactId = await insertArtifact(
      ctx,
      {
        ...owner,
        // Project artifacts always store visibility; the list indexes rely on it.
        ...(!task && { visibility: isInPrivateFolder ? ("private" as const) : (target.visibility ?? "team") }),
        name,
        fileName,
        content,
        contentType,
        preview,
        source: args.apiKey ? "agent" : "user",
        ...(runId !== undefined && { runId }),
      },
      user._id,
      attribution,
      contentWriteReason(args.apiKey, attribution)
    );

    if (!task) return artifactId;

    // Maintain the denormalized counter (OS-882). No `updatedAt` bump on
    // purpose: artifact changes are already recorded via activity logs.
    await patchTask(
      ctx,
      task._id,
      { artifactCount: (task.artifactCount ?? 0) + 1 },
      { bumpUpdatedAt: false }
    );

    await logArtifactActivity(ctx, "artifact_added", {
      taskId: task._id,
      userId: user._id,
      attribution,
      artifactId,
      fileName,
    });

    return artifactId;
  },
});

/**
 * Applies `edit` to the current content: a live doc takes it as steps on the changed blocks, so open editors keep
 * their typing. Returns the content to store and the content it replaced, for the version it closes.
 */
async function writeContent(ctx: MutationCtx, artifact: Doc<"artifacts">, edit: (current: string) => string) {
  let previousContent = "";
  const capture = (current: string) => {
    previousContent = current;
    return edit(current);
  };
  const content = (await editLiveContent(ctx, artifact, capture)) ?? capture(await readArtifactContent(ctx, artifact));
  return { content, previousContent };
}

/** A whole-content write. */
function replaceContent(ctx: MutationCtx, artifact: Doc<"artifacts">, content: string) {
  return writeContent(ctx, artifact, (current) => {
    ensureNoNewDataImage(content, current, artifact.contentType);
    return content;
  });
}

/**
 * An API key or a thread context makes a write an agent's, which always opens a version
 * (docs/specs/project-artifacts.md#versions). The web edits through the live doc.
 */
const contentWriteReason = (apiKey: string | undefined, attribution: Attribution | undefined) =>
  apiKey !== undefined || attribution !== undefined ? ("agent" as const) : ("edit" as const);

export const updateTaskArtifact = mutation({
  args: {
    artifactId: v.id("artifacts"),
    name: v.optional(v.string()),
    content: v.optional(v.string()),
    /** Non-Markdown only; an update without one keeps the stored preview. */
    preview: v.optional(v.string()),
    /** The owner's, on a project artifact (docs/specs/project-artifacts.md#visibility). */
    visibility: v.optional(artifactVisibilityValidator),
    runId: v.optional(v.union(v.string(), v.null())),
    apiKey: v.optional(v.string()),
    ...attributionTokenArgs,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, principal, artifact } = await requireWritableArtifact(ctx, args.artifactId, args.apiKey);
    const visibility = args.visibility !== undefined && args.visibility !== (artifact.visibility ?? "team") ? args.visibility : undefined;
    if (visibility !== undefined) {
      ensure(artifact.taskId === undefined).isTrue(errors.ARTIFACT_PRIVATE_PROJECT_ONLY);
      ensure(artifact.createdBy === user._id).isTrue(errors.ARTIFACT_VISIBILITY_OWNER_ONLY);
      const folder = visibility === "team" && artifact.folderId ? await getVisibleArtifactFolderById(ctx, artifact.folderId, user._id) : null;
      ensure(folder?.visibility === "private").isFalse(errors.ARTIFACT_FOLDER_PRIVATE);
    }
    // A visibility switch isn't an edit (docs/specs/project-artifacts.md#visibility). Comments stay put either way.
    if (visibility !== undefined) await setArtifactVisibility(ctx, artifact._id, visibility);
    const edits = [args.name, args.content, args.preview, args.runId];
    if (args.visibility !== undefined && edits.every((value) => value === undefined)) return null;

    const name = mapDefined(args.name, normalizeArtifactName);

    const written = args.content === undefined ? undefined : await replaceContent(ctx, artifact, args.content);
    const patch = buildPatch<TaskArtifactPatch>({
      name,
      // contentType is immutable; renames keep the artifact's extension.
      fileName: mapDefined(name, (renamed) => toArtifactFileName(renamed, artifact.contentType)),
      preview: mapDefined(args.preview, (raw) => normalizeArtifactPreview(raw, artifact.contentType)),
      runId: mapClearable(args.runId, normalizeArtifactRunId),
    });

    const attribution = await verifyThreadContext(args.attributionToken, principal);
    await updateArtifact(ctx, artifact, patch, user._id, attribution, written && { ...written, reason: contentWriteReason(args.apiKey, attribution) });

    if (artifact.taskId) {
      await logArtifactActivity(ctx, "artifact_updated", {
        taskId: artifact.taskId,
        userId: user._id,
        attribution,
        artifactId: artifact._id,
        fileName: patch.fileName ?? artifact.fileName,
      });
    }

    return null;
  },
});

export const replaceInTaskArtifact = mutation({
  args: {
    artifactId: v.id("artifacts"),
    oldString: v.string(),
    newString: v.string(),
    replaceAll: v.optional(v.boolean()),
    apiKey: v.optional(v.string()),
    ...attributionTokenArgs,
  },
  returns: exactReplaceResultValidator,
  handler: async (ctx, args) => {
    const { user, principal, artifact } = await requireWritableArtifact(ctx, args.artifactId, args.apiKey);

    ensure(args.oldString).notEq("", taskErrors.OLD_STRING_REQUIRED);
    let failure: ExactReplaceResult | undefined;
    const edit = (markdown: string) => {
      const replaced = exactReplace(markdown, args.oldString, args.newString, args.replaceAll, "artifact content");
      if (!replaced.ok) {
        failure = replaced;
        return markdown;
      }
      ensureNoNewDataImage(replaced.content, markdown, artifact.contentType);
      return replaced.content;
    };
    // With a live doc the match runs against its Markdown, not the trailing read copy.
    const { content, previousContent } = await writeContent(ctx, artifact, edit);
    if (failure) return failure;

    const attribution = await verifyThreadContext(args.attributionToken, principal);
    await updateArtifact(ctx, artifact, {}, user._id, attribution, { content, previousContent, reason: contentWriteReason(args.apiKey, attribution) });

    if (artifact.taskId) {
      await logArtifactActivity(ctx, "artifact_updated", {
        taskId: artifact.taskId,
        userId: user._id,
        attribution,
        artifactId: artifact._id,
        fileName: artifact.fileName,
      });
    }

    return { ok: true as const };
  },
});

/**
 * Moves an artifact to another task, or with `taskId: null` to its project, where `folderId` picks the folder
 * (docs/specs/project-artifacts.md#moving-within-the-project).
 */
export const moveTaskArtifact = mutation({
  args: {
    artifactId: v.id("artifacts"),
    taskId: v.union(v.id("tasks"), v.null()),
    /** With `taskId: null`; null is the root. Absent, a task artifact lands at the root and a project one stays in its folder. */
    folderId: v.optional(v.union(v.id("artifactFolders"), v.null())),
    /** The task (null: the project) and folder (null: the root) the caller saw it in; a move since then is rejected. */
    expectedTaskId: v.optional(v.union(v.id("tasks"), v.null())),
    expectedFolderId: v.optional(v.union(v.id("artifactFolders"), v.null())),
    apiKey: v.optional(v.string()),
    ...attributionTokenArgs,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, principal, artifact, task } = await requireArtifactAccess(ctx, args.artifactId, ProjectPermission.TASK_UPDATE, args.apiKey);
    if (
      (args.expectedTaskId !== undefined && (artifact.taskId ?? null) !== args.expectedTaskId) ||
      (args.expectedFolderId !== undefined && (artifact.folderId ?? null) !== args.expectedFolderId)
    ) {
      throw new ConvexError(errors.ARTIFACT_MOVED);
    }
    ensure(args.taskId !== null && args.folderId !== undefined).isFalse(errors.ARTIFACT_FOLDER_PROJECT_ONLY);
    const folder = args.folderId ? await requireArtifactFolderIn(ctx, artifact.projectId, args.folderId, user._id) : null;
    // It becomes private there, which only its owner decides (docs/specs/project-artifacts.md#private-folders).
    if (folder?.visibility === "private") ensure(artifact.createdBy).eq(user._id, errors.ARTIFACT_FOLDER_OWNER_ONLY);
    // A folder move records no attribution, but refuses the same contexts.
    const attribution = await verifyThreadContext(args.attributionToken, principal);
    if ((artifact.taskId ?? null) === args.taskId) {
      if (args.taskId === null && args.folderId !== undefined && artifact.folderId !== folder?._id) {
        await setArtifactFolder(ctx, artifact._id, folder);
      }
      return null;
    }

    const target = args.taskId ? await ensure(getTaskById(ctx, args.taskId)).notDeleted(taskErrors.TASK_NOT_FOUND) : null;
    // Same project only: TASK_UPDATE is project-scoped, so the source check
    // above covers the target, and comments keep their project scope.
    if (target) ensure(target.projectId).eq(artifact.projectId, taskErrors.TASKS_SAME_PROJECT);

    await moveArtifact(ctx, artifact, { taskId: target?._id, folder }, user._id, attribution);

    await transferTaskResourceCount(ctx, { from: task, to: target, field: "artifactCount" });

    if (task) {
      await logArtifactActivity(ctx, "artifact_removed", {
        taskId: task._id,
        userId: user._id,
        attribution,
        artifactId: artifact._id,
        fileName: artifact.fileName,
      });
    }
    if (target) {
      await logArtifactActivity(ctx, "artifact_added", {
        taskId: target._id,
        userId: user._id,
        attribution,
        artifactId: artifact._id,
        fileName: artifact.fileName,
      });
    }

    return null;
  },
});

/** A deleted artifact's versions, a batch per run until none are left. */
export const deleteArtifactVersions = internalMutation({
  args: { artifactId: v.id("artifacts") },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (!(await deleteArtifactVersionsBatch(ctx, args.artifactId))) await scheduleArtifactVersionsDelete(ctx, args.artifactId);
    return null;
  },
});

export const deleteTaskArtifact = mutation({
  args: {
    artifactId: v.id("artifacts"),
    apiKey: v.optional(v.string()),
    ...attributionTokenArgs,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, principal, artifact, task } = await requireArtifactAccess(ctx, args.artifactId, ProjectPermission.TASK_UPDATE, args.apiKey);

    await deleteArtifact(ctx, artifact);
    if (!task) return null;

    // Clamped at zero so defensive cleanup/retry paths can't go negative.
    await patchTask(
      ctx,
      task._id,
      { artifactCount: Math.max(0, (task.artifactCount ?? 0) - 1) },
      { bumpUpdatedAt: false }
    );

    await logArtifactActivity(ctx, "artifact_removed", {
      taskId: task._id,
      userId: user._id,
      attribution: await verifyThreadContext(args.attributionToken, principal),
      artifactId: artifact._id,
      fileName: artifact.fileName,
    });

    return null;
  },
});

const MAX_PINNED_ARTIFACTS = 20;

/** Pins a project's Team artifact to its sidebar for everyone; idempotent (docs/specs/project-artifacts.md#pins). */
export const pinArtifact = mutation({
  args: { artifactId: v.id("artifacts"), apiKey: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, artifact } = await requireArtifactAccess(ctx, args.artifactId, ProjectPermission.TASK_UPDATE, args.apiKey);
    ensure(artifact.taskId === undefined).isTrue(errors.ARTIFACT_PIN_PROJECT_ONLY);
    ensure(artifact.visibility === "private").isFalse(errors.ARTIFACT_PIN_PRIVATE);
    if (await getArtifactPin(ctx, artifact._id)) return null;
    const pins = await listArtifactPinsByProject(ctx, artifact.projectId, MAX_PINNED_ARTIFACTS);
    ensure(pins.length < MAX_PINNED_ARTIFACTS).isTrue(errors.artifactPinLimit(MAX_PINNED_ARTIFACTS));
    await insertArtifactPin(ctx, artifact, user._id);
    return null;
  },
});

/** Unpins for everyone; a no-op when the artifact isn't pinned. */
export const unpinArtifact = mutation({
  args: { artifactId: v.id("artifacts"), apiKey: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { artifact } = await requireArtifactAccess(ctx, args.artifactId, ProjectPermission.TASK_UPDATE, args.apiKey);
    await deleteArtifactPin(ctx, artifact._id);
    return null;
  },
});

/** Pinned artifacts of every project the caller can read in the organization, for the sidebar's one subscription. */
export const listPinnedArtifactsForOrganization = query({
  args: { organizationId: v.id("organizations") },
  returns: v.array(pinnedArtifactsEntryValidator),
  handler: async (ctx, args) => {
    const user = await getOptionalAuthenticatedUser(ctx);
    const membership = user ? await getOrgMembership(ctx, user._id, args.organizationId) : null;
    if (!user || !membership) return [];
    const projects = await filterProjectsByAccess(
      ctx,
      user._id,
      membership,
      await listUnarchivedProjectsByOrganization(ctx, args.organizationId),
      ProjectPermission.TASK_VIEW
    );
    // Pins exist only on Team artifacts: going private, into a task, or away deletes the pin.
    // Every readable project gets an entry, so a missing one tells the UI the project is archived.
    return Promise.all(
      projects.map(async (project) => ({
        projectId: project._id,
        artifacts: (await listArtifactPinsByProject(ctx, project._id, MAX_PINNED_ARTIFACTS)).map(toPinnedArtifact),
      }))
    );
  },
});
