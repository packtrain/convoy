import { AlertTriangle } from "lucide-react";
import { actingUserGoneMessage, CLI_PROFILE_GONE_MESSAGE } from "@/lib/tasks/recurrence/errors";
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

/** The thread's CLI profile or path is gone: slots skip and Run now fails until someone picks one. */
export function CliProfileWarning({ className }: { className?: string }) {
  return (
    <p className={cn("flex items-center gap-1.5 text-xs text-warning", className)}>
      <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
      {CLI_PROFILE_GONE_MESSAGE}
    </p>
  );
}

/** The "Create in" List is archived or deleted, so Occurrences go to the default List. */
export function TargetListWarning({ name, className }: { name: string | null; className?: string }) {
  return (
    <p className={cn("flex items-center gap-1.5 text-xs text-warning", className)}>
      <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
      {name ? `${name} is archived` : "The List was deleted"}. Occurrences go to the default List.
    </p>
  );
}
