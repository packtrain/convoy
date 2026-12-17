import { api } from "../../../_generated/api";
import { retryOnWriteConflict } from "../../../lib/collaboration/sync";
import { should, throwInvalidParams } from "../../lib/should";
import { resolveTaskIdOrRef } from "../../lib/tasks/resolution";
import type { ToolHandler, ToolResult } from "../context";
import { fetchArtifactCommentThreads } from "./artifactComments";

const MAX_LISTED_PROJECT_ARTIFACTS = 100;

export const handleListTaskArtifacts: ToolHandler = async ({
  ctx,
  apiKey,
  args,
  getProjectId,
}) => {
  const taskIdentifier = should.beOptionalString(args, "taskId");
  if (taskIdentifier === undefined) {
    const { page } = await ctx.runQuery(api.artifacts.artifacts.listProjectArtifacts, {
      projectId: await getProjectId(),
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

  const artifact = await ctx.runQuery(api.artifacts.artifacts.getTaskArtifact, {
    artifactId,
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

export const handleCreateTaskArtifact: ToolHandler = async ({
  ctx,
  apiKey,
  attributionToken,
  args,
  getProjectId,
}) => {
  const taskIdentifier = should.beOptionalString(args, "taskId");
  const project = should.beOptionalBoolean(args, "project") === true;
  if (project === (taskIdentifier !== undefined)) throwInvalidParams("Pass taskId, or project: true, but not both");
  const target = project
    ? { projectId: await getProjectId() }
    : { taskId: await resolveTaskIdOrRef(ctx, apiKey, taskIdentifier!, "taskId", getProjectId) };
  const name = should.beTrimmedString(args, "name");
  const content = should.beOptionalString(args, "content");
  const contentType = should.beOptionalEnum(args, "contentType", ["markdown", "html"] as const);
  const preview = should.beOptionalString(args, "preview");
  const runId = should.beOptionalString(args, "runId");

  return ctx.runMutation(api.artifacts.artifacts.createTaskArtifact, {
    ...target,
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
  const runId = should.beNullableString(args, "runId");

  return retryOnWriteConflict(() =>
    ctx.runMutation(api.artifacts.artifacts.updateTaskArtifact, {
      artifactId,
      ...(name !== undefined && { name }),
      ...(content !== undefined && { content }),
      ...(preview !== undefined && { preview }),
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

export const handleMoveTaskArtifact: ToolHandler = async ({
  ctx,
  apiKey,
  attributionToken,
  args,
  getProjectId,
}) => {
  const artifactId = should.beId<"artifacts">(args, "artifactId");
  const taskIdentifier = should.beString(args, "taskId");
  const taskId = await resolveTaskIdOrRef(
    ctx,
    apiKey,
    taskIdentifier,
    "taskId",
    getProjectId
  );

  return ctx.runMutation(api.artifacts.artifacts.moveTaskArtifact, {
    artifactId,
    taskId,
    apiKey,
    attributionToken,
  });
};

export const handleDeleteTaskArtifact: ToolHandler = async ({ ctx, apiKey, attributionToken, args }) => {
  const artifactId = should.beId<"artifacts">(args, "artifactId");
  return ctx.runMutation(api.artifacts.artifacts.deleteTaskArtifact, {
    artifactId,
    apiKey,
    attributionToken,
  });
};
