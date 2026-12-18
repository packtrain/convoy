"use client";

import { clampChars } from "@/convex/lib/shared/strings";
import { useCallback } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useProjectPermissions } from "@/lib/authz/use-project-permissions";

interface CreateArtifactArgs {
  name: string;
  content?: string;
  contentType?: "markdown" | "html";
  runId?: string;
}

// The web only renames; content saves through the live doc (docs/specs/task-artifacts.md#live-editing).
interface UpdateArtifactArgs {
  artifactId: Id<"artifacts">;
  name: string;
}

export type ArtifactFileContentType = "markdown" | "html";

const ARTIFACT_FILE_EXTENSION_REGEX = /\.(md|html?)$/i;

/** Markdown and HTML files upload as artifacts; anything else isn't one. */
export function getArtifactFileContentType(file: File): ArtifactFileContentType | null {
  const extension = file.name.match(ARTIFACT_FILE_EXTENSION_REGEX)?.[1]?.toLowerCase();
  if (extension === "md") return "markdown";
  if (extension === "htm" || extension === "html") return "html";
  return null;
}

// The server's name limit (convex/artifacts/lib/normalize.ts): a long file name is cut rather than failing the upload.
const MAX_ARTIFACT_NAME_LENGTH = 120;
export const artifactNameFromFile = (file: File) =>
  clampChars(file.name.replace(ARTIFACT_FILE_EXTENSION_REGEX, "").trim(), MAX_ARTIFACT_NAME_LENGTH).trim() || "Untitled";

export function useTaskArtifacts(taskId: Id<"tasks"> | undefined) {
  const artifacts = useQuery(
    api.artifacts.artifacts.listTaskArtifactsByTask,
    taskId ? { taskId } : "skip"
  );

  const createMutation = useMutation(api.artifacts.artifacts.createTaskArtifact);
  const updateMutation = useMutation(api.artifacts.artifacts.updateTaskArtifact);
  const deleteMutation = useMutation(api.artifacts.artifacts.deleteTaskArtifact);

  const createArtifact = useCallback(
    async (args: CreateArtifactArgs) => {
      if (!taskId) {
        throw new Error("Task ID is required to create an artifact");
      }
      return await createMutation({ taskId, ...args });
    },
    [taskId, createMutation]
  );

  const updateArtifact = useCallback(
    async (args: UpdateArtifactArgs) => {
      await updateMutation(args);
    },
    [updateMutation]
  );

  const deleteArtifact = useCallback(
    async (artifactId: Id<"artifacts">) => {
      await deleteMutation({ artifactId });
    },
    [deleteMutation]
  );

  return {
    artifacts,
    createArtifact,
    updateArtifact,
    deleteArtifact,
  };
}

export function useTaskArtifact(artifactId: string | null | undefined) {
  return useQuery(
    api.artifacts.artifacts.getTaskArtifactSafe,
    artifactId ? { artifactId } : "skip"
  );
}

/** Update mutation for surfaces that render an artifact without its task context (full page). */
export function useUpdateTaskArtifact() {
  const updateMutation = useMutation(api.artifacts.artifacts.updateTaskArtifact);

  return useCallback(
    async (args: UpdateArtifactArgs) => {
      await updateMutation(args);
    },
    [updateMutation]
  );
}

/**
 * Owning-task context for surfaces that render an artifact without a task
 * sidebar (full page): the task (null for a project artifact) for back links
 * and thread handoff, plus whether the artifact must render read-only (parity
 * with the sidebar panel). `isReadOnly` is `undefined` while loading; treat
 * that as read-only until resolved.
 */
export function useArtifactOwningTask(artifact: { taskId?: Id<"tasks">; projectId: Id<"projects"> } | null | undefined) {
  const taskId = artifact?.taskId;
  const task = useQuery(api.tasks.core.getById, taskId ? { id: taskId } : "skip");
  // Same rule as the sidebar panel: archived or no task write access.
  const { myRole, readOnlyReason } = useProjectPermissions(artifact?.projectId ?? null);
  if (artifact && !taskId) {
    return { task: null, isReadOnly: myRole === undefined ? undefined : readOnlyReason !== null };
  }
  return {
    task,
    // A null task (deleted/inaccessible) stays read-only defensively; the
    // artifact query itself already gates view access.
    isReadOnly:
      task === undefined || (task !== null && myRole === undefined)
        ? undefined
        : task === null || task.isArchived || readOnlyReason !== null,
  };
}
