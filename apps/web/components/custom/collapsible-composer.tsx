"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The opt-in collapsing composer of the task sidebar and PR Overview timelines
 * (docs/specs/task-timeline.md → The composer): the input and its actions always show; the context above slides out on focus.
 */

/** The dark ring on the sides and top of whatever sits on the input box: the tray, or the classic top bar. */
export const TOP_RIM_CLASS = "dark:shadow-[-1px_0_0_0_rgb(0_0_0/0.35),1px_0_0_0_rgb(0_0_0/0.35),0_-1px_0_0_rgb(0_0_0/0.35)]";

/** The open box keeps the ring on its sides and bottom; its top joins the tray. */
export const OPEN_BOX_RIM_CLASS = "rounded-t-none border-t-transparent dark:shadow-[-1px_0_0_0_rgb(0_0_0/0.35),1px_0_0_0_rgb(0_0_0/0.35),0_1px_0_0_rgb(0_0_0/0.35)]";

/** One duration for every moving part, so the tray and the box's rim land together. */
export const COMPOSER_MOTION_CLASS = "duration-200 ease-out";

/**
 * Open while focus is anywhere inside, or while there is a draft. React focus events bubble
 * through portals, so a menu opened from the composer keeps it open; the frame's delay lets
 * focus land there before a blur counts.
 */
export function useCollapsibleComposer({
  enabled,
  hasDraft,
  onOpenChange,
}: {
  enabled: boolean;
  hasDraft: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [focused, setFocused] = useState(false);
  const within = useRef(false);
  const open = !enabled || focused || hasDraft;
  useEffect(() => {
    if (enabled) onOpenChange?.(open);
  }, [enabled, open, onOpenChange]);

  const focusHandlers = enabled
    ? {
        onFocus: () => {
          within.current = true;
          setFocused(true);
        },
        onBlur: () => {
          within.current = false;
          requestAnimationFrame(() => {
            if (!within.current) setFocused(false);
          });
        },
      }
    : {};
  return { open, focusHandlers };
}

/**
 * Context above the input, clipped to the space above it: at rest it sits out of sight behind the
 * input's top edge, open it rises over whatever is above. The host makes the input's wrapper `relative`.
 */
export function ComposerTray({ open, className, children }: { open: boolean; className?: string; children: ReactNode }) {
  return (
    <div className="pointer-events-none absolute -inset-x-px bottom-full z-10 overflow-hidden px-px pt-px">
      <div
        inert={!open}
        className={cn(
          "transition-transform",
          TOP_RIM_CLASS,
          COMPOSER_MOTION_CLASS,
          open ? "pointer-events-auto translate-y-0" : "translate-y-full",
          className
        )}
      >
        {children}
      </div>
    </div>
  );
}
