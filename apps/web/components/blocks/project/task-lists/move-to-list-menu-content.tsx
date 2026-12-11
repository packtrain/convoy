"use client";

import { type ComponentType, type ReactNode, useRef } from "react";
import { Archive, CircleDashed } from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
import { ActionButton } from "@/components/custom/action-button";
import {
  getSearchablePickerItemProps,
  handleSearchablePickerKeyDown,
} from "@/components/custom/searchable-picker-keyboard";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import {
  BACKLOG_SYSTEM_LIST,
  isBacklogListRef,
} from "@/lib/task-lists/system-lists";
import { DropdownSearchInput } from "@/components/custom/dropdown-search-input";
import { TaskListIdentity } from "./task-list-identity";
import {
  filterSystemRows,
  matchesTaskListMenuQuery,
  resolveDefaultTaskList,
} from "./task-list-menu-model";
import type { TaskListItem } from "./task-list-types";
import {
  useActiveTaskListResults,
  type TaskListResultsController,
} from "./use-task-list-results";

type MenuItemComponent = ComponentType<{
  children: ReactNode;
  onClick?: (event: React.MouseEvent) => void;
  disabled?: boolean;
  className?: string;
  "data-searchable-picker-item"?: string;
}>;

/** Moves land in No section (task-sections.md#moving-between-lists). */
export type MoveToListHandler = (listRef: string) => void;

interface MoveToListMenuContentProps {
  projectId?: Id<"projects">;
  resultsController?: TaskListResultsController;
  selectedListRef?: string | null;
  autoFocusSearch?: boolean;
  onMoveToList: MoveToListHandler;
  onAfterSelect?: () => void;
  Item?: MenuItemComponent;
  itemClassName?: string;
  /** A picker for a new task has no Archived row. */
  showArchived?: boolean;
}

function ListRowButton({
  list,
  disabled,
  onSelect,
}: {
  list: TaskListItem;
  disabled?: boolean;
  onSelect: (list: TaskListItem) => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      {...getSearchablePickerItemProps(!disabled)}
      className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50"
      onClick={(event) => {
        event.stopPropagation();
        if (!disabled) {
          onSelect(list);
        }
      }}
    >
      <TaskListIdentity list={list} size="compact" />
    </button>
  );
}

function SystemRowButton({
  children,
  disabled,
  onClick,
}: {
  children: ReactNode;
  disabled?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      {...getSearchablePickerItemProps(!disabled)}
      className={cn(
        "flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-sm",
        disabled
          ? "cursor-not-allowed text-muted-foreground opacity-60"
          : "cursor-pointer hover:bg-accent hover:text-accent-foreground"
      )}
      onClick={(event) => {
        event.stopPropagation();
        onClick?.();
      }}
    >
      {children}
    </button>
  );
}

export function MoveToListMenuContent({
  projectId,
  resultsController,
  selectedListRef = null,
  autoFocusSearch = false,
  onMoveToList,
  onAfterSelect,
  Item,
  itemClassName,
  showArchived = true,
}: MoveToListMenuContentProps) {
  const localResults = useActiveTaskListResults(
    resultsController ? undefined : projectId
  );
  const data = resultsController ?? localResults;
  const pickerRef = useRef<HTMLDivElement>(null);
  const normalizedSelectedListRef = selectedListRef?.trim().toUpperCase() ?? null;
  const defaultList = resolveDefaultTaskList(data.results);
  const visibleProjectLists = data.results.filter((list) => !list.isDefault);
  const normalizedQuery = data.query.trim().toLocaleLowerCase();
  const shouldShowDefaultRow =
    defaultList !== null && matchesTaskListMenuQuery(defaultList, normalizedQuery);
  const systemLists = [
    {
      key: BACKLOG_SYSTEM_LIST.key,
      label: BACKLOG_SYSTEM_LIST.name,
      icon: <CircleDashed className="size-3.5 shrink-0 text-muted-foreground" />,
    },
    ...(showArchived
      ? [
          {
            key: "archived",
            label: "Archived",
            icon: <Archive className="size-3.5 shrink-0 text-muted-foreground" />,
          },
        ]
      : []),
  ];
  const filteredSystemLists = filterSystemRows(systemLists, normalizedQuery);
  const emptyMessage = data.query.trim()
    ? `"${data.query.trim()}" does not exist`
    : "No lists found";

  const chooseList = (listRef: string) => {
    onMoveToList(listRef);
    onAfterSelect?.();
  };
  const handleSelect = (list: TaskListItem) => chooseList(list.ref);
  const renderListTarget = (list: TaskListItem) => {
    const disabled = normalizedSelectedListRef === list.ref;
    return Item ? (
      <Item
        key={list._id}
        className={itemClassName}
        disabled={disabled}
        {...getSearchablePickerItemProps(!disabled)}
        onClick={(event) => {
          event.stopPropagation();
          if (!disabled) {
            handleSelect(list);
          }
        }}
      >
        <TaskListIdentity list={list} size="compact" />
      </Item>
    ) : (
      <ListRowButton
        key={list._id}
        list={list}
        disabled={disabled}
        onSelect={handleSelect}
      />
    );
  };
  const renderDisabledSystemTarget = ({
    key,
    label,
    icon,
  }: {
    key: string;
    label: string;
    icon: ReactNode;
  }) =>
    Item ? (
      <Item key={key} className={itemClassName} disabled>
        <span className="flex min-w-0 items-center gap-2">
          {icon}
          <span className="truncate">{label}</span>
        </span>
      </Item>
    ) : (
      <SystemRowButton key={key} disabled>
        {icon}
        <span className="truncate">{label}</span>
      </SystemRowButton>
    );
  const chooseBacklog = () => chooseList(BACKLOG_SYSTEM_LIST.ref);
  const renderBacklogTarget = () => {
    const disabled = isBacklogListRef(normalizedSelectedListRef);
    const content = (
      <span className="flex min-w-0 items-center gap-2">
        <CircleDashed className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate">{BACKLOG_SYSTEM_LIST.name}</span>
      </span>
    );

    return Item ? (
      <Item
        key={BACKLOG_SYSTEM_LIST.key}
        className={itemClassName}
        disabled={disabled}
        {...getSearchablePickerItemProps(!disabled)}
        onClick={(event) => {
          event.stopPropagation();
          if (!disabled) {
            chooseBacklog();
          }
        }}
      >
        {content}
      </Item>
    ) : (
      <SystemRowButton
        key={BACKLOG_SYSTEM_LIST.key}
        disabled={disabled}
        onClick={() => {
          if (!disabled) {
            chooseBacklog();
          }
        }}
      >
        {content}
      </SystemRowButton>
    );
  };
  const hasSystemRows = shouldShowDefaultRow || filteredSystemLists.length > 0;
  const hasPersistedRows = visibleProjectLists.length > 0;
  const hasRows = hasSystemRows || hasPersistedRows;

  return (
    <div
      ref={pickerRef}
      className="w-56"
      onClick={(event) => event.stopPropagation()}
      onKeyDownCapture={(event) => {
        if (handleSearchablePickerKeyDown(event, pickerRef.current)) {
          return;
        }
        if (event.key !== "Escape" && event.key !== "ArrowLeft") {
          event.stopPropagation();
        }
      }}
    >
      <DropdownSearchInput
        value={data.query}
        onChange={(event) => data.setQuery(event.target.value)}
        placeholder="Search lists..."
        autoFocus={autoFocusSearch}
        clearLabel="Clear list search"
        onClear={data.resetQuery}
        showClearButton={data.query.length > 0}
      />

      <div className="max-h-56 overflow-y-auto p-1 pt-0">
        {data.isLoading ? (
          <div className="space-y-1 px-1 py-1">
            {Array.from({ length: 3 }).map((_, index) => (
              <div
                key={index}
                className="flex h-7 items-center gap-2 rounded-md px-1"
              >
                <Skeleton className="size-4 shrink-0 rounded-full" />
                <Skeleton className="h-3 flex-1 rounded-sm" />
              </div>
            ))}
          </div>
        ) : !hasRows ? (
          <div className="px-2 py-1 text-sm text-muted-foreground">
            {emptyMessage}
          </div>
        ) : (
          <div className="space-y-1">
            {shouldShowDefaultRow ? renderListTarget(defaultList) : null}
            {filteredSystemLists.map((systemList) =>
              systemList.key === "backlog"
                ? renderBacklogTarget()
                : renderDisabledSystemTarget(systemList)
            )}
            {hasSystemRows && hasPersistedRows ? (
              <div
                className={cn("h-px bg-border", Item ? "mx-1" : "mx-2")}
              />
            ) : null}
            {visibleProjectLists.map(renderListTarget)}
          </div>
        )}
      </div>

      {data.hasMore ? (
        <div className="border-t border-border p-1">
          <ActionButton
            type="button"
            variant="ghost"
            size="sm"
            className="w-full cursor-pointer"
            busy={data.isLoadingMore}
            onClick={(event) => {
              event.stopPropagation();
              data.loadMore();
            }}
            showIcon={false}
          >
            Load more
          </ActionButton>
        </div>
      ) : null}
    </div>
  );
}
