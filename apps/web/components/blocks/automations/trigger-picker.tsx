"use client";

import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";
import { ServiceIcon, TriggerIcon } from "@/components/blocks/integrations";
import { SheetPopover } from "@/components/blocks/mobile/mobile-sheet-menu";
import { SearchablePicker, SearchablePickerItem } from "@/components/custom/searchable-picker";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { Id } from "@/convex/_generated/dataModel";
import type { ConnectionEvents } from "@/convex/integrations/lib/validators";
import { TRIGGER_CATALOG, type AutomationEventSource, type AutomationTriggerKind } from "@/convex/lib/contracts/automations";
import { visibleName } from "@/lib/integrations/naming";
import { TRIGGER_UI } from "./automation-catalog";
import type { ConnectionEventsRead } from "./event-settings";

type CatalogEvent = NonNullable<ConnectionEvents["events"]>[number];

/** Convoy's own triggers. An event of a connection is found by its connection. */
const ITEMS = (Object.keys(TRIGGER_CATALOG) as AutomationTriggerKind[]).flatMap((kind) => (kind === "connection.event" ? [] : [{ kind, label: TRIGGER_CATALOG[kind].label, ...TRIGGER_UI[kind] }]));

/** How many events of one connection a search shows before "More in …". */
const FOUND = 4;

type Props = {
  id: string;
  kind: AutomationTriggerKind;
  source: AutomationEventSource | undefined;
  events: ConnectionEventsRead;
  /** The name of the connection that `source` is saved with. It is there before the catalog, and without it. */
  connection: string | null | undefined;
  onChange: (kind: AutomationTriggerKind) => void;
  onEvent: (connection: ConnectionEvents, event: CatalogEvent) => void;
  disabled: boolean;
};

/** Convoy's triggers and the connections, then one connection's events. A search finds both (docs/specs/automations.md#the-trigger-picker). */
export function TriggerPicker({ id, kind, source, events, connection: savedName, onChange, onEvent, disabled }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [inside, setInside] = useState<Id<"connectorConnections"> | null>(null);
  const { connections } = events;
  const connection = connections?.find((row) => row.connectionId === inside);
  const current = connections?.find((row) => row.connectionId === source?.connectionId);
  const go = (to: Id<"connectorConnections"> | null, keep = "") => {
    setInside(to);
    setQuery(keep);
  };
  const close = () => {
    setOpen(false);
    go(null);
  };
  const isCurrent = (row: ConnectionEvents, event: CatalogEvent) => row.connectionId === source?.connectionId && event.slug === source.event;
  const eventRow = (row: ConnectionEvents, event: CatalogEvent, icon?: ReactNode) => (
    <SearchablePickerItem
      key={event.slug}
      checked={isCurrent(row, event)}
      onClick={() => {
        onEvent(row, event);
        close();
      }}
    >
      {icon}
      <span className="truncate">{visibleName(event.name)}</span>
    </SearchablePickerItem>
  );
  const needle = query.trim().toLowerCase();
  const matching = (row: ConnectionEvents, text = needle, name = inside ? "" : row.name) => (row.events ?? []).filter((event) => `${name} ${event.name}`.toLowerCase().includes(text));
  /** The search without the connection's name, which finds the same events inside it. */
  const restOf = (row: ConnectionEvents) => {
    const words = query.trim().split(/\s+/);
    return words.map((_, index) => words.slice(index).join(" ")).find((text) => matching(row, text.toLowerCase(), "").length === matching(row).length) ?? "";
  };
  const from = visibleName(current?.name ?? savedName ?? source?.service ?? "");
  return (
    <SheetPopover
      open={open}
      onOpenChange={(next) => (next ? setOpen(true) : close())}
      onEscapeKeyDown={(event) => {
        if (!connection) return;
        event.preventDefault();
        go(null);
      }}
      title="Trigger"
      contentClassName="w-(--radix-popover-trigger-width) min-w-64 gap-0 p-0"
      trigger={
        <Button id={id} type="button" variant="outline" disabled={disabled} className="w-full justify-between gap-1.5 font-normal">
          {/* The connection's name gets what the event's leaves over, so a long one never cuts it. */}
          <span className="flex min-w-0 flex-1 items-center gap-2 text-left" title={source && `${visibleName(source.name)} · ${from}`}>
            <TriggerIcon trigger={{ kind, source }} />
            <span className="truncate">{source ? visibleName(source.name) : TRIGGER_CATALOG[kind].label}</span>
            {source ? <span className="min-w-0 flex-1 truncate text-muted-foreground">{from}</span> : null}
          </span>
          <ChevronDown className="size-4 shrink-0 opacity-50" />
        </Button>
      }
    >
      {connection ? (
        <>
          {/* On a phone the whole sheet scrolls, so the way back stays in sight. */}
          <div className="p-1 pb-0 max-md:sticky max-md:top-0 max-md:z-10 max-md:bg-background">
            <SearchablePickerItem className="font-medium" aria-label={`Back from ${visibleName(connection.name)}`} onClick={() => go(null)}>
              <ChevronLeft />
              <ServiceIcon provider={connection.provider} name={connection.service} className="size-4" />
              <span className="truncate">{visibleName(connection.name)}</span>
            </SearchablePickerItem>
          </div>
          <SearchablePicker key={connection.connectionId} query={query} onQueryChange={setQuery} placeholder="Search events..." listClassName="max-h-80">
            {connection.events === null ? (
              <Failed retry={events.retry} />
            ) : (
              <>
                {matching(connection).map((event) => eventRow(connection, event))}
                {matching(connection).length ? null : <Nothing>No events found.</Nothing>}
              </>
            )}
          </SearchablePicker>
        </>
      ) : (
        <SearchablePicker key="all" query={query} onQueryChange={setQuery} placeholder="Search triggers..." listClassName="max-h-80">
          {(() => {
            const own = ITEMS.filter((item) => `${item.group} ${item.label}`.toLowerCase().includes(needle));
            const found = needle ? (connections ?? []).flatMap((row) => (matching(row).length ? [{ row, matches: matching(row) }] : [])) : [];
            return (
              <>
                {[...Map.groupBy(own, (item) => item.group)].map(([group, items]) => (
                  <div key={group}>
                    <Group>{group}</Group>
                    {items.map((item) => (
                      <SearchablePickerItem
                        key={item.kind}
                        checked={item.kind === kind}
                        onClick={() => {
                          onChange(item.kind);
                          close();
                        }}
                      >
                        <TriggerIcon trigger={item} />
                        <span className="truncate">{item.label}</span>
                      </SearchablePickerItem>
                    ))}
                  </div>
                ))}
                {found.map(({ row, matches }) => (
                  <div key={row.connectionId}>
                    <Group>{visibleName(row.name)}</Group>
                    {matches.slice(0, FOUND).map((event) => eventRow(row, event, <ServiceIcon provider={row.provider} name={row.service} className="size-4" />))}
                    {matches.length > FOUND ? (
                      <SearchablePickerItem
                        className="text-muted-foreground"
                        onClick={() => go(row.connectionId, restOf(row))}
                      >
                        <span className="truncate">More in {visibleName(row.name)}</span>
                        <ChevronRight className="ml-auto" />
                      </SearchablePickerItem>
                    ) : null}
                  </div>
                ))}
                {needle === "" && (events.failed || connections === undefined || connections.length > 0) ? (
                  <div>
                    <Group>Connections</Group>
                    {connections?.map((row) => (
                      <SearchablePickerItem key={row.connectionId} onClick={() => go(row.connectionId)}>
                        <ServiceIcon provider={row.provider} name={row.service} className="size-4" />
                        {/* This row is for the connection, so it keeps a part of its name next to the longest event. */}
                        <span className="min-w-20 flex-1 truncate" title={visibleName(row.name)}>{visibleName(row.name)}</span>
                        {row.connectionId === source?.connectionId ? <span className="truncate text-muted-foreground" title={visibleName(source.name)}>{visibleName(source.name)}</span> : null}
                        <ChevronRight className="text-muted-foreground" />
                      </SearchablePickerItem>
                    ))}
                    {events.failed ? <Failed retry={events.retry} /> : null}
                    {!connections && !events.failed ? <LoadingRows /> : null}
                  </div>
                ) : null}
                {needle && own.length + found.length === 0 ? <Nothing>No triggers found.</Nothing> : null}
              </>
            );
          })()}
        </SearchablePicker>
      )}
    </SheetPopover>
  );
}

function Group({ children }: { children: ReactNode }) {
  return <div className="truncate px-2 pb-1 pt-2 text-xs text-muted-foreground">{children}</div>;
}

function Nothing({ children }: { children: ReactNode }) {
  return <div className="px-2 py-2.5 text-sm text-muted-foreground">{children}</div>;
}

function Failed({ retry }: { retry: () => void }) {
  return (
    <SearchablePickerItem onClick={retry}>
      <span className="text-muted-foreground">Couldn’t load the events.</span>
      <span className="underline underline-offset-4">Try again</span>
    </SearchablePickerItem>
  );
}

function LoadingRows() {
  return (
    <div role="status" aria-label="Loading connections">
      {["w-28", "w-36"].map((width) => (
        <div key={width} className="flex items-center gap-2 px-2 py-1.5">
          <Skeleton className="size-4 rounded-sm" />
          <Skeleton className={`my-0.5 h-4 rounded-sm ${width}`} />
        </div>
      ))}
    </div>
  );
}
