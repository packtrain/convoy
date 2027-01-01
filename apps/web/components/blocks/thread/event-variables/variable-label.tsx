import { variableLabel, type EventVariable } from "@/convex/lib/contracts/eventVariables";
import { visibleName } from "@/lib/integrations/naming";
import { cn } from "@/lib/utils";

/** A variable as people read it: `{Title}`. Amber with a dotted line when the event doesn't have it. */
export function VariableLabel({ name, variables, isUnknown = false }: { name: string; variables?: readonly EventVariable[]; isUnknown?: boolean }) {
  return (
    <span
      data-event-variable={name}
      className={cn("wrap-anywhere font-medium", isUnknown ? "text-warning underline decoration-dotted underline-offset-4" : "text-info")}
    >
      <span className="opacity-60">{"{"}</span>
      {visibleName(variableLabel(name, variables))}
      <span className="opacity-60">{"}"}</span>
    </span>
  );
}
