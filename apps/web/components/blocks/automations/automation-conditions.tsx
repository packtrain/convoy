"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useAction } from "convex/react";
import { ChevronDown, Circle, CircleDashed, Plus, X } from "lucide-react";
import { StatusIcon } from "@/components/blocks/tasks/task-table/badges";
import { TaskTypeGlyph } from "@/components/blocks/tasks/task-ref-with-type";
import { ALL_TASK_STATUSES } from "@/lib/tasks/status-policy";
import { BUILT_IN_TASK_TYPES } from "@/lib/tasks/task-types";
import { SheetMenu, SheetMenuItem, SheetPopover, SheetSelect } from "@/components/blocks/mobile/mobile-sheet-menu";
import { SearchablePicker, SearchablePickerItem } from "@/components/custom/searchable-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  TEXT_OPERATORS,
  TRIGGER_CATALOG,
  fieldsOf,
  type AutomationAbout,
  type AutomationCondition,
  type AutomationConditionField,
  type AutomationConditionOperator,
  type AutomationTriggerKind,
  type TriggerField,
} from "@/convex/lib/contracts/automations";
import type { ConditionOptions, TaskConditionOptions } from "@/convex/automations/lib/validators";
import { BACK_LINK_LABEL_NAME } from "@/convex/lib/contracts/github";
import type { EventField } from "@/convex/lib/contracts/integrations";
import { visibleName } from "@/lib/integrations/naming";
import { BACKLOG_SYSTEM_LIST_KEY } from "@/lib/task-lists/system-lists";
import { conditionIcon, operatorLabel } from "./automation-catalog";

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
  connection_event: "Every event sets it off.",
  commit: "A failed check on any branch sets it off, pull request branches included.",
};

/** How many fields a menu shows before it gets a search. */
const MENU_MAX = 10;

/** Where a connection's event is read, and with which settings. */
type EventTarget = { projectId: Id<"projects">; connectionId: Id<"connectorConnections">; settings: Record<string, string | number | boolean> };

/** Whether a condition can be changed. One whose field the service's catalog lost still counts until it is removed. */
export const isKnownCondition = (fields: readonly TriggerField[], { field, operator }: AutomationCondition) => fields.some(({ path, operators }) => path === field && operators.includes(operator));

/** The Trigger's conditions: all that are set must pass (docs/specs/automations.md#conditions). */
export function AutomationConditions({
  triggerKind,
  conditions,
  onChange,
  options,
  taskOptions,
  repositoryNames,
  event,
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
  /** A connection's event. `fields` is undefined while the catalog loads, or when it can't be read. */
  event?: { fields: EventField[] | undefined; target: EventTarget };
  disabled: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState("");
  const empty = conditions.length === 0;
  const fields = fieldsOf(triggerKind, event?.fields).filter(({ operators }) => operators.length > 0);
  const unused = fields.filter(({ path }) => !conditions.some((condition) => condition.field === path));
  const add = ({ path, label, kind, operators }: TriggerField) => {
    onChange([...conditions, { field: path, operator: operators[0], values: kind === "boolean" ? ["true"] : [], ...(event && { label }) }]);
    setAdding(false);
    setQuery("");
  };
  const addButton = (
    <Button type="button" variant="outline" size="sm" disabled={disabled}>
      <Plus className="size-4" />
      Add condition
    </Button>
  );
  const found = unused.filter(({ label }) => visibleName(label).toLowerCase().includes(query.trim().toLowerCase()));
  const replace = (index: number, next: AutomationCondition | null) =>
    onChange(next ? conditions.map((condition, at) => (at === index ? next : condition)) : conditions.filter((_, at) => at !== index));

  return (
    <div className="space-y-2">
      {conditions.map((condition, index) => {
        const known = isKnownCondition(fields, condition) ? fields.find(({ path }) => path === condition.field) : undefined;
        // Saved before the service made it a yes or no.
        const isOdd = known?.kind === "boolean" && !(condition.values.length === 1 && ANSWERS.has(condition.values[0]));
        const label = visibleName(known?.label ?? condition.label ?? condition.field);
        const operators = known?.operators ?? [];
        const Icon = conditionIcon(condition.field, event ? (known?.kind ?? "text") : undefined);
        const operatorName = operatorLabel(known?.kind, condition.operator);
        const setValues = (values: string[]) => replace(index, { ...condition, values });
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
                items={operators.map((operator) => ({ value: operator, label: operatorLabel(known?.kind, operator) }))}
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
              {!known || isOdd ? (
                <Input aria-label={label} value={condition.values.map((value) => (isOdd ? ANSWERS.get(value) : undefined) ?? visibleName(value)).join(", ")} disabled readOnly />
              ) : TEXT_OPERATORS[condition.operator] ? (
                <Input
                  aria-label={`${label} ${operatorName.toLowerCase()}`}
                  value={condition.values[0] ?? ""}
                  placeholder={known.kind === "number" ? "Number" : "Text"}
                  inputMode={known.kind === "number" ? "decimal" : undefined}
                  disabled={disabled}
                  onChange={(change) => setValues(change.target.value ? [change.target.value] : [])}
                />
              ) : event ? (
                <EventValue field={{ ...known, label }} target={event.target} values={condition.values} disabled={disabled} onChange={setValues} />
              ) : (
                <ValuePicker
                  label={label}
                  options={optionsFor(condition.field as AutomationConditionField, options, taskOptions, repositoryNames)}
                  allowTyped={TYPED[condition.field as AutomationConditionField]}
                  values={condition.values}
                  unknownLabel={unknownLabel(condition.field as AutomationConditionField, condition.field === "repository" ? repositoryNames : taskOptions)}
                  disabled={disabled}
                  onChange={setValues}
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
          <p className="text-muted-foreground">{event?.fields && fields.length === 0 ? "This event has no fields to filter on. " : ""}{EMPTY_TEXT[TRIGGER_CATALOG[triggerKind].about]}</p>
        </div>
      ) : null}
      {/* Outside the empty state so the button keeps its place, and its focus, when the first condition lands. */}
      {unused.length > 0 ? (
        <div className={empty ? "flex justify-center pb-3 pt-1" : undefined}>
          {fields.length > MENU_MAX ? (
            <SheetPopover
              open={adding}
              onOpenChange={(next) => {
                setAdding(next);
                if (!next) setQuery("");
              }}
              title="Add condition"
              contentClassName="w-72 p-0"
              trigger={addButton}
            >
              <SearchablePicker query={query} onQueryChange={setQuery} placeholder="Search fields..." onInputEnter={() => found.length === 1 && add(found[0])}>
                {found.map((field) => {
                  const Icon = conditionIcon(field.path, event && field.kind);
                  return (
                    <SearchablePickerItem key={field.path} onClick={() => add(field)}>
                      <Icon className="size-4 shrink-0 text-muted-foreground" />
                      <span className="truncate">{visibleName(field.label)}</span>
                    </SearchablePickerItem>
                  );
                })}
                {found.length ? null : <div className="px-2 py-2.5 text-sm text-muted-foreground">Nothing found.</div>}
              </SearchablePicker>
            </SheetPopover>
          ) : (
            <SheetMenu
              open={adding}
              onOpenChange={setAdding}
              title="Add condition"
              description="The fields this Trigger can check"
              // The menu fits its longest field rather than the button.
              contentClassName="w-auto"
              trigger={addButton}
            >
              {unused.map((field) => {
                const Icon = conditionIcon(field.path, event && field.kind);
                return (
                  <SheetMenuItem key={field.path} role="menuitem" onClick={() => add(field)}>
                    <Icon className="size-4 text-muted-foreground" />
                    {visibleName(field.label)}
                  </SheetMenuItem>
                );
              })}
            </SheetMenu>
          )}
        </div>
      ) : null}
    </div>
  );
}

const ANSWERS = new Map([["true", "Yes"], ["false", "No"]]);
const typeText = (label: string) => `Type ${label.toLowerCase()}...`;

type EventValueProps = { field: TriggerField; target: EventTarget; values: string[]; disabled: boolean; onChange: (values: string[]) => void };

/** The picks of a field that a connection's service describes. */
function EventValue({ field, target, ...props }: EventValueProps) {
  const { label, kind, options, listed } = field;
  if (kind === "boolean") {
    const items = [...ANSWERS].map(([value, label]) => ({ value, label }));
    return <SheetSelect value={props.values[0] ?? ""} onValueChange={(value) => props.onChange([value])} disabled={props.disabled} title={label} triggerLabel={label} triggerClassName="w-full" items={items} />;
  }
  // Another connection or other settings have other names.
  if (listed) return <ListedValue key={JSON.stringify([target.connectionId, field.path, target.settings])} field={field} target={target} {...props} />;
  return <ValuePicker label={label} options={options.map((value) => ({ value, label: visibleName(value) }))} allowTyped={kind !== "choice"} placeholder={options.length ? undefined : "Type a value"} searchPlaceholder={options.length ? undefined : typeText(label)} {...props} />;
}

/** A field whose names the service lists, such as its labels. One can be typed at any time, also when the list can't be read. */
function ListedValue({ field, target: { projectId, connectionId, settings }, ...props }: EventValueProps) {
  const read = useAction(api.integrations.events.fieldNames);
  const [names, setNames] = useState<string[] | "failed" | null>(null);
  const given = JSON.stringify(settings);
  useEffect(() => {
    if (props.disabled) return;
    let current = true;
    read({ projectId, connectionId, field: field.path, settings: JSON.parse(given) as EventTarget["settings"] })
      .then((found) => current && setNames(found))
      .catch(() => current && setNames("failed"));
    return () => {
      current = false;
    };
  }, [read, projectId, connectionId, field.path, given, props.disabled]);
  const options = Array.isArray(names) ? names.map((value) => ({ value, label: visibleName(value) })) : [];
  return <ValuePicker label={field.label} options={options} allowTyped searchPlaceholder={options.length ? undefined : typeText(field.label)} emptyText={names === null ? "Loading…" : names === "failed" ? "Couldn’t load the list. Type a value." : undefined} {...props} />;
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
  emptyText = "Type a value.",
  triggerId,
  errorId,
}: {
  label: string;
  options: Option[];
  allowTyped: boolean;
  single?: boolean;
  placeholder?: string;
  searchPlaceholder?: string;
  /** What a list without options says when a value can be typed. */
  emptyText?: string;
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
    return saved ? { value: saved, label: visibleName(saved) } : option;
  });
  // Picked values a stored pull request no longer offers stay listed, so they can be removed.
  const all: Option[] = [...shown, ...values.filter((value) => !options.some((option) => key(option.value) === key(value))).map((value) => ({ value, label: unknownLabel ?? visibleName(value) }))];
  const matches = all.filter((option) => option.label.toLowerCase().includes(needle.toLowerCase()));
  const typed = allowTyped && needle && !all.some((option) => [option.label, option.value].some((text) => key(text) === key(needle))) ? needle : null;
  const toggle = (value: string) => {
    if (!single) return onChange(picked(value) ? values.filter((item) => key(item) !== key(value)) : [...values, value]);
    onChange([value]);
    setOpen(false);
    setQuery("");
  };
  const chosen = values.map((value) => all.find((option) => key(option.value) === key(value))!);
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
          {matches.length === 0 && !typed ? <div className="px-2 py-2.5 text-sm text-muted-foreground">{allowTyped && !needle ? emptyText : "Nothing found."}</div> : null}
        </SearchablePicker>
    </SheetPopover>
  );
}
