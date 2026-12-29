"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { Pencil, Plus, TriangleAlert, X } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { AutomationToolList, ManagedConnection } from "@/convex/integrations/lib/validators";
import { coversTool } from "@/convex/lib/contracts/integrations";
import { SheetMenu, SheetMenuItem } from "@/components/blocks/mobile/mobile-sheet-menu";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { visibleName } from "@/lib/integrations/naming";
import { AppLink, type RouteTarget } from "@/lib/navigation";
import { ChangeSetting, LoadingGroups, noFilter, problems, toolCount, ToolGroups, ToolRow, useTools, type Tool } from "../connectors/catalog-tools";
import { Notice } from "../connectors/presentation";
import { ServiceIcon } from "../connectors/use-connector-tool";

export type AutomationTool = AutomationToolList["tools"][number];

type Props = {
  projectId: Id<"projects">;
  tools: AutomationTool[];
  /** Absent for someone who can only look. */
  onChange?: (tools: AutomationTool[]) => void;
  /** Whether people outside the repository set the automation off. */
  outsideText: boolean;
  integrationsHref: RouteTarget;
  toolsHref: (connectionId: Id<"connectorConnections">) => RouteTarget;
};

/** What an automation's threads change without asking, by connection (docs/specs/connectors.md#allow-for-an-automation). */
export function AutomationTools({ projectId, tools, onChange, outsideText, integrationsHref, toolsHref }: Props) {
  const settings = useQuery(api.integrations.connectors.settings, onChange ? { projectId } : "skip");
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Id<"connectorConnections"> | null>(null);
  const connections = Map.groupBy(tools, (tool) => tool.connectionId);
  const usable = settings?.accounts.filter((account) => account.health === "connected" && account.writes.length > 0);
  const others = usable?.filter((account) => !connections.has(account.connectionId));
  const account = usable?.find((item) => item.connectionId === editing);
  const without = (id: string) => tools.filter((tool) => tool.connectionId !== id);
  return (
    <div className="space-y-3">
      {connections.size > 0 && (
        <ul aria-label="Integrations" className="divide-y rounded-md border text-sm">
          {[...connections].map(([id, own]) => {
            const { connection, provider, service } = own[0];
            const name = visibleName(connection);
            return (
              <li key={id} className="flex items-center gap-3 px-3 py-2.5">
                <ServiceIcon provider={provider} name={service} />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <span className="mr-2 font-medium">{name}</span>
                  <span className="whitespace-nowrap text-muted-foreground">{toolCount(own.length)}</span>
                </span>
                {onChange && (
                  <span className="-my-1 flex shrink-0">
                    <Button type="button" size="icon-sm" variant="ghost" aria-label={`Edit ${name}`} disabled={!usable?.some((item) => item.connectionId === id)} onClick={() => setEditing(id)}>
                      <Pencil />
                    </Button>
                    <Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove ${name}`} onClick={() => onChange(without(id))}>
                      <X />
                    </Button>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {outsideText && connections.size > 0 && (
        <p className="flex gap-2 text-sm text-warning-foreground">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
          What outsiders write in an issue can steer these changes.
        </p>
      )}
      {!onChange && connections.size === 0 && <p className="text-sm text-muted-foreground">Its threads ask before each change.</p>}
      {onChange && usable?.length === 0 && connections.size === 0 && (
        <p className="text-sm text-muted-foreground">
          No tool that changes data is on.{" "}
          <AppLink href={integrationsHref} className="underline underline-offset-4 hover:text-foreground">
            Turn one on in Integrations
          </AppLink>
        </p>
      )}
      {onChange && others !== undefined && others.length > 0 && (
        <SheetMenu
          open={adding}
          onOpenChange={setAdding}
          title="Add integration"
          description="Pick a connection"
          trigger={
            <Button type="button" size="sm" variant="outline">
              <Plus /> Add integration
            </Button>
          }
        >
          {others.map((item) => (
            <SheetMenuItem key={item.connectionId} onSelect={() => { setAdding(false); setEditing(item.connectionId); }}>
              <ServiceIcon provider={item.provider} name={item.service ?? item.name} />
              <span className="truncate">{visibleName(item.name)}</span>
            </SheetMenuItem>
          ))}
        </SheetMenu>
      )}
      {onChange && settings === undefined && <Skeleton className="h-8 w-36 rounded-md" />}
      {onChange && account && (
        <AutomationToolsDialog
          key={account.connectionId}
          projectId={projectId}
          account={account}
          chosen={connections.get(account.connectionId) ?? []}
          href={toolsHref(account.connectionId)}
          choose={(own) => onChange([...without(account.connectionId), ...own])}
          close={() => setEditing(null)}
        />
      )}
    </div>
  );
}

type SettingsProps = {
  projectId: Id<"projects">;
  account: ManagedConnection;
  chosen: AutomationTool[];
  choose: (tools: AutomationTool[]) => void;
  /** The connection's Agent tools tab, where a tool goes on. */
  href: RouteTarget;
  close: () => void;
};

/** The project's list of the connection's tools. A change asks or runs, for this automation only. */
function AutomationToolsDialog({ projectId, account, chosen, choose, href, close }: SettingsProps) {
  const { connectionId, provider, name: connection } = account;
  const service = account.service ?? connection;
  const { listed, error, retry } = useTools({ projectId, connectionId }, account.access?.version ?? "", true);
  const [filter, setFilter] = useState(noFilter);
  const isRead = ({ effect, operation }: Tool) => effect === "read" && !account.writes.includes(operation);
  // One that was turned on as a read and changes data now is on, but doesn't run.
  const usable = new Set(listed?.tools.filter((tool) => (isRead(tool) ? account.operations : account.writes).includes(tool.operation)).map(({ operation }) => operation));
  const isOn = (id: string) => usable.has(id);
  const tools = [...(listed?.tools ?? [])].sort((a, b) => Number(isOn(b.operation)) - Number(isOn(a.operation)));
  const always = new Set(tools.filter((tool) => chosen.some((item) => coversTool(item, tool.operation, tool.effect === "destructive"))).map(({ operation }) => operation));
  function set({ operation, name, effect }: Tool, setting: "ask" | "always") {
    const rest = chosen.filter((item) => item.operation !== operation);
    choose(setting === "ask" ? rest : [...rest, { connectionId, operation, name, destructive: effect === "destructive", connection, provider, service }]);
  }
  const row = (tool: Tool) => {
    const { operation, name, problem } = tool;
    if (!isOn(operation)) {
      return (
        <ToolRow key={operation} tool={tool} warning={null} muted>
          <span className="shrink-0 text-xs text-muted-foreground">Off in this project</span>
        </ToolRow>
      );
    }
    return (
      <ToolRow key={operation} tool={tool} warning={problem && problems[problem]}>
        {!isRead(tool) && (
          <ChangeSetting name={name} value={always.has(operation) ? "always" : "ask"} can={{ ask: true, always: !problem }} set={(setting) => set(tool, setting === "always" ? "always" : "ask")} />
        )}
      </ToolRow>
    );
  };
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        aria-describedby={undefined}
        className="flex h-dvh max-w-none flex-col rounded-none pt-[max(1rem,env(safe-area-inset-top))] sm:max-w-none md:h-[min(48rem,calc(100dvh-4rem))] md:max-w-3xl md:rounded-xl md:pt-4"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 pr-8">
            <ServiceIcon provider={provider} name={service} />
            <span className="min-w-0 [overflow-wrap:anywhere]">{visibleName(connection)}</span>
          </DialogTitle>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col">
          {listed ? (
            <ToolGroups tools={tools} filter={filter} setFilter={setFilter} isRead={isRead} isOn={isOn} isAlways={(id) => always.has(id)} className="min-h-0 flex-1 overflow-y-auto" row={row} />
          ) : error ? (
            <Notice>
              <p>Couldn’t load the tools. {error}</p>
              <Button type="button" size="sm" variant="outline" className="mt-2" onClick={retry}>
                Try again
              </Button>
            </Notice>
          ) : (
            <div role="status" aria-label="Loading tools" className="space-y-4">
              <LoadingGroups />
            </div>
          )}
        </div>
        <DialogFooter className="flex-row items-center justify-between max-md:rounded-none max-md:pb-(--mobile-nav-clearance) sm:justify-between">
          {tools.some(({ operation }) => !isOn(operation)) ? (
            <AppLink href={href} className="text-muted-foreground underline underline-offset-4 hover:text-foreground">
              Turn on more tools
            </AppLink>
          ) : (
            <span />
          )}
          <Button type="button" onClick={close}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
