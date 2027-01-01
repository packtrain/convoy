"use client";

import { useRef, type ClipboardEvent } from "react";
import { PromptInputProvider } from "@/components/ai-elements/prompt-input";
import { EventVariablesProvider, InsertVariableButton, type EventVariablesValue } from "@/components/blocks/thread/event-variables";
import { PromptInputTiptapTextarea, type PromptInputMentionApi } from "@/components/blocks/thread/prompt-input-tiptap-textarea";
import { InputGroup } from "@/components/ui/input-group";
import { TASK_TEXTS, withValues } from "@/convex/lib/contracts/eventVariables";
import { cn } from "@/lib/utils";
import { SheetSelect } from "@/components/blocks/mobile/mobile-sheet-menu";
import { TaskTypeGlyph } from "@/components/blocks/tasks/task-ref-with-type";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { listOptions, ValuePicker } from "./automation-conditions";
import type { AutomationAbout } from "@/convex/lib/contracts/automations";
import type { TaskConditionOptions } from "@/convex/automations/lib/validators";
import { BUILT_IN_TASK_TYPES } from "@/lib/tasks/task-types";

// Create a task's settings on the Automation page (docs/specs/automations.md#create-a-task).

const DEFAULT_PICK = "default";

/** Create a task's settings as the form holds them. Without a title or description, the task has the one Convoy writes. */
export type CreateTaskDraft = { listKey: string; taskTypeKey?: string; labelId?: string; title?: string; description?: string };

/** One of the task's texts, with the event's fields behind `{{`. The editor owns the text and takes `initial` once. */
function TaskTextField({ label, initial, placeholder, isLine, disabled, onChange }: { label: string; initial: string; placeholder?: string; isLine: boolean; disabled: boolean; onChange: (text: string) => void }) {
  const editor = useRef<PromptInputMentionApi | null>(null);
  // A task's text holds no files.
  const refuseFiles = (event: ClipboardEvent) => {
    if (event.clipboardData.files.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <div className="space-y-2 sm:col-span-4 sm:col-start-1" onPasteCapture={refuseFiles}>
      <Label>{label}</Label>
      <PromptInputProvider initialInput={initial}>
        <InputGroup className="h-auto items-start">
          <PromptInputTiptapTextarea
            label={label}
            placeholder={placeholder}
            enterKey={isLine ? "none" : "line"}
            acceptsFiles={false}
            disabled={disabled}
            mentionApiRef={editor}
            onChange={onChange}
            className={cn("px-2.5 py-[3px] [mask-image:none]", isLine ? "min-h-0" : "min-h-24")}
          />
          <div className="shrink-0 p-[3px]" inert={disabled}>
            <InsertVariableButton size="icon-xs" onInsert={() => editor.current?.insertVariable()} />
          </div>
        </InputGroup>
      </PromptInputProvider>
    </div>
  );
}

/** Create a task's title, description, List, type, and label, and the checkbox that adds Start a thread after it. */
export function AutomationTaskFields({
  about,
  value,
  onChange,
  variables,
  warning,
  options,
  startThread,
  onStartThreadChange,
  problem,
  disabled,
}: {
  about: AutomationAbout;
  value: CreateTaskDraft;
  onChange: (value: CreateTaskDraft) => void;
  variables: EventVariablesValue;
  /** Names fields that the event doesn't have. */
  warning: string | null;
  /** Undefined while loading, null after a failed read. */
  options: TaskConditionOptions | null | undefined;
  startThread: boolean;
  onStartThreadChange: (startThread: boolean) => void;
  problem: string | null;
  disabled: boolean;
}) {
  const labels = options?.labels ?? [];
  // A stored List or label the read does not list is gone only after a read that worked; it still shows, so the select never reads blank.
  const missing = (gone: string, unknown: string) => (options === undefined ? "Loading…" : options === null ? unknown : gone);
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
  const texts = TASK_TEXTS[about];
  return (
    <>
      <EventVariablesProvider value={variables}>
        {/* A new Trigger brings its own texts in place of the ones nobody changed. */}
        <TaskTextField
          key={`title:${about}`}
          label="Title"
          isLine
          initial={value.title ?? texts.title}
          placeholder={withValues(texts.title)}
          disabled={disabled}
          onChange={(text) => {
            const title = text.replace(/\s*\n\s*/g, " ").trim();
            onChange({ ...value, title: title && title !== texts.title ? title : undefined });
          }}
        />
        <TaskTextField
          key={`description:${about}`}
          label="Description"
          isLine={false}
          initial={value.description ?? texts.description}
          placeholder=""
          disabled={disabled}
          onChange={(text) => onChange({ ...value, description: text === texts.description ? undefined : text })}
        />
      </EventVariablesProvider>
      {warning ? <p className="col-span-full -mt-4 text-xs text-warning sm:col-span-4">{warning}</p> : null}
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
            options={listOptions(options?.lists ?? [])}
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
