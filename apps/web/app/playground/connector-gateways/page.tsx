"use client";
import { Activity, useState, useSyncExternalStore } from "react";
import {
  CircleAlert,
  Building2,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  KeyRound,
  Layers,
  Plus,
  RotateCcw,
} from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SearchBox, matches } from "../connectors/pickers";
import { Button } from "@/components/ui/button";
import { ServicePicker } from "./pickers";
import { AppLink, appRoute } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { Organization } from "./organization";
import {
  forProject,
  projects,
  connections,
  gateways,
  type Gateway,
  type Connection,
  type Service,
  serviceFor,
  route,
  health,
} from "./fixtures";
import { Help, Budget, Mark, Panel, Status, actionable, group, muted } from "./presentation";
import { Setup } from "./pickers";
import { Detail, GatewayDetail } from "./detail";

function state(c: Connection, accounts: Gateway[]) {
  return c.blocked ? "Blocked" : health(accounts.find((a) => a.id === c.gateway));
}

function subscribe(change: () => void) {
  window.addEventListener("hashchange", change);
  return () => window.removeEventListener("hashchange", change);
}
function go(scope: string, id = "") {
  window.location.hash = scope + "/" + id;
  window.scrollTo(0, 0);
}
export default function Page() {
  const [records, setItems] = useState(connections);
  const [gatewaysList, setAccounts] = useState(gateways);
  const [query, search] = useState("");
  const [filter, select] = useState("All services");
  const [expired, onlyExpired] = useState(false);
  const [tab, setTab] = useState("");
  const [catalog, browse] = useState(false);
  const [error, fail] = useState(false);
  const [account, manage] = useState<Gateway | Gateway["provider"]>();
  const [service, setup] = useState<Service>();
  const [pastSpend, setPastSpend] = useState(0);
  const hash = useSyncExternalStore(
    subscribe,
    () => location.hash,
    () => ""
  );
  const id = hash.split("/")[1];
  const org = hash.startsWith("#org/");
  const scope = hash.slice(1).split("/")[0];
  const project = projects.find((p) => p === scope) ?? "Convoy";
  const items = records.filter((c) => c.project === project);
  const accounts = gatewaysList.map((a) => forProject(a, project));
  const allowed = accounts.filter((a) => !a.revoked);
  function navigate(id = "") {
    go(project, id);
  }
  function organization(id = "") {
    close();
    go("org", id);
  }
  function saveGateway(a: Gateway) {
    setAccounts(gatewaysList.some((x) => x.id === a.id) ? gatewaysList.map((x) => (x.id === a.id ? a : x)) : [...gatewaysList, a]);
  }
  const current = items.find((c) => c.id === id);

  const visible = items.filter(
    (c) =>
      (!expired || state(c, accounts) === "Expired") &&
      (filter === "All services" || serviceFor(c).name === filter) &&
      matches([c.name, c.identity, c.resource, serviceFor(c).name, route(c, accounts)].join(" "), query)
  );
  function clear() {
    search("");
    select("All services");
    onlyExpired(false);
  }
  function close() {
    manage(undefined);
    fail(false);
    setup(undefined);
    browse(false);
  }
  function reset(empty = false) {
    clear();
    close();
    setItems(empty ? [] : connections);
    setAccounts(empty ? [] : gateways);
    setPastSpend(0);
    fail(false);
    navigate();
  }
  function open(c: Connection) {
    close();
    setTab("");
    go(c.project, c.id);
  }
  return (
    <main className="min-h-dvh bg-background text-sm text-foreground">
      <header className="flex flex-wrap items-center gap-2 border-b px-4 py-2 text-xs text-muted-foreground sm:px-6">
        <AppLink href={appRoute.playground()} className="flex items-center gap-2 hover:text-foreground">
          <ArrowLeft className="size-4" />
          Playground
        </AppLink>
        <span className="mr-auto">/ &nbsp; Connections V3 · Gateway demo</span>
        <div className="flex items-center gap-1 rounded-lg bg-muted p-0.5">
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={org}
            className="h-7 aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
            onClick={() => organization()}
          >
            <Building2 />
            OpenSana
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="sm"
                variant="ghost"
                aria-pressed={!org}
                className="h-7 aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
              >
                <Folder />
                {org ? "Projects" : project}
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              {projects.map((p) => (
                <DropdownMenuItem
                  key={p}
                  onSelect={() => {
                    clear();
                    close();
                    go(p);
                  }}
                >
                  {p}
                  {!org && project === p && <Check className="ml-auto" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {!org && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              fail(true);
              browse(true);
            }}
          >
            <CircleAlert className="sm:hidden" />
            <span className="sr-only sm:not-sr-only">Catalog error</span>
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => reset(true)}>
          <Layers className="sm:hidden" />
          <span className="sr-only sm:not-sr-only">Empty demo</span>
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label="Reset demo" onClick={() => reset()}>
          <RotateCcw />
        </Button>
      </header>
      <div className="mx-auto max-w-4xl px-4 py-6 sm:px-8 sm:py-10">
        {org ? (
          <Organization
            accounts={gatewaysList}
            items={records}
            selected={gatewaysList.find((a) => a.id === id)}
            show={organization}
            manage={manage}
            save={saveGateway}
            pastSpend={pastSpend}
          />
        ) : current ? (
          <Detail
            key={current.id}
            item={current}
            items={items}
            accounts={accounts}
            tab={tab}
            setTab={setTab}
            back={() => navigate()}
            choose={navigate}
            add={() => setup(serviceFor(current))}
            manage={(a) => organization(a.id)}
            save={(c) => setItems(records.map((x) => (x.id === c.id ? c : x)))}
            remove={() => {
              setItems(records.filter((c) => c.id !== current.id));
              navigate();
            }}
          />
        ) : id ? (
          <div>
            Connection unavailable.{" "}
            <Button variant="link" onClick={() => navigate()}>
              Back to connections
            </Button>
          </div>
        ) : (
          <>
            <div className="mb-6 flex items-center justify-between gap-2">
              <div>
                <p className="mb-1 text-xs text-muted-foreground">{project} · Project</p>
                <h1 className="text-2xl font-semibold tracking-tight">Connections</h1>
              </div>
              <Button size="sm" onClick={() => browse(true)}>
                <Plus />
                Add connection
              </Button>
            </div>
            {!!items.length && (
              <div className="flex flex-wrap gap-2">
                <div className="min-w-48 flex-1">
                  <SearchBox label="Search connections" value={query} change={search} />
                </div>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline">
                      {filter}
                      <ChevronDown />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent>
                    {["All services", ...new Set(items.map((c) => serviceFor(c).name))].map((name) => (
                      <DropdownMenuItem key={name} onSelect={() => select(name)}>
                        {name}
                        {filter === name && <Check className="ml-auto" />}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button
                  variant="outline"
                  aria-pressed={expired}
                  className="aria-pressed:bg-warning-soft aria-pressed:text-warning-foreground"
                  onClick={() => onlyExpired(!expired)}
                >
                  Expired only
                </Button>
              </div>
            )}
            {visible.length ? (
              <section className="mt-7">
                <h2 className="mb-2.5 flex items-center gap-2 text-xs font-medium text-muted-foreground">
                  <Folder className="size-3.5" />
                  Project connections <span>{visible.length}</span>
                </h2>
                <div className={group}>
                  {visible.map((c) => (
                    <a
                      key={c.id}
                      href={"#" + project + "/" + c.id}
                      onClick={() => {
                        setTab("");
                        window.scrollTo(0, 0);
                      }}
                      className="group flex items-center gap-3 px-4 py-2.5 hover:bg-muted/60"
                    >
                      <Mark name={serviceFor(c).name} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">{c.name}</div>
                        <div className="truncate text-xs text-muted-foreground">
                          {serviceFor(c).name} · {c.identity}
                        </div>
                        <div className="truncate text-xs text-muted-foreground sm:hidden">{route(c, accounts)}</div>
                      </div>
                      <span className="hidden w-44 text-xs text-muted-foreground sm:block">
                        {route(c, accounts)}
                        <span className="block truncate">{c.resource}</span>
                      </span>
                      <span className="sm:w-24">
                        <Status value={state(c, accounts)} />
                      </span>
                      <ChevronRight className="size-4 text-muted-foreground group-hover:text-foreground" />
                    </a>
                  ))}
                </div>
              </section>
            ) : (
              <div className="mt-8 rounded-xl border border-dashed py-16 text-center">
                <Layers className="mx-auto mb-4 text-muted-foreground" />
                <h2 className="font-medium">{items.length ? "No matching connections" : "No connections yet"}</h2>
                {items.length ? (
                  <Button variant="link" onClick={clear}>
                    Clear filters
                  </Button>
                ) : (
                  <p className="mt-1 text-muted-foreground">Add a service to use it in Convoy.</p>
                )}
              </div>
            )}
            <section className="mt-7">
              <div className="mb-2.5 flex items-center justify-between">
                <h2 className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                  <KeyRound className="size-3.5" />
                  Organization gateways <span>{allowed.length}</span>
                  <Help label="organization gateways">
                    Each cap covers all {project} connections using that gateway account. Prices and routes are examples.
                  </Help>
                </h2>
                <Button variant="outline" size="sm" onClick={() => organization()}>
                  <Building2 />
                  OpenSana
                </Button>
              </div>
              {allowed.length ? (
                <div className={group}>
                  {allowed.map((a) => {
                    const count = items.filter((c) => c.gateway === a.id).length;
                    return (
                      <button key={a.id} onClick={() => organization(a.id)} className={cn(actionable, "py-2.5")}>
                        <Mark name={a.provider} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{a.name}</span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {a.provider} · {count} {count === 1 ? "connection" : "connections"}
                          </span>
                          <span className="text-xs text-muted-foreground sm:hidden">
                            ${a.spend.toFixed(2)} / ${a.limit}
                          </span>
                        </span>
                        <span className="hidden w-44 pr-8 sm:block">
                          <Budget account={a} />
                        </span>
                        <span className="sm:w-24">
                          <Status value={health(a)} />
                        </span>
                        <ChevronRight className="size-4 text-muted-foreground" />
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className={muted}>No gateway accounts. Native connections work without one.</p>
              )}
            </section>
          </>
        )}
      </div>
      {catalog &&
        (error ? (
          <Panel title="Add connection" subtitle={project + " project"} close={close}>
            <p>Couldn’t load services. Existing connections are unaffected.</p>
            <Button className="mt-4" variant="outline" onClick={() => fail(false)}>
              Retry
            </Button>
          </Panel>
        ) : (
          <Activity mode={service ? "hidden" : "visible"}>
            <ServicePicker project={project} close={close} items={items} choose={setup} />
          </Activity>
        ))}
      {service && (
        <Setup
          key={service.id}
          service={service}
          project={project}
          accounts={allowed}
          items={items}
          suspended={!!account}
          close={close}
          back={() => {
            setup(undefined);
            browse(true);
          }}
          manage={(a) => {
            if (typeof a === "string") {
              organization();
              manage(a);
            } else organization(a.id);
          }}
          add={(c) => {
            setItems([...records, c]);
            close();
            clear();
            open(c);
          }}
        />
      )}
      {account && (
        <GatewayDetail
          key={typeof account === "string" ? account : account.id}
          value={account}
          locked={!!service}
          items={records}
          accounts={gatewaysList}
          viewer={false}
          close={() => manage(undefined)}
          open={(c) => {
            setup(undefined);
            browse(false);
            open(c);
          }}
          save={(a) => {
            saveGateway(a);
            organization(a.id);
            manage(undefined);
          }}
          remove={() => {
            if (typeof account === "string") return;
            setPastSpend(pastSpend + account.spend);
            setAccounts(gatewaysList.filter((a) => a.id !== account.id));
            setItems(records.map((c) => (c.gateway === account.id ? { ...c, blocked: true, formerGateway: account.name } : c)));
            close();
            clear();
            organization();
          }}
        />
      )}
    </main>
  );
}
