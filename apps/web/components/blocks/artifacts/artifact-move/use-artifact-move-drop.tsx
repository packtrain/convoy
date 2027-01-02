"use client";

import { useState, type DragEvent, type HTMLAttributes } from "react";
import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { ConfirmDialog } from "@/components/ui/dialog";
import { showConvexErrorToast } from "@/lib/errors";
import { dragFitsFolderKind, dragHasArtifactForProject, dragHasFolderItemForProject, dragIsPinned, dragPrivateCounts, readResourceDragPayloads, type ResourceDragPayload } from "@/lib/tasks/resource-drag";
import { folderLabel, useMoveToFolder, type FolderDestination } from "./use-move-to-folder";

/** A folder also takes the project's own files and folders. */
type MoveTo = "project" | FolderDestination | { taskId: Id<"tasks">; taskRef: string };

const taskOf = (to: MoveTo) => (typeof to === "object" && "taskId" in to ? to : null);
const folderOf = (to: MoveTo) => (typeof to === "object" && "folderId" in to ? to : null);
const targetKey = (to: MoveTo) => (to === "project" ? to : "taskId" in to ? to.taskId : (to.folderId ?? "root"));

/** What makes an element a drop target, from `useArtifactMoveDrops`. */
export interface DropTarget {
  isOver: boolean;
  /** What a private folder would do to what is over it: for several, how many files turn private and how many of them lose a pin. */
  dragged: { isPinned: boolean; several: ReturnType<typeof dragPrivateCounts> };
  dropProps: Required<Pick<HTMLAttributes<HTMLElement>, "onDragOver" | "onDragLeave" | "onDrop">>;
}

function describeMove(artifact: ResourceDragPayload, to: MoveTo) {
  const task = taskOf(to);
  if (!task) {
    const folder = folderOf(to);
    const place = folder?.folderId ? folderLabel(folder) : "the workspace";
    return {
      place,
      title: `Move "${artifact.name}" to ${place}?`,
      text: folder?.isPrivate
        ? `It leaves ${artifact.taskRef ?? "its task"} and becomes Private, so only you and your agents see it.`
        : `It leaves ${artifact.taskRef ?? "its task"} and joins the workspace's artifacts as Team, so everyone in the workspace sees it.`,
      confirm: folder?.folderId ? "Move to folder" : "Move to workspace",
    };
  }
  return {
    place: task.taskRef,
    title: `Move "${artifact.name}" to ${task.taskRef}?`,
    // Visibility is from drag start and may have changed since, so the Team outcome is always stated.
    // Only project artifacts are pinned, so a move into a task clears a pin (docs/specs/project-artifacts.md#moving).
    text: `${artifact.isPrivate ? "It's private now. " : ""}It leaves the workspace's artifacts for ${task.taskRef}'s Resources, where everyone in the workspace sees it. ${artifact.isPinned ? "It leaves the sidebar." : "If it's pinned, it leaves the sidebar."}`,
    confirm: `Move to ${task.taskRef}`,
  };
}

/** `useArtifactMoveDrops` with one target. Without a `projectId` or a `to` it accepts nothing. */
export function useArtifactMoveDrop({ projectId, to }: { projectId: string | undefined; to: MoveTo | null }) {
  const { dropTarget, dialog } = useArtifactMoveDrops({ projectId: to === null ? undefined : projectId, scope: to === null ? "" : targetKey(to) });
  return { ...dropTarget(to ?? "project"), dialog };
}

/**
 * Drop targets that move an artifact between a task and its project after a confirm, and a file or folder into
 * a folder at once (docs/specs/project-artifacts.md#moving). Another `scope` or project discards an open confirm.
 * Without a `projectId` they accept nothing.
 */
export function useArtifactMoveDrops({ projectId, scope, onMoved }: { projectId: string | undefined; scope: string; onMoved?: (ids: string[]) => void }) {
  const [over, setOver] = useState<string | null>(null);
  const [dragged, setDragged] = useState<DropTarget["dragged"]>({ isPinned: false, several: null });
  const [pending, setPending] = useState<{ artifact: ResourceDragPayload; to: MoveTo; scope: string } | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [isMoving, setIsMoving] = useState(false);
  const move = useMutation(api.artifacts.artifacts.moveTaskArtifact);
  const moveToFolder = useMoveToFolder(onMoved);
  const fullScope = projectId === undefined ? null : `${projectId}:${scope}`;
  if (pending && pending.scope !== fullScope) {
    setPending(null);
    setIsOpen(false);
  }

  /** With `tasksOnly` a folder leaves the project's own items alone. `area` tells apart two targets for one place, so only the one under the pointer lights up. */
  const dropTarget = (to: MoveTo, { tasksOnly = false, area = "" } = {}): DropTarget => {
    const key = area + targetKey(to);
    const folder = folderOf(to);
    const into = folder?.folderId ? { id: folder.folderId, kind: folder.isPrivate ? ("private" as const) : ("team" as const) } : null;
    const isMovable = (dataTransfer: DataTransfer) => projectId !== undefined && dragHasArtifactForProject(dataTransfer, projectId, taskOf(to) ? "project" : "task");
    // The page around a folder would take it and offer another place.
    const refuses = (dataTransfer: DataTransfer) => into !== null && isMovable(dataTransfer) && !dragFitsFolderKind(dataTransfer, into.kind);
    const accepts = (dataTransfer: DataTransfer) =>
      projectId !== undefined &&
      ((isMovable(dataTransfer) && !refuses(dataTransfer)) || (folder !== null && !tasksOnly && dragHasFolderItemForProject(dataTransfer, projectId, into)));
    return {
      isOver: over === key,
      dragged,
      dropProps: {
        onDragOver: (event: DragEvent<HTMLElement>) => {
          if (refuses(event.dataTransfer)) {
            event.stopPropagation();
            setOver(null);
            return;
          }
          if (!accepts(event.dataTransfer)) return;
          event.preventDefault();
          // Outer drop zones (file uploads, the page) must not take it too.
          event.stopPropagation();
          event.dataTransfer.dropEffect = "move";
          setOver(key);
          const next = { isPinned: dragIsPinned(event.dataTransfer), several: dragPrivateCounts(event.dataTransfer, folder?.above) };
          // Dragover repeats while the pointer rests, so the same drag keeps its state.
          setDragged((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
        },
        onDragLeave: (event: DragEvent<HTMLElement>) => {
          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
          setOver((current) => (current === key ? null : current));
        },
        onDrop: (event: DragEvent<HTMLElement>) => {
          setOver(null);
          if (!accepts(event.dataTransfer)) return;
          event.preventDefault();
          event.stopPropagation();
          const payloads = readResourceDragPayloads(event.dataTransfer);
          if (payloads.length === 0 || payloads.some((payload) => payload.projectId !== projectId) || fullScope === null) return;
          const items = payloads.flatMap(({ kind, resourceId: id, name, folderId, taskId }) =>
            kind === "attachment" || taskId !== undefined ? [] : [{ kind, id, name, folderId }]
          );
          if (folder && items.length === payloads.length) {
            void moveToFolder(items, folder);
          } else if (payloads.length === 1 && payloads[0].kind === "artifact") {
            setPending({ artifact: payloads[0], to, scope: fullScope });
            setIsOpen(true);
          }
        },
      },
    };
  };

  const confirm = async () => {
    if (!pending) return;
    const { artifact, to } = pending;
    const folderId = folderOf(to)?.folderId;
    setIsMoving(true);
    try {
      await move({
        artifactId: artifact.resourceId as Id<"artifacts">,
        taskId: taskOf(to)?.taskId ?? null,
        ...(folderId && { folderId }),
        // Where it was dragged from: the server rejects the move if it moved since.
        expectedTaskId: (artifact.taskId ?? null) as Id<"tasks"> | null,
        ...(artifact.folderId !== undefined && { expectedFolderId: artifact.folderId as Id<"artifactFolders"> | null }),
      });
      toast.success(`"${artifact.name}" moved to ${describeMove(artifact, to).place}`);
      setIsOpen(false);
    } catch (error) {
      showConvexErrorToast(error, "Failed to move the artifact");
      // The server refused it, and nothing here can be changed, so a retry fails too. Other errors may pass.
      if (error instanceof ConvexError) setIsOpen(false);
    } finally {
      setIsMoving(false);
    }
  };

  // The payload outlives `isOpen`, so the copy holds through the close animation.
  const copy = pending && describeMove(pending.artifact, pending.to);
  const dialog = (
    <ConfirmDialog
      open={isOpen}
      onClose={() => {
        if (!isMoving) setIsOpen(false);
      }}
      size="md"
      // The title names the item and the place, and a long name may have no spaces.
      dialogContentClassName="wrap-anywhere **:data-[slot=dialog-title]:pr-6 **:data-[slot=dialog-title]:leading-snug"
      title={copy?.title}
      text={copy?.text}
      busy={isMoving}
      disabled={isMoving}
      confirm={{ label: copy?.confirm, onClick: () => void confirm(), autoCloseOnClick: false }}
    />
  );

  return { dropTarget, dialog };
}
