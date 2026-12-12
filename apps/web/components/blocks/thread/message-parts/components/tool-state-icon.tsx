"use client";

import type { ReactNode } from "react";
import type { DynamicToolUIPart } from "ai";
import { CircleAlert, type LucideIcon } from "lucide-react";
import { TooltipExt } from "@/components/custom/tooltip-ext";
import { cn } from "@/lib/utils";
import { ToolLoadingIndicator } from "./tool-loading-indicator";

export type ToolPartState = DynamicToolUIPart["state"];

interface ToolStateIconProps {
  /** Omitted for parts that are not tool calls (notices, groups). */
  state?: ToolPartState;
  errorText?: string;
  icon?: LucideIcon;
  /** Rich replacement for the resting icon. */
  iconNode?: ReactNode;
  iconClassName?: string;
}

const TOOLTIP_TAIL_LINES = 8;
const TOOLTIP_TAIL_CHARS = 600;

/** Long errors (a whole command transcript) keep only their tail; the ending says why it failed. */
function errorTail(text: string): string {
  const lines = text.trimEnd().split("\n");
  let tail = lines.slice(-TOOLTIP_TAIL_LINES).join("\n");
  if (tail.length > TOOLTIP_TAIL_CHARS) tail = tail.slice(-TOOLTIP_TAIL_CHARS);
  return tail.length < text.trimEnd().length ? `…${tail.trimStart()}` : tail;
}

/**
 * A tool row's leading icon carries the call state (OS-1769): a spinner while
 * in progress, a red alert whose tooltip is the error message on failure, and
 * the tool's own icon once output is available.
 */
export function ToolStateIcon({
  state,
  errorText,
  icon: Icon,
  iconNode,
  iconClassName,
}: ToolStateIconProps) {
  if (state === "output-error") {
    const message = errorText ? errorTail(errorText) : "Tool call failed";
    return (
      <TooltipExt content={message}>
        {/* A span, not the icon: the tooltip trigger must accept a ref, and the
            row is often a button already. */}
        <span
          className="flex shrink-0 items-center"
          aria-label={message}
        >
          <CircleAlert className="size-3.5 text-destructive" />
        </span>
      </TooltipExt>
    );
  }

  if (state && state !== "output-available") {
    return <ToolLoadingIndicator label="" loaderClassName="size-3.5 shrink-0" />;
  }

  return (
    iconNode ??
    (Icon ? <Icon className={cn("size-3.5 shrink-0", iconClassName)} /> : null)
  );
}
