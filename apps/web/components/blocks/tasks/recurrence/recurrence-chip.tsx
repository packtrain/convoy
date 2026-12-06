"use client";

import { useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { useConvex } from "convex/react";
import { AlertTriangle, Pause, Repeat } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { AppLink, appRoute, useRouteParams } from "@/lib/navigation";
import type { RecurrenceReturn } from "@/convex/tasks/recurrences/lib/validators";
import { showConvexErrorToast } from "@/lib/errors";
import { describeRule } from "@/lib/tasks/recurrence/rule";
import type { Task } from "@/lib/tasks/types";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { isRunnable } from "./recurrence-next";
import { RecurrencePopover } from "./recurrence-popover";

const chipClass = "flex min-w-0 shrink items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground";
// The ref is the label, so the name gives way first.
const occurrenceChipClass = cn(chipClass, "shrink-0");

type OccurrenceTask = Pick<Task, "refId" | "occurrenceOf">;

/** The Recurring task's ref from the number the spawn stored; tasks of one project share the alias. */
function storedRecurringRefId(task: OccurrenceTask): string | undefined {
  const refNumber = task.occurrenceOf?.refNumber;
  return refNumber === undefined ? undefined : `${task.refId.slice(0, task.refId.lastIndexOf("-") + 1)}${refNumber}`;
}

// The board card's icon sits with the footer's other icons, without a chip background.
const occurrenceIconClass = "flex shrink-0 items-center text-muted-foreground";

/** An icon-only chip names its details in a tooltip instead of a native title; `enabled` keeps the tree stable. */
function IconTooltip({ text, enabled = true, children }: { text: string; enabled?: boolean; children: ReactNode }) {
  return (
    <Tooltip open={enabled ? undefined : false}>
      {children}
      <TooltipContent>{text}</TooltipContent>
    </Tooltip>
  );
}

/**
 * "↻ OS-12" on an Occurrence: its Recurring task's ref. It opens a loaded task in place and links to any other.
 * `iconOnly` (board cards) moves the ref into the tooltip.
 */
function OccurrenceChip({ refId, onOpen, iconOnly }: { refId: string; onOpen?: () => void; iconOnly?: boolean }) {
  const { organizationSlug } = useRouteParams<{ organizationSlug?: string }>() ?? {};
  const hint = `Occurrence of ${refId}`;
  const className = iconOnly ? occurrenceIconClass : occurrenceChipClass;
  const content = (
    <>
      <Repeat className={iconOnly ? "size-3.5 shrink-0" : "size-3 shrink-0"} aria-hidden="true" />
      {iconOnly ? null : <span>{refId}</span>}
    </>
  );
  let chip: ReactElement;
  if (!onOpen && organizationSlug) {
    chip = (
      <AppLink
        href={appRoute.task(organizationSlug, refId)}
        aria-label={`Open recurring task ${refId}`}
        title={iconOnly ? undefined : hint}
        className={cn(className, "transition-colors hover:text-foreground")}
        // The row or card around it opens the Occurrence; a native link drag would cancel a card drag.
        onClick={(event) => event.stopPropagation()}
        draggable={false}
      >
        {content}
      </AppLink>
    );
  } else if (!onOpen) {
    chip = (
      <span className={className} title={iconOnly ? undefined : hint} aria-label={iconOnly ? hint : undefined} role={iconOnly ? "img" : undefined}>
        {content}
      </span>
    );
  } else {
    chip = (
      <button
        type="button"
        aria-label={`Open recurring task ${refId}`}
        title={iconOnly ? undefined : hint}
        className={cn(className, "cursor-pointer transition-colors hover:text-foreground")}
        onClick={(event) => {
          // The row or card around it opens the Occurrence.
          event.stopPropagation();
          onOpen();
        }}
      >
        {content}
      </button>
    );
  }
  return iconOnly ? (
    <IconTooltip text={hint}>
      <TooltipTrigger asChild>{chip}</TooltipTrigger>
    </IconTooltip>
  ) : (
    chip
  );
}

/**
 * Whether the chip in `ref` shows only its icon: its label stopped fitting, and the space has not grown back to the
 * full chip's width since. While icon-only it grows into free space up to that width, so it sees the space return.
 */
function useIconWhenCramped(enabled: boolean, label: string) {
  const ref = useRef<HTMLSpanElement>(null);
  // The full chip's width, measured when its label last stopped fitting, for the label it was measured with.
  const [cramped, setCramped] = useState<{ label: string; fullWidth: number } | null>(null);
  const iconOnly = enabled && cramped !== null && cramped.label === label;
  useLayoutEffect(() => {
    const wrapper = ref.current;
    if (!enabled || !wrapper) return;
    const measure = () => {
      if (iconOnly) {
        if (wrapper.clientWidth >= cramped.fullWidth + FIT_SLACK_PX) setCramped(null);
        return;
      }
      const text = wrapper.querySelector<HTMLElement>("[data-chip-label]");
      if (text && text.scrollWidth > text.clientWidth) {
        setCramped({ label, fullWidth: wrapper.clientWidth + text.scrollWidth - text.clientWidth });
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(wrapper);
    return () => observer.disconnect();
  }, [enabled, iconOnly, cramped, label]);
  return { ref, iconOnly, maxWidth: iconOnly ? cramped.fullWidth + FIT_SLACK_PX : undefined };
}

// Room past the measured width before the label comes back, so subpixel rounding cannot flip it back and forth.
const FIT_SLACK_PX = 2;

/**
 * The repeat chip after a Recurring task's name, which opens the repeat popup, read once on open.
 * On an Occurrence it names the Recurring task, which the host finds among its loaded tasks.
 */
export function RecurrenceChip({
  task,
  readOnly = false,
  recurringTask,
  onOpenRecurringTask,
  projectId,
  iconOnly = false,
  fit = false,
  className,
}: {
  task: Pick<Task, "_id" | "refId" | "recurrence" | "status" | "isArchived" | "occurrenceOf" | "delegatedToAgent">;
  readOnly?: boolean;
  /** The Recurring task, when the host loaded it. */
  recurringTask?: Pick<Task, "refId">;
  onOpenRecurringTask?: () => void;
  projectId?: Id<"projects">;
  /** An Occurrence shows only the icon, its Recurring task's ref in the tooltip. */
  iconOnly?: boolean;
  /** A Recurring task's chip shows only its icon when its label does not fit (the table's Name column). */
  fit?: boolean;
  /** On the outer element: the fit wrapper, or the chip itself. */
  className?: string;
}) {
  const convex = useConvex();
  const [open, setOpen] = useState(false);
  const [recurrence, setRecurrence] = useState<RecurrenceReturn | null | undefined>(undefined);
  const summary = task.occurrenceOf ? undefined : task.recurrence;
  const label = summary ? describeRule(summary.rule) : "";
  const cramped = useIconWhenCramped(fit && summary !== undefined, label);
  if (task.occurrenceOf) {
    const refId = recurringTask?.refId ?? storedRecurringRefId(task);
    if (!refId) return null;
    const chip = <OccurrenceChip refId={refId} onOpen={recurringTask && onOpenRecurringTask} iconOnly={iconOnly} />;
    return className ? <span className={cn("flex shrink-0", className)}>{chip}</span> : chip;
  }
  if (!summary) return null;

  // Written by a failed Run now; the popup names the cause (docs/specs/recurring-tasks.md#acting-user).
  const Icon = summary.needsAttention ? AlertTriangle : summary.paused ? Pause : Repeat;
  const name = summary.needsAttention ? `Repeat needs attention: ${label}` : summary.paused ? `Repeat paused: ${label}` : `Repeat: ${label}`;
  const content = (
    <>
      <Icon className={cn("size-3 shrink-0", summary.needsAttention && "text-warning")} aria-hidden="true" />
      {cramped.iconOnly ? null : (
        <span data-chip-label className="truncate">
          {label}
        </span>
      )}
    </>
  );
  // The cause is in the popup; the hover says so.
  const hint = !readOnly && summary.needsAttention ? `${name}. Open it to see why` : name;
  // Holds the tooltip in both modes, so a resize never remounts an open popup and its draft.
  const withFit = (chip: ReactElement) => {
    const withTooltip = (
      <IconTooltip text={hint} enabled={cramped.iconOnly}>
        {chip}
      </IconTooltip>
    );
    return fit ? (
      <span
        ref={cramped.ref}
        data-recurrence-fit
        className={cn("flex min-w-0", cramped.iconOnly ? "shrink-0 grow" : "shrink", className)}
        style={{ maxWidth: cramped.maxWidth }}
      >
        {withTooltip}
      </span>
    ) : (
      withTooltip
    );
  };
  const chipTitle = cramped.iconOnly ? undefined : hint;
  if (readOnly) {
    return withFit(
      <TooltipTrigger asChild>
        <span
          className={cn(chipClass, summary.paused && "opacity-60", !fit && className)}
          title={chipTitle}
          aria-label={cramped.iconOnly ? name : undefined}
          role={cramped.iconOnly ? "img" : undefined}
        >
          {content}
        </span>
      </TooltipTrigger>
    );
  }

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) return;
    setRecurrence(undefined);
    convex.query(api.tasks.recurrences.core.get, { taskId: task._id }).then(setRecurrence, (error: unknown) => {
      showConvexErrorToast(error, "Could not load the repeat");
      setOpen(false);
    });
  };

  return withFit(
    <RecurrencePopover
      taskId={task._id}
      refId={task.refId}
      recurrence={recurrence}
      unit={summary.rule.unit}
      canRun={isRunnable(task)}
      projectId={projectId}
      delegatedAgentId={task.delegatedToAgent?.projectAgentId}
      open={open}
      onOpenChange={handleOpenChange}
    >
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={name}
          title={chipTitle}
          className={cn(
            chipClass,
            "cursor-pointer transition-colors hover:text-foreground data-[state=open]:text-foreground",
            summary.paused && "opacity-60",
            !fit && className
          )}
        >
          {content}
        </button>
      </TooltipTrigger>
    </RecurrencePopover>
  );
}
