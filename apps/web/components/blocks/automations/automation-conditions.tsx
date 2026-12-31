"use client";

import { useState, type ReactNode } from "react";
import { ChevronDown, Circle, CircleDashed, Plus, X } from "lucide-react";
import { StatusIcon } from "@/components/blocks/tasks/task-table/badges";
import { TaskTypeGlyph } from "@/components/blocks/tasks/task-ref-with-type";
import { ALL_TASK_STATUSES } from "@/lib/tasks/status-policy";
import { BUILT_IN_TASK_TYPES } from "@/lib/tasks/task-types";
import { SheetMenu, SheetMenuItem, SheetPopover, SheetSelect } from "@/components/blocks/mobile/mobile-sheet-menu";
import { SearchablePicker, SearchablePickerItem } from "@/components/custom/searchable-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  CONDITION_FIELDS,
  TEXT_OPERATORS,
  TRIGGER_CATALOG,
  type AutomationAbout,
  type AutomationCondition,
  type AutomationConditionField,
  type AutomationConditionOperator,
  type AutomationTriggerKind,
} from "@/convex/lib/contracts/automations";
import type { ConditionOptions, TaskConditionOptions } from "@/convex/automations/lib/validators";
import { BACK_LINK_LABEL_NAME } from "@/convex/lib/contracts/github";
import { BACKLOG_SYSTEM_LIST_KEY } from "@/lib/task-lists/system-lists";
import { CONDITION_UI, operatorLabel } from "./automation-catalog";

type Option = { value: string; label: string; icon?: ReactNode };

const STATUS_OPTIONS: Option[] = ALL_TASK_STATUSES.map((status) => ({ value: status, label: status, icon: <StatusIcon status={status} className="size-3.5" /> }));
const TASK_TYPE_OPTIONS: Option[] = BUILT_IN_TASK_TYPES.map((type) => ({ value: type.key, label: type.name, icon: <TaskTypeGlyph taskType={type} sizeClassName="size-3.5" /> }));

/** Lists with the icons of the Lists menu: a circle in the List's color, dashed for Backlog. */
export function listOptions(lists: TaskConditionOptions["lists"]): Option[] {
  return lists.map((list) => {
    const Icon = list.key === BACKLOG_SYSTEM_LIST_KEY ? CircleDashed : Circle;
    return { value: list.key, label: list.name, icon: <Icon className="size-3.5 text-muted-foreground" style={list.color ? { color: list.color } : undefined} /> };
  });
}

/** The picks a field offers; title and description take only typed text. */
function optionsFor(field: AutomationConditionField, options: ConditionOptions, taskOptions: TaskConditionOptions | null | undefined, repositoryNames: ReadonlyMap<string, string> | null | undefined): Option[] {
  const names = (values: string[]) => values.map((value) => ({ value, label: value }));
  const byField: Record<AutomationConditionField, Option[]> = {
    repository: [...(repositoryNames ?? new Map<string, string>())].map(([value, label]) => ({ value, label })),
    target_branch: names(options.targetBranches),
    labels: names(options.labels),
    author: names(options.authors),
    title: [],
    description: [],
    list: listOptions(taskOptions?.lists ?? []),
    task_type: TASK_TYPE_OPTIONS,
    task_label: (taskOptions?.labels ?? []).map((label) => ({ value: label.id, label: label.name, icon: <span className="size-2.5 rounded-full" style={{ backgroundColor: label.color }} /> })),
    new_status: STATUS_OPTIONS,
    old_status: STATUS_OPTIONS,
    // Convoy's own back-link label is never an added label.
    added_label: names(options.labels.filter((label) => label.toLowerCase() !== BACK_LINK_LABEL_NAME)),
    // The pull requests' target branches, the branches checks most often run on.
    branch: names(options.targetBranches),
  };
  return byField[field];
}

/** Names come from GitHub and may not be on a stored pull request yet; Convoy's own values are picked. */
const TYPED: Record<AutomationConditionField, boolean> = {
  repository: false,
  target_branch: true,
  labels: true,
  author: true,
  title: true,
  description: true,
  list: false,
  task_type: false,
  task_label: false,
  new_status: false,
  old_status: false,
  added_label: true,
  branch: true,
};

/**
 * What a picked id no option names reads as: "gone" only after a read that worked, which lists no archived List.
 * `options` is undefined while loading and null after a failed read.
 */
function unknownLabel(field: AutomationConditionField, options: unknown): string | undefined {
  const names: Partial<Record<AutomationConditionField, { gone: string; unknown: string }>> = {
    repository: { gone: "Disconnected repository", unknown: "Unknown repository" },
    list: { gone: "Archived or deleted List", unknown: "Unknown List" },
    task_label: { gone: "Deleted label", unknown: "Unknown label" },
  };
  const name = names[field];
  if (!name) return undefined;
  return options === undefined ? "Loading…" : options === null ? name.unknown : name.gone;
}

const EMPTY_TEXT: Record<AutomationAbout, string> = {
  pull_request: "Every pull request sets it off.",
  issue: "Every issue sets it off.",
  task: "Every task sets it off.",
  commit: "A failed check on any branch sets it off, pull request branches included.",
};

/** The Trigger's conditions: all that are set must pass (docs/specs/automations.md#conditions). */
export function AutomationConditions({
  triggerKind,
  conditions,
  onChange,
  options,
  taskOptions,
  repositoryNames,
  disabled,
}: {
  triggerKind: AutomationTriggerKind;
  conditions: AutomationCondition[];
  onChange: (conditions: AutomationCondition[]) => void;
  options: ConditionOptions;
  /** Undefined while loading, null after a failed read. */
  taskOptions: TaskConditionOptions | null | undefined;
  /** Undefined while loading, null after a failed read. */
  repositoryNames: ReadonlyMap<string, string> | null | undefined;
  disabled: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const empty = conditions.length === 0;
  const unused = TRIGGER_CATALOG[triggerKind].fields.filter((field) => !conditions.some((condition) => condition.field === field));
  const replace = (index: number, next: AutomationCondition | null) =>
    onChange(next ? conditions.map((condition, at) => (at === index ? next : condition)) : conditions.filter((_, at) => at !== index));

  return (
    <div className="space-y-2">
      {conditions.map((condition, index) => {
        const field = condition.field as AutomationConditionField;
        const { label, operators } = CONDITION_FIELDS[field];
        const Icon = CONDITION_UI[field].icon;
        const operatorName = operatorLabel(field, condition.operator);
        return (
          // On a narrow screen the value takes its own line under the field.
          <div key={condition.field} className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
            <span className="flex min-w-0 flex-1 items-center gap-2 text-sm sm:w-36 sm:flex-none">
              <Icon className="size-4 shrink-0 text-muted-foreground" />
              <span className="truncate">{label}</span>
            </span>
            {operators.length > 1 ? (
              <SheetSelect
                value={condition.operator}
                disabled={disabled}
                title={`${label} operator`}
                triggerLabel={`${label} operator`}
                triggerClassName="w-32 shrink-0"
                items={operators.map((operator) => ({ value: operator, label: operatorLabel(field, operator) }))}
                // A text operator takes one value, so switching to one keeps the first pick as the text.
                onValueChange={(value) => {
                  const operator = value as AutomationConditionOperator;
                  replace(index, { ...condition, operator, values: TEXT_OPERATORS[operator] ? condition.values.slice(0, 1) : condition.values });
                }}
              />
            ) : (
              <span className="w-32 shrink-0 text-sm text-muted-foreground">{operatorName}</span>
            )}
            <div className="order-last w-full min-w-0 sm:order-none sm:w-auto sm:flex-1">
              {TEXT_OPERATORS[condition.operator] ? (
                <Input
                  aria-label={`${label} ${operatorName.toLowerCase()}`}
                  value={condition.values[0] ?? ""}
                  placeholder="Text"
                  disabled={disabled}
                  onChange={(event) => replace(index, { ...condition, values: event.target.value ? [event.target.value] : [] })}
                />
              ) : (
                <ValuePicker
                  label={label}
                  options={optionsFor(field, options, taskOptions, repositoryNames)}
                  allowTyped={TYPED[field]}
                  values={condition.values}
                  unknownLabel={unknownLabel(field, field === "repository" ? repositoryNames : taskOptions)}
                  disabled={disabled}
                  onChange={(values) => replace(index, { ...condition, values })}
                />
              )}
            </div>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${label}`} disabled={disabled} onClick={() => replace(index, null)}>
              <X />
            </Button>
          </div>
        );
      })}
      {empty ? (
        <div className="pt-3 text-center text-sm">
          <p className="font-medium">No conditions</p>
          <p className="text-muted-foreground">{EMPTY_TEXT[TRIGGER_CATALOG[triggerKind].about]}</p>
        </div>
      ) : null}
      {/* Outside the empty state so the button keeps its place, and its focus, when the first condition lands. */}
      {unused.length > 0 ? (
        <div className={empty ? "flex justify-center pb-3 pt-1" : undefined}>
          <SheetMenu
            open={adding}
            onOpenChange={setAdding}
            title="Add condition"
            description="The fields this Trigger can check"
            // The menu fits its longest field rather than the button.
            contentClassName="w-auto"
            trigger={
              <Button type="button" variant="outline" size="sm" disabled={disabled}>
                <Plus className="size-4" />
                Add condition
              </Button>
            }
          >
            {unused.map((field) => {
              const Icon = CONDITION_UI[field].icon;
              return (
                <SheetMenuItem
                  key={field}
                  role="menuitem"
                  onClick={() => {
                    onChange([...conditions, { field, operator: CONDITION_FIELDS[field].operators[0], values: [] }]);
                    setAdding(false);
                  }}
                >
                  <Icon className="size-4 text-muted-foreground" />
                  {CONDITION_FIELDS[field].label}
                </SheetMenuItem>
              );
            })}
          </SheetMenu>
        </div>
      ) : null}
    </div>
  );
}

/** A searchable multi-pick, or one pick with `single`; `allowTyped` offers the search text as a value of its own. */
export function ValuePicker({
  label,
  options,
  allowTyped,
  values,
  unknownLabel,
  disabled,
  onChange,
  single = false,
  placeholder = `Pick ${label.toLowerCase()}`,
  searchPlaceholder = `Search ${label.toLowerCase()}...`,
  triggerId,
  errorId,
}: {
  label: string;
  options: Option[];
  allowTyped: boolean;
  single?: boolean;
  placeholder?: string;
  searchPlaceholder?: string;
  triggerId?: string;
  /** The error under the picker, by id, after a Save that found one. */
  errorId?: string;
  /** How a picked value no option names reads; the value itself when absent. */
  unknownLabel?: string;
  values: string[];
  disabled: boolean;
  onChange: (values: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const needle = query.trim();
  // Every value matches ignoring case, as the runner does; typed names keep their saved spelling.
  const key = (value: string) => value.toLowerCase();
  const picked = (value: string) => values.some((item) => key(item) === key(value));
  const shown = options.map((option): Option => {
    const saved = allowTyped ? values.find((item) => key(item) === key(option.value)) : undefined;
    return saved ? { value: saved, label: saved } : option;
  });
  // Picked values a stored pull request no longer offers stay listed, so they can be removed.
  const all: Option[] = [...shown, ...values.filter((value) => !options.some((option) => key(option.value) === key(value))).map((value) => ({ value, label: unknownLabel ?? value }))];
  const matches = all.filter((option) => option.label.toLowerCase().includes(needle.toLowerCase()));
  const typed = allowTyped && needle && !all.some((option) => option.label.toLowerCase() === needle.toLowerCase()) ? needle : null;
  const toggle = (value: string) => {
    if (!single) return onChange(picked(value) ? values.filter((item) => key(item) !== key(value)) : [...values, value]);
    onChange([value]);
    setOpen(false);
    setQuery("");
  };
  const chosen = values.map((value): Option => all.find((option) => key(option.value) === key(value)) ?? { value, label: value });
  const labels = chosen.map((option) => option.label);
  const addTyped = () => {
    if (!typed) return;
    onChange([...values, typed]);
    setQuery("");
  };
  // Enter takes the typed name, or the only match, as Linear's pickers do.
  const enter = () => (typed ? addTyped() : matches.length === 1 ? toggle(matches[0].value) : undefined);

  return (
    <SheetPopover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
      title={`${label} values`}
      contentClassName="w-(--radix-popover-trigger-width) min-w-64 p-0"
      trigger={
        <Button
          id={triggerId}
          type="button"
          variant="outline"
          // One pick names its value too, as a select does.
          aria-label={single ? `${label}: ${labels[0] ?? placeholder}` : `${label} values`}
          aria-invalid={errorId ? true : undefined}
          aria-describedby={errorId}
          disabled={disabled}
          className="w-full justify-between gap-1.5 font-normal"
        >
          <span className="flex min-w-0 items-center gap-2">
            {single ? chosen[0]?.icon : null}
            <span className={labels.length ? "truncate" : "truncate text-muted-foreground"}>{labels.length ? labels.join(", ") : placeholder}</span>
          </span>
          <ChevronDown className="size-4 shrink-0 opacity-50" />
        </Button>
      }
    >
        <SearchablePicker query={query} onQueryChange={setQuery} placeholder={searchPlaceholder} onInputEnter={enter}>
          {matches.map((option) => (
            <SearchablePickerItem key={option.value} checked={picked(option.value)} onClick={() => toggle(option.value)}>
              {option.icon ? <span className="flex size-4 shrink-0 items-center justify-center">{option.icon}</span> : null}
              <span className="truncate">{option.label}</span>
            </SearchablePickerItem>
          ))}
          {typed ? (
            <SearchablePickerItem checked={false} onClick={addTyped}>
              <span className="truncate">Use &ldquo;{typed}&rdquo;</span>
            </SearchablePickerItem>
          ) : null}
          {matches.length === 0 && !typed ? <div className="px-2 py-2.5 text-sm text-muted-foreground">Nothing found.</div> : null}
        </SearchablePicker>
    </SheetPopover>
  );
}
