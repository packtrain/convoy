"use client";

import { memo, useState, type MouseEvent, type ReactNode } from "react";
import { ImageIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { AppLink, href as toHref, type RouteTarget } from "@/lib/navigation";
import { CircularProgress } from "@/components/ui/circular-progress";
import { StatusDropdownMenu } from "@/components/blocks/tasks/status-dropdown-menu";
import { PriorityCell } from "@/components/blocks/tasks/task-table/cells/priority-cell";
import { AssigneeSelector } from "@/components/blocks/tasks/task-table/cells/assignee-selector";
import { DateTimePicker } from "@/components/lingua-time/datetime-picker";
import { TaskRefWithType } from "@/components/blocks/tasks/task-ref-with-type";
import { AgentThreadWorkIndicator } from "@/components/blocks/tasks/agent-thread-work/agent-thread-work-indicator";
import { AgentThreadWorkCell } from "@/components/blocks/tasks/agent-thread-work/agent-thread-work-cell";
import { TaskLabelChip } from "@/components/blocks/tasks/task-label-picker";
import { RecurrenceChip } from "@/components/blocks/tasks/recurrence";
import { BUILT_IN_TASK_TYPES } from "@/lib/tasks/task-types";
import { DATE_FORMAT } from "@/lib/tasks/constants";
import { Status } from "@/lib/tasks/status";
import { isClosedStatus } from "@/lib/tasks/status-policy";
import type { Id } from "@/convex/_generated/dataModel";
import type { TaskTableColumnId } from "@/lib/tasks/task-table-columns";
import type { ProjectLabelSummary, Status as TaskStatus, Task, TaskUpdate } from "@/lib/tasks/types";

const STATUS_GLOW_BG: Partial<Record<TaskStatus, string>> = {
  [Status.TRIAGE]: "bg-orange-600 dark:bg-orange-400",
  [Status.PLANNING]: "bg-purple-600 dark:bg-purple-400",
  [Status.PLAN_REVIEW]: "bg-cyan-600 dark:bg-cyan-400",
  [Status.IN_PROGRESS]: "bg-warning",
  [Status.IN_REVIEW]: "bg-info",
  [Status.BLOCKED]: "bg-destructive",
  [Status.DONE]: "bg-success",
};

export interface KanbanCardPresentation {
  hideStatus?: boolean;
  emphasizeStatus?: boolean;
}

export interface SubtaskProgress {
  completed: number;
  total: number;
}

export interface KanbanCardItem {
  task: Task;
  subtaskProgress?: SubtaskProgress;
  presentation?: KanbanCardPresentation;
  /** On an Occurrence: its Recurring task when the board loaded it, for its chip. */
  recurringTask?: Task;
  /** The board shows the Occurrence chip; other hosts (mobile list, Subtasks) leave it out. */
  occurrenceChip?: boolean;
}

export interface KanbanCardProps {
  task: Task;
  /** Makes the title a real link (task page subtasks); plain clicks still go through `onClick`'s host. */
  href?: RouteTarget;
  subtaskProgress?: SubtaskProgress;
  presentation?: KanbanCardPresentation;
  recurringTask?: Task;
  occurrenceChip?: boolean;
  projectId?: Id<"projects">;
  canUseThreads?: boolean;
  allowedStatuses?: TaskStatus[];
  hiddenTaskTableColumns?: readonly TaskTableColumnId[];
  /** The task's label, resolved by the host from the project labels. */
  label?: Pick<ProjectLabelSummary, "name"> & { color?: string } | null;
  /** Per-viewer "Show description" display setting (lib/tasks/card-view-prefs.ts). */
  showDescription?: boolean;
  /** The board shows the task's cover; the mobile list and Subtasks leave it out (docs/specs/task-covers.md). */
  showCover?: boolean;
  onTaskUpdate?: (taskId: Task["_id"], updates: TaskUpdate) => void;
  onInviteClick?: () => void;
  onAddAgentClick?: () => void;
  onClick?: (task: Task) => void;
  className?: string;
}

interface KanbanCardFooterControlProps {
  children: ReactNode;
  dataAttribute:
    | "data-kanban-card-status"
    | "data-kanban-card-due-date"
    | "data-kanban-card-priority"
    | "data-kanban-card-assignee";
}

function KanbanCardFooterControl({
  children,
  dataAttribute,
}: KanbanCardFooterControlProps) {
  return (
    <div
      {...{ [dataAttribute]: true }}
      className="flex items-center"
      // Control clicks, including portalled menus, must not open details.
      onClick={(event) => event.stopPropagation()}
    >
      {children}
    </div>
  );
}

/**
 * Always a full 16:9 frame. Tries Next's resized copy, then the original (an SVG, or a server that
 * can't reach storage), then leaves the plain card (docs/specs/task-covers.md#thumbnails).
 */
function KanbanCardCover({ url }: { url: string }) {
  const [failures, setFailures] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const src = [`/_next/image?url=${encodeURIComponent(url)}&w=640&q=75`, url][failures];
  if (!src) return null;
  return (
    <div className="relative flex aspect-video w-full items-center justify-center bg-muted">
      {/* Gone once loaded: a transparent image would show it. */}
      {!loaded && <ImageIcon aria-hidden className="size-6 text-muted-foreground/50" />}
      {/* Not draggable: the browser's own image drag would cancel the card's. */}
      {/* eslint-disable-next-line @next/next/no-img-element -- next/image throws in dev on an unlisted host; this falls back */}
      <img
        key={src}
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        onLoad={() => setLoaded(true)}
        onError={() => setFailures((count) => count + 1)}
        className="absolute inset-0 size-full object-cover"
      />
    </div>
  );
}

function collectTextFromProseMirrorNode(value: unknown): string[] {
  if (typeof value !== "object" || value === null) {
    return [];
  }

  const node = value as Record<string, unknown>;
  const text = typeof node.text === "string" ? [node.text] : [];
  const content = Array.isArray(node.content)
    ? node.content.flatMap(collectTextFromProseMirrorNode)
    : [];

  return [...text, ...content];
}

function getDescriptionPreview(description: string | null): string | null {
  const trimmed = description?.trim();
  if (!trimmed) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== "object" || parsed === null) {
      return trimmed;
    }

    const text = collectTextFromProseMirrorNode(parsed).join(" ").trim();
    return text || trimmed;
  } catch {
    return trimmed;
  }
}

// Memoized: a Board drag start re-renders the whole board, and card bodies are the
// bulk of it (docs/specs/task-kanban-status-columns.md, Board Ordering And Drag).
export const KanbanCard = memo(function KanbanCard({
  task,
  href,
  subtaskProgress,
  presentation,
  recurringTask,
  occurrenceChip,
  projectId,
  canUseThreads,
  allowedStatuses,
  hiddenTaskTableColumns = [],
  label,
  showDescription = false,
  showCover = false,
  onTaskUpdate,
  onInviteClick,
  onAddAgentClick,
  onClick,
  className,
}: KanbanCardProps) {
  const descriptionPreview = showDescription ? getDescriptionPreview(task.description) : null;
  const shouldShowSubtaskProgress = subtaskProgress !== undefined && subtaskProgress.total > 0;
  const hideStatus = presentation?.hideStatus ?? false;
  const emphasizeStatus = presentation?.emphasizeStatus ?? false;
  // Closed tasks are muted + struck through in every view (docs/specs/task-status-selection.md)
  const strikethrough = isClosedStatus(task.status);
  const isEditable = Boolean(onTaskUpdate);
  const showDueDate = !hiddenTaskTableColumns.includes("dueDate");
  const showPriority = !hiddenTaskTableColumns.includes("priority");
  const showAssignee = !hiddenTaskTableColumns.includes("assignee");
  const visibleLabel = label && !hiddenTaskTableColumns.includes("label") ? label : null;

  const handleTaskUpdate = (updates: TaskUpdate) => {
    onTaskUpdate?.(task._id, updates);
  };
  // The title button is the one focusable trigger; clicks anywhere else on the
  // card bubble here too, while footer controls stop propagation.
  const handleCardClick = (event: MouseEvent<HTMLDivElement>) => {
    // The title link navigates itself, and a Mod-click on it must not also open in place.
    if (!onClick || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) {
      return;
    }
    if (event.target instanceof Element && event.target.closest("a")) {
      return;
    }
    // The link covers only the title; a Mod-click elsewhere on a linked card still opens a new tab.
    if (href && (event.metaKey || event.ctrlKey)) {
      window.open(toHref(href), "_blank");
      return;
    }
    onClick(task);
  };

  const handleDateChange = (
    nextDate: Date | undefined | ((previous: Date | undefined) => Date | undefined)
  ) => {
    const currentDate = task.dueDate ? new Date(task.dueDate) : undefined;
    const resolvedDate = typeof nextDate === "function" ? nextDate(currentDate) : nextDate;
    const nextTimestamp = resolvedDate ? resolvedDate.getTime() : null;

    if (nextTimestamp === task.dueDate) {
      return;
    }

    handleTaskUpdate({ dueDate: nextTimestamp });
  };

  return (
    // Not a button itself: the title button is the keyboard and screen reader
    // entry, and this only widens its click target to the whole card.
    <div
      data-kanban-card
      onClick={onClick ? handleCardClick : undefined}
      className={cn(
        "relative w-full overflow-hidden rounded-lg border border-border bg-card text-left shadow-xs dark:border-transparent dark:shadow-none [&_svg]:saturate-70",
        onClick && "cursor-pointer transition-colors hover:border-muted-foreground/35",
        "has-[[data-task-card-body]:focus-visible]:ring-2 has-[[data-task-card-body]:focus-visible]:ring-ring",
        strikethrough && "opacity-75",
        className
      )}
    >
      {emphasizeStatus && STATUS_GLOW_BG[task.status] && (
        <div
          aria-hidden
          className={cn(
            "pointer-events-none absolute -bottom-10 -right-10 h-24 w-24 rounded-full blur-3xl opacity-30",
            STATUS_GLOW_BG[task.status]
          )}
        />
      )}
      {showCover && task.cover?.url ? <KanbanCardCover key={task.cover.url} url={task.cover.url} /> : null}
      {/* Card Body */}
      <div className="relative px-3 pt-2 pb-1">
        {/* Title */}
        <h4
          className={cn(
            "relative text-sm font-medium text-foreground leading-snug",
            strikethrough && "line-through text-muted-foreground"
          )}
        >
          {/* Inline before the first word, so a wrapped title flows under it; above the title button. */}
          {occurrenceChip && task.occurrenceOf ? (
            <span className="relative z-10 mr-1.5 inline-flex align-[-2px]">
              <RecurrenceChip
                task={task}
                recurringTask={recurringTask}
                onOpenRecurringTask={onClick && recurringTask && (() => onClick(recurringTask))}
                iconOnly
              />
            </span>
          ) : null}
          {onClick ? (
            <>
              {/* Covers the title instead of wrapping it: a button cannot hold the icon's button or wrap inline. */}
              {href ? (
                <AppLink
                  href={href}
                  data-task-card-body
                  aria-label={`Open ${task.name}`}
                  className="absolute inset-0 cursor-pointer focus-visible:outline-none"
                >
                  {null}
                </AppLink>
              ) : (
                <button
                  type="button"
                  data-task-card-body
                  aria-label={`Open task details for ${task.name}`}
                  className="absolute inset-0 cursor-pointer focus-visible:outline-none"
                />
              )}
              <span aria-hidden="true">{task.name}</span>
            </>
          ) : (
            task.name
          )}
        </h4>
        {descriptionPreview ? (
          <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
            {descriptionPreview}
          </p>
        ) : null}
      </div>

      {/* Card Footer */}
      <div
        data-kanban-card-footer
        className="relative flex items-center justify-between gap-2 px-3 pb-2 pt-1"
      >
        <div className="flex min-w-0 items-center gap-2">
          <div
            className="flex shrink-0 items-center"
            onClick={(event) => event.stopPropagation()}
          >
            <TaskRefWithType
              refId={task.refId}
              taskType={task.taskType}
              editable={isEditable}
              taskTypes={BUILT_IN_TASK_TYPES}
              onTaskTypeChange={(taskType) =>
                handleTaskUpdate({ taskTypeKey: taskType.key, taskType })
              }
              typeVariant="icon"
              align="start"
              side="bottom"
              contentClassName="w-38"
              refClassName="text-xs text-muted-foreground font-medium"
              typeClassName="text-muted-foreground hover:text-foreground"
            />
          </div>
          {visibleLabel ? <TaskLabelChip label={visibleLabel} /> : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {canUseThreads && projectId && !task.isArchived ? (
            <AgentThreadWorkCell task={task} projectId={projectId} canUseThreads={canUseThreads} variant="card" />
          ) : (
            <AgentThreadWorkIndicator entries={task.agentThreadWork} />
          )}
          {/* Subtasks progress */}
          {shouldShowSubtaskProgress && (
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <CircularProgress
                completed={subtaskProgress.completed}
                total={subtaskProgress.total}
              />
              {subtaskProgress.completed}/{subtaskProgress.total}
            </span>
          )}
          {!hideStatus ? (
            <KanbanCardFooterControl dataAttribute="data-kanban-card-status">
              <StatusDropdownMenu
                status={task.status}
                statuses={allowedStatuses}
                onStatusChange={(status) => handleTaskUpdate({ status })}
                variant="compact"
                isEditable={isEditable}
                align="start"
                side="bottom"
              />
            </KanbanCardFooterControl>
          ) : null}
          {showDueDate && task.dueDate ? (
            <KanbanCardFooterControl dataAttribute="data-kanban-card-due-date">
              <DateTimePicker
                dateTime={new Date(task.dueDate)}
                setDateTime={handleDateChange}
                variant="compact"
                isEditable={isEditable}
                mode="date"
                dateFormat={DATE_FORMAT}
                popoverSide="bottom"
                popoverAlign="start"
                placeholder="Set due date"
              />
            </KanbanCardFooterControl>
          ) : null}
          {showPriority ? (
            <KanbanCardFooterControl dataAttribute="data-kanban-card-priority">
              <PriorityCell
                priority={task.priority}
                onPriorityChange={(priority) => handleTaskUpdate({ priority })}
                variant="compact"
                isEditable={isEditable}
                align="start"
                side="bottom"
              />
            </KanbanCardFooterControl>
          ) : null}
          {showAssignee ? (
            <KanbanCardFooterControl dataAttribute="data-kanban-card-assignee">
              <AssigneeSelector
                assignee={task.assignee}
                delegatedToAgent={task.delegatedToAgent}
                projectId={projectId}
                onAssigneeChange={(change) =>
                  handleTaskUpdate(change)
                }
                onInviteClick={onInviteClick}
                onAddAgentClick={onAddAgentClick}
                variant="compact"
                isEditable={isEditable}
                align="start"
                side="bottom"
              />
            </KanbanCardFooterControl>
          ) : null}
        </div>
      </div>
    </div>
  );
});
