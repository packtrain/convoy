"use client";

import { useMemo, useRef, useState, type ReactNode } from "react";
import { format } from "date-fns";
import { Check, ChevronDown } from "lucide-react";
import { TimePickerInput } from "@/components/time-picker/time-picker-input";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  MAX_RECURRENCE_INTERVAL,
  MONTH_NAMES,
  RECURRENCE_UNITS,
  UNIT_LABEL,
  WEEKDAY_NAMES,
  WEEKDAY_ORDER,
  maxDayOfMonth,
  type RecurrenceRule,
} from "@/lib/tasks/recurrence/rule";
import { cn } from "@/lib/utils";

const FORM_GRID = "grid grid-cols-[6.5rem_minmax(0,1fr)] items-start gap-x-4";

/** A label and its controls. `plain` rows hold text, not inputs, so the label needs no offset. */
export function FormRow({ label, tight, plain, children }: { label: string; tight?: boolean; plain?: boolean; children: ReactNode }) {
  return (
    <div className={FORM_GRID}>
      <span className={cn("text-sm text-muted-foreground", !plain && "pt-1.5")}>{label}</span>
      <div className={cn("flex min-w-0 flex-wrap items-center", tight ? "gap-1" : "gap-2")}>{children}</div>
    </div>
  );
}

/** Unlabeled content under a FormRow's controls: the preview and the warnings about a control. */
export function ValueColumn({ children }: { children: ReactNode }) {
  return (
    <div className={FORM_GRID}>
      <div className="col-start-2 min-w-0">{children}</div>
    </div>
  );
}

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
  className,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm" aria-label={label} className={cn("justify-between font-normal", className)}>
          <span className="truncate">{options.find((option) => option.value === value)?.label}</span>
          <ChevronDown className="size-3 shrink-0 opacity-50" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-64 overflow-y-auto">
        <DropdownMenuRadioGroup value={value} onValueChange={(next) => onChange(next as T)}>
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Hour and minute as the due date picker's inputs: type digits or use the arrow keys. */
function TimeField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const hourRef = useRef<HTMLInputElement>(null);
  const minuteRef = useRef<HTMLInputElement>(null);
  const [hours, minutes] = value.split(":").map(Number);
  const date = new Date(2000, 0, 1, hours, minutes);
  const setDate = (next: Date | undefined) => {
    if (next) onChange(format(next, "HH:mm"));
  };
  return (
    <span className="flex items-center gap-1">
      <TimePickerInput
        ref={hourRef}
        picker="hours"
        aria-label="Hour"
        className="h-7 w-10"
        date={date}
        setDate={setDate}
        onRightFocus={() => minuteRef.current?.focus()}
      />
      <span className="text-sm text-muted-foreground">:</span>
      <TimePickerInput
        ref={minuteRef}
        picker="minutes"
        aria-label="Minute"
        className="h-7 w-10"
        date={date}
        setDate={setDate}
        onLeftFocus={() => hourRef.current?.focus()}
      />
    </span>
  );
}

function TimezonePicker({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const zones = useMemo(() => {
    // V8 leaves UTC out of the list.
    // UTC, then the viewer's own zone.
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const pinned = local === "UTC" ? ["UTC"] : ["UTC", local];
    const listed = Intl.supportedValuesOf("timeZone").filter((zone) => !pinned.includes(zone));
    // A stored zone the browser does not list (an alias like US/Pacific) follows the pinned ones.
    return [...pinned, ...(pinned.includes(value) || listed.includes(value) ? [] : [value]), ...listed];
  }, [value]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" aria-label="Timezone" className="min-w-0 flex-1 justify-between font-normal">
          <span className="truncate">{value}</span>
          <ChevronDown className="size-3 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-0">
        <Command>
          <CommandInput placeholder="Search timezones" />
          <CommandList>
            <CommandEmpty>No timezone found</CommandEmpty>
            {zones.map((zone) => (
              <CommandItem
                key={zone}
                value={zone}
                onSelect={() => {
                  onChange(zone);
                  setOpen(false);
                }}
              >
                <span className="truncate">{zone}</span>
                {zone === value ? <Check className="ml-auto size-3.5" /> : null}
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

const dayOptions = (count: number) => Array.from({ length: count }, (_, index) => ({ value: String(index + 1), label: String(index + 1) }));
const MONTH_OPTIONS = MONTH_NAMES.map((label, index) => ({ value: String(index), label }));

/** The rule and timezone rows of the repeat popup. */
export function RecurrenceRuleForm({
  rule,
  timezone,
  onRuleChange,
  onTimezoneChange,
  autoFocus,
}: {
  rule: RecurrenceRule;
  timezone: string;
  onRuleChange: (fields: Partial<RecurrenceRule>) => void;
  onTimezoneChange: (timezone: string) => void;
  /** Focus the Interval field on mount, so the keyboard lands in the popup. */
  autoFocus?: boolean;
}) {
  const maxDay = rule.unit === "year" ? maxDayOfMonth(rule.month) : 31;
  return (
    <>
      <FormRow label="Repeat every">
        <Input
          type="number"
          min={1}
          max={MAX_RECURRENCE_INTERVAL}
          aria-label="Interval"
          className="h-7 w-14"
          autoFocus={autoFocus}
          value={rule.every}
          // Typing replaces the number: an emptied field would snap back to 1.
          onFocus={(event) => event.target.select()}
          onChange={(event) =>
            onRuleChange({ every: Math.max(1, Math.min(MAX_RECURRENCE_INTERVAL, Math.trunc(Number(event.target.value)) || 1)) })
          }
        />
        <Choice
          label="Unit"
          className="w-28"
          value={rule.unit}
          options={RECURRENCE_UNITS.map((unit) => ({ value: unit, label: UNIT_LABEL[unit][rule.every === 1 ? 0 : 1] }))}
          onChange={(unit) => onRuleChange({ unit })}
        />
      </FormRow>

      {rule.unit === "week" ? (
        <FormRow label="On" tight>
          {WEEKDAY_ORDER.map((day) => {
            const on = rule.weekdays.includes(day);
            return (
              <Button
                key={day}
                type="button"
                size="sm"
                variant={on ? "default" : "outline"}
                aria-pressed={on}
                aria-label={WEEKDAY_NAMES[day]}
                className="w-9 px-0"
                // The last selected day stays on: a weekly rule needs one.
                onClick={() =>
                  onRuleChange({
                    weekdays: on ? (rule.weekdays.length > 1 ? rule.weekdays.filter((d) => d !== day) : rule.weekdays) : [...rule.weekdays, day],
                  })
                }
              >
                {WEEKDAY_NAMES[day].slice(0, 3)}
              </Button>
            );
          })}
        </FormRow>
      ) : null}

      {rule.unit === "month" || rule.unit === "year" ? (
        <FormRow label={rule.unit === "month" ? "On day" : "On"}>
          {rule.unit === "year" ? (
            <Choice
              label="Month"
              className="w-32"
              value={String(rule.month)}
              options={MONTH_OPTIONS}
              // A day the new month lacks falls back to its last day.
              onChange={(month) => onRuleChange({ month: Number(month), dayOfMonth: Math.min(rule.dayOfMonth, maxDayOfMonth(Number(month))) })}
            />
          ) : null}
          <Choice
            label="Day of month"
            className="w-16"
            value={String(Math.min(rule.dayOfMonth, maxDay))}
            options={dayOptions(maxDay)}
            onChange={(day) => onRuleChange({ dayOfMonth: Number(day) })}
          />
          {rule.unit === "month" && rule.dayOfMonth > 28 ? (
            <span className="text-xs text-muted-foreground">Shorter months use their last day.</span>
          ) : null}
          {rule.unit === "year" && rule.month === 1 && rule.dayOfMonth === 29 ? (
            <span className="text-xs text-muted-foreground">Feb 28 when the year has no Feb 29.</span>
          ) : null}
        </FormRow>
      ) : null}

      <FormRow label={rule.unit === "hour" ? "Timezone" : "At"}>
        {rule.unit === "hour" ? null : <TimeField value={rule.time} onChange={(time) => onRuleChange({ time })} />}
        <TimezonePicker value={timezone} onChange={onTimezoneChange} />
      </FormRow>
    </>
  );
}
