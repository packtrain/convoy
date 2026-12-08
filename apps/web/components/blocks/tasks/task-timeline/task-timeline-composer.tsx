"use client";

import { useState, type ReactNode } from "react";
import { MessageSquare, MessageSquareMore, type LucideIcon } from "lucide-react";
import { CommentComposer } from "@/components/blocks/tasks/comments";
import { TaskThreadComposer } from "@/components/blocks/tasks/task-thread-composer";
import type { TimelineSortDirection, TimelineThreadContext } from "@/lib/tasks/timeline/rows";
import type { Task } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";
import { VIEW_ONLY_REASON } from "@/lib/authz/use-project-permissions";
import { COMPOSER_TRIGGER_RAIL_PADDING_CLASS } from "./rail-geometry";

/**
* The timeline's in-stream composer (OS-1590, `docs/specs/task-timeline.md`): the two mode buttons
* over one input, which rests as a single line and opens on focus.
*
* Both sides stay **mounted** while the other shows, hidden with `hidden`: unmounting the comment
* composer would drop its pending uploads, the thread composer its draft provider.
*/
export type TimelineComposerMode = "comment" | "thread";

/**
 * On the Activity header's wrapper: while the open thread tray rises over the header it fades
 * out, rather than poke out above the tray. The host's section is `group/activity`.
 */
export const COMPOSER_OPEN_HIDES_HEADER_CLASS =
  "transition-opacity duration-200 group-has-[[data-composer-open]]/activity:pointer-events-none group-has-[[data-composer-open]]/activity:opacity-0";

export function TaskTimelineComposer({
  task,
  threadContext,
  mode,
  onModeChange,
  threadFocusRequestKey,
  sortDirection,
  canComment = true,
}: {
  task: Task;
  /** Absent outside a project route, where the thread side is unavailable. */
  threadContext?: TimelineThreadContext;
  mode: TimelineComposerMode;
  onModeChange: (mode: TimelineComposerMode) => void;
  threadFocusRequestKey: number;
  /** Which way the stream reads; the view-only line closes the panel reading oldest-first. */
  sortDirection: TimelineSortDirection;
  /** False for read-only viewers: the comment side is not mounted. */
  canComment?: boolean;
}) {
  const [threadOpen, setThreadOpen] = useState(false);
  // A view-only caller gets one line, not a dead input (docs/specs/read-only-viewer-ux.md).
  if (!canComment && !threadContext) {
    return (
      <p className={cn("px-4 text-sm text-muted-foreground", sortDirection === "asc" && "pb-4")}>
        {VIEW_ONLY_REASON}
      </p>
    );
  }

  // With only one side there is nothing to swap to, so it is the whole composer and has no mode buttons.
  const resolvedMode = !threadContext ? "comment" : !canComment ? "thread" : mode;

  return (
    <div data-composer-open={(threadOpen && resolvedMode === "thread") || undefined} className="px-4 py-3">
      {threadContext && canComment ? (
        <ComposerModes>
          <ComposerModeButton icon={MessageSquareMore} label="Start a thread" active={resolvedMode === "thread"} onClick={() => onModeChange("thread")} />
          <ComposerModeButton icon={MessageSquare} label="Add comment" active={resolvedMode === "comment"} onClick={() => onModeChange("comment")} />
        </ComposerModes>
      ) : null}

      {canComment ? (
        <div className={resolvedMode === "comment" ? "block" : "hidden"}>
          {/* The composer owns the sidebar footer's chrome; in-stream it needs neither the rule nor the padding. */}
          <CommentComposer taskId={task._id} disabled={task.isArchived} className="border-t-0 p-0" collapsible />
        </div>
      ) : null}

      {threadContext ? (
        <div className={resolvedMode === "thread" ? "block" : "hidden"}>
          <TaskThreadComposer
            projectId={threadContext.projectId}
            organizationSlug={threadContext.organizationSlug}
            projectAlias={threadContext.projectAlias}
            task={task}
            focusRequestKey={threadFocusRequestKey}
            composerContainerClassName="p-0"
            collapsible
            onOpenChange={setThreadOpen}
          />
        </div>
      ) : null}
    </div>
  );
}

/** The mode buttons' row over the input. */
export function ComposerModes({ children }: { children: ReactNode }) {
  return (
    // The left padding carries the first icon out to the activity rail's column (`rail-geometry.ts`).
    <div role="group" aria-label="Composer" className={cn(COMPOSER_TRIGGER_RAIL_PADDING_CLASS, "mb-1 flex items-center gap-5")}>
      {children}
    </div>
  );
}

/** One of the two modes over the input; the pressed one is the input showing. */
export function ComposerModeButton({
  icon: Icon,
  label,
  active,
  onClick,
  disabled,
}: {
  icon: LucideIcon;
  label: string;
  active: boolean;
  onClick?: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      className={cn(
        "flex cursor-pointer items-center gap-2 py-1 text-sm transition-colors disabled:cursor-default",
        active ? "text-foreground" : "text-muted-foreground hover:text-foreground disabled:hover:text-muted-foreground"
      )}
    >
      <Icon className="size-4 shrink-0" />
      {label}
    </button>
  );
}
