import { Command, CommandInput, CommandList, CommandItem, CommandEmpty } from "@/components/ui/command";
import { useIsMobile } from "@/hooks/browser/use-mobile";
import { MobileSheet } from "@/components/blocks/mobile/mobile-sheet";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ChevronDown, Plus } from "lucide-react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { services as brands, type Provider } from "../connectors/fixtures";
import { useState } from "react";
import { ArrowLeft, Ellipsis, Pencil, Check, KeyRound, Unplug, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { type Gateway, type Connection, serviceFor, route, health, scopes } from "./fixtures";
import {
  Help,
  Panel,
  Notice,
  Mark,
  Status,
  Budget,
  RouteSummary,
  group,
  muted,
  row,
  FormField,
  FieldSelect,
  actionable,
} from "./presentation";

function Impact({
  name,
  items,
  close,
  back,
  remove,
  gateway,
}: {
  name: string;
  items: Connection[];
  close: () => void;
  back: () => void;
  remove: () => void;
  gateway?: boolean;
}) {
  const flows = items.flatMap((c) => c.automations),
    paused = flows.filter((f) => f.includes("paused")),
    active = flows.filter((f) => !paused.includes(f));
  return (
    <Panel
      title={"Disconnect " + name + "?"}
      subtitle={gateway ? "Gateway account · OpenSana" : "Service connection · " + items[0]?.project}
      close={close}
      footer={
        <>
          <Button variant="outline" onClick={back}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={remove}>
            <Unplug />
            Disconnect {gateway ? "gateway" : "connection"}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <Notice>
          {gateway
            ? items.length
              ? "Calls and events will stop for these connections. No other account will take over."
              : "No connections depend on this account."
            : "Only this connection loses access. Other connections keep their grants."}
        </Notice>
        {!!items.length && (
          <div>
            <h3 className="mb-2 flex items-center gap-1.5 font-medium">
              {gateway ? "Dependent connections" : "Connection"} · {items.length}
              <Help label="thread counts">Each count covers the last 30 days. A thread can use several connections.</Help>
            </h3>
            <div className={group}>
              {items.map((c) => (
                <div className={row} key={c.id}>
                  <Mark name={serviceFor(c).name} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">
                      {gateway && c.project + " · "}
                      {c.name}
                    </span>
                    <span className={muted}>
                      {serviceFor(c).name} · {c.identity}
                    </span>
                  </span>
                  <span className={muted}>{c.threads} threads</span>
                </div>
              ))}
            </div>
          </div>
        )}
        <section>
          <h3 className="mb-2 font-medium">Automations</h3>
          {active.map((f) => (
            <div className="flex justify-between gap-2 py-1 text-[13px]" key={f}>
              {f}
              <span className="text-warning">Will stop</span>
            </div>
          ))}
          {paused.map((f) => (
            <div key={f} className="flex justify-between gap-2 py-1 text-[13px]">
              {f.split(" · ")[0]}
              <span className={muted}>Paused · blocked on resume</span>
            </div>
          ))}
          {!flows.length && <p className={muted}>No configured automations.</p>}
        </section>
      </div>
    </Panel>
  );
}
type Common = { accounts: Gateway[]; items: Connection[]; viewer: boolean; close: () => void; remove: () => void };
export function GatewayDetail({
  value,
  accounts,
  items,
  viewer,
  close,
  remove,
  save,
  open,
  locked,
}: { value: Gateway | Gateway["provider"]; save: (a: Gateway) => void; open: (c: Connection) => void; locked: boolean } & Common) {
  const a = typeof value === "string" ? undefined : value;
  const [provider, setProvider] = useState<Gateway["provider"]>(typeof value === "string" ? value : value.provider);
  const [name, rename] = useState(a?.name ?? ""),
    [limit, setLimit] = useState(String(a?.limit ?? 25)),
    [confirm, ask] = useState(false);
  const [key, setKey] = useState<"saved" | "valid" | "invalid" | "none">(a && !a.expired ? "saved" : "none");
  const linked = a ? items.filter((c) => c.gateway === a.id) : [];
  const taken = accounts.some((x) => x.id !== a?.id && x.provider === provider && x.name.toLowerCase() === name.trim().toLowerCase());
  const valid = key === "saved" || key === "valid";
  if (confirm && a) return <Impact gateway name={a.name} items={linked} close={close} back={() => ask(false)} remove={remove} />;
  return (
    <Panel
      mark={provider}
      title={a ? a.name : "Add gateway account"}
      subtitle={provider + " · OpenSana organization"}
      close={close}
      footer={
        !viewer && (
          <>
            {a && (
              <Button variant="ghost" className="mr-auto text-destructive" onClick={() => ask(true)}>
                Disconnect…
              </Button>
            )}
            <Button
              disabled={!valid || !name.trim() || taken || !Number.isFinite(+limit) || +limit <= 0}
              onClick={() => {
                const id = a?.id ?? crypto.randomUUID();
                save({
                  id,
                  name: name.trim(),
                  provider,
                  grants: a?.grants ?? {},
                  limit: +limit,
                  spend: a?.spend ?? 0,
                  expired: false,
                  identity: a?.identity ?? "workspace_" + id.slice(0, 6),
                });
              }}
            >
              {a ? "Save changes" : "Add account"}
            </Button>
          </>
        )
      }
    >
      <div className="space-y-5">
        {!a && !locked && (
          <div className="grid grid-cols-2 gap-2">
            {(["Composio", "Treg"] as const).map((p) => (
              <button
                key={p}
                aria-pressed={p === provider}
                className={cn(actionable, "rounded-xl border px-3 aria-pressed:border-foreground")}
                onClick={() => {
                  setProvider(p);
                  setKey("none");
                }}
              >
                <Mark name={p} />
                {p}
                {p === provider && <Check size={14} />}
              </button>
            ))}
          </div>
        )}
        <FormField id="gateway-name" label="Account name">
          <Input
            id="gateway-name"
            readOnly={viewer}
            placeholder="e.g. Sales operations"
            value={name}
            onChange={(e) => rename(e.target.value)}
          />
          {taken && <span className="text-xs text-destructive">That name is already in use for {provider}.</span>}
        </FormField>
        <FormField
          id="credential"
          label="Credential"
          help="The organization owns this key. Each project still authorizes its own services."
        >
          <FieldSelect
            id="credential"
            disabled={viewer}
            placeholder={a?.expired ? "Choose a replacement key" : "Select a demo key"}
            value={key === "none" ? "" : key}
            onChange={(value) => setKey(value as typeof key)}
            options={[
              ...(a && !a.expired ? [{ value: "saved", label: "Current credential · •••• 4f2a" }] : []),
              { value: "valid", label: "Valid demo key · •••• 6c18" },
              { value: "invalid", label: "Invalid demo key · •••• 0000" },
            ]}
          />
          {a && <p className={muted}>{a.identity} · Added by Alex</p>}
          {key === "invalid" ? (
            <Notice>Verification failed. Choose a valid demo key to continue.</Notice>
          ) : valid ? (
            <p className="flex items-center gap-1 text-xs text-success">
              <Check size={14} />
              Verified{a ? " · Same gateway identity" : ""}
            </p>
          ) : a?.expired ? (
            <Notice>
              This credential expired. {linked.length === 1 ? "One connection needs it." : linked.length + " connections need it."}
            </Notice>
          ) : null}
        </FormField>
        <FormField
          id="gateway-limit"
          label="Monthly spending cap (USD)"
          help="All projects share this cap. Paid calls stop at the cap or when the price is unknown. External fees are separate."
        >
          <Input
            id="gateway-limit"
            type="number"
            min="0.01"
            step="0.01"
            value={limit}
            readOnly={viewer}
            onChange={(e) => setLimit(e.target.value)}
          />
          {a && +limit > 0 && <Budget account={{ ...a, limit: +limit }} />}
          {a && a.spend >= +limit && <Notice>This cap stops new paid calls now.</Notice>}
        </FormField>
        {a && (
          <section>
            <h3 className="mb-2 font-medium">Dependent connections · {linked.length}</h3>
            {linked.length ? (
              <div className={group}>
                {linked.map((c) => (
                  <button key={c.id} className={actionable} onClick={() => open(c)}>
                    <Mark name={serviceFor(c).name} />
                    <span className="flex-1">
                      {c.project} · {c.name}
                    </span>
                    <ChevronRight size={15} />
                  </button>
                ))}
              </div>
            ) : (
              <p className={muted}>No services use this credential yet.</p>
            )}
          </section>
        )}
      </div>
    </Panel>
  );
}

function Switcher({
  accounts,
  current,
  items,
  choose,
  add,
}: {
  accounts: Gateway[];
  current: Connection;
  items: Connection[];
  choose: (item: Connection) => void;
  add: () => void;
}) {
  const [open, setOpen] = useState(false);
  const isMobile = useIsMobile();
  if (items.length < 2)
    return (
      <span className="truncate text-foreground" aria-current="page">
        {current.name}
      </span>
    );
  const trigger = (
    <Button variant="outline" size="sm" className="min-w-0 shrink text-foreground" aria-label={`Switch connection: ${current.name}`}>
      <span className="truncate">{current.name}</span>
      <ChevronDown />
    </Button>
  );
  const picker = (
    <>
      <Command className={isMobile ? "h-auto min-h-0" : undefined}>
        <CommandInput placeholder={`Search ${serviceFor(current).name} connections…`} />
        <CommandList className="mt-2">
          <CommandEmpty>No matching connections</CommandEmpty>
          {items.map((item) => (
            <CommandItem
              key={item.id}
              value={`${item.id} ${item.name} ${item.identity}`}
              showCheckIcon={false}
              onSelect={() => {
                setOpen(false);
                choose(item);
              }}
            >
              <Mark name={serviceFor(item).name} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{item.name}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {item.identity} · {route(item, accounts)} ·{" "}
                  {item.blocked ? "Blocked" : health(accounts.find((a) => a.id === item.gateway))}
                </span>
              </span>
              {item.id === current.id && <Check />}
            </CommandItem>
          ))}
        </CommandList>
      </Command>
      <Button
        variant="ghost"
        size={isMobile ? "default" : "sm"}
        className="justify-start"
        onClick={() => {
          setOpen(false);
          add();
        }}
      >
        <Plus />
        Add another {serviceFor(current).name} account
      </Button>
    </>
  );
  if (isMobile)
    return (
      <>
        <Button
          variant="outline"
          size="sm"
          className="min-w-0 shrink text-foreground"
          onClick={() => setOpen(true)}
          aria-label={"Switch connection: " + current.name}
        >
          <span className="truncate">{current.name}</span>
          <ChevronDown />
        </Button>
        <MobileSheet open={open} title="Switch connection" description={current.name} onClose={() => setOpen(false)}>
          <div className="p-3">{picker}</div>
        </MobileSheet>
      </>
    );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align="start" collisionPadding={16} className="w-80 max-w-[calc(100vw-2rem)] gap-0 p-1">
        {picker}
      </PopoverContent>
    </Popover>
  );
}

export function Detail({
  item,
  accounts,
  items,
  remove,
  save,
  manage,
  back,
  tab,
  setTab,
  choose,
  add,
}: {
  item: Connection;
  accounts: Gateway[];
  items: Connection[];
  remove: () => void;
  save: (c: Connection) => void;
  manage: (a: Gateway) => void;
  back: () => void;
  tab: string;
  setTab: (v: string) => void;
  choose: (id: string) => void;
  add: () => void;
}) {
  const [dialog, show] = useState(""),
    [name, rename] = useState(item.name);
  const service = serviceFor(item),
    gateway = accounts.find((a) => a.id === item.gateway);
  const resourceLabel = item.service === "linear" ? "Linear teams" : (brands[service.name as Provider]?.resource ?? "Resources");
  const siblings = items.filter((c) => c.service === item.service);
  const tabs = [
    resourceLabel,
    ...(item.service === "github" ? [] : ["Agent tools"]),
    ...(item.service === "linear" || item.automations.length ? ["Automations"] : []),
    "Activity",
    "Connection",
  ];
  const active = tabs.includes(tab) ? tab : tabs[0];
  const disabled = item.blocked || gateway?.expired || gateway?.revoked;
  function permission(key: "native" | "read" | "events", label: string) {
    return (
      <label className={cn(row, "cursor-pointer justify-between")}>
        {label}
        <Switch disabled={disabled} checked={item[key]} onCheckedChange={(v) => save({ ...item, [key]: v })} />
      </label>
    );
  }
  return (
    <>
      <nav className="mb-5 flex items-center gap-2 text-xs text-muted-foreground">
        <button className="flex cursor-pointer items-center gap-2 hover:text-foreground" onClick={back}>
          <ArrowLeft className="size-3.5" />
          Connections
        </button>
        <ChevronRight className="size-3" />
        <span className="hidden sm:inline">{service.name}</span>
        <ChevronRight className="hidden size-3 sm:block" />
        <Switcher accounts={accounts} current={item} items={siblings} choose={(c) => choose(c.id)} add={add} />
      </nav>
      <section className="relative flex items-center gap-3 overflow-hidden rounded-2xl border p-4 sm:gap-5 sm:p-7">
        <div
          className="pointer-events-none absolute inset-0"
          aria-hidden
          style={{
            background: "linear-gradient(105deg,currentColor 0%,transparent 60%,currentColor 130%)",
            opacity: 0.13,
            color: item.service === "linear" ? "#7775fa" : item.service === "hubspot" ? "#ff784b" : "#8197b7",
          }}
        />
        <svg
          aria-hidden
          className="absolute right-0 top-1/2 hidden -translate-y-1/2 opacity-35 sm:block"
          width="300"
          height="180"
          viewBox="0 0 300 180"
          stroke={item.service === "linear" ? "#7775fa" : "#8197b7"}
          strokeWidth="1.5"
        >
          {Array.from({ length: 18 }, (_, i) => (
            <path key={i} d={`M${i * 15 - 80} 0l170 180`} />
          ))}
        </svg>
        <div className="relative">
          <Mark name={service.name} large />
        </div>
        <div className="relative min-w-0 flex-1">
          <h1 className="truncate text-lg font-semibold tracking-tight sm:text-2xl">{item.name}</h1>
          <p className="mt-0.5 truncate text-muted-foreground">
            {service.name} · {item.identity}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Status value={item.blocked ? "Blocked" : health(gateway)} />
            <span className={muted}>· {route(item, accounts)}</span>
          </div>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button className="relative self-start bg-background" variant="outline" size="icon-sm" aria-label="Connection actions">
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onSelect={() => {
                rename(item.name);
                show("rename");
              }}
            >
              <Pencil />
              Rename
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={() => show("disconnect")}>
              <Unplug />
              Disconnect
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </section>
      {disabled && (
        <div className="mt-5">
          <Notice>
            {gateway ? (
              <>
                {gateway.revoked
                  ? "OpenSana removed " + item.project + " access to " + gateway.name + "."
                  : gateway.name + " needs a new credential."}{" "}
                <Button size="sm" variant="outline" onClick={() => manage(gateway)}>
                  View in OpenSana
                </Button>
              </>
            ) : (
              item.formerGateway + " was disconnected. Calls and events are blocked."
            )}
          </Notice>
        </div>
      )}
      <Tabs value={active} onValueChange={setTab} className="mt-5">
        <div className="overflow-x-auto">
          <TabsList variant="underline" className="min-w-max">
            {tabs.map((t) => (
              <TabsTrigger key={t} value={t}>
                {t}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value={active} className="mt-5">
          {active === resourceLabel ? (
            <>
              <h2 className="mb-3 flex items-center gap-1.5 font-medium">
                {item.service === "linear" ? (
                  <>
                    Linear team<Help label="Linear team">The {item.project} project can access issues only from this team in Linear.</Help>
                  </>
                ) : (
                  "Allowed " + resourceLabel.toLowerCase()
                )}
              </h2>
              <div className={group}>
                {scopes(item.service).map((resource) => (
                  <label key={resource} className={cn(row, "cursor-pointer")}>
                    <input
                      type="radio"
                      name="resource"
                      checked={(item.resource ?? scopes(item.service)[0]) === resource}
                      disabled={disabled}
                      onChange={() => save({ ...item, resource })}
                    />
                    {resource}
                  </label>
                ))}
              </div>
              {item.method === "Native" && (
                <div className={cn(group, "mt-5")}>{permission("native", "Show " + service.name + " in Convoy")}</div>
              )}
            </>
          ) : active === "Agent tools" ? (
            <div className={group}>
              {permission("read", "Allow agents to read " + (item.resource ?? scopes(item.service)[0]))}
              <p className={cn(row, muted)}>Read-only via CLI and MCP.</p>
            </div>
          ) : active === "Automations" ? (
            <div className={group}>
              {item.service === "linear" && permission("events", "Allow incoming events")}
              {item.automations.map((a) => (
                <p key={a} className={row}>
                  {a}
                </p>
              ))}
              {!item.automations.length && <p className={cn(row, muted)}>No configured automations.</p>}
            </div>
          ) : active === "Activity" ? (
            <>
              <h2 className="mb-3 font-medium">Recent successful activity</h2>
              <p className={cn(group, row)}>{item.threads} distinct threads in the past 30 days</p>
            </>
          ) : (
            <div className="space-y-4">
              <RouteSummary
                project={item.project}
                gateway={gateway}
                service={service.name}
                method={item.method}
                former={item.formerGateway}
              />
              {gateway && (
                <Button variant="outline" onClick={() => manage(gateway)}>
                  <KeyRound />
                  View {gateway.name} in OpenSana
                </Button>
              )}
            </div>
          )}
        </TabsContent>
      </Tabs>
      {dialog === "rename" && (
        <Panel
          title="Rename connection"
          close={() => show("")}
          footer={
            <Button
              disabled={!name.trim() || items.some((c) => c.id !== item.id && c.name.toLowerCase() === name.trim().toLowerCase())}
              onClick={() => {
                save({ ...item, name: name.trim() });
                show("");
              }}
            >
              Rename
            </Button>
          }
        >
          <FormField id="rename-connection" label="Connection name">
            <Input id="rename-connection" value={name} onChange={(e) => rename(e.target.value)} />
          </FormField>
        </Panel>
      )}
      {dialog === "disconnect" && <Impact name={item.name} items={[item]} close={() => show("")} back={() => show("")} remove={remove} />}
    </>
  );
}
