"use client";

import { useState } from "react";
import { ChevronDown, CircleDashed, ListTree } from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
import type { RecurrenceReturn } from "@/convex/tasks/recurrences/lib/validators";
import { TaskListPicker } from "@/components/blocks/project/task-lists/task-list-management";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { BACKLOG_LIST_REF, BACKLOG_SYSTEM_LIST } from "@/lib/task-lists/system-lists";

/** The "Create in" choice; null is under the task (docs/specs/recurring-tasks.md#where-occurrences-are-created). */
export type CreateIn = RecurrenceReturn["targetList"];

export const UNDER_THIS_TASK = "Under this task";

/** A stable key for comparing a draft with the stored choice; a deleted List has no ref. */
export function createInKey(value: CreateIn): string {
  return value === null ? "" : (value.ref ?? "deleted");
}

/** The List's name with its icon, or "Deleted list". */
export function CreateInLabel({ value }: { value: NonNullable<CreateIn> }) {
  return (
    <>
      {value.ref === BACKLOG_LIST_REF ? <CircleDashed className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /> : null}
      <span className="truncate">{value.name ?? "Deleted list"}</span>
    </>
  );
}

/** The List selector of the task sidebar, with "Under this task" on top. */
export function CreateInPicker({
  projectId,
  value,
  onChange,
}: {
  projectId: Id<"projects">;
  value: CreateIn;
  onChange: (value: CreateIn) => void;
}) {
  const [open, setOpen] = useState(false);
  const pick = (next: CreateIn) => {
    onChange(next);
    setOpen(false);
  };
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm" aria-label={`Create in: ${value === null ? UNDER_THIS_TASK : (value.name ?? "Deleted list")}`} className="max-w-full justify-between font-normal">
          {value === null ? <span className="truncate">{UNDER_THIS_TASK}</span> : <CreateInLabel value={value} />}
          <ChevronDown className="size-3 shrink-0 opacity-50" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56 p-2">
        <TaskListPicker
          projectId={projectId}
          selectedListRef={value?.ref ?? null}
          autoFocusSearch
          showRowActions={false}
          disabledRows={{ system: (key) => key === "archived" || key === "default", create: true }}
          isBacklogSelected={value?.ref === BACKLOG_LIST_REF}
          leadingRow={{
            label: UNDER_THIS_TASK,
            icon: <ListTree className="size-3.5 shrink-0 text-muted-foreground" />,
            selected: value === null,
            onClick: () => pick(null),
          }}
          onSelectBacklog={() => pick({ ref: BACKLOG_LIST_REF, name: BACKLOG_SYSTEM_LIST.name, gone: false })}
          onSelectList={(list) => pick({ ref: list.ref, name: list.name, gone: false })}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
