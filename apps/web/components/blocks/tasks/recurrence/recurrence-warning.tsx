import { AlertTriangle } from "lucide-react";
import type { ReactNode } from "react";
import { actingUserGoneMessage, AGENT_GONE_MESSAGE, CLI_PROFILE_GONE_MESSAGE, WORKFLOW_GONE_MESSAGE } from "@/lib/tasks/recurrence/errors";
import { cn } from "@/lib/utils";

function RecurrenceWarning({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cn("flex items-start gap-1.5 text-xs text-warning", className)}>
      {/* On the first line when the text wraps. */}
      <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden="true" />
      {children}
    </p>
  );
}

/** Inside the popup the warning sits under the composer, whose pickers fix it, not the Repeat row. */
const inEditor = (message: string, editor?: boolean) => (editor ? message.replace(/ in Repeat$/, " in the composer") : message);

/** "Alice is no longer in this project": the text Run now fails with (docs/specs/recurring-tasks.md#acting-user). */
export function ActingUserWarning({ name, className }: { name: string; className?: string }) {
  return <RecurrenceWarning className={className}>{actingUserGoneMessage(name)}</RecurrenceWarning>;
}

/** The thread's CLI profile or path is gone: slots skip and Run now fails until someone picks one. */
export function CliProfileWarning({ className, editor }: { className?: string; editor?: boolean }) {
  return <RecurrenceWarning className={className}>{inEditor(CLI_PROFILE_GONE_MESSAGE, editor)}</RecurrenceWarning>;
}

/** The task's delegated agent was deleted: slots skip and Run now fails until someone picks another or none. */
export function AgentWarning({ className, editor }: { className?: string; editor?: boolean }) {
  return <RecurrenceWarning className={className}>{inEditor(AGENT_GONE_MESSAGE, editor)}</RecurrenceWarning>;
}

/** The Recurrence's Workflow was deleted: slots skip and Run now fails until someone picks another or none. */
export function WorkflowWarning({ className, editor }: { className?: string; editor?: boolean }) {
  return <RecurrenceWarning className={className}>{inEditor(WORKFLOW_GONE_MESSAGE, editor)}</RecurrenceWarning>;
}

/** The "Create in" List is archived or deleted, so Occurrences go to the default List. */
export function TargetListWarning({ name, className }: { name: string | null; className?: string }) {
  return (
    <RecurrenceWarning className={className}>
      {name ? `${name} is archived` : "The List was deleted"}. Occurrences go to the default List.
    </RecurrenceWarning>
  );
}
