"use client";

import { cn } from "@/lib/utils";
import { useMemo, useRef, useState, type RefObject } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Plus } from "lucide-react";
import { useElementWidth } from "@/hooks/browser/use-element-width";
import type { Id } from "@/convex/_generated/dataModel";
import { TaskTable } from "@/components/blocks/tasks/task-table";
import { MultiSelectToolbar } from "@/components/blocks/tasks/multi-select-toolbar";
import { TaskShortcutPicker } from "@/components/blocks/tasks/task-shortcut-picker";
import { Badge } from "@/components/ui/badge";
import { KanbanCard, type KanbanCardProps } from "@/components/blocks/tasks/kanban-card";
import { useTaskCardDrag } from "@/lib/tasks/hooks/use-task-card-drag";
import { setTaskDragPayload } from "@/lib/tasks/task-drag";
import { isEventInsideCurrentTarget } from "@/lib/tasks/table-interaction";
import type { ReorderPosition, Status, Task } from "@/lib/tasks/types";
import type { RouteTarget } from "@/lib/navigation";
import type { Status as TaskStatus } from "@/lib/tasks/status";
import { normalizeHiddenTaskTableColumns, type TaskTableColumnId } from "@/lib/tasks/task-table-columns";
import { useTaskTableController } from "@/components/blocks/tasks/task-table/hooks/use-task-table-controller";
import type { TaskOperations } from "./task-detail-sidebar";

interface TaskDetailSubtasksProps {
  task: Task;
  allTasks: Task[];
  taskOperations: TaskOperations;
  inputRefs: RefObject<Map<string, HTMLInputElement> | null>;
  focusInput: (id: string, cursorPosition?: "start" | "end") => void;
  currentUserId?: string;
  projectId?: Id<"projects">;
  canUseThreads?: boolean;
  allowedStatuses?: TaskStatus[];
  hiddenTaskTableColumns?: readonly TaskTableColumnId[];
  onOpenSubtask?: (clientId: string) => void;
  onInviteClick?: () => void;
  onAddAgentClick?: () => void;
  /** Read-only viewers get no add rows and no drag (docs/specs/read-only-viewer-ux.md). */
  readOnly?: boolean;
  /** The task page: cards become links to this URL. */
  getTaskHref?: (task: Task) => RouteTarget;
  /** The task page layout; the panel keeps its own (docs/specs/task-page.md). */
  isPage?: boolean;
}

type CardDrag = {
  sourceId: Task["_id"];
  target?: { id: Task["_id"]; position: ReorderPosition };
};

function TaskDetailSubtaskCard({ readOnly, cardDrag, setCardDrag, reorderTasks, ...props }: KanbanCardProps & {
  readOnly: boolean;
  cardDrag: CardDrag | null;
  setCardDrag: (drag: CardDrag | null) => void;
  reorderTasks: TaskOperations["reorderTasks"];
}) {
  const { task, projectId } = props;
  const enabled = Boolean(projectId) && !task.isArchived && !readOnly;
  const canDrop = enabled && cardDrag && cardDrag.sourceId !== task._id;
  const position = canDrop && cardDrag.target?.id === task._id ? cardDrag.target.position : undefined;
  const drag = useTaskCardDrag({
    enabled,
    onDragEnd: () => setCardDrag(null),
    onDragStart: (event) => {
      if (!projectId) return;
      setCardDrag({ sourceId: task._id });
      event.dataTransfer.effectAllowed = "move";
      setTaskDragPayload(event.dataTransfer, {
        projectId,
        taskIds: [String(task._id)],
        taskRefIds: [task.refId],
      });
    },
  });

  return (
    <div
      {...drag}
      data-drop-position={position}
      className={cn(
        "relative py-1 first:-mt-1 last:-mb-1",
        position === "before" && "before:absolute before:inset-x-0 before:top-0 before:h-0.5 before:bg-info",
        position === "after" && "after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-info"
      )}
      onDragOver={(event) => {
        if (!canDrop || !isEventInsideCurrentTarget(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        const rect = event.currentTarget.getBoundingClientRect();
        const next = event.clientY < rect.top + rect.height / 2 ? "before" : "after";
        if (next !== position) setCardDrag({ sourceId: cardDrag.sourceId, target: { id: task._id, position: next } });
      }}
      onDragLeave={(event) => {
        if (!position || !cardDrag) return;
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        setCardDrag({ sourceId: cardDrag.sourceId });
      }}
      onDrop={(event) => {
        if (!position || !cardDrag || !isEventInsideCurrentTarget(event)) return;
        event.preventDefault();
        setCardDrag(null);
        reorderTasks(cardDrag.sourceId, task._id, task.parentId, position);
      }}
    >
      <KanbanCard {...props} />
    </div>
  );
}

export function TaskDetailSubtasks({
  task,
  allTasks: listTasks,
  taskOperations,
  inputRefs,
  focusInput,
  currentUserId,
  projectId,
  canUseThreads,
  allowedStatuses,
  hiddenTaskTableColumns,
  onOpenSubtask,
  onInviteClick,
  onAddAgentClick,
  readOnly = false,
  getTaskHref,
  isPage = false,
}: TaskDetailSubtasksProps) {
  // Hide what the Occurrences section lists (same live query, deduplicated); their subtasks drop out with them.
  const recurrence = useQuery(api.tasks.recurrences.core.get, task.recurrence ? { taskId: task._id } : "skip");
  const allTasks = useMemo(() => {
    if (!task.recurrence) return listTasks;
    // While it loads, the link decides, so Occurrences do not flash in.
    const tracked = recurrence ? new Set<string>(recurrence.occurrences.map((occurrence) => occurrence._id)) : null;
    return listTasks.filter((candidate) =>
      tracked ? !tracked.has(candidate._id) : candidate.parentId !== task._id || candidate.occurrenceOf?.taskId !== task._id
    );
  }, [listTasks, task._id, task.recurrence, recurrence]);
  // Page subtask rows never show the due date column (docs/specs/task-page.md).
  const subtaskTableHiddenColumns = useMemo(
    () => isPage ? normalizeHiddenTaskTableColumns([...(hiddenTaskTableColumns ?? []), "dueDate"]) : hiddenTaskTableColumns,
    [hiddenTaskTableColumns, isPage]
  );
  const subtaskContainerRef = useRef<HTMLDivElement>(null);
  const [cardDrag, setCardDrag] = useState<CardDrag | null>(null);
  const sectionWidth = useElementWidth(subtaskContainerRef);
  // On the page the compact table needs ~380px (docs/specs/task-page.md); phones keep cards.
  const useCards = sectionWidth === null || sectionWidth < (isPage ? 448 : 768);

  const subtaskTable = useTaskTableController({
    allTasks,
    parentFilter: task._id, // Only show this task's children
    updateTask: taskOperations.updateTask,
    deleteTask: taskOperations.deleteTask,
    addTask: taskOperations.addTask,
    reorderTasks: taskOperations.reorderTasks,
    reorderMultiple: taskOperations.reorderMultiple,
    setParent: taskOperations.setParent,
    setParentMultiple: taskOperations.setParentMultiple,
    bulkUpdateStatus: taskOperations.bulkUpdateStatus,
    bulkUpdateAssignee: taskOperations.bulkUpdateAssignee,
    bulkUpdatePriority: taskOperations.bulkUpdatePriority,
    bulkUpdateDueDate: taskOperations.bulkUpdateDueDate,
    bulkUpdateTaskType: taskOperations.bulkUpdateTaskType,
    bulkArchive: taskOperations.bulkArchive ?? (() => { }),
    bulkUnarchive: taskOperations.bulkUnarchive,
    bulkDelete: taskOperations.bulkDelete,
    duplicateTask: taskOperations.duplicateTask,
    archiveTask: () => { },
    unarchiveTask: () => { },
    inputRefs,
    focusInput,
    containerRef: subtaskContainerRef,
    onOpenDetails: onOpenSubtask,
    openDetailsOnNameClick: Boolean(onOpenSubtask),
    enabled: !useCards,
    projectId,
    currentUserId,
    allowedStatuses,
    statusFilter: "all",
    allowAddTask: !readOnly,
    canUpdateTask: !readOnly,
  });

  // Context menu handlers for subtasks
  const handleSubtaskDuplicate = (subtaskItem: Task) => {
    taskOperations.addTask(
      {
        name: subtaskItem.name,
        taskType: subtaskItem.taskType,
        priority: subtaskItem.priority,
        status: subtaskItem.status,
        dueDate: subtaskItem.dueDate,
        tags: [...subtaskItem.tags],
        rank: subtaskItem.rank,
        createdAt: Date.now(),
        refNumber: 0,
        refId: "",
        description: subtaskItem.description,
        assignee: null,
        delegatedToAgent: null,
        parentId: subtaskItem.parentId,
        isArchived: false,
      },
      { afterId: subtaskItem._id, parentId: subtaskItem.parentId ?? undefined }
    );
  };

  const handleSubtaskUpdateStatus = (id: string, status: Status) => {
    taskOperations.updateTask(id, { status });
  };

  // Count direct subtasks
  const subtaskCount = allTasks.filter(t => t.parentId === task._id).length;

  return (
    <>
      {/* Subtasks */}
      {/* Page: the Activity rule sits on the add row, unless Occurrences follows. */}
      <div
        ref={subtaskContainerRef}
        className={cn(isPage && !readOnly && !useCards && "-mb-4 [&:has(+*)]:mb-0")}
      >
        <div className="flex items-center justify-between mb-4">
          <h3 className="flex items-center gap-2 text-sm font-medium text-foreground">
            Subtasks
            {subtaskCount > 0 && (
              <Badge variant="secondary" shape="square">
                {subtaskCount}
              </Badge>
            )}
          </h3>
        </div>

        {readOnly && subtaskCount === 0 ? (
          <p className="text-sm text-muted-foreground">No subtasks</p>
        ) : useCards ? (
          <div className="flex flex-col">
            {subtaskTable.taskTree.map((node) => (
              <TaskDetailSubtaskCard
                cardDrag={cardDrag}
                setCardDrag={setCardDrag}
                reorderTasks={taskOperations.reorderTasks}
                canUseThreads={canUseThreads}
                key={node.clientId}
                task={node}
                href={getTaskHref?.(node)}
                subtaskProgress={node.childCount > 0 ? {
                  completed: node.completedChildCount,
                  total: node.childCount,
                } : undefined}
                projectId={projectId}
                allowedStatuses={allowedStatuses}
                hiddenTaskTableColumns={hiddenTaskTableColumns}
                onTaskUpdate={readOnly ? undefined : subtaskTable.updateTask}
                onClick={onOpenSubtask ? (child) => onOpenSubtask(child.clientId) : undefined}
                onInviteClick={onInviteClick}
                onAddAgentClick={onAddAgentClick}
                readOnly={readOnly}
              />
            ))}
            {readOnly ? null : (
              <label className="flex items-center gap-2 px-1 py-1 not-first:mt-1">
                <Plus className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <input
                  type="text"
                  aria-label="Add subtask"
                  placeholder="Add task..."
                  className="w-full bg-transparent text-sm text-foreground placeholder:text-muted-foreground outline-none"
                  value={subtaskTable.addTaskValue}
                  onChange={(event) => subtaskTable.setAddTaskValue(event.target.value)}
                  onKeyDown={subtaskTable.handleAddTaskKeyDown}
                  onBlur={subtaskTable.handleAddTaskBlur}
                />
              </label>
            )}
          </div>
        ) : (
          // Page: own container so the table's @4xl columns follow the section, and the
          // Activity divider replaces the add row's bottom border.
          <div className={cn("border-t border-border", isPage ? "@container [&_[data-task-add-row-id=add-root]]:border-b-0" : "-mx-4")}>
            <TaskTable
              tasks={subtaskTable.flattenedTasks}
              taskTree={subtaskTable.taskTree}
              inputRefs={subtaskTable.inputRefs}
              registerRow={subtaskTable.registerRow}
              rowSelection={subtaskTable.rowSelection}
              onRowSelectionChange={subtaskTable.setRowSelection}
              sorting={subtaskTable.sorting}
              onSortingChange={subtaskTable.setSorting}
              statusFilter={subtaskTable.statusFilter}
              assigneeFilter={subtaskTable.assigneeFilter}
              currentUserId={currentUserId}
              projectId={projectId}
              allowedStatuses={allowedStatuses}
              hiddenTaskTableColumns={subtaskTableHiddenColumns}
              selectedIds={subtaskTable.selectedIds}
              onRowClick={subtaskTable.handleRowClick}
              onSelectRow={subtaskTable.handleSelectRow}
              onContextMenuSelectRow={subtaskTable.handleContextMenuSelection}
              expandedIds={subtaskTable.expandedIds}
              toggleExpanded={subtaskTable.toggleExpanded}
              isDndEnabled={subtaskTable.isDndEnabled}
              canUpdateTask={subtaskTable.canUpdateTask}
              reorderTasks={subtaskTable.reorderTasks}
              reorderMultiple={subtaskTable.reorderMultiple}
              setParent={subtaskTable.setParent}
              setParentMultiple={subtaskTable.setParentMultiple}
              addTaskValue={subtaskTable.addTaskValue}
              onAddTaskChange={subtaskTable.setAddTaskValue}
              onAddTaskKeyDown={subtaskTable.handleAddTaskKeyDown}
              onAddTaskBlur={subtaskTable.handleAddTaskBlur}
              getAddTaskInputValue={subtaskTable.getAddTaskInputValue}
              onAddTaskInputChange={subtaskTable.setAddTaskInputValue}
              onAddTaskInputKeyDown={subtaskTable.handleAddTaskInputKeyDown}
              onAddTaskInputBlur={subtaskTable.handleAddTaskInputBlur}
              onInlineDraftChange={subtaskTable.updateInlineTaskDraftValue}
              onInlineDraftCommit={subtaskTable.commitInlineTaskDraft}
              onInlineDraftCancel={subtaskTable.cancelInlineTaskDraft}
              defaultParentId={subtaskTable.defaultParentId as Id<"tasks"> | undefined}
              updateTask={subtaskTable.updateTask}
              deleteTask={subtaskTable.deleteTask}
              addTask={subtaskTable.addTask}
              beginInlineTaskDraft={subtaskTable.beginInlineTaskDraft}
              focusInput={subtaskTable.focusInput}
              getAdjacentId={subtaskTable.getAdjacentId}
              getPreviousTaskId={subtaskTable.getPreviousTaskId}
              onDuplicate={handleSubtaskDuplicate}
              onUpdateStatus={handleSubtaskUpdateStatus}
              onOpenDetails={onOpenSubtask ?? (() => { })}
              onBulkContextUpdateStatus={subtaskTable.handleBulkStatusChange}
              onBulkContextUpdatePriority={subtaskTable.handleBulkPriorityChange}
              onBulkContextUpdateAssignee={subtaskTable.handleBulkAssigneeChange}
              onBulkContextUpdateLabel={subtaskTable.handleBulkLabelChange}
              onBulkContextArchive={
                taskOperations.bulkArchive ? subtaskTable.handleBulkArchive : undefined
              }
              onBulkContextUnarchive={
                taskOperations.bulkUnarchive
                  ? subtaskTable.handleBulkUnarchive
                  : undefined
              }
              onBulkContextDelete={subtaskTable.handleBulkDelete}
              onInviteClick={onInviteClick}
              onAddAgentClick={onAddAgentClick}
              archiveTask={subtaskTable.archiveTask}
              unarchiveTask={subtaskTable.unarchiveTask}
              shortcutPalette={subtaskTable.shortcutPalette}
              allowAddTask={!readOnly}
              compact
            />
          </div>
        )}
      </div>

      {/* Multi-select toolbar for subtasks */}
      {!useCards && subtaskTable.isBulkSelection && (
        <MultiSelectToolbar
          readOnly={readOnly}
          selectedCount={subtaskTable.selectedIds.size}
          projectId={projectId}
          allowedStatuses={allowedStatuses}
          onInviteClick={onInviteClick}
          onAddAgentClick={onAddAgentClick}
          onMarkComplete={subtaskTable.handleBulkComplete}
          onStatusChange={subtaskTable.handleBulkStatusChange}
          onPriorityChange={subtaskTable.handleBulkPriorityChange}
          onAssigneeChange={subtaskTable.handleBulkAssigneeChange}
          onDueDateChange={subtaskTable.handleBulkDueDateChange}
          onLabelChange={subtaskTable.handleBulkLabelChange}
          onDelete={subtaskTable.handleBulkDelete}
          onClearSelection={subtaskTable.clearSelection}
        />
      )}
      <TaskShortcutPicker
        request={subtaskTable.propertyShortcut}
        projectId={projectId}
        onTaskUpdate={subtaskTable.updateTask}
        onInviteClick={onInviteClick}
        onAddAgentClick={onAddAgentClick}
        onClose={subtaskTable.closePropertyShortcut}
      />
    </>
  );
}
