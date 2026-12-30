"use client";

import { useState, type DragEvent } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { ConfirmDialog } from "@/components/ui/dialog";
import { showConvexErrorToast } from "@/lib/errors";
import { dragHasArtifactForProject, readResourceDragPayload, type ResourceDragPayload } from "@/lib/tasks/resource-drag";

type MoveTo = "project" | { taskId: Id<"tasks">; taskRef: string };

function describeMove(artifact: ResourceDragPayload, to: MoveTo) {
  if (to === "project") {
    return {
      title: `Move "${artifact.name}" to the workspace?`,
      text: `It leaves ${artifact.taskRef ?? "its task"} and joins the workspace's artifacts as Team, so everyone in the workspace sees it.`,
      confirm: "Move to workspace",
    };
  }
  return {
    title: `Move "${artifact.name}" to ${to.taskRef}?`,
    // Visibility is from drag start and may have changed since, so the Team outcome is always stated.
    // Only project artifacts are pinned, so a move into a task clears a pin (docs/specs/project-artifacts.md#moving).
    text: `${artifact.isPrivate ? "It's private now. " : ""}It leaves the workspace's artifacts for ${to.taskRef}'s Resources, where everyone in the workspace sees it. ${artifact.isPinned ? "It leaves the sidebar." : "If it's pinned, it leaves the sidebar."}`,
    confirm: `Move to ${to.taskRef}`,
  };
}

/**
 * Drop target that moves an artifact between a task and its project after a confirm
 * (docs/specs/project-artifacts.md#moving). The project takes task artifacts, a task the project's own.
 * Without a `projectId` or a `to` it accepts nothing.
 */
export function useArtifactMoveDrop({ projectId, to }: { projectId: string | undefined; to: MoveTo | null }) {
  const [isOver, setIsOver] = useState(false);
  // The drop and the target it landed on; a different or vanished target discards it.
  const [pending, setPending] = useState<{ artifact: ResourceDragPayload; target: string } | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [isMoving, setIsMoving] = useState(false);
  const move = useMutation(api.artifacts.artifacts.moveTaskArtifact);
  const target = projectId === undefined || to === null ? null : `${projectId}:${to === "project" ? "project" : to.taskId}`;
  if (pending && pending.target !== target) {
    setPending(null);
    setIsOpen(false);
  }
  const accepts = (dataTransfer: DataTransfer) =>
    target !== null && dragHasArtifactForProject(dataTransfer, projectId as string, to === "project" ? "task" : "project");

  const dropProps = {
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!accepts(event.dataTransfer)) return;
      event.preventDefault();
      // Outer drop zones (file uploads, the page) must not take it too.
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
      setIsOver(true);
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setIsOver(false);
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      setIsOver(false);
      if (!accepts(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      const payload = readResourceDragPayload(event.dataTransfer);
      if (payload?.kind !== "artifact" || payload.projectId !== projectId || target === null) return;
      setPending({ artifact: payload, target });
      setIsOpen(true);
    },
  };

  const confirm = async () => {
    if (!pending || !to || pending.target !== target) return;
    const { artifact } = pending;
    setIsMoving(true);
    try {
      await move({
        artifactId: artifact.resourceId as Id<"artifacts">,
        taskId: to === "project" ? null : to.taskId,
        // Where it was dragged from: the server rejects the move if it moved since.
        expectedTaskId: (artifact.taskId ?? null) as Id<"tasks"> | null,
      });
      toast.success(`"${artifact.name}" moved to ${to === "project" ? "the workspace" : to.taskRef}`);
      setIsOpen(false);
    } catch (error) {
      showConvexErrorToast(error, "Failed to move the artifact");
    } finally {
      setIsMoving(false);
    }
  };

  // The payload outlives `isOpen`, so the copy holds through the close animation.
  const copy = pending && to ? describeMove(pending.artifact, to) : null;
  const dialog = (
    <ConfirmDialog
      open={isOpen}
      onClose={() => {
        if (!isMoving) setIsOpen(false);
      }}
      size="md"
      title={copy?.title}
      text={copy?.text}
      busy={isMoving}
      disabled={isMoving}
      confirm={{ label: copy?.confirm, onClick: () => void confirm(), autoCloseOnClick: false }}
    />
  );

  return { isOver, dropProps, dialog };
}
