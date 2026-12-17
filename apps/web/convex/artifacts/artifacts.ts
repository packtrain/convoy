import { ConvexError, v } from "convex/values";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { mutation, query } from "../_generated/server";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { getAuthenticatedAccess, getOptionalAuthenticatedAccess } from "../lib/access/auth";
import { hasProjectAccess, requireAuthorizedProject } from "../lib/access/permissions";
import { ProjectPermission } from "../../lib/authz/permissions";
import { exactReplace } from "../lib/shared/strings";
import { editSyncedDocMarkdown } from "../lib/collaboration/sync";
import { ensure } from "../lib/shared/ensure";
import { buildPatch, mapClearable, mapDefined } from "../lib/shared/patch";
import { logArtifactActivity } from "./lib/logger";
import { attributionTokenArgs, verifyThreadContext } from "../lib/access/threadContext";
import { getActiveTaskById, getTaskById, patchTask, transferTaskResourceCount } from "../tasks/lib/tasksRepo";
import {
  deleteArtifact,
  generateUniqueArtifactFileName,
  getArtifactById,
  insertArtifact,
  listArtifactsByTaskNewestFirst,
  moveArtifactToTask,
  normalizeArtifactId,
  paginateProjectArtifacts,
  readArtifactContent,
  readArtifactMarkdown,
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
  artifactListSortValidator,
  canHaveLiveDoc,
  taskArtifactSummaryValidator,
  taskArtifactValidator,
  toTaskArtifact,
  toTaskArtifactSummary,
} from "./lib/validators";
import { exactReplaceResultValidator, type ExactReplaceResult } from "../lib/contracts/validators";
import { errors as taskErrors } from "../tasks/errors";
import { getReadableArtifact, requireArtifactAccess, requireWritableArtifact } from "./lib/permissions";
import { errors } from "./errors";

/**
 * View access: empty/null when unauthenticated, the task is missing or
 * deleted, or the principal lacks TASK_VIEW (access semantics, not errors).
 */
async function getViewableArtifacts(
  ctx: QueryCtx,
  taskId: Id<"tasks">,
  apiKey: string | undefined
): Promise<Doc<"artifacts">[]> {
  const auth = await getOptionalAuthenticatedAccess(ctx, apiKey);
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
  const auth = await getOptionalAuthenticatedAccess(ctx, apiKey);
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

/** The project's own team artifacts, a page at a time, without content (docs/specs/project-artifacts.md#artifacts-page). */
export const listProjectArtifacts = query({
  args: {
    projectId: v.id("projects"),
    paginationOpts: paginationOptsValidator,
    sort: v.optional(artifactListSortValidator),
    contentType: v.optional(artifactContentTypeValidator),
    search: v.optional(v.string()),
    apiKey: v.optional(v.string()),
  },
  returns: paginationResultValidator(taskArtifactSummaryValidator),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    if (!auth || !(await hasProjectAccess(ctx, auth.principal, args.projectId, ProjectPermission.TASK_VIEW))) {
      return { page: [], isDone: true, continueCursor: "" };
    }
    const result = await paginateProjectArtifacts(
      ctx,
      { projectId: args.projectId, sort: args.sort ?? "updatedAt", contentType: args.contentType, search: normalizeArtifactSearch(args.search) },
      args.paginationOpts
    );
    return { ...result, page: result.page.map(toTaskArtifactSummary) };
  },
});

export const getTaskArtifact = query({
  args: {
    artifactId: v.id("artifacts"),
    apiKey: v.optional(v.string()),
  },
  returns: v.union(taskArtifactValidator, v.null()),
  handler: async (ctx, args) => {
    return await getViewableArtifact(ctx, args.artifactId, args.apiKey, { live: true });
  },
});

export const getTaskArtifactSafe = query({
  args: {
    artifactId: v.string(),
    apiKey: v.optional(v.string()),
  },
  returns: v.union(taskArtifactValidator, v.null()),
  handler: async (ctx, args) => {
    const artifactId = normalizeArtifactId(ctx, args.artifactId);
    if (!artifactId) {
      return null;
    }
    // The web's subscription: the read copy, so it doesn't rerun on every keystroke batch.
    return await getViewableArtifact(ctx, artifactId, args.apiKey, { live: false });
  },
});

/** Creates a task artifact, or a team project artifact when `projectId` is given instead of `taskId`. */
export const createTaskArtifact = mutation({
  args: {
    taskId: v.optional(v.id("tasks")),
    projectId: v.optional(v.id("projects")),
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
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    ensure((args.taskId === undefined) !== (args.projectId === undefined)).isTrue(errors.ARTIFACT_TARGET_REQUIRED);

    const task = args.taskId ? await ensure(getTaskById(ctx, args.taskId)).notDeleted(taskErrors.TASK_NOT_FOUND) : null;
    const projectId = task?.projectId ?? args.projectId!;

    await requireAuthorizedProject(ctx, principal, projectId, ProjectPermission.TASK_UPDATE);

    const name = normalizeArtifactName(args.name);
    // No length cap: Convex's 1 MB document limit bounds the row, and the sync component's bounds a live doc.
    const content = args.content ?? "";
    const contentType = args.contentType ?? "markdown";
    ensureNoNewDataImage(content, "", contentType);
    const preview = mapDefined(args.preview, (raw) => normalizeArtifactPreview(raw, contentType));
    const runId = normalizeArtifactRunId(args.runId);
    const owner = task ? { projectId, taskId: task._id } : { projectId };
    const fileName = await generateUniqueArtifactFileName(ctx, owner, name, contentType);
    const attribution = await verifyThreadContext(args.attributionToken, user._id);

    const artifactId = await insertArtifact(
      ctx,
      {
        ...owner,
        // Project artifacts always store visibility; the list indexes rely on it.
        ...(!task && { visibility: "team" as const }),
        name,
        fileName,
        content,
        contentType,
        preview,
        source: args.apiKey ? "agent" : "user",
        ...(runId !== undefined && { runId }),
      },
      user._id,
      attribution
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
      fileName,
    });

    return artifactId;
  },
});

/** A whole-content write. A live doc takes it as steps on the changed blocks, so open editors keep their typing. */
async function resolveContentWrite(ctx: MutationCtx, artifact: Doc<"artifacts">, content: string | undefined) {
  if (content === undefined) return undefined;
  const edit = (current: string) => {
    ensureNoNewDataImage(content, current, artifact.contentType);
    return content;
  };
  return (await editLiveContent(ctx, artifact, edit)) ?? edit(await readArtifactContent(ctx, artifact));
}

export const updateTaskArtifact = mutation({
  args: {
    artifactId: v.id("artifacts"),
    name: v.optional(v.string()),
    content: v.optional(v.string()),
    /** Non-Markdown only; an update without one keeps the stored preview. */
    preview: v.optional(v.string()),
    runId: v.optional(v.union(v.string(), v.null())),
    apiKey: v.optional(v.string()),
    ...attributionTokenArgs,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, artifact } = await requireWritableArtifact(ctx, args.artifactId, args.apiKey);

    const name = mapDefined(args.name, normalizeArtifactName);
    const fileName =
      name === undefined
        ? undefined
        : await generateUniqueArtifactFileName(
            ctx,
            artifact,
            name,
            artifact.contentType,
            artifact._id
          );

    const patch = buildPatch<TaskArtifactPatch>({
      name,
      // contentType is immutable; renames keep the artifact's extension.
      fileName,
      content: await resolveContentWrite(ctx, artifact, args.content),
      preview: mapDefined(args.preview, (raw) => normalizeArtifactPreview(raw, artifact.contentType)),
      runId: mapClearable(args.runId, normalizeArtifactRunId),
    });

    const attribution = await verifyThreadContext(args.attributionToken, user._id);
    await updateArtifact(ctx, artifact, patch, user._id, attribution);

    if (artifact.taskId) {
      await logArtifactActivity(ctx, "artifact_updated", {
        taskId: artifact.taskId,
        userId: user._id,
        attribution,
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
    const { user, artifact } = await requireWritableArtifact(ctx, args.artifactId, args.apiKey);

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
    const content = (await editLiveContent(ctx, artifact, edit)) ?? edit(await readArtifactContent(ctx, artifact));
    if (failure) return failure;

    const attribution = await verifyThreadContext(args.attributionToken, user._id);
    await updateArtifact(ctx, artifact, { content }, user._id, attribution);

    if (artifact.taskId) {
      await logArtifactActivity(ctx, "artifact_updated", {
        taskId: artifact.taskId,
        userId: user._id,
        attribution,
        fileName: artifact.fileName,
      });
    }

    return { ok: true as const };
  },
});

export const moveTaskArtifact = mutation({
  args: {
    artifactId: v.id("artifacts"),
    taskId: v.id("tasks"),
    apiKey: v.optional(v.string()),
    ...attributionTokenArgs,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, artifact, task } = await requireArtifactAccess(ctx, args.artifactId, ProjectPermission.TASK_UPDATE, args.apiKey);
    // Moves to and from the project come with docs/specs/project-artifacts.md#moving.
    if (!task) throw new ConvexError(errors.ARTIFACT_NOT_ON_TASK);

    if (artifact.taskId === args.taskId) {
      return null;
    }

    const target = await ensure(getTaskById(ctx, args.taskId)).notDeleted(taskErrors.TASK_NOT_FOUND);
    // Same project only: TASK_UPDATE is project-scoped, so the source check
    // above covers the target, and comments keep their project scope.
    ensure(target.projectId).eq(task.projectId, taskErrors.TASKS_SAME_PROJECT);

    // `fileName` is unique per task, so the move reallocates it.
    const fileName = await generateUniqueArtifactFileName(
      ctx,
      { projectId: target.projectId, taskId: args.taskId },
      artifact.name,
      artifact.contentType
    );
    const attribution = await verifyThreadContext(args.attributionToken, user._id);
    await moveArtifactToTask(ctx, args.artifactId, args.taskId, fileName, user._id, attribution);

    await transferTaskResourceCount(ctx, {
      from: task,
      to: target,
      field: "artifactCount",
    });

    await logArtifactActivity(ctx, "artifact_removed", {
      taskId: task._id,
      userId: user._id,
      attribution,
      fileName: artifact.fileName,
    });
    await logArtifactActivity(ctx, "artifact_added", {
      taskId: args.taskId,
      userId: user._id,
      attribution,
      fileName,
    });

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
    const { user, artifact, task } = await requireArtifactAccess(ctx, args.artifactId, ProjectPermission.TASK_UPDATE, args.apiKey);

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
      attribution: await verifyThreadContext(args.attributionToken, user._id),
      fileName: artifact.fileName,
    });

    return null;
  },
});
