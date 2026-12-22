import { Checkbox } from "@/components/ui/checkbox";
import { Command, CommandInput, CommandList, CommandItem, CommandEmpty } from "@/components/ui/command";
import { useIsMobile } from "@/hooks/browser/use-mobile";
import { MobileSheet } from "@/components/blocks/mobile/mobile-sheet";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { useState, useRef } from "react";
import { ArrowRight, ChevronRight, Plus, RefreshCw, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { type Connection, type Gateway, type Service, type Method, services, identity, health, cost, route, scopes } from "./fixtures";
import { Panel, Notice, Mark, Status, Grants, RouteSummary, actionable, group, muted, FormField, FieldSelect } from "./presentation";

type Provider = Gateway["provider"];
export function Setup({
  project,
  service: s,
  accounts,
  items,
  close,
  back,
  add,
  manage,
  suspended,
}: {
  project: string;
  service: Service;
  accounts: Gateway[];
  items: Connection[];
  close: () => void;
  back: () => void;
  add: (c: Connection) => void;
  manage: (a: Gateway | Provider) => void;
  suspended: boolean;
}) {
  const only = s.methods.length === 1 ? s.methods[0] : undefined;
  const [method, choose] = useState<Method | undefined>(only),
    [id, selectId] = useState<string>(),
    [distinct, setDistinct] = useState(false),
    [denied, deny] = useState(false),
    [draft, edit] = useState<Connection>(),
    [ack, accept] = useState(false);
  const available = accounts.filter((a) => a.provider === method);
  const gateway = available.length === 1 ? available[0] : available.find((a) => a.id === id);
  const previous = () => {
    deny(false);
    accept(false);
    if (draft) edit(undefined);
    else if (id && available.length > 1) selectId(undefined);
    else if (!only && method) choose(undefined);
    else back();
  };
  if (suspended) return null;
  const base = { mark: s.name, close, back: previous };
  if (!method)
    return (
      <Panel {...base} title={"Connect " + s.name} subtitle="Choose a method · Demo pricing and availability">
        <div className={group}>
          {s.methods.map((m) => {
            const list = accounts.filter((a) => a.provider === m);
            return (
              <button key={m} className={cn(actionable, "py-4")} onClick={() => choose(m)}>
                <Mark name={m} />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 font-medium">
                    {m}
                    {m === "Native" && <span className="rounded bg-success/10 px-1.5 py-0.5 text-[11px] text-success">Recommended</span>}
                  </span>
                  <span className={cn(muted, "mt-1 block")}>
                    {m === "Native"
                      ? "Direct access"
                      : list.length
                        ? list.length === 1 && list[0].expired
                          ? "Credential expired"
                          : list.length + " available " + (list.length === 1 ? "account" : "accounts")
                        : "Setup required"}{" "}
                    · {cost(m)}
                  </span>
                </span>
                <ChevronRight size={16} />
              </button>
            );
          })}
        </div>
      </Panel>
    );
  if (method !== "Native" && !gateway)
    return (
      <Panel
        {...base}
        title={"Choose a " + method + " account"}
        subtitle={"For " + s.name + " · " + project + " project"}
        footer={
          <Button variant="outline" onClick={() => manage(method)}>
            <Plus />
            Set up {method} in OpenSana
          </Button>
        }
      >
        {available.length ? (
          <div className={group}>
            {available.map((a) => (
              <button key={a.id} className={actionable} onClick={() => selectId(a.id)}>
                <Mark name={method} />
                <span className="flex-1">
                  <span className="block font-medium">{a.name}</span>
                  <span className={muted}>
                    {a.identity} · ${a.spend.toFixed(2)} / ${a.limit}
                  </span>
                </span>
                <Status value={health(a)} />
                <ChevronRight size={15} />
              </button>
            ))}
          </div>
        ) : (
          <p>
            An OpenSana admin must enable {method} for {project} and set a monthly cap before you can authorize {s.name}.
          </p>
        )}
      </Panel>
    );
  const summary = <RouteSummary project={project} service={s.name} gateway={gateway} method={method} />;
  if (!draft)
    return (
      <Panel
        {...base}
        title={"Authorize " + s.name}
        subtitle="Demo only · No sign-in or charges"
        footer={
          gateway?.expired ? (
            <Button onClick={() => manage(gateway)}>
              <RefreshCw />
              Repair in OpenSana
            </Button>
          ) : (
            <>
              <Button variant="ghost" onClick={() => deny(true)}>
                Simulate denial
              </Button>
              <Button
                onClick={() => {
                  deny(false);
                  edit({
                    id: crypto.randomUUID(),
                    name: s.name + " · " + (distinct ? "Sandbox" : "OpenSana"),
                    service: s.id,
                    method,
                    project,
                    gateway: gateway?.id,
                    identity: identity(s, distinct),
                    read: false,
                    events: false,
                    native: false,
                    resource: scopes(s.id)[0],
                    threads: 0,
                    automations: [],
                  });
                }}
              >
                Authorize demo account <ArrowRight />
              </Button>
            </>
          )
        }
      >
        <div className="space-y-5">
          {summary}
          {gateway?.expired ? (
            <Notice>Repair this credential before authorizing {s.name}. Convoy won’t switch accounts.</Notice>
          ) : (
            <>
              <FormField id="service-account" label={s.name + " account"}>
                <FieldSelect
                  id="service-account"
                  value={distinct ? "sandbox" : "main"}
                  onChange={(value) => {
                    setDistinct(value === "sandbox");
                    deny(false);
                  }}
                  options={[
                    { value: "main", label: identity(s, false) },
                    { value: "sandbox", label: identity(s, true) },
                  ]}
                />
              </FormField>
              {denied && <Notice>Authorization declined. Try again or choose another account.</Notice>}
            </>
          )}
        </div>
      </Panel>
    );
  const matches = items.filter((c) => c.service === s.id && c.identity === draft.identity);
  const taken = items.some((c) => c.name.toLowerCase() === draft.name.trim().toLowerCase());
  return (
    <Panel
      {...base}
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
        <p className={muted}>No write access. {cost(method)}.</p>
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
