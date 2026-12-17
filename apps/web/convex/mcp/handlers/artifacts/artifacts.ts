import { api } from "../../../_generated/api";
import { retryOnWriteConflict } from "../../../lib/collaboration/sync";
import { should, throwInvalidParams } from "../../lib/should";
import { resolveTaskIdOrRef } from "../../lib/tasks/resolution";
import type { ToolHandler, ToolResult } from "../context";
import { fetchArtifactCommentThreads } from "./artifactComments";

const MAX_LISTED_PROJECT_ARTIFACTS = 100;
const VISIBILITIES = ["private", "team"] as const;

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
  const explicitProject = should.beOptionalBoolean(args, "project") === true;
  if (explicitProject && taskIdentifier !== undefined) throwInvalidParams("Pass taskId, or project: true, but not both");
  if (taskIdentifier === undefined && !explicitProject && visibility === undefined && should.beOptionalString(args, "projectId") !== undefined) {
    throwInvalidParams("projectId alone picks no target: pass project: true or visibility for a project artifact, or leave projectId out for the default");
  }
  // Without a task a visibility means the project; neither leaves the agent default to the backend
  // (docs/specs/project-artifacts.md#agent-defaults). With one, the backend rejects `private`.
  const target =
    taskIdentifier !== undefined
      ? { taskId: await resolveTaskIdOrRef(ctx, apiKey, taskIdentifier, "taskId", getProjectId) }
      : explicitProject || visibility !== undefined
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

export const handleMoveTaskArtifact: ToolHandler = async ({
  ctx,
  apiKey,
  attributionToken,
  args,
  getProjectId,
}) => {
  const artifactId = should.beId<"artifacts">(args, "artifactId");
  // Null moves it to the project (docs/specs/project-artifacts.md#mcp).
  const taskId =
    args.taskId === null
      ? null
      : await resolveTaskIdOrRef(ctx, apiKey, should.beString(args, "taskId"), "taskId", getProjectId);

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
