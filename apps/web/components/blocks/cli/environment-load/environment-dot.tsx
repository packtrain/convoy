"use client";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { EnvironmentLoadLevel } from "@/convex/lib/contracts/validators";
import { cn } from "@/lib/utils";

const TONE: Record<EnvironmentLoadLevel, { dot: string; text: string; hint: string }> = {
  calm: { dot: "bg-success", text: "online", hint: "Online. Machine load is low." },
  busy: { dot: "bg-warning", text: "online, busy", hint: "Online. This machine is busy." },
  overloaded: { dot: "bg-destructive", text: "online, overloaded", hint: "Online. This machine is overloaded." },
};

/** An environment's state: gray offline, else its load; one that doesn't measure reads as online. Spec: docs/specs/cli-environment-load.md */
export function EnvironmentDot({ isOnline, level }: { isOnline: boolean; level?: EnvironmentLoadLevel }) {
  const { dot, text, hint } = isOnline
    ? level ? TONE[level] : { ...TONE.calm, hint: "Online. Load not measured." }
    : { dot: "bg-muted-foreground/40", text: "offline", hint: "Offline" };
  return (
    <>
      <Tooltip delayDuration={600} disableHoverableContent>
        <TooltipTrigger asChild>
          <span aria-hidden title="" className={cn("relative size-2 shrink-0 rounded-full after:absolute after:-inset-1", dot)} />
        </TooltipTrigger>
        <TooltipContent className="z-[80]" sideOffset={6}>{hint}</TooltipContent>
      </Tooltip>
      <span className="sr-only">{text}</span>
    </>
  );
}
