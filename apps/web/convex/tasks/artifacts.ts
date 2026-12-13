import { v } from "convex/values";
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
import { logTaskActivity } from "./lib/activity/logger";
import { attributionTokenArgs, verifyThreadContext } from "../lib/access/threadContext";
import { getActiveTaskById, getTaskById, patchTask, transferTaskResourceCount } from "./lib/tasksRepo";
import {
  deleteArtifact,
  generateUniqueArtifactFileName,
  getArtifactById,
  insertArtifact,
  listArtifactsByTaskNewestFirst,
  moveArtifactToTask,
  normalizeTaskArtifactId,
  readArtifactMarkdown,
  updateArtifact,
  type TaskArtifactPatch,
} from "./lib/taskArtifactsRepo";
import { artifactContentCodec } from "../lib/contracts/taskDescription";
import {
  ensureNoNewDataImage,
  normalizeArtifactName,
  normalizeArtifactRunId,
} from "./lib/artifacts/normalize";
import {
  artifactContentTypeValidator,
  canHaveLiveDoc,
  taskArtifactSummaryValidator,
  taskArtifactValidator,
  toTaskArtifact,
  toTaskArtifactSummary,
} from "./lib/artifacts/validators";
import { exactReplaceResultValidator, type ExactReplaceResult } from "./lib/validators";
import { errors } from "./errors";

/**
 * View access: empty/null when unauthenticated, the task is missing or
 * deleted, or the principal lacks TASK_VIEW (access semantics, not errors).
 */
async function getViewableArtifacts(
  ctx: QueryCtx,
  taskId: Id<"tasks">,
  apiKey: string | undefined
): Promise<Doc<"taskArtifacts">[]> {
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
async function editLiveContent(ctx: MutationCtx, artifact: Doc<"taskArtifacts">, edit: (markdown: string) => string) {
  if (!canHaveLiveDoc(artifact)) return null;
  const codec = artifactContentCodec();
  const doc = await editSyncedDocMarkdown(ctx, artifact._id, codec, edit);
  return doc ? codec.serialize(doc) : null;
}

async function getViewableArtifact(
  ctx: QueryCtx,
  artifactId: Id<"taskArtifacts">,
  apiKey: string | undefined,
  { live }: { live: boolean }
): Promise<ReturnType<typeof toTaskArtifact> | null> {
  const auth = await getOptionalAuthenticatedAccess(ctx, apiKey);
  if (!auth) {
    return null;
  }

  const artifact = await getArtifactById(ctx, artifactId);
  if (!artifact) {
    return null;
  }

  const task = await getActiveTaskById(ctx, artifact.taskId);
  if (!task) {
    return null;
  }

  const hasAccess = await hasProjectAccess(ctx, auth.principal, task.projectId, ProjectPermission.TASK_VIEW);
  if (!hasAccess) {
    return null;
  }

  return toTaskArtifact(live ? { ...artifact, content: await readArtifactMarkdown(ctx, artifact) } : artifact);
}

/** Edit access: throws unless the artifact and its task exist and the principal has TASK_UPDATE. */
async function requireEditableArtifact(ctx: MutationCtx, artifactId: Id<"taskArtifacts">, apiKey: string | undefined) {
  const { user, principal } = await getAuthenticatedAccess(ctx, apiKey);

  const artifact = await ensure(getArtifactById(ctx, artifactId)).notNull(errors.ARTIFACT_NOT_FOUND);
  const task = await ensure(getTaskById(ctx, artifact.taskId)).notDeleted(errors.TASK_NOT_FOUND);

  await requireAuthorizedProject(ctx, principal, task.projectId, ProjectPermission.TASK_UPDATE);

  return { user, artifact, task };
}

/** Edit access to the artifact itself: an archived task's artifacts are read-only (docs/specs/task-artifacts.md#live-editing). */
async function requireWritableArtifact(ctx: MutationCtx, artifactId: Id<"taskArtifacts">, apiKey: string | undefined) {
  const found = await requireEditableArtifact(ctx, artifactId, apiKey);
  ensure(found.task.isArchived).isFalse(errors.ARTIFACT_ARCHIVED_READ_ONLY);
  return found;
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

export const getTaskArtifact = query({
  args: {
    artifactId: v.id("taskArtifacts"),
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
    const artifactId = normalizeTaskArtifactId(ctx, args.artifactId);
    if (!artifactId) {
      return null;
    }
    // The web's subscription: the read copy, so it doesn't rerun on every keystroke batch.
    return await getViewableArtifact(ctx, artifactId, args.apiKey, { live: false });
  },
});

export const createTaskArtifact = mutation({
  args: {
    taskId: v.id("tasks"),
    name: v.string(),
    content: v.optional(v.string()),
    contentType: v.optional(artifactContentTypeValidator),
    runId: v.optional(v.string()),
    apiKey: v.optional(v.string()),
    ...attributionTokenArgs,
  },
  returns: v.id("taskArtifacts"),
  handler: async (ctx, args) => {
    const { user, principal } = await getAuthenticatedAccess(ctx, args.apiKey);

    const task = await ensure(getTaskById(ctx, args.taskId)).notDeleted(errors.TASK_NOT_FOUND);

    await requireAuthorizedProject(ctx, principal, task.projectId, ProjectPermission.TASK_UPDATE);

    const name = normalizeArtifactName(args.name);
    // No length cap: Convex's 1 MB document limit bounds the row, and the sync component's bounds a live doc.
    const content = args.content ?? "";
    ensureNoNewDataImage(content, "", args.contentType);
    const runId = normalizeArtifactRunId(args.runId);
    const fileName = await generateUniqueArtifactFileName(ctx, args.taskId, name, args.contentType);
    const attribution = await verifyThreadContext(args.attributionToken, user._id);

    const artifactId = await insertArtifact(
      ctx,
      {
        taskId: args.taskId,
        name,
        fileName,
        content,
        ...(args.contentType !== undefined && { contentType: args.contentType }),
        source: args.apiKey ? "agent" : "user",
        ...(runId !== undefined && { runId }),
      },
      user._id,
      attribution
    );

    // Maintain the denormalized counter (OS-882). No `updatedAt` bump on
    // purpose: artifact changes are already recorded via activity logs.
    await patchTask(
      ctx,
      args.taskId,
      { artifactCount: (task.artifactCount ?? 0) + 1 },
      { bumpUpdatedAt: false }
    );

    await logTaskActivity.artifactAdded(ctx, {
      taskId: args.taskId,
      userId: user._id,
      attribution,
      fileName,
    });

    return artifactId;
  },
});

/** A whole-content write. A live doc takes it as steps on the changed blocks, so open editors keep their typing. */
async function resolveContentWrite(ctx: MutationCtx, artifact: Doc<"taskArtifacts">, content: string | undefined) {
  if (content === undefined) return undefined;
  const edit = (current: string) => {
    ensureNoNewDataImage(content, current, artifact.contentType);
    return content;
  };
  return (await editLiveContent(ctx, artifact, edit)) ?? edit(artifact.content);
}

export const updateTaskArtifact = mutation({
  args: {
    artifactId: v.id("taskArtifacts"),
    name: v.optional(v.string()),
    content: v.optional(v.string()),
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
            artifact.taskId,
            name,
            artifact.contentType,
            artifact._id
          );

    const patch = buildPatch<TaskArtifactPatch>({
      name,
      // contentType is immutable; renames keep the artifact's extension.
      fileName,
      content: await resolveContentWrite(ctx, artifact, args.content),
      runId: mapClearable(args.runId, normalizeArtifactRunId),
    });

    const attribution = await verifyThreadContext(args.attributionToken, user._id);
    await updateArtifact(ctx, args.artifactId, patch, user._id, attribution);

    await logTaskActivity.artifactUpdated(ctx, {
      taskId: artifact.taskId,
      userId: user._id,
      attribution,
      fileName: patch.fileName ?? artifact.fileName,
    });

    return null;
  },
});

export const replaceInTaskArtifact = mutation({
  args: {
    artifactId: v.id("taskArtifacts"),
    oldString: v.string(),
    newString: v.string(),
    replaceAll: v.optional(v.boolean()),
    apiKey: v.optional(v.string()),
    ...attributionTokenArgs,
  },
  returns: exactReplaceResultValidator,
  handler: async (ctx, args) => {
    const { user, artifact } = await requireWritableArtifact(ctx, args.artifactId, args.apiKey);

    ensure(args.oldString).notEq("", errors.OLD_STRING_REQUIRED);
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
    const content = (await editLiveContent(ctx, artifact, edit)) ?? edit(artifact.content);
    if (failure) return failure;

    const attribution = await verifyThreadContext(args.attributionToken, user._id);
    await updateArtifact(ctx, args.artifactId, { content }, user._id, attribution);

    await logTaskActivity.artifactUpdated(ctx, {
      taskId: artifact.taskId,
      userId: user._id,
      attribution,
      fileName: artifact.fileName,
    });

    return { ok: true as const };
  },
});

export const moveTaskArtifact = mutation({
  args: {
    artifactId: v.id("taskArtifacts"),
    taskId: v.id("tasks"),
    apiKey: v.optional(v.string()),
    ...attributionTokenArgs,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, artifact, task } = await requireEditableArtifact(ctx, args.artifactId, args.apiKey);

    if (artifact.taskId === args.taskId) {
      return null;
    }

    const target = await ensure(getTaskById(ctx, args.taskId)).notDeleted(errors.TASK_NOT_FOUND);
    // Same project only: TASK_UPDATE is project-scoped, so the source check
    // above covers the target, and comments keep their project scope.
    ensure(target.projectId).eq(task.projectId, errors.TASKS_SAME_PROJECT);

    // `fileName` is unique per task, so the move reallocates it.
    const fileName = await generateUniqueArtifactFileName(
      ctx,
      args.taskId,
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

    await logTaskActivity.artifactRemoved(ctx, {
      taskId: task._id,
      userId: user._id,
      attribution,
      fileName: artifact.fileName,
    });
    await logTaskActivity.artifactAdded(ctx, {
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
    artifactId: v.id("taskArtifacts"),
    apiKey: v.optional(v.string()),
    ...attributionTokenArgs,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, artifact, task } = await requireEditableArtifact(ctx, args.artifactId, args.apiKey);

    await deleteArtifact(ctx, artifact);

    // Clamped at zero so defensive cleanup/retry paths can't go negative.
    await patchTask(
      ctx,
      task._id,
      { artifactCount: Math.max(0, (task.artifactCount ?? 0) - 1) },
      { bumpUpdatedAt: false }
    );

    await logTaskActivity.artifactRemoved(ctx, {
      taskId: artifact.taskId,
      userId: user._id,
      attribution: await verifyThreadContext(args.attributionToken, user._id),
      fileName: artifact.fileName,
    });

    return null;
  },
});
