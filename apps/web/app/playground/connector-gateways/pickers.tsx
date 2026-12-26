import { Checkbox } from "@/components/ui/checkbox";
import { Command, CommandInput, CommandList, CommandItem, CommandEmpty } from "@/components/ui/command";
import { useIsMobile } from "@/hooks/browser/use-mobile";
import { MobileSheet } from "@/components/blocks/mobile/mobile-sheet";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { useState, useRef } from "react";
import { ArrowUpRight, ChevronRight, RefreshCw, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

import { type Connection, type Gateway, type Service, type Method, services, identity, route, scopes } from "./fixtures";
import { Panel, Notice, Mark, Grants, RouteSummary, muted, FormField } from "./presentation";

type RouteOption = { value: string; method: Method; gateway?: Gateway };
function RouteLabel({ option, service }: { option: RouteOption; service: string }) {
  const { method, gateway } = option;
  return (
    <>
      <Mark name={method} />
      <span className="min-w-0 flex-1 text-left">
        <span className="block truncate font-medium">
          {method}
          {gateway && (
            <>
              <span className="mx-1.5 text-muted-foreground">·</span>
              {gateway.name}
            </>
          )}
        </span>
        <span className="block truncate text-xs text-muted-foreground">{gateway?.identity ?? "Connect directly to " + service}</span>
      </span>
      {gateway?.expired && (
        <span className="shrink-0 rounded-md bg-warning-soft px-1.5 py-0.5 text-xs text-warning-foreground">Expired</span>
      )}
    </>
  );
}

export function Setup({
  project,
  service: s,
  accounts,
  items,
  close,
  back,
  add,
  manage,
}: {
  project: string;
  service: Service;
  accounts: Gateway[];
  items: Connection[];
  close: () => void;
  back: () => void;
  add: (c: Connection) => void;
  manage: (a?: Gateway) => void;
}) {
  const options: RouteOption[] = [];
  if (s.methods.includes("Native")) options.push({ value: "native", method: "Native" });
  for (const gateway of accounts) {
    if (s.methods.includes(gateway.provider)) options.push({ value: gateway.id, method: gateway.provider, gateway });
  }
  const [id, selectId] = useState(options.find((o) => !o.gateway?.expired)?.value ?? options[0]?.value);
  const [denied, deny] = useState(false);
  const [draft, edit] = useState<Connection>();
  const [ack, accept] = useState(false);
  const selected = options.find((o) => o.value === id);
  const base = { mark: s.name, close, back };
  if (!selected)
    return (
      <Panel
        {...base}
        title={"Connect " + s.name}
        subtitle={project + " project"}
        footer={<Button onClick={() => manage()}>Manage gateways</Button>}
      >
        Ask an OpenSana admin to enable a compatible gateway for {project}.
      </Panel>
    );
  const { gateway, method } = selected;
  function authorize(sandbox = false) {
    deny(false);
    accept(false);
    edit({
      id: crypto.randomUUID(),
      name: s.name + " · " + (sandbox ? "Sandbox" : "OpenSana"),
      service: s.id,
      method,
      project,
      gateway: gateway?.id,
      identity: identity(s, sandbox),
      read: false,
      events: false,
      native: false,
      resource: scopes(s.id)[0],
      threads: 0,
      automations: [],
    });
  }
  if (!draft)
    return (
      <Panel
        {...base}
        title={"Connect " + s.name}
        subtitle={project + " project · Demo authorization"}
        footer={
          gateway?.expired ? (
            <Button onClick={() => manage(gateway)}>
              <RefreshCw />
              Replace key in OpenSana
            </Button>
          ) : (
            <>
              <Button variant="ghost" onClick={() => deny(true)}>
                Simulate denial
              </Button>
              <Button onClick={() => authorize()}>
                Connect {s.name}
                <ArrowUpRight />
              </Button>
            </>
          )
        }
      >
        <div className="space-y-5">
          {options.length > 1 && (
            <FormField id="connect-via" label="Connect via">
              <Select
                value={id}
                onValueChange={(value) => {
                  selectId(value);
                  deny(false);
                }}
              >
                <SelectTrigger
                  id="connect-via"
                  className="w-full cursor-pointer gap-3 rounded-xl px-3 data-[size=default]:h-16 *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:flex-1 *:data-[slot=select-value]:gap-3"
                >
                  <SelectValue>
                    <RouteLabel option={selected} service={s.name} />
                  </SelectValue>
                </SelectTrigger>
                <SelectContent position="popper" align="start" className="w-(--radix-select-trigger-width) rounded-xl">
                  <SelectGroup className="space-y-0.5">
                    {options.map((o) => (
                      <SelectItem
                        key={o.value}
                        value={o.value}
                        textValue={o.method + " " + (o.gateway?.name ?? "")}
                        className="rounded-lg py-2 pl-2 pr-9 data-[state=checked]:bg-muted *:[span]:last:w-full *:[span]:last:min-w-0 *:[span]:last:gap-3"
                      >
                        <RouteLabel option={o} service={s.name} />
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </FormField>
          )}
          {options.length === 1 && <RouteSummary project={project} service={s.name} gateway={gateway} method={method} />}
          {gateway?.expired && <Notice>An OpenSana admin must replace this expired key before you can connect.</Notice>}
          {denied && <Notice>Authorization declined. You can try again.</Notice>}
        </div>
      </Panel>
    );
  const matches = items.filter((c) => c.service === s.id && c.identity === draft.identity);
  const taken = items.some((c) => c.name.toLowerCase() === draft.name.trim().toLowerCase());
  return (
    <Panel
      {...base}
      back={() => edit(undefined)}
      title="Review access"
      subtitle={s.name + " · " + route(draft, accounts)}
      footer={
        <Button
          disabled={!draft.name.trim() || taken || (matches.length > 0 && !ack)}
          onClick={() => add({ ...draft, name: draft.name.trim() })}
        >
          Create connection
        </Button>
      }
    >
      <div className="space-y-5">
        <p className="flex items-center gap-2 text-[13px]">
          <ShieldCheck size={16} className="text-success" />
          Verified · {draft.identity}
        </p>
        {matches.length > 0 && draft.identity !== identity(s, true) && (
          <Button variant="outline" size="sm" onClick={() => authorize(true)}>
            Try another demo workspace
          </Button>
        )}
        {matches.length > 0 && (
          <Notice>
            <strong>This account is already connected</strong>
            {matches.map((c) => (
              <p key={c.id}>
                {c.name} · {route(c, accounts)}
              </p>
            ))}
            <label className="mt-2 flex cursor-pointer items-start gap-2">
              <Checkbox className="mt-0.5" checked={ack} onCheckedChange={(checked) => accept(checked === true)} />
              Create another connection with separate permissions
            </label>
          </Notice>
        )}
        <FormField id="connection-name" label="Connection name">
          <Input id="connection-name" value={draft.name} onChange={(e) => edit({ ...draft, name: e.target.value })} />
          {taken && <span className="text-xs text-destructive">Use a different name.</span>}
        </FormField>
        <Grants draft={draft} change={edit} />
        <p className={muted}>No write access.</p>
      </div>
    </Panel>
  );
}

// The split-view picker hands off to route selection instead of creating a V2 account.
const categories = ["All services", ...new Set(services.map((s) => s.category))];
export function ServicePicker({
  project,
  items,
  choose,
  close,
}: {
  project: string;
  items: Connection[];
  choose: (s: Service) => void;
  close: () => void;
}) {
  const mobile = useIsMobile();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState(categories[0]);
  const search = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const picker = (
    <Command label="Services" loop className="h-auto min-h-0 bg-background p-0">
      <div className="flex shrink-0 items-center gap-2 border-b px-4 pb-3 [&_[data-slot=command-input-wrapper]]:min-w-0 [&_[data-slot=command-input-wrapper]]:flex-1 [&_[data-slot=command-input-wrapper]]:p-0">
        <CommandInput
          ref={search}
          autoFocus={!mobile}
          value={query}
          onValueChange={setQuery}
          placeholder="Search services…"
          showClearButton={!!query}
          onClear={() => setQuery("")}
        />
      </div>
      <div className="flex min-h-0 flex-col sm:flex-row">
        <div
          role="group"
          aria-label="Service category"
          className="flex shrink-0 gap-1 overflow-auto border-b bg-muted/20 p-2 sm:w-44 sm:flex-col sm:border-r sm:border-b-0"
          onKeyDown={(event) => event.stopPropagation()}
        >
          {categories.map((label) => (
            <Button
              key={label}
              size="sm"
              variant="ghost"
              aria-pressed={label === category}
              className="shrink-0 justify-start text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground sm:h-8 sm:text-sm"
              onClick={() => {
                setCategory(label);
                results.current?.scrollTo(0, 0);
                search.current?.focus();
              }}
            >
              {label}
            </Button>
          ))}
        </div>
        <CommandList ref={results} className="h-[min(20.25rem,50dvh)] min-h-0 max-h-none min-w-0 grow p-1.5 [scrollbar-width:thin]">
          <CommandEmpty className="text-muted-foreground">No matches. Try another search or category.</CommandEmpty>
          {services
            .filter((value) => category === categories[0] || value.category === category)
            .map((value) => {
              const count = items.filter((item) => item.service === value.id).length;
              return (
                <CommandItem
                  key={value.id}
                  value={value.name}
                  keywords={[value.description, value.category, ...value.methods]}
                  showCheckIcon={false}
                  className="gap-3 px-3 py-2"
                  onSelect={() => {
                    choose(value);
                  }}
                >
                  <Mark name={value.name} />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{value.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">{value.description}</span>
                  </span>
                  {count > 0 && (
                    <span className="text-xs text-muted-foreground max-sm:hidden">
                      {count} {count === 1 ? "account" : "accounts"}
                    </span>
                  )}
                  <ChevronRight className="size-4 text-muted-foreground" />
                </CommandItem>
              );
            })}
        </CommandList>
      </div>
      <div className="flex shrink-0 items-center gap-4 border-t bg-muted/30 px-5 py-2.5 text-xs text-muted-foreground max-sm:hidden">
        <span>↑ ↓ Navigate</span>
        <span>↵ Select</span>
        <span className="ml-auto">Esc Close</span>
      </div>
    </Command>
  );
  if (mobile)
    return (
      <MobileSheet title="Add connection" description={project + " project"} open onClose={close} body="fill">
        <div className="px-5 py-3 text-sm font-medium">Add connection</div>
        {picker}
      </MobileSheet>
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 shadow-xl sm:max-w-[45rem]">
        <div className="shrink-0 px-5 pt-4 pb-3 pr-12">
          <DialogTitle>Add connection</DialogTitle>
          <DialogDescription className="mt-1 text-xs">{project} project</DialogDescription>
        </div>
        {picker}
      </DialogContent>
    </Dialog>
  );
}
