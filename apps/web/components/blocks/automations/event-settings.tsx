"use client";

import { useEffect, useRef, useState } from "react";
import { useAction } from "convex/react";
import { belongsTo, idInLink, isIdName, parentsOf, takesLink } from "@convoy/integrations";
import { ChevronDown, ChevronRight } from "lucide-react";
import { SheetPopover, SheetSelect } from "@/components/blocks/mobile/mobile-sheet-menu";
import { InfoPopover } from "@/components/custom/info-popover";
import { SearchablePicker, SearchablePickerItem } from "@/components/custom/searchable-picker";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ConnectionEvents } from "@/convex/integrations/lib/validators";
import type { AutomationEventSource } from "@/convex/lib/contracts/automations";
import { choiceName, valueText } from "@/convex/lib/contracts/integrations";
import { visibleName } from "@/lib/integrations/naming";
import { ValuePicker } from "./automation-conditions";
import { FieldError } from "./field-error";

type CatalogEvent = NonNullable<ConnectionEvents["events"]>[number];
type Setting = CatalogEvent["settings"][number];
type Value = AutomationEventSource["settings"][number];

/** `connections` is undefined until it was read. */
export type ConnectionEventsRead = { connections: ConnectionEvents[] | undefined; failed: boolean; retry: () => void };

/** What the project's connections can start an automation on. It comes from an action, so it's read once per visit. */
export function useConnectionEvents(projectId: Id<"projects">, enabled: boolean): ConnectionEventsRead {
  const list = useAction(api.integrations.events.list);
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<{ connections?: ConnectionEvents[]; failed: boolean }>({ failed: false });
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    list({ projectId })
      .then((connections) => current && setRead({ connections, failed: false }))
      .catch(() => current && setRead({ failed: true }));
    return () => {
      current = false;
    };
  }, [list, projectId, enabled, attempt]);
  const retry = () => {
    setRead({ failed: false });
    setAttempt((count) => count + 1);
  };
  return enabled ? { connections: read.connections, failed: read.failed, retry } : { connections: [], failed: false, retry };
}

/** What a changed form compares: the event and its values, in one order. */
export const eventSourceKey = (source: AutomationEventSource | undefined) =>
  source ? JSON.stringify([source.connectionId, source.event, source.settings.map(({ name, value }) => [name, Array.isArray(value) ? [...value].sort() : String(value)] as const).sort(([a], [b]) => (a < b ? -1 : 1))]) : "";

/** The first required setting without a value. */
export const missingSetting = (event: CatalogEvent | undefined, source: AutomationEventSource | undefined) =>
  event?.settings.find(({ name, required }) => required && !source?.settings.some((item) => item.name === name && String(item.value).trim())) ?? null;

const UNCLEAR_LINK = "This link doesn’t show clearly which ID it is. Enter the ID.";

const fieldId = (name: string) => `automation-event-${name}`;

type FieldsProps = {
  projectId: Id<"projects">;
  source: AutomationEventSource;
  /** Undefined while the catalog loads, or when it can't be read. Then what is saved shows, and can't change. */
  event: CatalogEvent | undefined;
  onChange: (settings: Value[]) => void;
  missing: string | null;
  disabled: boolean;
};

/** The event's own settings, as its catalog describes them (docs/specs/connectors.md#events). */
export function EventSettings({ projectId, source, event, onChange, missing, disabled }: FieldsProps) {
  const { connectionId, provider, settings } = source;
  const isKnown = ({ name }: Value) => !!event?.settings.some((setting) => setting.name === name);
  // Also one that the catalog doesn't have anymore: it still counts until something else is picked.
  const saved = settings.filter((item) => !isKnown(item)).map(({ name, label, value, shown }) => (
    <div key={name} className="space-y-2 sm:col-span-4">
      <Label htmlFor={fieldId(name)}>{visibleName(label)}</Label>
      <Input id={fieldId(name)} disabled value={shown ?? valueText(value)} readOnly />
    </div>
  ));
  if (!event) return saved;
  const field = (setting: Setting) => {
    const { name, label, description, kind, many } = setting;
    const listed = setting.listed || !!setting.listTool;
    const value = settings.find((item) => item.name === name);
    const set = (next: string | string[], shown?: string) => {
      // What was picked of one board isn't there in another. A link to the same board changes nothing.
      const id = typeof next === "string" ? (idInLink(provider, name, next) ?? next) : next;
      const isOfThis = (item: Value) => String(id) !== String(value?.value ?? "") && event.settings.some((other) => other.name === item.name && belongsTo(other, event.settings).includes(name));
      const others = settings.filter((item) => item.name !== name && isKnown(item) && !isOfThis(item));
      onChange(next.length === 0 ? others : [...others, { name, label, value: next, chosen: true, ...(shown !== undefined && { shown }) }]);
    };
    const problem = missing === name ? `${label} is required` : value && idInLink(provider, name, String(value.value)) === null ? UNCLEAR_LINK : null;
    const errorId = problem ? `${fieldId(name)}-error` : undefined;
    const props = { provider, setting, value, set, disabled, errorId };
    const given = Object.fromEntries(parentsOf(setting.listTool).map((parent) => [parent, settings.find((item) => item.name === parent)?.value ?? ""]));
    const first = event.settings.find((other) => given[other.name] === "");
    return (
      <div key={name} className="space-y-2 sm:col-span-4">
        <div className="flex items-center gap-1">
          <Label htmlFor={fieldId(name)}>{visibleName(label)}</Label>
          {description && !listed ? <InfoPopover label={`About ${visibleName(label)}`}>{description}</InfoPopover> : null}
        </div>
        {listed ? <Listed key={JSON.stringify([connectionId, event.slug, given])} {...props} target={{ projectId, connectionId, event: event.slug, setting: name, settings: given }} first={first?.label} /> : many ? <Several {...props} /> : kind === "choice" || kind === "boolean" ? <Choice {...props} /> : <Text {...props} />}
        <FieldError id={errorId} field={fieldId(name)} problem={problem} />
      </div>
    );
  };
  const more = event.settings.filter(({ required }) => !required);
  return (
    <>
      {event.settings.filter(({ required }) => required).map(field)}
      {saved}
      {more.length > 0 ? (
        <Collapsible defaultOpen={more.some(({ name }) => settings.some((item) => item.name === name))} className="-mt-4 sm:col-span-4">
          <CollapsibleTrigger className="group flex items-center gap-1 rounded text-sm text-muted-foreground hover:text-foreground">
            <ChevronRight className="size-4 shrink-0 group-data-[state=open]:rotate-90" />
            More settings
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-6 pt-4">{more.map(field)}</CollapsibleContent>
        </Collapsible>
      ) : null}
    </>
  );
}

type InputProps = { provider: string; setting: Setting; value: Value | undefined; set: (value: string | string[], shown?: string) => void; disabled: boolean; errorId: string | undefined };

function Text({ provider, setting: { name, kind, default: preset }, value, set, disabled, errorId, autoFocus }: InputProps & { autoFocus?: boolean }) {
  return (
    <Input
      autoFocus={autoFocus}
      id={fieldId(name)}
      value={value ? String(value.value) : ""}
      placeholder={preset ?? (takesLink(provider, name) ? "Paste a link or an ID" : isIdName(name) ? "Enter an ID" : undefined)}
      maxLength={500}
      inputMode={kind === "integer" ? "numeric" : kind === "number" ? "decimal" : undefined}
      disabled={disabled}
      aria-invalid={errorId ? true : undefined}
      aria-describedby={errorId}
      onChange={(event) => set(event.target.value)}
      onPaste={(event) => {
        const id = idInLink(provider, name, event.clipboardData.getData("text"));
        if (!id) return;
        event.preventDefault();
        set(id);
      }}
    />
  );
}

/** "my_recordings" is "My recordings". What has no words in it stays as the service writes it. */
const optionName = (value: string) => (/^[a-z]+(_[a-z0-9]+)+$/.test(value) ? value.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase()) : visibleName(value));

/** Several values, from the service's own or typed. */
function Several({ setting: { name, label, kind, options, default: preset }, value, set, disabled, errorId }: InputProps) {
  return (
    <ValuePicker
      triggerId={fieldId(name)}
      label={visibleName(label)}
      options={options.map((option) => ({ value: option, label: optionName(option) }))}
      allowTyped={kind === "text"}
      placeholder={preset === null ? "Choose…" : `Default (${preset})`}
      searchPlaceholder={kind === "text" ? "Type a value..." : undefined}
      // Saved before it took several.
      values={value === undefined ? [] : Array.isArray(value.value) ? value.value : [String(value.value)]}
      disabled={disabled}
      errorId={errorId}
      onChange={(next) => set(next)}
    />
  );
}

/** A select can't have an empty value. No service has this one. */
const UNSET = "\u0000";

function Choice({ setting: { name, label, kind, options, required, default: preset }, value, set, disabled }: InputProps) {
  // A saved value can be from when the setting had another kind.
  const text = (option: string) => (kind === "boolean" ? ({ true: "Yes", false: "No" }[option] ?? option) : optionName(option));
  const offered = kind === "boolean" ? ["true", "false"] : options;
  // The catalog can have lost the saved one. It counts until another is picked, so it shows.
  const lost = value && !offered.includes(String(value.value)) ? [String(value.value)] : [];
  const items = [...lost, ...offered].map((option) => ({ value: option, label: text(option) }));
  return (
    <SheetSelect
      value={value ? String(value.value) : UNSET}
      onValueChange={(next) => set(next === UNSET ? "" : next)}
      disabled={disabled}
      title={label}
      triggerId={fieldId(name)}
      triggerClassName="w-full"
      items={required && value ? items : [{ value: UNSET, label: preset === null ? (required ? "Choose…" : "Not set") : `Default (${text(preset)})` }, ...items]}
    />
  );
}

type Target = { projectId: Id<"projects">; connectionId: Id<"connectorConnections">; event: string; setting: string; settings: Record<string, Value["value"]> };

/**
 * A setting whose values the service lists, such as its boards. It asks once someone looks. When that fails, the ID can still be typed.
 * `first` is the setting that has to be picked before it.
 */
function Listed({ target, first, provider, setting, value, set, disabled, errorId }: InputProps & { target: Target; first: string | undefined }) {
  const { name, label, required } = setting;
  const read = useAction(api.integrations.events.choices);
  const [options, setOptions] = useState<{ id: string; name: string }[] | "failed" | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const asked = useRef(false);
  const show = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
    if (!next || asked.current) return;
    asked.current = true;
    read(target).then(setOptions).catch(() => setOptions("failed"));
  };
  if (options === "failed") {
    return (
      <>
        <Text provider={provider} setting={setting} value={value} set={set} disabled={disabled} errorId={errorId} autoFocus={open} />
        <p className="text-xs text-muted-foreground">Couldn’t load the list.</p>
      </>
    );
  }
  const chosen = value && (choiceName(options ?? [], value.value) ?? value.shown ?? String(value.value));
  const typed = query.trim();
  const linked = idInLink(provider, name, typed);
  const matches = (options ?? []).map(({ id }) => ({ id, name: choiceName(options!, id)! })).filter((option) => option.id === (linked ?? typed) || (linked === undefined && option.name.toLowerCase().includes(typed.toLowerCase())));
  // A list can be too long to have everything. What could be an ID is offered as one, also when it's a part of a name.
  const isListed = (options ?? []).some(({ id }) => id === (linked ?? typed));
  const isOther = linked !== undefined ? linked !== null : /^\S+$/.test(typed) && (matches.length === 0 || /[\d@:]/.test(typed));
  const other = options !== null && !isListed && isOther ? (linked ?? typed) : null;
  const pick = (id: string, shown?: string) => {
    set(id, shown);
    show(false);
  };
  const placeholder = first === undefined ? "Choose…" : `Choose ${/^[aeiou]/i.test(first) ? "an" : "a"} ${first.toLowerCase()} first`;
  return (
    <SheetPopover
      open={open}
      onOpenChange={show}
      title={label}
      contentClassName="w-(--radix-popover-trigger-width) min-w-64 p-0"
      trigger={
        <Button id={fieldId(name)} type="button" variant="outline" disabled={disabled || first !== undefined} aria-invalid={errorId ? true : undefined} aria-describedby={errorId} className="w-full justify-between gap-1.5 font-normal">
          <span className={chosen ? "truncate" : "truncate text-muted-foreground"}>{chosen ? visibleName(chosen) : placeholder}</span>
          <ChevronDown className="size-4 shrink-0 opacity-50" />
        </Button>
      }
    >
      <SearchablePicker query={query} onQueryChange={setQuery} placeholder={takesLink(provider, name) ? "Search or paste a link..." : "Search..."} listClassName="max-h-80">
        {!required && value ? <SearchablePickerItem onClick={() => pick("")}>Not set</SearchablePickerItem> : null}
        {matches.map((option) => (
          <SearchablePickerItem key={option.id} checked={!!value && option.id === String(value.value)} onClick={() => pick(option.id, option.name)}>
            <span className="truncate">{visibleName(option.name)}</span>
          </SearchablePickerItem>
        ))}
        {matches.length > 0 || linked ? null : <div className="px-2 py-2.5 text-sm text-muted-foreground">{options === null ? "Loading…" : linked === null ? UNCLEAR_LINK : "Nothing found."}</div>}
        {other ? <SearchablePickerItem onClick={() => pick(other)}><span className="truncate">Use ID “{other}”</span></SearchablePickerItem> : null}
      </SearchablePicker>
    </SheetPopover>
  );
}
