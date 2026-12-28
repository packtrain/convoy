"use client";

import { useCallback, useMemo, useState } from "react";
import {
  Check,
  X,
  CornerLeftUp,
  Archive,
  ArchiveRestore,
  Trash2,
  Bot,
  MoreHorizontal,
  ListTree,
  Maximize2,
  ChevronRight,
} from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { AppLink, appRoute, href, withTaskList } from "@/lib/navigation";
import { Status, type Task } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";
import {
  ONE_LINE_MENU_CLASS,
  TaskActionMenuItems,
  useTaskLinkActions,
  type TaskActionCallbacks,
} from "@/components/blocks/tasks/task-action-menu-items";
import { RemoveRepeatDialog, RunOnMachineDialog } from "@/components/blocks/tasks/recurrence";
import { MoveToListMenuContent } from "@/components/blocks/project/task-lists/move-to-list-menu-content";
import type { TaskListResultsController } from "@/components/blocks/project/task-lists/use-task-list-results";

interface TaskDetailHeaderProps {
  task: Task;
  parentTask?: Task;
  onClose: () => void;
  onToggleComplete: () => void;
  onUnarchive?: () => void;
  onDelete?: () => void;
  onNavigateToParent?: () => void;
  onDuplicate?: () => void;
  onArchive?: () => void;
  onRemoveCover?: () => void;
  onUpdateStatus?: (status: Status) => void;
  projectId?: Id<"projects">;
  taskListResultsController?: TaskListResultsController;
  selectedListRef?: string | null;
  onMoveToList?: (listRef: string) => void;
  /** `page`: the task page, with a breadcrumb instead of the close and parent buttons. */
  variant?: "default" | "thread-workspace" | "page";
  organizationSlug?: string;
  projectAlias?: string;
  /** Set for read-only callers (docs/specs/read-only-viewer-ux.md). */
  readOnlyReason?: string | null;
  canUseThreads?: boolean;
  /** Set by hosts with a composer beside the task: the Bot action attaches to it. */
  onAttachToComposer?: () => void;
}

export function TaskDetailHeader({
  task,
  parentTask,
  onClose,
  onToggleComplete,
  onUnarchive,
  onDelete,
  onNavigateToParent,
  onDuplicate,
  onArchive,
  onRemoveCover,
  projectId,
  taskListResultsController,
  selectedListRef = null,
  onMoveToList,
  variant = "default",
  organizationSlug,
  projectAlias,
  readOnlyReason = null,
  canUseThreads = true,
  onAttachToComposer,
}: TaskDetailHeaderProps) {
  const isCompleted = task.status === Status.DONE;
  const isArchived = task.isArchived;
  const isThreadWorkspace = variant === "thread-workspace";
  const isPage = variant === "page";
  const readOnly = readOnlyReason !== null;
  // Placeholder refs ("...") have no page yet.
  const fullPageHref =
    !isPage && organizationSlug && /-\d+$/.test(task.refId) ? appRoute.task(organizationSlug, task.refId) : null;
  const threadPageHref =
    canUseThreads && organizationSlug && projectAlias
      ? href(appRoute.projectThreadsWithPreselection(organizationSlug, projectAlias, {
          attachedTask: task.refId,
        }))
      : null;

  const { handleOpenInNewTab, handleCopyLink } = useTaskLinkActions(task.refId);
  const [removingRepeat, setRemovingRepeat] = useState(false);
  const [pickingRunMachine, setPickingRunMachine] = useState<"check" | "bypass" | null>(null);
  const moveToListProjectId = projectId && onMoveToList && !isArchived
    ? projectId
    : null;
  const moveToListItem = moveToListProjectId && onMoveToList ? (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <ListTree className="mr-2 h-4 w-4" />
        Move to
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-auto p-0">
        <MoveToListMenuContent
          projectId={moveToListProjectId}
          resultsController={taskListResultsController}
          selectedListRef={selectedListRef}
          autoFocusSearch
          Item={DropdownMenuItem}
          itemClassName="h-7"
          onMoveToList={onMoveToList}
        />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  ) : null;

  const callbacks = useMemo<TaskActionCallbacks>(
    () => ({
      onDuplicate,
      onMarkComplete: onToggleComplete,
      onOpenInNewTab: handleOpenInNewTab,
      onCopyLink: handleCopyLink,
      onRemoveCover,
      onArchive,
      onUnarchive,
      onDelete,
      onRemoveRepeat: () => setRemovingRepeat(true),
      onPickRunMachine: (skip) => setPickingRunMachine(skip ? "bypass" : "check"),
    }),
    [
      onDuplicate,
      onToggleComplete,
      handleOpenInNewTab,
      handleCopyLink,
      onRemoveCover,
      onArchive,
      onUnarchive,
      onDelete,
    ]
  );

  const handleCloseClick = useCallback(() => {
    onClose();
  }, [onClose]);

  return (
    <>
      {/* Header */}
      <div
        data-testid="task-detail-header"
        className={
          isThreadWorkspace
            ? "flex min-h-[41px] items-center justify-between border-b border-border bg-card px-4 py-1"
            : "flex min-h-[41px] items-center justify-between border-b border-border px-4 py-1"
        }
      >
        {isPage && organizationSlug && projectAlias ? (
          <TaskPageBreadcrumb task={task} parentTask={parentTask} organizationSlug={organizationSlug} projectAlias={projectAlias} />
        ) : null}
        <div className={cn("flex items-center gap-2", isPage && "ml-auto")}>
          {parentTask && onNavigateToParent && !isPage && (
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={onNavigateToParent}
              aria-label={`Go to parent task ${parentTask.refId}`}
            >
              <CornerLeftUp />
            </Button>
          )}
          {/* The span carries the tooltip: a disabled Button drops pointer events. */}
          {isArchived ? (
            <>
              <span title={readOnlyReason ?? undefined}>
                <Button
                  variant="outline"
                  size="xs"
                  className="gap-2"
                  onClick={onUnarchive}
                  disabled={readOnly}
                >
                  <ArchiveRestore className="h-4 w-4" />
                  Unarchive
                </Button>
              </span>
              {readOnly ? null : (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-destructive hover:text-destructive hover:bg-destructive/10"
                  onClick={onDelete}
                  aria-label="Delete task"
                >
                  <Trash2 />
                </Button>
              )}
            </>
          ) : (
            <span title={readOnlyReason ?? undefined}>
              <Button
                variant={isCompleted ? "default" : "outline"}
                size="xs"
                className="gap-2"
                onClick={onToggleComplete}
                disabled={readOnly}
              >
                <Check className="h-4 w-4" />
                {isCompleted ? "Completed" : "Mark complete"}
              </Button>
            </span>
          )}
          {canUseThreads && onAttachToComposer ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={onAttachToComposer}
                  aria-label="Attach to composer"
                >
                  <Bot />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Attach to composer</TooltipContent>
            </Tooltip>
          ) : threadPageHref && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon-sm" asChild>
                  <AppLink
                    href={threadPageHref}
                    target="_blank"
                    rel="noreferrer"
                    aria-label="Open threads page"
                  >
                    <Bot />
                  </AppLink>
                </Button>
              </TooltipTrigger>
              <TooltipContent>Open threads page</TooltipContent>
            </Tooltip>
          )}
        </div>
        <div className={cn("flex items-center gap-1", isPage && "ml-1")}>
          {fullPageHref ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon-sm" asChild>
                  <AppLink href={fullPageHref} aria-label="Open full page">
                    <Maximize2 />
                  </AppLink>
                </Button>
              </TooltipTrigger>
              <TooltipContent>Open full page</TooltipContent>
            </Tooltip>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="cursor-pointer"
                aria-label="Task actions"
              >
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className={cn("min-w-52", ONE_LINE_MENU_CLASS)}>
              <TaskActionMenuItems
                task={task}
                callbacks={callbacks}
                Item={DropdownMenuItem}
                Separator={DropdownMenuSeparator}
                moveToListItem={moveToListItem}
                readOnlyReason={readOnlyReason}
              />
            </DropdownMenuContent>
          </DropdownMenu>
          {task.recurrence ? (
            <RemoveRepeatDialog taskId={task._id} refId={task.refId} open={removingRepeat} onOpenChange={setRemovingRepeat} />
          ) : null}
          {task.recurrence && projectId ? (
            <RunOnMachineDialog taskId={task._id} projectId={projectId} open={!!pickingRunMachine} skipPrecheck={pickingRunMachine==="bypass"} onOpenChange={() => setPickingRunMachine(null)} />
          ) : null}
          {isPage ? null : (
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={handleCloseClick}
              aria-label="Close task details"
            >
              <X />
            </Button>
          )}
        </div>
      </div>

      {/* Archived indicator - full width warning banner */}
      {isArchived && (
        <div className="flex h-9 items-center gap-2 border-b border-warning/30 bg-warning-soft px-4 text-sm text-warning-foreground">
          <Archive className="h-4 w-4" />
          <span>This task is archived</span>
        </div>
      )}
    </>
  );
}

/** The task page's way back: its List, then the parent, then this task's ref (docs/specs/task-page.md#layout). */
function TaskPageBreadcrumb({
  task,
  parentTask,
  organizationSlug,
  projectAlias,
}: {
  task: Task;
  parentTask?: Task;
  organizationSlug: string;
  projectAlias: string;
}) {
  const listName = task.isArchived ? "Archived" : task.list?.ref ? task.list.name : projectAlias;
  const crumbClass = "truncate text-muted-foreground transition-colors hover:text-foreground";
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1 text-sm">
      <AppLink href={withTaskList(appRoute.project(organizationSlug, projectAlias).pathname, task)} className={cn(crumbClass, "max-w-48")}>
        {listName}
      </AppLink>
      {parentTask ? (
        <>
          <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <AppLink href={appRoute.task(organizationSlug, parentTask.refId)} title={parentTask.name} className={cn(crumbClass, "shrink-0 font-mono text-xs")}>
            {parentTask.refId}
          </AppLink>
        </>
      ) : null}
      <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span aria-current="page" className="shrink-0 font-mono text-xs text-foreground">
        {task.refId}
      </span>
    </nav>
  );
}
