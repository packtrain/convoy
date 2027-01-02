import { api } from "../../../_generated/api";
import type { Id } from "../../../_generated/dataModel";
import { retryOnWriteConflict } from "../../../lib/collaboration/sync";
import { ARTIFACT_BATCH_MAX } from "../../../lib/constants";
import { should, throwInvalidParams } from "../../lib/should";
import { resolveTaskIdOrRef } from "../../lib/tasks/resolution";
import type { ToolHandler, ToolResult } from "../context";
import { fetchArtifactCommentThreads } from "./artifactComments";
import { requireListedFolder, VISIBILITIES } from "./artifactFolders";

const MAX_LISTED_PROJECT_ARTIFACTS = 100;

export const handleListTaskArtifacts: ToolHandler = async ({
  ctx,
  apiKey,
  args,
  getProjectId,
}) => {
  const taskIdentifier = should.beOptionalString(args, "taskId");
  const folderId = should.beOptionalId<"artifactFolders">(args, "folderId");
  if (taskIdentifier !== undefined && folderId !== undefined) throwInvalidParams("Pass taskId or folderId, not both: task artifacts are in no folder");
  if (taskIdentifier === undefined) {
    const projectId = await getProjectId();
    if (folderId !== undefined) await requireListedFolder({ ctx, apiKey }, projectId, folderId);
    const { page } = await ctx.runQuery(api.artifacts.artifacts.listProjectArtifacts, {
      projectId,
      ...(folderId !== undefined && { folderId }),
      // ponytail: first page only; add a cursor arg when projects outgrow it.
      paginationOpts: { numItems: MAX_LISTED_PROJECT_ARTIFACTS, cursor: null },
      apiKey,
    });
    return page;
  }
  const taskId = await resolveTaskIdOrRef(
    ctx,
    apiKey,
    taskIdentifier,
    "taskId",
    getProjectId
  );
  return ctx.runQuery(api.artifacts.artifacts.listTaskArtifactsByTask, {
    taskId,
    apiKey,
  });
};


export const handleGetTaskArtifact: ToolHandler = async ({ ctx, apiKey, args }) => {
  const artifactId = should.beId<"artifacts">(args, "artifactId");
  const includeComments = should.beOptionalBoolean(args, "includeComments");
  const commentsStatus = should.beOptionalEnum(args, "commentsStatus", [
    "open",
    "resolved",
  ] as const);

  const versionId = should.beOptionalId<"artifactVersions">(args, "versionId");

  const artifact = await ctx.runQuery(api.artifacts.artifacts.getTaskArtifact, {
    artifactId,
    ...(versionId !== undefined && { versionId }),
    apiKey,
  });
  if (!includeComments || artifact === null) {
    return artifact;
  }

  return {
    ...artifact,
    comments: await fetchArtifactCommentThreads(ctx, apiKey, artifactId, commentsStatus),
  };
};

const MAX_LISTED_VERSIONS = 100;

export const handleListTaskArtifactVersions: ToolHandler = async ({ ctx, apiKey, args }) => {
  const artifactId = should.beId<"artifacts">(args, "artifactId");
  const { page } = await ctx.runQuery(api.artifacts.artifacts.listArtifactVersions, {
    artifactId,
    // ponytail: first page only, like the project list; add a cursor arg when histories outgrow it.
    paginationOpts: { numItems: MAX_LISTED_VERSIONS, cursor: null },
    apiKey,
  });
  return page;
};

export const handleCreateTaskArtifact: ToolHandler = async ({
  ctx,
  apiKey,
  attributionToken,
  args,
  getProjectId,
}) => {
  const taskIdentifier = should.beOptionalString(args, "taskId");
  const visibility = should.beOptionalEnum(args, "visibility", VISIBILITIES);
  const folderId = should.beOptionalId<"artifactFolders">(args, "folderId");
  const explicitProject = should.beOptionalBoolean(args, "project") === true;
  if (explicitProject && taskIdentifier !== undefined) throwInvalidParams("Pass taskId, or project: true, but not both");
  const namesProject = should.beOptionalString(args, "projectId") !== undefined;
  if (taskIdentifier === undefined && !explicitProject && visibility === undefined && folderId === undefined && namesProject) {
    throwInvalidParams("projectId alone picks no target: pass project: true, visibility or folderId for a project artifact, or leave projectId out for the default");
  }
  // Without a task a visibility means the project, and a folder names its own. With none of them the backend applies
  // the agent default (docs/specs/project-artifacts.md#agent-defaults). With a task, it rejects `private` and a folder.
  const needsProject = folderId !== undefined ? namesProject : explicitProject || visibility !== undefined;
  const target =
    taskIdentifier !== undefined
      ? { taskId: await resolveTaskIdOrRef(ctx, apiKey, taskIdentifier, "taskId", getProjectId) }
      : needsProject
        ? { projectId: await getProjectId() }
        : {};
  const name = should.beTrimmedString(args, "name");
  const content = should.beOptionalString(args, "content");
  const contentType = should.beOptionalEnum(args, "contentType", ["markdown", "html"] as const);
  const preview = should.beOptionalString(args, "preview");
  const runId = should.beOptionalString(args, "runId");

  return ctx.runMutation(api.artifacts.artifacts.createTaskArtifact, {
    ...target,
    ...(visibility !== undefined && { visibility }),
    ...(folderId !== undefined && { folderId }),
    name,
    ...(preview !== undefined && { preview }),
    ...(content !== undefined && { content }),
    ...(contentType !== undefined && { contentType }),
    ...(runId !== undefined && { runId }),
    apiKey,
    attributionToken,
  });
};

export const handleUpdateTaskArtifact: ToolHandler = async ({ ctx, apiKey, attributionToken, args }) => {
  const artifactId = should.beId<"artifacts">(args, "artifactId");
  const name = should.beOptionalString(args, "name");
  const content = should.beOptionalString(args, "content");
  const preview = should.beOptionalString(args, "preview");
  const visibility = should.beOptionalEnum(args, "visibility", VISIBILITIES);
  const runId = should.beNullableString(args, "runId");

  return retryOnWriteConflict(() =>
    ctx.runMutation(api.artifacts.artifacts.updateTaskArtifact, {
      artifactId,
      ...(name !== undefined && { name }),
      ...(content !== undefined && { content }),
      ...(preview !== undefined && { preview }),
      ...(visibility !== undefined && { visibility }),
      ...(runId !== undefined && { runId }),
      apiKey,
      attributionToken,
    })
  );
};

export const handleReplaceInTaskArtifact: ToolHandler = async ({ ctx, apiKey, attributionToken, args }) => {
  const artifactId = should.beId<"artifacts">(args, "artifactId");
  const oldString = should.beString(args, "oldString");
  const newString = args.newString;
  const replaceAll = should.beOptionalBoolean(args, "replaceAll");

  if (typeof newString !== "string") {
    throwInvalidParams("newString is required and must be a string");
  }

  const result = await retryOnWriteConflict(() =>
    ctx.runMutation(api.artifacts.artifacts.replaceInTaskArtifact, {
      artifactId,
      oldString,
      newString,
      replaceAll: replaceAll ?? false,
      apiKey,
      attributionToken,
    })
  );

  if (result.ok === false) {
    return {
      isError: true,
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    } satisfies ToolResult;
  }

  return result;
};

const beArtifacts = (args: Record<string, unknown>) => should.beIdOrIds<"artifacts">(args, "artifactId", "artifactIds", ARTIFACT_BATCH_MAX);
const toItems = (ids: Id<"artifacts">[]) => ids.map((id) => ({ kind: "artifact" as const, id }));

export const handleMoveTaskArtifact: ToolHandler = async ({
  ctx,
  apiKey,
  attributionToken,
  args,
  getProjectId,
}) => {
  const artifacts = beArtifacts(args);
  const folderId = should.beNullableId<"artifactFolders">(args, "folderId");
  // Null moves it to the project, and so does a folder (docs/specs/project-artifacts.md#mcp).
  const taskId =
    args.taskId === null || (args.taskId === undefined && folderId !== undefined)
      ? null
      : await resolveTaskIdOrRef(ctx, apiKey, should.beString(args, "taskId"), "taskId", getProjectId);

  const to = { taskId, ...(folderId !== undefined && { folderId }), apiKey, attributionToken };
  if ("id" in artifacts) return ctx.runMutation(api.artifacts.artifacts.moveTaskArtifact, { artifactId: artifacts.id, ...to });
  return ctx.runMutation(api.artifacts.batch.move, { items: toItems(artifacts.ids), ...to });
};

export const handleDeleteTaskArtifact: ToolHandler = async ({ ctx, apiKey, attributionToken, args }) => {
  const artifacts = beArtifacts(args);
  if ("id" in artifacts) return ctx.runMutation(api.artifacts.artifacts.deleteTaskArtifact, { artifactId: artifacts.id, apiKey, attributionToken });
  return ctx.runMutation(api.artifacts.batch.remove, { items: toItems(artifacts.ids), apiKey, attributionToken });
};
