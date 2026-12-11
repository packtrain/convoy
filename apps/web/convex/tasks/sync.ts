import { ConvexError } from "convex/values";
import { defineSyncApi } from "../lib/collaboration/sync";
import { getAuthenticatedAccess } from "../lib/access/auth";
import { requireAuthorizedProject } from "../lib/access/permissions";
import { parseStoredTaskDescription, storedTaskDescription, taskDescriptionCodec } from "../lib/contracts/taskDescription";
import { ProjectPermission } from "../../lib/authz/permissions";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { errors } from "./errors";
import { writeTaskDescription } from "./lib/lifecycle";
import { getActiveTaskById, normalizeTaskId } from "./lib/tasksRepo";

async function requireTask(ctx: QueryCtx | MutationCtx, id: Id<"tasks">, permission: ProjectPermission) {
  const { user, principal } = await getAuthenticatedAccess(ctx);
  const task = await getActiveTaskById(ctx, id);
  if (!task) throw new ConvexError(errors.TASK_NOT_FOUND);
  await requireAuthorizedProject(ctx, principal, task.projectId, permission);
  return { user, task };
}

// The task description (docs/specs/task-description-editor.md#live-editing).
export const { getSnapshot, submitSnapshot, latestVersion, getSteps, submitSteps, open } = defineSyncApi({
  normalizeId: normalizeTaskId,
  checkRead: async (ctx, id) => {
    await requireTask(ctx, id, ProjectPermission.TASK_VIEW);
  },
  checkWrite: async (ctx, id) => {
    await requireTask(ctx, id, ProjectPermission.TASK_UPDATE);
  },
  codec: taskDescriptionCodec,
  initialContent: async (ctx, id) => {
    const { task } = await requireTask(ctx, id, ProjectPermission.TASK_UPDATE);
    return parseStoredTaskDescription(task.description);
  },
  onSnapshot: async (ctx, id, doc, { edited }) => {
    const { user, task } = await requireTask(ctx, id, ProjectPermission.TASK_UPDATE);
    // Steps carry no author, so the snapshot's sender is logged as the editor.
    await writeTaskDescription(ctx, task, storedTaskDescription(doc), edited ? { userId: user._id, attribution: undefined } : null);
  },
});
