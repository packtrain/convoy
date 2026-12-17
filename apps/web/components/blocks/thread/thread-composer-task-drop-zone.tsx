"use client";

import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import {
  dragHasTasksForProject,
  readTaskDragPayload,
} from "@/lib/tasks/task-drag";
import {
  dragHasArtifactForProject,
  dragHasResource,
  readResourceDragPayload,
} from "@/lib/tasks/resource-drag";

type DropKind = "task" | "artifact";

interface ThreadComposerTaskDropZoneProps {
  projectId: string | null;
  /** First root task of the drag; the composer holds at most one attached task. */
  onDropTask: (task: { id: string; refId: string }) => void;
  /** Artifact pill dropped from a task's Resources; omit to ignore artifact drags (OS-3036). */
  onDropArtifact?: (artifact: { artifactId: string; name: string }) => void;
  taskDropDisabled?: boolean;
  children: ReactNode;
  className?: string;
}

/**
 * Drop target that attaches a dragged task row or artifact pill to the thread
 * composer. Gates on the cross-surface drag MIMEs, so file drags fall through
 * to the composer's own file handling untouched.
 */
export function ThreadComposerTaskDropZone({
  projectId,
  onDropTask,
  onDropArtifact,
  taskDropDisabled = false,
  children,
  className,
}: ThreadComposerTaskDropZoneProps) {
  const [dragKind, setDragKind] = useState<DropKind | null>(null);

  const acceptedKind = (dataTransfer: DataTransfer): DropKind | null => {
    if (!projectId) return null;
    if (!taskDropDisabled && dragHasTasksForProject(dataTransfer, projectId)) return "task";
    // Task artifacts only, until project artifact mentions land (docs/specs/project-artifacts.md#threads).
    if (onDropArtifact && dragHasArtifactForProject(dataTransfer, projectId, "task")) return "artifact";
    return null;
  };

  /** A Convoy resource drag the composer refuses still must not reach the editor, which would insert its text. */
  const swallowRefused = (event: React.DragEvent<HTMLDivElement>) => {
    if (!dragHasResource(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "none";
  };

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    const kind = acceptedKind(event.dataTransfer);
    if (!kind) {
      swallowRefused(event);
      return;
    }
    event.preventDefault();
    // These drags must not reach the Tiptap editor below: its ProseMirror
    // dragover/drop handling would show a text drop cursor and insert the
    // drag's text/plain id as editor content.
    event.stopPropagation();
    // Must stay within the drag's effectAllowed ("move", set by both sources)
    // — a disallowed effect makes the browser cancel the drop.
    event.dataTransfer.dropEffect = "move";
    setDragKind(kind);
  };

  const handleDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
    const related = event.relatedTarget;
    if (related instanceof Node && event.currentTarget.contains(related)) {
      return;
    }
    setDragKind(null);
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    setDragKind(null);
    const kind = acceptedKind(event.dataTransfer);
    if (!kind) {
      swallowRefused(event);
      return;
    }
    // stopPropagation in the capture phase keeps the drop away from both the
    // Tiptap editor (whose native drop handler would insert the drag's
    // text/plain id as text) and the table's document-level ambient-drop
    // listener (which would treat it as a row reorder).
    event.preventDefault();
    event.stopPropagation();
    if (kind === "artifact") {
      const payload = readResourceDragPayload(event.dataTransfer);
      if (payload?.kind === "artifact" && payload.projectId === projectId) {
        onDropArtifact?.({ artifactId: payload.resourceId, name: payload.name });
      }
      return;
    }
    const payload = readTaskDragPayload(event.dataTransfer);
    const refId = payload?.projectId === projectId ? payload.taskRefIds?.[0] : undefined;
    if (!payload || !refId) {
      return;
    }
    onDropTask({ id: payload.taskIds[0], refId });
  };

  return (
    <div
      className={cn("relative", className)}
      onDragOverCapture={handleDragOver}
      onDragLeave={handleDragLeave}
      onDropCapture={handleDrop}
    >
      {children}
      {dragKind && (
        <div
          data-testid="thread-composer-task-drop-overlay"
          className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-lg border-2 border-dashed border-primary/50 bg-primary/5"
        >
          <span className="rounded-lg bg-background/90 px-4 py-2 text-sm font-medium text-foreground">
            {dragKind === "task" ? "Drop to attach task" : "Drop to attach artifact"}
          </span>
        </div>
      )}
    </div>
  );
}
