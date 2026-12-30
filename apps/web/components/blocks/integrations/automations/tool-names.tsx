"use client";

import { useState, type ReactNode } from "react";
import { Trash2, TriangleAlert } from "lucide-react";
import type { AutomationRequest } from "@/convex/integrations/lib/validators";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { actionTitle, visibleName } from "@/lib/integrations/naming";
import { cn } from "@/lib/utils";
import { ServiceIcon, useHasNoLogo } from "../connectors/use-connector-tool";

type Tool = AutomationRequest["tools"][number];

/** What can delete is first. `among` is everything that shows at once: a thread's cards can be about several projects, with a connection each. */
export function ToolNames({ tools, among }: { tools: Tool[]; among: Tool[] }) {
  const sorted = tools.toSorted((a, b) => Number(b.destructive) - Number(a.destructive));
  return (
    <ul aria-label="Tools" className={tools.length > 3 ? "grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-x-4 gap-y-1" : "flex flex-wrap items-start gap-x-4 gap-y-1"}>
      {sorted.map((tool) => (
        <ToolName key={`${tool.connectionId}:${tool.operation}`} tool={tool} shared={tool.ambiguous || among.some((other) => other.provider === tool.provider && other.connectionId !== tool.connectionId)} />
      ))}
    </ul>
  );
}

function ToolName({ tool: { operation, provider, service, connection, destructive }, shared }: { tool: Tool; shared: boolean }) {
  const [open, setOpen] = useState(false);
  const noLogo = useHasNoLogo(provider);
  const [title, account] = [visibleName(actionTitle(operation, provider)), visibleName(connection)];
  const saysService = account.toLowerCase().includes(service.toLowerCase());
  const saysSo = /^(delete|remove|erase|purge|destroy|trash)\b/i.test(title);
  const Mark = saysSo ? Trash2 : TriangleAlert;
  const named = shared || noLogo;
  const long = named || (destructive && !saysSo);
  return (
    <li className={cn("flex max-w-full min-w-0", long && "col-span-full")}>
      <Tooltip open={open} onOpenChange={setOpen}>
        <TooltipTrigger
          type="button"
          data-warning={destructive || undefined}
          aria-label={`${title} in ${account}${saysService ? "" : ` on ${visibleName(service)}`}${destructive ? ", can delete or overwrite data" : ""}`}
          // A tap shows it too. Radix would close it on both events.
          onPointerDown={(event) => event.preventDefault()}
          onClick={(event) => {
            event.preventDefault();
            setOpen(true);
          }}
          className={cn(
            "flex min-w-0 items-start gap-1.5 rounded-md text-left outline-none [overflow-wrap:anywhere] focus-visible:ring-2 focus-visible:ring-ring",
            destructive ? "-ml-1.5 bg-destructive/10 px-1.5 text-xs/5 font-medium text-(--danger-callout-copy) dark:bg-destructive/20" : "text-[0.8rem]/5 text-muted-foreground hover:text-foreground focus-visible:text-foreground"
          )}
        >
          <span className="flex h-5 shrink-0 items-center"><ServiceIcon provider={provider} name={service} /></span>
          <span className="min-w-0">
            {title}
            {named && <span className={cn("font-medium", !destructive && "text-foreground")}> · {account}</span>}
            {destructive && !saysSo && " · Can delete or overwrite"}
          </span>
          {destructive && <span className="flex h-5 shrink-0 items-center"><Mark className="size-3 text-destructive" aria-hidden="true" /></span>}
        </TooltipTrigger>
        <TooltipContent className="[overflow-wrap:anywhere]">{saysService ? account : `${visibleName(service)} · ${account}`}</TooltipContent>
      </Tooltip>
    </li>
  );
}

/** Something an admin has to know before they allow the tools above it. */
export function ToolsWarning({ children }: { children: ReactNode }) {
  return (
    <p data-warning className="flex items-start gap-1.5 text-xs text-warning-foreground">
      <TriangleAlert className="mt-px size-3.5 shrink-0 text-warning" aria-hidden="true" />
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </p>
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
