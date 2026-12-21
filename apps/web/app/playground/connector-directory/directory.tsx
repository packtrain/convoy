"use client";

import { useState, useSyncExternalStore, type ReactNode } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Bot,
  Building2,
  Check,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  Ellipsis,
  Folder,
  Layers,
  LockKeyhole,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Unplug,
  UserRound,
  Zap,
} from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle, DrawerTrigger } from "@/components/ui/drawer";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useIsMobile } from "@/hooks/browser/use-mobile";
import { AppLink, appRoute } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { initial, providers, services, type Connection, type Provider } from "../connectors/fixtures";
import { Catalog, RepositoryPicker, SearchBox, matches, toggle } from "../connectors/pickers";

type Account = Connection & {
  project?: string;
  connectedBy?: string;

  paused?: string[];
  history?: string[];
  automations?: string[];
  usage?: { operation: string; when: string; thread?: { id: string; title: string }; agent?: string }[];
};
const reviewThread = { id: "review", title: "Enterprise pipeline review" };
const accounts: Account[] = [
  {
    ...initial[2],
    automations: ["Review incoming pull requests", "Triage new issues"],
    usage: [{ operation: "Synced pull requests", when: "2 min ago" }],
  },
  { id: "labs", name: "Experiments", provider: "GitHub", account: "convoy-labs", resources: ["cli"], sharing: null },
  {
    ...initial[5],
    account: "OpenSana · 482901",
    resources: ["New business", "Partnerships", "Renewals"],
    sharing: null,
    automations: ["Investigate new enterprise deals", "Weekly sales report"],
    paused: ["Weekly sales report"],
    usage: [
      { operation: "Listed deals", agent: "Sales assistant", thread: reviewThread, when: "8 min ago" },
      { operation: "Read company", thread: { id: "research", title: "Research Acme" }, when: "3 hr ago" },
      { operation: "Read deal", agent: "Sales assistant", thread: reviewThread, when: "Yesterday" },
    ],
  },
  {
    id: "sandbox",
    name: "Sales sandbox",
    provider: "HubSpot",
    account: "Convoy Partners · 107253",
    resources: ["Inbound leads"],
    sharing: null,
  },
  {
    id: "linear",
    name: "Product backlog",
    provider: "Linear",
    account: "OpenSana",
    resources: ["Product", "Engineering"],
    sharing: null,

    automations: ["Investigate urgent issues"],
  },
  { ...initial[1], usage: [{ operation: "Read report", thread: { id: "traffic", title: "Traffic trends" }, when: "1 hr ago" }] },
  initial[0],
  initial[3],
  { ...initial[4], sharing: null },
  {
    id: "public",
    name: "Public docs",
    provider: "GitHub",
    account: "opensana",
    resources: ["docs", "cli"],
    project: "Docs",
    connectedBy: "Alex",
    sharing: null,
  },
  { ...initial[6], project: "Website", connectedBy: "Anna", sharing: null },
  {
    ...initial[0],
    id: "site",
    name: "Website traffic",
    project: "Website",
    connectedBy: "Alex",
    usage: [{ operation: "Read report", when: "12 days ago" }],
  },
];
const colors: Record<Provider, string> = {
  GitHub: "#8197b7",
  HubSpot: "#ff784b",
  Linear: "#7775fa",
  Slack: "#b866ac",
  Figma: "#9667ef",
  "Google Analytics": "#efa21d",
  "Google Drive": "#2cb681",
  "Google Search Console": "#4285f4",
};
const group = "divide-y overflow-hidden rounded-xl border";
const row = "flex items-center gap-3 px-4 py-3";
const overviewGrid = "sm:grid sm:grid-cols-[minmax(0,1fr)_8rem_7rem_6rem] sm:gap-3";
const heading = "mb-3 flex items-center justify-between gap-2 font-medium";

function subscribe(change: () => void) {
  window.addEventListener("hashchange", change);
  return () => window.removeEventListener("hashchange", change);
}
function destination(scope: string, id = "") {
  return `#${scope}/${id}`;
}

function Detail({
  item,

  tab,
  setTab,
  linked,
  link,
  back,
  switcher,
  update,
  remove,
}: {
  item: Account;

  tab: string;
  setTab: (name: string) => void;
  linked: boolean;
  link: (value: boolean) => void;
  back: () => void;
  switcher: ReactNode;
  update: (item: Account) => void;
  remove: () => void;
}) {
  const [dialog, show] = useState("");
  const [name, rename] = useState(item.name);
  const [query, search] = useState("");
  const [refreshed, refresh] = useState(false);

  const provider = item.provider;
  const github = provider === "GitHub";
  const service = services[provider];
  const selected = item.resources;
  const available = service.resources;

  const tabs = [
    service.resource,

    ...(!github ? ["Agent tools"] : []),
    ...(item.automations || ["GitHub", "HubSpot", "Linear", "Slack"].includes(provider) ? ["Automations"] : []),
    "Activity",
  ];
  const active = tabs.includes(tab) ? tab : tabs[0];
  const disabled = item.disabledTools;
  const automations = (item.automations ?? []).filter((value) => !item.paused?.includes(value));
  const tools = service.tools.filter((tool) => !tool.startsWith("Watch"));
  const usage = item.usage ?? [];
  const threads = new Set(usage.flatMap((event) => (event.thread ? [event.thread.id] : []))).size;
  function change(patch: Partial<Account>, message: string) {
    update({ ...item, ...patch, history: [message, ...(item.history ?? [])] });
    show("");
  }
  function select(next: string[]) {
    change({ resources: next }, `${service.resource} updated · ${next.length} selected`);
  }
  const options = active === "Agent tools" ? tools : active === "Automations" ? (item.automations ?? []) : available;
  const isResource = active === service.resource;

  const filtered = options.filter((option) => matches(option, query));
  return (
    <>
      <nav className="mb-5 flex items-center gap-2 text-xs text-muted-foreground">
        <button className="flex cursor-pointer items-center gap-2 hover:text-foreground" onClick={back}>
          <ArrowLeft className="size-3.5" />
          Connections
        </button>
        <ChevronRight className="size-3" />
        <span className="hidden sm:inline">{provider}</span>
        <ChevronRight className="hidden size-3 sm:block" />
        {switcher}
      </nav>
      <section className="relative flex items-center gap-3 rounded-2xl border p-4 sm:gap-5 sm:p-7">
        <Artwork provider={provider} />
        <div className="relative">
          <Mark provider={provider} large />
        </div>
        <div className="relative min-w-0 flex-1">
          <h1 className="truncate text-lg font-semibold tracking-tight sm:text-2xl">{item.name}</h1>
          <p className="mt-0.5 truncate text-muted-foreground">
            {github ? "GitHub App" : provider} · {item.account}
          </p>
          <div className="mt-2 flex items-center gap-2">
            <Health item={item} />
            <span className="hidden text-xs text-muted-foreground sm:inline">· &nbsp; Connected by Pavlo</span>
          </div>
        </div>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button className="relative self-start bg-background" variant="outline" size="icon-sm" aria-label="Connection actions">
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => show("rename")}>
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
      {item.expired ? (
        <div className="mt-6 flex flex-wrap items-center gap-3 rounded-lg border border-warning/40 bg-warning-soft p-4">
          <p className="min-w-40 flex-1 text-warning-foreground">Access expired. Reconnect to restore access.</p>

          <Button size="sm" onClick={() => change({ expired: false }, "Reconnected account")}>
            Reconnect
          </Button>
        </div>
      ) : (
        <Tabs
          value={active}
          onValueChange={(value) => {
            setTab(value);
            search("");
          }}
          className="mt-5"
        >
          <div className="overflow-x-auto">
            <TabsList variant="underline" className="min-w-max">
              {tabs.map((value) => (
                <TabsTrigger key={value} value={value}>
                  {value}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          <TabsContent value={active} className="mt-5">
            {active === "Activity" ? (
              <>
                <Usage item={item} />
                <h2 className={cn(heading, "mt-7")}>Settings history</h2>
                <div className={group}>
                  {[...(item.history ?? []), `Connected ${item.account}`].map((event, index) => (
                    <div key={index} className={row}>
                      <Check className="size-4 text-success" />
                      {event}
                      <span className="ml-auto text-xs text-muted-foreground">
                        {index === (item.history?.length ?? 0) ? "Setup" : "This session"}
                      </span>
                    </div>
                  ))}
                </div>
              </>
            ) : github && isResource ? (
              <>
                <div className={heading}>
                  <h2>
                    Connected repositories <span className="ml-1 text-muted-foreground">{selected.length}</span>
                  </h2>
                  <Button size="sm" onClick={() => show("repos")}>
                    <Plus />
                    Add repositories
                  </Button>
                </div>
                <div className={group}>
                  {selected.map((repo) => (
                    <div key={repo} className={row}>
                      <BookOpen className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">
                        <span className="text-muted-foreground">{item.account}/</span>
                        <strong className="font-medium">{repo}</strong>
                      </span>
                      {repo !== "docs" && <LockKeyhole className="size-3.5 text-muted-foreground" />}
                      <span className="hidden w-24 items-center gap-1.5 text-xs text-muted-foreground sm:flex">
                        <Check className="size-3.5 text-success" />
                        Synced
                      </span>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button size="icon-sm" variant="ghost" aria-label={`Manage ${repo}`}>
                            <Ellipsis />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem variant="destructive" onSelect={() => show("repo:" + repo)}>
                            <Unplug />
                            Disconnect repository
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  ))}
                  {!selected.length && (
                    <p className="p-8 text-center text-muted-foreground">Add a repository to sync its issues and pull requests.</p>
                  )}
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                  <span className="mr-auto">{refreshed ? "Refreshed just now" : "Last synced 2 minutes ago"}</span>
                  <Button variant="ghost" size="sm" onClick={() => refresh(true)}>
                    <RefreshCw />
                    Refresh
                  </Button>

                  <a
                    className="flex items-center gap-1 hover:text-foreground"
                    href="https://github.com/settings/installations"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Manage on GitHub
                    <ArrowUpRight className="size-3.5" />
                  </a>
                </div>

                <section className="mt-7 border-t pt-6">
                  <h2 className={heading}>Your GitHub account</h2>
                  <div className={cn(row, "rounded-xl border")}>
                    <UserRound className="size-5 shrink-0 text-muted-foreground" />
                    <div className="flex-1">
                      <p className="font-medium">{linked ? "@pavlo" : "No account linked"}</p>
                      <p className="text-xs text-muted-foreground">For comments and reviews in OpenSana. Sync runs separately.</p>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => (linked ? show("personal") : link(true))}>
                      {linked ? "Manage" : "Link GitHub"}
                    </Button>
                  </div>
                </section>
              </>
            ) : (
              <>
                <div className={heading}>
                  <h2>
                    {active === "Agent tools"
                      ? "Allowed operations"
                      : active === "Automations"
                        ? "Automation subscriptions"
                        : provider === "HubSpot"
                          ? "Deal pipelines"
                          : provider === "Linear"
                            ? "Teams in Convoy"
                            : service.resource}
                  </h2>
                  {isResource && (
                    <span className="text-xs text-muted-foreground">
                      {selected.length} of {available.length} selected
                    </span>
                  )}
                </div>
                {options.length > 6 && (
                  <div className="mb-3">
                    <SearchBox label={`Search ${active.toLowerCase()}`} value={query} change={search} />
                  </div>
                )}
                <div className={group}>
                  {filtered.map((option) => {
                    const index = service.resources.indexOf(option);
                    const checked =
                      active === "Agent tools"
                        ? !disabled?.includes(option)
                        : active === "Automations"
                          ? automations.includes(option)
                          : selected.includes(option);

                    return (
                      <label key={option} className={cn(row, "cursor-pointer hover:bg-muted/40")}>
                        {isResource && provider === "HubSpot" ? (
                          <span className="flex w-10 shrink-0 gap-0.5" aria-hidden>
                            {Array.from({ length: 3 + (index % 4) }, (_, stage) => (
                              <span
                                key={stage}
                                className="h-4 flex-1 rounded-sm"
                                style={{ background: colors.HubSpot, opacity: checked ? 1 - stage * 0.13 : 0.25 }}
                              />
                            ))}
                          </span>
                        ) : active === "Automations" ? (
                          <Zap className="size-4 text-muted-foreground" />
                        ) : active === "Agent tools" ? (
                          <Bot className="size-4 text-muted-foreground" />
                        ) : (
                          <Folder className="size-4 text-muted-foreground" />
                        )}
                        <span className="flex-1">
                          {option}
                          {isResource && provider === "HubSpot" && (
                            <span className="mt-0.5 block text-xs text-muted-foreground">
                              {3 + (index % 4)} stages · {["Qualification", "Introduction", "Review"][index % 3]} → Closed
                            </span>
                          )}
                        </span>
                        <Switch
                          checked={checked}
                          onCheckedChange={() => {
                            if (isResource) return select(toggle(selected, option));
                            const patch =
                              active === "Automations"
                                ? { paused: toggle(item.paused ?? [], option) }
                                : { disabledTools: toggle(disabled ?? [], option) };
                            change(patch, `${checked ? "Disabled" : "Enabled"} ${option}`);
                          }}
                        />
                      </label>
                    );
                  })}
                  {!filtered.length && (
                    <p className="p-6 text-center text-muted-foreground">
                      {query
                        ? "No matches."
                        : active === "Automations"
                          ? "No automations use this connection yet."
                          : "No resources available."}
                    </p>
                  )}
                </div>
                {isResource && provider === "Linear" && selected.length > 0 && (
                  <section className="mt-7">
                    <h2 className={heading}>Issue preview</h2>
                    <div className={group}>
                      {service.resources.map(
                        (team, index) =>
                          selected.includes(team) && (
                            <div key={team} className={row}>
                              <CircleDashed className="size-4 shrink-0 text-info" />
                              <span className="text-xs text-muted-foreground">
                                {team.slice(0, 3).toUpperCase()}-{218 - index}
                              </span>
                              {["Improve onboarding for new teams", "Sync pull request statuses", "Update the icon library"][index]}
                            </div>
                          )
                      )}
                    </div>
                  </section>
                )}
              </>
            )}
            {isResource && (
              <>
                {tabs.includes("Automations") && (
                  <section className="mt-7">
                    <h2 className={heading}>Automations</h2>
                    <div className={group}>
                      {item.automations?.map((value) => (
                        <button
                          key={value}
                          className={cn(row, "w-full cursor-pointer text-left hover:bg-muted/50")}
                          onClick={() => {
                            search("");
                            setTab("Automations");
                          }}
                        >
                          <Zap className="size-4 shrink-0 text-muted-foreground" />
                          <span className="flex-1">{value}</span>
                          <span className="text-xs text-muted-foreground">{automations.includes(value) ? "Active" : "Paused"}</span>
                          <ChevronRight className="size-4 text-muted-foreground" />
                        </button>
                      ))}
                      {!item.automations?.length && (
                        <p className="p-4 text-muted-foreground">No automations use this connection yet.</p>
                      )}
                    </div>
                  </section>
                )}
                <Usage item={item} />
              </>
            )}
          </TabsContent>
        </Tabs>
      )}
      {dialog === "repos" ? (
        <RepositoryPicker
          account={item.account}
          available={available}
          connected={selected}
          organization={false}
          inherited={false}
          cancel={() => show("")}
          save={select}
        />
      ) : (
        dialog && (
          <Dialog open onOpenChange={() => show("")}>
            <DialogContent className="sm:max-w-sm">
              <DialogTitle>
                {dialog === "rename"
                  ? "Rename connection"
                  : dialog === "personal"
                    ? "Your GitHub account"
                    : `Disconnect ${dialog === "disconnect" ? item.name : dialog.slice(5)}?`}
              </DialogTitle>
              <DialogDescription>
                {dialog === "rename"
                  ? "The account and its permissions stay the same."
                  : dialog === "personal"
                    ? "Disconnect @pavlo from OpenSana? Repository sync will continue."
                    : dialog === "disconnect"
                      ? `${automations.length} active automation${automations.length === 1 ? "" : "s"} will lose access. ${threads} thread${threads === 1 ? "" : "s"} used this connection in the last 30 days.`
                      : "Sync will stop for this repository only."}
              </DialogDescription>
              {dialog === "rename" && (
                <Input aria-label="Connection name" value={name} onChange={(event) => rename(event.target.value)} />
              )}
              <DialogFooter>
                <Button variant="outline" onClick={() => show("")}>
                  Cancel
                </Button>
                <Button
                  variant={dialog === "rename" ? "default" : "destructive"}
                  disabled={dialog === "rename" && !name.trim()}
                  onClick={() => {
                    if (dialog === "rename") change({ name: name.trim() }, "Renamed connection");
                    else if (dialog === "disconnect") remove();
                    else if (dialog === "personal") {
                      link(false);
                      show("");
                    } else select(selected.filter((repo) => repo !== dialog.slice(5)));
                  }}
                >
                  {dialog === "rename" ? "Save" : "Disconnect"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )
      )}
    </>
  );
}
function Usage({ item }: { item: Account }) {
  return (
    <section className="mt-7">
      <h2 className={heading}>
        Recent activity <span className="text-xs font-normal text-muted-foreground">Last 30 days</span>
      </h2>
      <div className={group}>
        {item.usage?.map((event) => (
          <div key={event.operation + event.when} className={row}>
            <Check className="size-4 shrink-0 text-success" />
            <div className="min-w-0 flex-1">
              {event.operation}
              {event.thread && (
                <p className="truncate text-xs text-muted-foreground">
                  {event.agent && event.agent + " · "}Thread: {event.thread.title}
                </p>
              )}
            </div>
            <span className="text-xs text-muted-foreground">{event.when}</span>
          </div>
        ))}
        {!item.usage?.length && <p className="p-4 text-muted-foreground">No successful activity recorded in the last 30 days.</p>}
      </div>
    </section>
  );
}

function Mark({ provider, large = false }: { provider: Provider; large?: boolean }) {
  return (
    <span
      className={cn(
        "grid shrink-0 place-items-center border bg-background shadow-xs",
        large ? "size-14 rounded-2xl shadow-md ring-4 ring-background/50 sm:size-20 sm:rounded-[22px]" : "size-9 rounded-lg"
      )}
    >
      <svg aria-hidden viewBox="0 0 24 24" className={large ? "size-8 sm:size-12" : "size-5"}>
        {provider === "GitHub" ? (
          <path
            fill="currentColor"
            d="M12 .3a12 12 0 0 0-3.8 23.39c.6.11.82-.26.82-.58v-2.24c-3.34.73-4.04-1.42-4.04-1.42-.55-1.39-1.34-1.76-1.34-1.76-1.09-.74.08-.73.08-.73 1.21.09 1.84 1.24 1.84 1.24 1.07 1.84 2.81 1.31 3.5 1 .11-.78.42-1.31.76-1.61-2.66-.3-5.46-1.33-5.46-5.93 0-1.31.47-2.38 1.24-3.22-.12-.3-.54-1.52.12-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.24 2.88.12 3.18a4.63 4.63 0 0 1 1.24 3.22c0 4.61-2.8 5.62-5.48 5.92.43.37.81 1.1.81 2.22v3.31c0 .32.22.7.83.58A12 12 0 0 0 12 .3Z"
          />
        ) : (
          services[provider].icon
        )}
      </svg>
    </span>
  );
}

function Health({ item }: { item: Account }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1.5 text-xs", item.expired ? "text-warning" : "text-muted-foreground")}>
      <span className={cn("size-1.5 rounded-full", item.expired ? "bg-warning" : "bg-success")} />
      {item.expired ? "Expired" : "Connected"}
    </span>
  );
}

function Artwork({ provider }: { provider: Provider }) {
  const color = colors[provider];
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 overflow-hidden rounded-2xl"
      style={{ background: `linear-gradient(105deg,${color}23,${color}08 49%,${color}20)` }}
    >
      <svg
        className="absolute right-0 top-1/2 hidden -translate-y-1/2 opacity-35 sm:block"
        width="300"
        height="180"
        viewBox="0 0 300 180"
        fill="none"
        stroke={color}
        strokeWidth="1.5"
      >
        {provider === "GitHub" ? (
          <>
            <path d="M46 -10v52q0 16 16 16h60q16 0 16 16v39q0 16 16 16h50q16 0 16 16v45M94 -10v200M138 86h36q16 0 16-16V-10M94 103q0 15-15 15H48q-16 0-16 16v55" />
            {[
              [46, 28],
              [94, 58],
              [94, 152],
              [138, 86],
              [190, 37],
              [220, 158],
              [32, 148],
            ].map(([left, top]) => (
              <circle key={top} cx={left} cy={top} r="5" fill="var(--background)" />
            ))}
          </>
        ) : provider === "HubSpot" ? (
          <>
            <path d="M30 164 106 99 28 31M106 99l72-54v-56M106 99l97 48 73-32M106 99v85" />
            {[
              [30, 164],
              [106, 99],
              [28, 31],
              [178, 45],
              [203, 147],
              [276, 115],
            ].map(([left, top]) => (
              <circle key={top} cx={left} cy={top} r={top === 99 ? 16 : 7} strokeWidth="4" fill="var(--background)" />
            ))}
          </>
        ) : (
          Array.from({ length: 18 }, (_, index) => <path key={index} d={`M${index * 15 - 80} 0l170 180`} />)
        )}
      </svg>
    </div>
  );
}

function Switcher({
  current,
  items,
  choose,
  add,
}: {
  current: Account;
  items: Account[];
  choose: (item: Account) => void;
  add: () => void;
}) {
  const [open, setOpen] = useState(false);
  const isMobile = useIsMobile();
  if (!items.some((item) => item.provider === current.provider && item.id !== current.id))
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
        <CommandInput placeholder={`Search ${current.provider} connections…`} />
        <CommandList className="mt-2">
          <CommandEmpty>No matching connections</CommandEmpty>
          {items
            .filter((item) => item.provider === current.provider)
            .map((item) => (
              <CommandItem
                key={item.id}
                value={`${item.id} ${item.name} ${item.account}`}
                showCheckIcon={false}
                onSelect={() => {
                  setOpen(false);
                  choose(item);
                }}
              >
                <Mark provider={item.provider} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{item.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {item.account} · {item.expired ? "Expired" : "Connected"}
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
        Add another {current.provider} account
      </Button>
    </>
  );
  if (isMobile)
    return (
      <Drawer open={open} onOpenChange={setOpen} direction="bottom">
        <DrawerTrigger asChild>{trigger}</DrawerTrigger>
        <DrawerContent aria-describedby={undefined} className="px-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <DrawerHeader>
            <DrawerTitle>Switch connection</DrawerTitle>
          </DrawerHeader>
          {picker}
        </DrawerContent>
      </Drawer>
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

export default function Directory({ overview = false }: { overview?: boolean }) {
  const [project, selectProject] = useState("All projects");
  const [items, setItems] = useState(accounts);
  const [query, search] = useState("");
  const [service, filter] = useState("All services");
  const [expired, onlyExpired] = useState(false);
  const [catalog, setCatalog] = useState<Provider | "all">();
  const [tab, setTab] = useState("");
  const [linked, link] = useState(true);
  const hash = useSyncExternalStore(
    subscribe,
    () => location.hash,
    () => ""
  );
  const [scope, id] = (hash.slice(1) || (overview ? "org" : "project")).split("/");
  const org = scope === "org";
  const visible = org ? items : items.filter((item) => !item.project);
  const current = !org && visible.find((item) => item.id === id);

  const results = visible.filter(
    (item) =>
      (!org || project === "All projects" || project === (item.project ?? "Convoy")) &&
      matches([item.name, item.provider, org ? (item.connectedBy ?? "Pavlo") : item.account].join(" "), query) &&
      (!expired || item.expired) &&
      (service === "All services" || service === item.provider)
  );
  function clear() {
    selectProject("All projects");
    search("");
    filter("All services");
    onlyExpired(false);
  }
  function navigate(next: string) {
    window.location.assign(next);
    window.scrollTo(0, 0);
  }
  return (
    <main className="min-h-dvh bg-background text-sm text-foreground">
      <header className="flex flex-wrap items-center gap-2 border-b px-4 py-2 text-xs text-muted-foreground sm:px-6">
        <AppLink href={appRoute.playground()} className="flex items-center gap-2 hover:text-foreground">
          <ArrowLeft className="size-4" />
          Playground
        </AppLink>
        <span className="mr-auto">/ &nbsp; Connections V3</span>
        <div className="flex gap-1 rounded-lg bg-muted p-0.5">
          {["project", "org"].map((value) => (
            <Button
              key={value}
              variant="ghost"
              size="sm"
              className="h-7 aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
              aria-pressed={scope === value}
              onClick={() => {
                clear();
                navigate(destination(value));
              }}
            >
              {value === "org" ? <Building2 /> : <Folder />}
              {value === "org" ? "OpenSana" : "Convoy"}
            </Button>
          ))}
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            clear();
            setItems([]);
            navigate(destination(scope));
          }}
        >
          Empty demo
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Reset demo"
          onClick={() => {
            clear();
            setItems(accounts);
            link(true);
            navigate(destination(scope));
          }}
        >
          <RotateCcw />
        </Button>
      </header>
      <div className="mx-auto max-w-4xl px-4 py-6 sm:px-8 sm:py-10">
        {current ? (
          <Detail
            key={hash}
            item={current}
            tab={tab}
            setTab={setTab}
            linked={linked}
            link={link}
            back={() => navigate(destination(scope))}
            switcher={
              <Switcher
                current={current}
                items={visible}
                choose={(item) => navigate(destination(scope, item.id))}
                add={() => setCatalog(current.provider)}
              />
            }
            update={(next) => setItems(items.map((item) => (item.id === next.id ? next : item)))}
            remove={() => {
              setItems(items.filter((item) => item.id !== current.id));
              navigate(destination(scope));
            }}
          />
        ) : (
          <>
            <div className="mb-6 flex items-center justify-between gap-2">
              <div>
                <p className="mb-1 text-xs text-muted-foreground">{org ? "OpenSana · Organization" : "Convoy · Project"}</p>
                <h1 className="text-2xl font-semibold tracking-tight">{org ? "Integrations overview" : "Connections"}</h1>
                {org && (
                  <p className="mt-1 text-muted-foreground">Read-only · Project admins manage connections in project settings.</p>
                )}
              </div>
              {!org && (
                <Button size="sm" onClick={() => setCatalog("all")}>
                  <Plus />
                  Add connection
                </Button>
              )}
            </div>
            {!!visible.length && (
              <div className="flex flex-wrap gap-2">
                <div className="min-w-48 flex-1">
                  <SearchBox label="Search connections" value={query} change={search} />
                </div>
                {org && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="outline">
                        <Folder />
                        {project}
                        <ChevronDown />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                      {["All projects", ...new Set(items.map((item) => item.project ?? "Convoy"))].map((name) => (
                        <DropdownMenuItem key={name} onSelect={() => selectProject(name)}>
                          {name}
                          {name === project && <Check className="ml-auto" />}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline">
                      {service}
                      <ChevronDown />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent>
                    {["All services", ...providers].map((name) => (
                      <DropdownMenuItem key={name} onSelect={() => filter(name)}>
                        {name}
                        {service === name && <Check className="ml-auto" />}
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
            {Array.from(new Set(results.map((item) => item.project ?? "Convoy"))).map((owner) => {
              const list = results.filter((item) => (item.project ?? "Convoy") === owner);
              return (
                <section key={owner} className="mt-7">
                  <div className={cn("mb-2.5 text-xs font-medium text-muted-foreground", org && overviewGrid, org && "sm:pr-[17px]")}>
                    <h2 className="flex items-center gap-2">
                      <Folder className="size-3.5" />
                      {org ? owner : "Project connections"}
                      <span>{list.length}</span>
                    </h2>
                    {org && (
                      <>
                        <span className="hidden sm:block">Connected by</span>
                        <span className="hidden sm:block">Last used</span>
                        <span className="hidden sm:block">Status</span>
                      </>
                    )}
                  </div>
                  <div className={group}>
                    {list.map((item) => {
                      const connectedBy = item.connectedBy ?? "Pavlo";
                      if (org)
                        return (
                          <div key={item.id} className={cn(row, overviewGrid)}>
                            <div className="flex min-w-0 flex-1 items-center gap-3">
                              <Mark provider={item.provider} />
                              <div className="min-w-0 flex-1">
                                <p className="truncate font-medium">{item.name}</p>
                                <p className="text-xs text-muted-foreground">
                                  {item.provider}
                                  <span className="sm:hidden">
                                    {" "}
                                    · {connectedBy} · {item.usage?.[0]?.when ?? "No recent use"}
                                  </span>
                                </p>
                              </div>
                            </div>
                            <span className="hidden items-center gap-2 sm:flex">
                              <Avatar size="sm" aria-hidden>
                                <AvatarFallback>{connectedBy[0]}</AvatarFallback>
                              </Avatar>
                              <span className="truncate">{connectedBy}</span>
                            </span>
                            <span className="hidden text-xs text-muted-foreground sm:block">
                              {item.usage?.[0]?.when ?? "No recent use"}
                            </span>
                            <span>
                              <Health item={item} />
                            </span>
                          </div>
                        );
                      const count = item.resources.length;
                      const label = services[item.provider].resource.toLowerCase();
                      return (
                        <a
                          key={item.id}
                          href={destination(scope, item.id)}
                          onClick={() => {
                            setTab("");
                            window.scrollTo(0, 0);
                          }}
                          className={cn(row, "group py-2.5 hover:bg-muted/60")}
                        >
                          <Mark provider={item.provider} />
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium">{item.name}</div>
                            <div className="truncate text-xs text-muted-foreground">
                              {item.provider} · {item.account}
                            </div>
                          </div>
                          <span className="hidden w-36 text-xs text-muted-foreground sm:block">
                            {count} {count === 1 ? label.replace(/ies$/, "y").replace(/s$/, "") : label}
                          </span>
                          <span className="sm:w-24">
                            <Health item={item} />
                          </span>
                          <ChevronRight className="size-4 text-muted-foreground group-hover:text-foreground" />
                        </a>
                      );
                    })}
                  </div>
                </section>
              );
            })}
            {!results.length && (
              <div className="mt-8 rounded-xl border border-dashed py-16 text-center">
                <Layers className="mx-auto mb-4 text-muted-foreground" />
                <h2 className="font-medium">{visible.length ? "No matching connections" : "No connections yet"}</h2>
                {visible.length ? (
                  <Button variant="link" onClick={clear}>
                    Clear filters
                  </Button>
                ) : (
                  <p className="mt-1 text-muted-foreground">
                    {org ? "Connections will appear here when project admins add them." : "Add a service to use it in Convoy."}
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </div>
      {!org && catalog && (
        <Catalog
          initialProvider={catalog === "all" ? undefined : catalog}
          accounts={visible}
          org={false}
          back={() => setCatalog(undefined)}
          add={(item) => {
            setItems([...items, item]);
            setTab("");
            setCatalog(undefined);
            navigate(destination(scope, item.id));
          }}
        />
      )}
    </main>
  );
}
