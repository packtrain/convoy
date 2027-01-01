"use client";

import { useState, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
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
        <ToolName key={`${tool.connectionId}:${tool.operation}`} tool={{ ...tool, title: actionTitle(tool.operation, tool.provider) }} shared={tool.ambiguous || among.some((other) => other.provider === tool.provider && other.connectionId !== tool.connectionId)} />
      ))}
    </ul>
  );
}

/** The event an automation starts on, as one more of the things that an admin allows. */
export function EventName({ event: { name, ambiguous, ...event } }: { event: NonNullable<AutomationRequest["event"]> }) {
  return (
    <ul aria-label="Event">
      <ToolName tool={{ ...event, title: name, destructive: false }} shared={ambiguous} />
    </ul>
  );
}

type Named = Pick<Tool, "provider" | "service" | "connection" | "destructive"> & { title: string };

function ToolName({ tool: { title: name, provider, service, connection, destructive }, shared }: { tool: Named; shared: boolean }) {
  const [open, setOpen] = useState(false);
  const noLogo = useHasNoLogo(provider);
  const [title, account] = [visibleName(name), visibleName(connection)];
  const saysService = account.toLowerCase().includes(service.toLowerCase());
  const named = shared || noLogo;
  return (
    <li className={cn("flex max-w-full min-w-0", named && "col-span-full")}>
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
          className="flex min-w-0 items-start gap-1.5 rounded-md text-left text-[0.8rem]/5 text-muted-foreground outline-none [overflow-wrap:anywhere] hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="flex h-5 shrink-0 items-center"><ServiceIcon provider={provider} name={service} /></span>
          {/* The triangle takes no width of its own, so it never wraps to a line without the name. The padding is its room. */}
          <span className={cn("min-w-0", destructive && "pr-4")}>
            {title}
            {named && <span className="font-medium text-foreground"> · {account}</span>}
            {destructive && <TriangleAlert className="-mr-4 ml-1 inline size-3 align-[-0.1em] text-destructive" aria-hidden="true" />}
          </span>
        </TooltipTrigger>
        <TooltipContent className="[overflow-wrap:anywhere]">{saysService ? account : `${visibleName(service)} · ${account}`}{destructive && " · Can delete or overwrite"}</TooltipContent>
      </Tooltip>
    </li>
  );
}

/** Something an admin has to know before they allow an automation's tools. */
export function ToolsWarning({ children }: { children: ReactNode }) {
  return (
    <p data-warning className="flex items-start gap-1.5 text-xs text-warning-foreground">
      <TriangleAlert className="mt-px size-3.5 shrink-0 text-warning" aria-hidden="true" />
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </p>
  );
}

/** What an automation does with outside text, after "Reads" or "Creates tasks from". `where`: as in `outsideText`. Only an agent can be steered, which a task can lead to. */
export const outsideWarning = (where: string, startsThread: boolean) =>
  `${startsThread ? "reads" : "creates tasks from"} what people outside your team write in ${visibleName(where)}${startsThread ? ", which can steer it." : ". A task can set off other automations."}`;

export function OutsideTextWarning({ where, startsThread = true }: { where: string; startsThread?: boolean }) {
  return (
    <p className="flex gap-2 text-sm text-warning-foreground">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
      <span className="min-w-0 [overflow-wrap:anywhere]">This automation {outsideWarning(where, startsThread)}</span>
    </p>
  );
}
