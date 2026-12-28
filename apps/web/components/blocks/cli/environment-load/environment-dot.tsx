import type { EnvironmentLoadLevel } from "@/convex/lib/contracts/validators";
import { cn } from "@/lib/utils";

const TONE: Record<EnvironmentLoadLevel, { dot: string; text: string }> = {
  calm: { dot: "bg-success", text: "online" },
  busy: { dot: "bg-warning", text: "online, busy" },
  overloaded: { dot: "bg-destructive", text: "online, overloaded" },
};

/** An environment's state: gray offline, else its load; one that doesn't measure reads as online. Spec: docs/specs/cli-environment-load.md */
export function EnvironmentDot({ isOnline, level = "calm" }: { isOnline: boolean; level?: EnvironmentLoadLevel }) {
  const { dot, text } = isOnline ? TONE[level] : { dot: "bg-muted-foreground/40", text: "offline" };
  return (
    <>
      <span aria-hidden className={cn("size-2 shrink-0 rounded-full", dot)} />
      <span className="sr-only">{text}</span>
    </>
  );
}
