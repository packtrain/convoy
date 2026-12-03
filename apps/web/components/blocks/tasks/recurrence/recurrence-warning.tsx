import { AlertTriangle } from "lucide-react";
import { actingUserGoneMessage } from "@/lib/tasks/recurrence/errors";
import { cn } from "@/lib/utils";

/** "Alice is no longer in this project": the text Run now fails with (docs/specs/recurring-tasks.md#acting-user). */
export function ActingUserWarning({ name, className }: { name: string; className?: string }) {
  return (
    <p className={cn("flex items-center gap-1.5 text-xs text-warning", className)}>
      <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
      {actingUserGoneMessage(name)}
    </p>
  );
}
