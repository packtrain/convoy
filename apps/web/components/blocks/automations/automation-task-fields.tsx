"use client";

import { ListTodo } from "lucide-react";
import { SheetSelect } from "@/components/blocks/mobile/mobile-sheet-menu";
import { TaskTypeGlyph } from "@/components/blocks/tasks/task-ref-with-type";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { ValuePicker } from "./automation-conditions";
import type { AutomationAbout } from "@/convex/lib/contracts/automations";
import type { TaskConditionOptions } from "@/convex/automations/lib/validators";
import { BUILT_IN_TASK_TYPES } from "@/lib/tasks/task-types";

// Create a task's settings on the Automation page (docs/specs/automations.md#create-a-task).

const DEFAULT_PICK = "default";

/** Create a task's settings as the form holds them. */
export type CreateTaskDraft = { listKey: string; taskTypeKey?: string; labelId?: string };

/** Create a task's List, type, and label, and the checkbox that adds Start a thread after it. */
export function AutomationTaskFields({
  about,
  value,
  onChange,
  options,
  startThread,
  onStartThreadChange,
  problem,
  disabled,
}: {
  about: AutomationAbout;
  value: CreateTaskDraft;
  onChange: (value: CreateTaskDraft) => void;
  /** Undefined while loading, null after a failed read. */
  options: TaskConditionOptions | null | undefined;
  startThread: boolean;
  onStartThreadChange: (startThread: boolean) => void;
  problem: string | null;
  disabled: boolean;
}) {
  const lists = options?.lists ?? [];
  const labels = options?.labels ?? [];
  // A stored List or label the read does not list is gone only after a read that worked; it still shows, so the select never reads blank.
  const missing = (gone: string, unknown: string) => (options === undefined ? "Loading…" : options === null ? unknown : gone);
  const listOptions = lists.map((list) => ({ value: list.key, label: list.name, icon: <ListTodo className="size-3.5 text-muted-foreground" /> }));
  const labelItems = [
    { value: DEFAULT_PICK, label: "No label" },
    ...labels.map((label) => ({
      value: label.id as string,
      label: (
        <span className="flex items-center gap-2">
          <span className="size-2.5 rounded-full" style={{ backgroundColor: label.color }} />
          {label.name}
        </span>
      ),
    })),
    ...(value.labelId && !labels.some((label) => label.id === value.labelId) ? [{ value: value.labelId, label: missing("Deleted label", "Unknown label") }] : []),
  ];
  const typeItems = [
    { value: DEFAULT_PICK, label: about === "issue" ? "From labels" : "Default" },
    ...BUILT_IN_TASK_TYPES.map((type) => ({
      value: type.key,
      label: (
        <span className="flex items-center gap-2">
          <TaskTypeGlyph taskType={type} sizeClassName="size-3.5" />
          {type.name}
        </span>
      ),
    })),
  ];
  return (
    <>
      <div className="space-y-2 sm:col-span-4 sm:col-start-1">
        <Label htmlFor="automation-task-list">List</Label>
        {options === null && !value.listKey ? (
          <p className="text-sm text-muted-foreground">Could not load the Lists and labels. Reload the page to try again.</p>
        ) : options === undefined && !value.listKey ? (
          <Skeleton className="h-9 w-full rounded-md" />
        ) : (
          <ValuePicker
            single
            label="List"
            triggerId="automation-task-list"
            placeholder="Pick a List"
            searchPlaceholder="Search Lists..."
            options={listOptions}
            allowTyped={false}
            values={value.listKey ? [value.listKey] : []}
            unknownLabel={missing("Archived or deleted List", "Unknown List")}
            disabled={disabled}
            onChange={([listKey]) => onChange({ ...value, listKey: listKey ?? "" })}
            errorId={problem ? "automation-task-list-error" : undefined}
          />
        )}
        {problem ? (
          <p id="automation-task-list-error" data-automation-error data-field="automation-task-list" tabIndex={-1} className="text-xs text-destructive outline-none">
            {problem}
          </p>
        ) : null}
      </div>
      {/* Type and label share the width of the fields above. */}
      <div className="space-y-2 sm:col-span-2 sm:col-start-1">
        <Label htmlFor="automation-task-type">Task type</Label>
        <SheetSelect
          value={value.taskTypeKey ?? DEFAULT_PICK}
          onValueChange={(key) => onChange({ ...value, taskTypeKey: key === DEFAULT_PICK ? undefined : key })}
          items={typeItems}
          title="Task type"
          triggerId="automation-task-type"
          triggerClassName="w-full"
          disabled={disabled}
        />
      </div>
      <div className="space-y-2 sm:col-span-2">
        <Label htmlFor="automation-task-label">Label</Label>
        <SheetSelect
          value={value.labelId ?? DEFAULT_PICK}
          onValueChange={(id) => onChange({ ...value, labelId: id === DEFAULT_PICK ? undefined : id })}
          items={labelItems}
          title="Label"
          triggerId="automation-task-label"
          triggerClassName="w-full"
          disabled={disabled}
        />
      </div>
      {options === null && value.listKey ? (
        <p className="col-span-full -mt-4 text-xs text-muted-foreground">Could not load the Lists and labels. Reload the page to try again.</p>
      ) : null}
      {/* As wide as the fields above it. */}
      <p className="col-span-full -mt-4 text-xs text-muted-foreground sm:col-span-4">
        {about === "issue"
          ? "The issue becomes the task, as when it is imported from the Issues page. An issue the workspace already tracks gets no second task."
          : about === "commit"
            ? "The task is named after the branch and the commit, \"Checks failed on main @ a5fc3ef\", and links to the commit."
            : `The task is named after the ${about === "pull_request" ? "pull request" : about} and links to it.`}
      </p>
      <label className="col-span-full flex cursor-pointer items-start gap-3">
        <Checkbox aria-label="Start a thread on the new task" checked={startThread} disabled={disabled} onCheckedChange={(checked) => onStartThreadChange(checked === true)} />
        <span className="grid gap-1">
          <span className="text-sm font-medium leading-none">Start a thread on the new task</span>
          <span className="text-sm leading-6 text-muted-foreground">The thread starts with the task attached.</span>
        </span>
      </label>
    </>
  );
}
