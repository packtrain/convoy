import { Fragment } from "react";
import { TriangleAlert } from "lucide-react";
import type { AutomationToolList } from "@/convex/integrations/lib/validators";
import { Badge } from "@/components/ui/badge";
import { actionTitle, visibleName } from "@/lib/integrations/naming";
import { ServiceIcon } from "../connectors/use-connector-tool";

/** Tools by connection, by name, so an admin sees what they allow. */
export function ToolNames({ tools }: { tools: AutomationToolList["tools"] }) {
  return (
    <ul className="space-y-1.5">
      {[...Map.groupBy(tools, (tool) => tool.connectionId)].map(([id, own]) => (
        <li key={id} className="flex items-start gap-2">
          <span className="flex h-5 items-center">
            <ServiceIcon provider={own[0].provider} name={own[0].service} />
          </span>
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <span className="mr-2 font-medium">{visibleName(own[0].connection)}</span>
            {own.map(({ operation, provider, destructive }, index) => (
              <Fragment key={operation}>
                {index > 0 && (own[index - 1].destructive ? " " : ", ")}
                {visibleName(actionTitle(operation, provider))}
                {destructive && <> <Badge variant="destructive" className="align-bottom">Can delete or overwrite</Badge></>}
              </Fragment>
            ))}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function OutsideTextWarning() {
  return (
    <p className="flex gap-2 text-sm text-warning-foreground">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
      What outsiders write in an issue can steer these changes.
    </p>
  );
}
