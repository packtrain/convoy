"use client";

import { Fragment, useEffect, useState } from "react";
import { useAction, useQuery } from "convex/react";
import { Pencil, Plus, TriangleAlert, X } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { AutomationToolList, ManagedConnection } from "@/convex/integrations/lib/validators";
import type { ChosenTool } from "@/convex/lib/contracts/integrations";
import { SheetMenu, SheetMenuItem } from "@/components/blocks/mobile/mobile-sheet-menu";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { getMutationErrorMessage } from "@/lib/errors";
import { actionTitle, visibleName } from "@/lib/integrations/naming";
import { AppLink, type RouteTarget } from "@/lib/navigation";
import { SearchBox } from "../connectors/presentation";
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
};

const deletes = <Badge variant="destructive">Can delete or overwrite</Badge>;
/** More tools than fit on screen without scrolling. */
const searchable = 8;

/** What an automation's threads change without asking, by connection (docs/specs/connectors.md#allow-for-an-automation). */
export function AutomationTools({ projectId, tools, onChange, outsideText, integrationsHref }: Props) {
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
              <li key={id} className="flex items-start gap-3 px-3 py-2.5">
                <span className="flex h-5 items-center">
                  <ServiceIcon provider={provider} name={service} />
                </span>
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <span className="block font-medium">{name}</span>
                  <span className="block text-muted-foreground">
                    {own.map((tool, index) => (
                      <Fragment key={tool.operation}>
                        {index > 0 && (own[index - 1].destructive ? " " : ", ")}
                        {visibleName(actionTitle(tool.operation, provider))}
                        {tool.destructive && <> <span className="inline-block align-bottom">{deletes}</span></>}
                      </Fragment>
                    ))}
                  </span>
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
        <ToolPicker
          key={account.connectionId}
          projectId={projectId}
          account={account}
          chosen={connections.get(account.connectionId) ?? []}
          choose={(own) => onChange([...without(account.connectionId), ...own])}
          close={() => setEditing(null)}
        />
      )}
    </div>
  );
}

type PickerProps = { projectId: Id<"projects">; account: ManagedConnection; chosen: AutomationTool[]; choose: (tools: AutomationTool[]) => void; close: () => void };

/** The connection's tools that change data and are on. Read once when it opens: their marks come from the gateway. */
function ToolPicker({ projectId, account, chosen, choose, close }: PickerProps) {
  const { connectionId, provider } = account;
  const list = useAction(api.integrations.tools.list);
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ tools: ChosenTool[] } | { error: string } | null>(null);
  const [picked, setPicked] = useState(() => new Set(chosen.map((tool) => tool.operation)));
  const [query, search] = useState("");
  const on = account.writes.join();
  useEffect(() => {
    let current = true;
    const writes = on.split(",");
    list({ projectId, connectionId })
      .then(({ tools }) => {
        const usable = tools.filter((tool) => writes.includes(tool.operation) && !tool.problem);
        if (current) setLoaded({ tools: usable.map(({ operation, name, effect }) => ({ connectionId, operation, name, destructive: effect === "destructive" })) });
      })
      .catch((cause: unknown) => {
        if (current) setLoaded({ error: getMutationErrorMessage(cause, "Check your connection, then try again.") });
      });
    return () => {
      current = false;
    };
  }, [list, projectId, connectionId, on, attempt]);
  const offered = loaded && "tools" in loaded ? loaded.tools : [];
  // One that is on the list but can't run right now can still be taken off.
  const tools = [...offered, ...chosen.filter((tool) => !offered.some((item) => item.operation === tool.operation))]
    .map((tool) => ({ ...tool, title: visibleName(actionTitle(tool.operation, provider)) }))
    .sort((a, b) => a.title.localeCompare(b.title));
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = tools.filter(({ title, operation }) => words.every((word) => `${title} ${operation}`.toLowerCase().includes(word)));
  const toggle = (operation: string) => setPicked((before) => new Set(before.has(operation) ? [...before].filter((id) => id !== operation) : [...before, operation]));
  const service = account.service ?? account.name;
  return (
    <ConfirmDialog
      open
      size="md"
      title={`Changes in ${visibleName(account.name)} without asking`}
      onClose={close}
      confirm={{
        label: "Done",
        disabled: !loaded || "error" in loaded,
        onClick: () => choose(tools.filter((tool) => picked.has(tool.operation)).map(({ operation, name, destructive }) => ({ connectionId, operation, name, destructive, connection: account.name, provider, service }))),
      }}
    >
      {!loaded ? (
        <div role="status" aria-label="Loading tools" className="space-y-1">
          {["w-32", "w-44", "w-36"].map((width) => (
            <div key={width} className="flex h-9 items-center gap-3 px-2">
              <Skeleton className="size-4" />
              <Skeleton className={`h-4 ${width}`} />
            </div>
          ))}
        </div>
      ) : "error" in loaded ? (
        <div className="space-y-2">
          <p className="text-muted-foreground">Couldn’t load the tools. {loaded.error}</p>
          <Button type="button" size="sm" variant="outline" onClick={() => { setLoaded(null); setAttempt((count) => count + 1); }}>
            Try again
          </Button>
        </div>
      ) : (
        <div className="min-w-0 space-y-2">
          {tools.length > searchable && <SearchBox label="Search tools" value={query} change={search} />}
          <div className="max-h-[50dvh] overflow-y-auto">
            {shown.map(({ operation, title, destructive }) => (
              <label key={operation} className="flex min-h-9 cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 hover:bg-accent">
                <Checkbox checked={picked.has(operation)} onCheckedChange={() => toggle(operation)} />
                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 [overflow-wrap:anywhere]">
                  {title}
                  {destructive && deletes}
                </span>
              </label>
            ))}
            {shown.length === 0 && <p className="px-2 py-2 text-muted-foreground">No tools found.</p>}
          </div>
        </div>
      )}
    </ConfirmDialog>
  );
}
