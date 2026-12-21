"use client";

import { useState } from "react";
import { MessageResponse } from "@/components/ai-elements/message";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioIndicator } from "@/components/ui/radio-indicator";
import { cn } from "@/lib/utils";

export type QuestionOptionItem = {
  label: string;
  description?: string;
  /** Markdown mockup or snippet shown below the list (OS-3132). */
  preview?: string;
};

/**
 * Namespaces one question's DOM ids and radio-group name by prompt identity, so
 * clicking an option in a later prompt never targets an identically-named
 * control in an earlier one (see `docs/specs/cli-ask-user-question-ui.md` →
 * Multi-Prompt Isolation).
 */
export function buildQuestionKey(
  promptId: string,
  questionIndex: number
): string {
  const safePromptId = promptId.replace(/[^a-zA-Z0-9_-]/g, "-");
  return `${safePromptId}-question-${questionIndex}`;
}

/**
 * One selectable option row: control, label, and the description that makes the choice
 * decidable. Exported so the free-text "Other" row can reuse the row shell.
 *
 * `children` render *below* the label but *inside* the row's surface: nesting them in
 * the `<label>` would re-toggle the option on every click into the field, while putting
 * them outside leaves the field hanging off the highlighted box. Hence the
 * selected/hover background on the wrapper, not the label.
 */
export function QuestionOptionRow({
  id,
  name,
  label,
  description,
  multiSelect,
  checked,
  disabled = false,
  onToggle,
  optionIndex,
  children,
}: {
  id: string;
  name: string;
  label: string;
  description?: string;
  multiSelect: boolean;
  checked: boolean;
  disabled?: boolean;
  onToggle: () => void;
  /** Lets the list tell which option is hovered or focused for its preview. */
  optionIndex?: number;
  children?: React.ReactNode;
}) {
  return (
    <div
      data-option-index={optionIndex}
      className={cn(
        "rounded-md transition-colors",
        checked ? "bg-muted" : "hover:bg-muted/50",
        disabled && "opacity-70"
      )}
    >
      <label
        htmlFor={id}
        className={cn(
          "flex items-start gap-2.5 px-2.5 py-2",
          disabled ? "cursor-not-allowed" : "cursor-pointer"
        )}
      >
        {multiSelect ? (
          <Checkbox
            id={id}
            aria-label={label}
            checked={checked}
            disabled={disabled}
            className="mt-0.5"
            onCheckedChange={() => onToggle()}
          />
        ) : (
          <>
            <input
              type="radio"
              id={id}
              name={name}
              aria-label={label}
              checked={checked}
              disabled={disabled}
              className="sr-only"
              onChange={() => onToggle()}
            />
            <RadioIndicator checked={checked} disabled={disabled} className="mt-0.5" />
          </>
        )}
        <span className="min-w-0">
          <span className="block text-sm leading-5 font-medium text-foreground">
            {label}
          </span>
          {description && (
            <span className="mt-0.5 block text-xs leading-5 text-muted-foreground">
              {description}
            </span>
          )}
        </span>
      </label>
      {/* Indented to the label text: px-2.5 + control size-4 + gap-2.5 = 2.25rem. */}
      {children ? <div className="px-2.5 pb-2 pl-9">{children}</div> : null}
    </div>
  );
}

/**
 * Agent question options as a radio group or checkbox list, one row per option with its
 * label above its description (OS-1602). Chips were the earlier layout, but a chip can
 * only carry the deciding `description` in a `title` tooltip. Both question surfaces
 * render through this so they can't drift.
 *
 * `name` namespaces option ids and the radio group by prompt identity: without it,
 * clicking an option in a later prompt targets the identically-named control in an
 * earlier one.
 */
export function QuestionOptionList({
  name,
  options,
  multiSelect,
  selectedLabels,
  disabled = false,
  onToggle,
  className,
  children,
}: {
  name: string;
  options: QuestionOptionItem[];
  multiSelect: boolean;
  selectedLabels: string[];
  disabled?: boolean;
  onToggle: (label: string) => void;
  className?: string;
  children?: React.ReactNode;
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  // A preview holding keyboard focus stays shown, so focus never sits under aria-hidden.
  const [pinned, setPinned] = useState<number | null>(null);
  const lastSelected = selectedLabels
    .map((label) => options.findIndex((option) => option.label === label))
    .findLast((index) => index >= 0);
  const shown = pinned ?? hovered ?? focused ?? lastSelected ?? 0;
  const state = shown === pinned ? "Focused"
    : shown === hovered ? "Hovered"
    : selectedLabels.includes(options[shown]?.label ?? "") ? "Selected"
    : shown === focused ? "Focused" : "Nothing picked yet";

  return (
    <div
      className={cn("min-w-0 space-y-2", className)}
      // Focus moving into the preview keeps it; leaving the whole question resets it.
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null);
      }}
    >
      <div
        className="flex min-w-0 flex-col gap-0.5"
        {...(!multiSelect && { role: "radiogroup" })}
        // The list itself is the gap between rows: keep the last hovered option.
        onMouseOver={(event) => {
          if (event.target !== event.currentTarget) setHovered(optionIndexOf(event.target));
        }}
        onMouseLeave={() => setHovered(null)}
        onFocus={(event) => setFocused(optionIndexOf(event.target))}
      >
        {options.map((option, optionIndex) => (
          <QuestionOptionRow
            key={`${name}-option-${optionIndex}`}
            id={`${name}-option-${optionIndex}`}
            name={name}
            label={option.label}
            description={option.description}
            multiSelect={multiSelect}
            checked={selectedLabels.includes(option.label)}
            disabled={disabled}
            onToggle={() => onToggle(option.label)}
            optionIndex={optionIndex}
          />
        ))}
        {children}
      </div>
      {options.some((option) => option.preview) ? (
        <OptionPreviewBox options={options} shown={shown} state={state} onPin={setPinned} />
      ) : null}
    </div>
  );
}

/** Leading spaces outside fences become no-break spaces, which Markdown doesn't strip. */
export function preservePreviewIndent(markdown: string): string {
  let fenced = false;
  return markdown
    .split("\n")
    .map((line) => {
      // ponytail: any fence marker toggles; nested ``` inside ~~~ is not tracked.
      if (/^ {0,3}(```|~~~)/.test(line)) {
        fenced = !fenced;
        return line;
      }
      return fenced
        ? line
        : line.replace(/^[ \t]+(?=\S)/, (indent) => "\u00a0".repeat(indent.replace(/\t/g, "    ").length));
    })
    .join("\n");
}

/** The option row under `target`; null over the `Other…` row or a gap. */
function optionIndexOf(target: EventTarget): number | null {
  const row = target instanceof Element ? target.closest("[data-option-index]") : null;
  return row ? Number(row.getAttribute("data-option-index")) : null;
}

/**
 * Monospace Markdown box; `whitespace-pre` keeps unfenced ASCII mockups aligned and
 * scrolls instead of wrapping. Every preview sits in one grid cell, so the box keeps
 * the tallest one's height and the actions below don't jump
 * (`docs/specs/cli-ask-user-question-ui.md` → Option Previews).
 */
function OptionPreviewBox({
  options,
  shown,
  state,
  onPin,
}: {
  options: QuestionOptionItem[];
  shown: number;
  state: string;
  onPin: (index: number | null) => void;
}) {
  return (
    <section
      aria-label={`Preview of ${options[shown]?.label}`}
      onFocus={() => onPin(shown)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onPin(null);
      }}
      className="min-w-0 overflow-hidden rounded-md border border-border bg-background"
    >
      <div className="flex min-w-0 items-center justify-between gap-2 border-b border-border/60 px-2.5 py-1.5 text-xs">
        <span className="truncate font-medium">{options[shown]?.label}</span>
        <span className="shrink-0 text-muted-foreground">{state}</span>
      </div>
      <div className="grid min-w-0 *:[grid-area:1/1]">
        {options.map((option, index) => (
          <div
            key={index}
            aria-hidden={index !== shown}
            className={cn("min-w-0", index !== shown && "invisible")}
          >
            {option.preview ? (
              <div
                tabIndex={index === shown ? 0 : -1}
                className="max-h-72 overflow-auto px-3 py-2.5 font-mono text-xs leading-5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
              >
                <MessageResponse className="[&_p]:whitespace-pre [&_pre]:my-0">
                  {preservePreviewIndent(option.preview)}
                </MessageResponse>
              </div>
            ) : (
              <p className="px-3 py-2.5 text-xs text-muted-foreground">
                No preview for this option.
              </p>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
