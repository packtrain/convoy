"use client";

import {
  ArrowLeft,
  ArrowUpRight,
  Building2,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  ChevronLeft,
  Folder,
  Grid2X2,
  LockKeyhole,
  Plus,
  RotateCcw,
  RefreshCw,
  BookOpen,
  Ellipsis,
  UserRound,
  Unplug,
} from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AppLink, appRoute } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { initial, projects, services, type Connection, type Provider } from "../connectors/fixtures";
import {Catalog, RepositoryPicker, Icon, SearchBox, matches, toggle} from "../connectors/pickers";

const examples: [Provider, string, number, string[]][] = [
  ["GitHub", "Public docs", 3, ["Convoy", "Website", "Documentation"]],
  ["Linear", "Product backlog", 0, ["Convoy", "Desktop", "Mobile"]],
  ["Figma", "Design library", 0, ["Design system", "Website"]],
  ["Google Analytics", "Web traffic", 0, ["Growth", "Website"]],
  ["Slack", "Support desk", 2, ["Support", "Customer success"]],
  ["HubSpot", "Partner deals", 1, ["Partnerships", "Sales"]],
  ["Google Search Console", "Search traffic", 1, ["Documentation", "Growth"]],
  ["Google Drive", "Research", 2, ["Growth", "Convoy"]],
  ["GitHub", "Desktop app", 2, ["Desktop", "Platform"]],
];
const demo: Connection[] = [
  ...initial,
  ...examples.map(([provider, name, index, sharing]) => ({
    id: name,
    provider,
    name,
    account: services[provider].accounts[0],
    resources: [services[provider].resources[index]],
    sharing,
  })),
];

function AccessMatrix({
  accounts,
  open,
  update,
}: {
  accounts: Connection[];
  open: (item: Connection) => void;
  update: (item: Connection) => void;
}) {
  const [query, setQuery] = useState("");
  const rows = projects.filter((project) => matches(project, query));
  const [filter, setFilter] = useState("");
  const [start, setStart] = useState(0);
  const results = accounts.filter((item) => matches(`${item.provider} ${item.name} ${item.account}`, filter));
  const columns = results.slice(start, start + 4);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SearchBox label="Find a project" value={query} change={setQuery} />
        <SearchBox
          label="Find a connection"
          value={filter}
          change={(value) => {
            setFilter(value);
            setStart(0);
          }}
        />
        <div className="ml-auto flex items-center gap-2 text-xs tabular-nums">
          {results.length ? `${start + 1}–${start + columns.length} of ${results.length} connections` : "No matching connections"}
          <Button aria-label="Previous connections" variant="outline" size="icon-sm" disabled={!start} onClick={() => setStart(start - 4)}>
            <ChevronLeft />
          </Button>
          <Button
            aria-label="Next connections"
            variant="outline"
            size="icon-sm"
            disabled={start + 4 >= results.length}
            onClick={() => setStart(start + 4)}
          >
            <ChevronRight />
          </Button>
        </div>
      </div>
      <div key={`${start}-${filter}`} className="min-h-0 overflow-auto rounded-xl border">
        <table className="w-full border-separate border-spacing-0 text-left text-sm">
          <thead className="sticky top-0 z-20 bg-background">
            <tr>
              <th className="sticky left-0 z-10 min-w-36 border-b bg-background p-4 font-medium sm:min-w-56">
                Projects <span className="ml-1 text-muted-foreground">{rows.length}</span>
              </th>
              {columns.map((item) => (
                <th key={item.id} className="min-w-24 border-b border-l p-2 font-medium sm:min-w-44 sm:p-3">
                  <button
                    className="mx-auto flex cursor-pointer items-center gap-2 text-left hover:underline max-sm:flex-col max-sm:text-center max-sm:text-xs"
                    onClick={() => open(item)}
                  >
                    <Icon provider={item.provider} />
                    <span>
                      <span className="block text-xs font-normal text-muted-foreground max-sm:hidden">{item.provider}</span>
                      {item.name}
                    </span>
                    <ArrowUpRight className="size-3.5 text-muted-foreground max-sm:hidden" />
                  </button>
                </th>
              ))}
            </tr>
            <tr className="bg-muted">
              <th className="sticky left-0 border-b bg-muted px-4 py-3 font-medium">
                All projects<span className="block text-xs font-normal text-muted-foreground">Includes future projects</span>
              </th>
              {columns.map((item) => (
                <th key={item.id} className="border-b border-l text-center">
                  <Switch
                    aria-label={`All projects for ${item.name}`}
                    checked={item.sharing === "all"}
                    onCheckedChange={(all) => update({ ...item, sharing: all ? "all" : [...projects] })}
                  />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((project) => (
              <tr key={project} className="group hover:bg-muted/40">
                <td className="sticky left-0 z-10 border-b bg-background px-4 py-3 group-last:border-0 group-hover:bg-muted">
                  <span className="flex items-center gap-2">
                    <Folder className="size-4 shrink-0 text-muted-foreground" />
                    {project}
                  </span>
                </td>
                {columns.map((item) => {
                  const grants = item.sharing;
                  return (
                    <td key={item.id} className="border-b border-l text-center group-last:border-b-0">
                      {grants === "all" ? (
                        <span className="inline-flex items-center gap-1 text-xs text-success">
                          <Check className="size-3.5" />
                          All
                        </span>
                      ) : (
                        <Checkbox
                          className="mx-auto cursor-pointer border-muted-foreground/40"
                          aria-label={`${item.name} in ${project}`}
                          checked={grants?.includes(project)}
                          onCheckedChange={() => update({ ...item, sharing: toggle(grants ?? [], project) })}
                        />
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <p className="p-8 text-center text-muted-foreground">No matching projects</p>}
      </div>
    </div>
  );
}

function EmptyConnections({ view, connect }: { view: string; connect: () => void }) {
  const copy: Record<string, [string, string]> = {
    personal: [
      "No personal connections",
      "Link GitHub to comment, review and merge as yourself in OpenSana. Only you can use this account.",
    ],
    project: ["No connections in Convoy", "Connect a service for this project or ask an OpenSana admin to share one."],
    workspace: ["No organization connections", "Connect a service once, then choose which OpenSana projects can use it."],
    matrix: ["No connections to share", "Add an organization connection to manage project access here."],
  };
  return (
    <div className="flex flex-1 flex-col items-center justify-center overflow-auto pb-12 text-center">
      <div className="mb-5 flex items-center -space-x-1.5">
        {view !== "personal" && (
          <div className="-rotate-12">
            <Icon provider="Slack" />
          </div>
        )}
        <div className="relative z-10 rounded-xl bg-background">
          <Icon provider="GitHub" large />
        </div>
        {view !== "personal" && (
          <div className="rotate-12">
            <Icon provider="Google Analytics" />
          </div>
        )}
      </div>
      <h2 className="text-base font-semibold">{copy[view][0]}</h2>
      <p className="mt-1 mb-5 max-w-xs text-muted-foreground">{copy[view][1]}</p>
      <Button size="sm" onClick={connect}>
        <Plus />
        {view === "personal" ? "Connect GitHub" : "Add connection"}
      </Button>
    </div>
  );
}

function Personal({ linked, change }: { linked: boolean; change: (next: boolean) => void }) {
  const [confirm, setConfirm] = useState(false);
  if (!linked)
    return (
      <section className="mx-auto flex w-full max-w-2xl flex-1 flex-col">
        <h1 className="text-xl font-semibold tracking-tight">Personal connections</h1>
        <EmptyConnections view="personal" connect={() => change(true)} />
      </section>
    );
  return (
    <section className="mx-auto w-full max-w-2xl overflow-auto">
      <h1 className="text-xl font-semibold tracking-tight">Personal connections</h1>
      <p className="mt-2 text-muted-foreground">Only you can use these accounts. You can link a different account in each organization.</p>
      <div className="mt-8 flex items-center gap-3 border-b pb-4">
        <Icon provider="GitHub" large />
        <div>
          <h2 className="text-base font-semibold">GitHub</h2>
          <p className="text-muted-foreground">Comment, review and merge with your own GitHub permissions.</p>
        </div>
      </div>
      <div className="flex items-center gap-3 border-b py-5">
        <Building2 className="size-4 text-muted-foreground" />
        <div className="flex-1">
          <h3 className="font-medium">OpenSana</h3>
          <p className="text-muted-foreground">{linked ? "Connected as @pavlo" : "Not connected"}</p>
        </div>
        {!confirm && (
          <Button size="sm" variant="outline" onClick={() => (linked ? setConfirm(true) : change(true))}>
            {linked ? "Disconnect" : "Connect GitHub"}
          </Button>
        )}
      </div>
      {confirm && (
        <div className="flex flex-wrap items-center gap-2 py-4">
          <p className="min-w-48 flex-1">Disconnect @pavlo? Project repositories will keep syncing.</p>
          <Button size="sm" variant="outline" onClick={() => setConfirm(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="destructive"
            onClick={() => {
              change(false);
              setConfirm(false);
            }}
          >
            Disconnect
          </Button>
        </div>
      )}
    </section>
  );
}

type DemoConnection = Connection & { authorized?: string[] };

function Editor({
  linked,
  personal,
  inherited,
  item,
  update,
  remove,
  back,
}: {
  inherited: boolean;
  linked: boolean;
  personal: () => void;
  item: DemoConnection;
  update: (next: DemoConnection) => void;
  remove: () => void;
  back: () => void;
}) {
  const [section, setSection] = useState("resources");
  const [query, setQuery] = useState("");
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const service = services[item.provider];
  const github = item.provider === "GitHub";
  const organization = !inherited && item.sharing !== null;
  const [pending, setPending] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [synced, setSynced] = useState(false);
  const repositories = github && inherited ? item.resources.filter((repo) => item.authorized?.includes(repo)) : item.resources;
  const all = item.sharing === "all";
  const tools = service.tools.filter(
    (tool) => !item.disabledTools?.includes(tool) && !(inherited && item.projectDisabledTools?.includes(tool))
  );
  const sections = [
    { key: "resources", label: service.resource, options: inherited ? item.resources : service.resources, selected: repositories },
    { key: "tools", label: "Agent tools", options: service.tools, selected: tools },
    ...(item.sharing === null || inherited
      ? []
      : [{ key: "sharing", label: "Project access", options: projects, selected: item.sharing === "all" ? projects : item.sharing }]),
  ];
  const current = sections.find((entry) => entry.key === section) ?? sections[0];
  const options = current.options.filter((option) => matches(option, query) && (!selectedOnly || current.selected.includes(option)));
  function change(option: string) {
    if (inherited) update({ ...item, projectDisabledTools: toggle(item.projectDisabledTools ?? [], option) });
    else if (section === "tools") update({ ...item, disabledTools: toggle(item.disabledTools ?? [], option) });
    else if (section === "sharing") update({ ...item, sharing: toggle(current.selected, option) });
    else update({ ...item, resources: toggle(item.resources, option) });
  }
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col">
      <Button variant="ghost" size="sm" className="mb-3 self-start md:hidden" onClick={back}>
        <ArrowLeft />
        Connections
      </Button>
      <div className="flex items-center gap-3">
        <Icon provider={item.provider} large />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-lg font-semibold tracking-tight">{item.name}</h2>
          <p className="truncate text-muted-foreground">
            {github ? "GitHub App" : item.provider} · {item.account}
          </p>
        </div>
        {!inherited && !confirm && item.expired && (
          <ButtonGroup>
            <Button variant="secondary" size="sm" onClick={() => update({ ...item, expired: false })}>
              Reconnect
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="secondary"
                  size="icon-sm"
                  aria-label="More actions"
                  className="h-auto w-7 shadow-[-1px_0_var(--background)]"
                >
                  <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-0 w-28 p-0.5">
                <DropdownMenuItem className="justify-center text-xs" variant="destructive" onSelect={() => setConfirm(true)}>
                  <Unplug className="size-3.5" />
                  Disconnect
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </ButtonGroup>
        )}
        {!inherited && !confirm && !item.expired && (
          <Button variant="outline" size="sm" onClick={() => setConfirm(true)}>
            <Unplug />
            Disconnect
          </Button>
        )}
      </div>
      {confirm && (
        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-lg border border-destructive/30 p-3">
          <p className="min-w-40 flex-1 text-sm">
            Disconnect {item.name}?{" "}
            {github &&
              (organization
                ? "Projects will lose access to this installation."
                : "Sync stops. Convoy keeps imported data for 30 days. Personal accounts are unaffected.")}
          </p>
          <Button size="sm" variant="outline" onClick={() => setConfirm(false)}>
            Cancel
          </Button>
          <Button size="sm" variant="destructive" onClick={remove}>
            Disconnect
          </Button>
        </div>
      )}
      {item.expired && !confirm && (
        <div className="mt-4 flex items-center gap-2 text-sm text-warning">
          <CircleAlert className="size-4" />
          Authorization expired
        </div>
      )}
      {inherited && (
        <p className="mt-4 flex items-center gap-2 rounded-lg bg-muted p-3 text-xs">
          <LockKeyhole className="size-4 shrink-0" />
          {github
            ? "OpenSana manages this installation. Select repositories for Convoy."
            : "Shared by OpenSana. You can limit agent tools for Convoy only."}
        </p>
      )}
      <Tabs
        className="mt-5 min-h-0 flex-1 gap-0"
        value={section}
        onValueChange={(value) => {
          setSection(value);
          setQuery("");
          setSelectedOnly(false);
          setPending(null);
        }}
      >
        <TabsList variant="underline" aria-label="Connection settings" className="shrink-0 overflow-x-auto">
          {sections.map((entry) => (
            <TabsTrigger key={entry.key} value={entry.key} className="max-sm:text-xs">
              {entry.label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent key={section} value={section} className="min-h-0 overflow-y-auto">
          {github && section === "resources" && (
            <div className="mt-4 border-b pb-4">
              {picking && (
                <RepositoryPicker
                  account={item.account}
                  available={inherited ? item.resources : service.resources}
                  connected={repositories}
                  organization={organization}
                  inherited={inherited}
                  cancel={() => setPicking(false)}
                  save={(selection) => {
                    update({ ...item, [inherited ? "authorized" : "resources"]: selection });
                    setPicking(false);
                    setPending(null);
                    setQuery("");
                    setSynced(true);
                  }}
                />
              )}
              {repositories.length ? (
                <>
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-medium">
                      {organization ? "Available" : "Connected"} repositories{" "}
                      <span className="ml-1 text-muted-foreground">{repositories.length}</span>
                    </h3>
                    <Button size="sm" variant="outline" onClick={() => setPicking(true)}>
                      <Plus />
                      Choose repositories
                    </Button>
                  </div>
                  {repositories.length > 6 && <SearchBox label="Search repositories" value={query} change={setQuery} />}
                  <div className="divide-y rounded-lg border">
                    {repositories
                      .filter((repo) => matches(repo, query))
                      .map((repo) => (
                        <div key={repo} className="px-3 py-2">
                          <div className="flex items-center gap-2">
                            <BookOpen className="size-4 shrink-0 text-muted-foreground" />
                            <span className="min-w-0 flex-1 truncate">
                              <span className="text-muted-foreground">{item.account}/</span>
                              <span className="font-medium">{repo}</span>
                            </span>
                            <Check className="size-3.5 text-success" />
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button size="icon-sm" variant="ghost" aria-label={`Manage ${repo}`}>
                                  <Ellipsis />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" className="w-max p-0.5">
                                <DropdownMenuItem className="text-xs" variant="destructive" onSelect={() => setPending(repo)}>
                                  {organization ? "Revoke access" : "Disconnect repository"}
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                          {pending === repo && (
                            <div className="mt-2 flex flex-wrap items-center justify-end gap-2 rounded-md bg-muted p-2 text-xs">
                              <span className="mr-auto">
                                {organization
                                  ? "Projects using this repository will lose access."
                                  : "Stop syncing this repository for Convoy?"}
                              </span>
                              <Button size="sm" variant="outline" onClick={() => setPending(null)}>
                                Cancel
                              </Button>
                              <Button
                                size="sm"
                                variant="destructive"
                                onClick={() => {
                                  update({ ...item, [inherited ? "authorized" : "resources"]: toggle(repositories, repo) });
                                  setPending(null);
                                  setQuery("");
                                }}
                              >
                                {organization ? "Revoke" : "Disconnect"}
                              </Button>
                            </div>
                          )}
                        </div>
                      ))}
                    {!repositories.some((repo) => matches(repo, query)) && (
                      <p className="py-5 text-center text-muted-foreground">No matching repositories</p>
                    )}
                    {!organization && (
                      <div
                        className="flex items-center justify-between bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground"
                        role="status"
                      >
                        <span className="flex items-center gap-2">
                          <span className="size-1.5 rounded-full bg-success" />
                          {synced ? "Synced just now" : "Last synced 2 minutes ago"}
                        </span>
                        <Button size="sm" variant="ghost" onClick={() => setSynced(true)}>
                          <RefreshCw />
                          Sync now
                        </Button>
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center">
                  <BookOpen className="mb-1 size-5 text-muted-foreground" />
                  <h3 className="font-medium">{organization ? "No repositories shared" : "No repositories connected"}</h3>
                  <p className="mb-2 max-w-xs text-muted-foreground">
                    {organization
                      ? "Choose which repositories projects can request."
                      : "Choose repositories to see their issues and pull requests in Convoy."}
                  </p>
                  <Button size="sm" variant="outline" onClick={() => setPicking(true)}>
                    <Plus />
                    Choose repositories
                  </Button>
                </div>
              )}
              <p className="mt-3 flex gap-2 text-xs text-muted-foreground">
                <LockKeyhole className="size-3.5 shrink-0" />
                {organization
                  ? "Project admins must authorize each repository before syncing."
                  : "Everyone in Convoy can read connected repositories’ issues and pull requests. Only project admins can manage access."}
              </p>
            </div>
          )}
          {github && section === "sharing" && (
            <p className="mt-4 text-muted-foreground">
              Sharing lets project admins request repositories. Each repository still requires GitHub admin approval.
            </p>
          )}
          {section === "sharing" && (
            <label className="mt-4 flex cursor-pointer items-center justify-between gap-3">
              All current and future projects
              <Switch checked={all} onCheckedChange={(checked) => update({ ...item, sharing: checked ? "all" : [...projects] })} />
            </label>
          )}
          {!(github && section === "resources") && (
            <>
              <div className="my-4 flex items-center justify-between gap-2">
                <SearchBox label={`Search ${current.label.toLowerCase()}`} value={query} change={setQuery} />
                <Button
                  size="sm"
                  variant={selectedOnly ? "secondary" : "ghost"}
                  aria-pressed={selectedOnly}
                  onClick={() => setSelectedOnly(!selectedOnly)}
                >
                  {selectedOnly && <Check />}Selected only
                </Button>
              </div>
              <div>
                <div className="divide-y border-y">
                  {options.map((option) => (
                    <label key={option} className="flex min-h-11 cursor-pointer items-center gap-3 px-2 py-2 hover:bg-muted/40">
                      {section === "tools" ? (
                        <>
                          {option}
                          <Switch
                            disabled={inherited && item.disabledTools?.includes(option)}
                            className="ml-auto"
                            checked={tools.includes(option)}
                            onCheckedChange={() => change(option)}
                          />
                        </>
                      ) : (
                        <>
                          <Checkbox
                            disabled={
                              inherited ||
                              (section === "sharing" && all) ||
                              (section === "resources" && item.resources.length === 1 && item.resources.includes(option))
                            }
                            checked={current.selected.includes(option)}
                            onCheckedChange={() => change(option)}
                          />
                          {option}
                        </>
                      )}
                    </label>
                  ))}
                </div>
                {!options.length && (
                  <p className="py-8 text-center text-muted-foreground">
                    {query ? "No matches" : `No ${current.label.toLowerCase()} selected`}
                  </p>
                )}
              </div>
            </>
          )}
          {github && !organization && section === "resources" && (
            <div className="flex items-center justify-between gap-3 pt-5">
              <div>
                <h3 className="font-medium">Your GitHub account</h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  {linked ? "Comments and reviews appear as @pavlo." : "Link your account to comment and review."}
                </p>
              </div>
              <Button size="sm" variant="outline" onClick={personal}>
                {linked ? "Manage" : "Link account"}
                <ChevronRight />
              </Button>
            </div>
          )}
        </TabsContent>
      </Tabs>
    </section>
  );
}

export default function ConnectorLayouts() {
  const [accounts, setAccounts] = useState<DemoConnection[]>(demo);
  const [linked, setLinked] = useState(true);
  const [catalog, setCatalog] = useState(false);
  const [view, setView] = useState("project");
  const [active, setActive] = useState("repo");
  const [detail, setDetail] = useState(false);
  const [query, setQuery] = useState("");
  const org = accounts.filter((item) => item.sharing !== null);
  const project = view === "project";
  const visible = project
    ? accounts.filter((item) => item.sharing === null || item.sharing === "all" || item.sharing.includes("Convoy"))
    : org;
  const selected = visible.find((item) => item.id === active) ?? visible[0];
  const [previousGrants, setPreviousGrants] = useState<Record<string, string[]>>({});
  function update(next: DemoConnection) {
    const previous = accounts.find((item) => item.id === next.id)?.sharing;
    if (next.sharing === "all" && Array.isArray(previous)) setPreviousGrants({ ...previousGrants, [next.id]: previous });
    const restored = previous === "all" && Array.isArray(next.sharing) ? previousGrants[next.id] : undefined;
    const sharing = restored ?? next.sharing;
    const authorized =
      sharing === "all" || sharing?.includes("Convoy") ? next.authorized?.filter((repo) => next.resources.includes(repo)) : undefined;
    setAccounts(accounts.map((item) => (item.id === next.id ? { ...next, sharing, authorized } : item)));
  }
  function open(item: Connection) {
    setActive(item.id);
    setDetail(true);
    setCatalog(false);
    if (!project) setView("workspace");
    setQuery("");
  }
  const filtered = visible.filter((item) => matches(`${item.name} ${item.provider} ${item.account}`, query));
  const matrix = view === "matrix";
  return (
    <main className="flex h-dvh flex-col bg-background text-sm text-foreground">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-2 sm:px-6">
        <AppLink href={appRoute.playground()} className="flex items-center gap-2 text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" />
          Playground
        </AppLink>
        <Tabs
          className="max-md:order-last max-md:w-full max-md:overflow-x-auto"
          value={view}
          onValueChange={(value) => {
            setView(value);
            setActive(value === "project" ? "repo" : "Public docs");
            setQuery("");
            setCatalog(false);
            setDetail(false);
          }}
        >
          <TabsList className="min-w-full sm:min-w-fit max-sm:[&>button]:px-1 max-sm:[&>button]:text-xs">
            <TabsTrigger value="workspace">
              <Building2 className="max-sm:hidden" />
              Organization
            </TabsTrigger>
            <TabsTrigger value="project">
              <Folder className="max-sm:hidden" />
              Project
            </TabsTrigger>
            <TabsTrigger value="personal">
              <UserRound className="max-sm:hidden" />
              Personal
            </TabsTrigger>
            <TabsTrigger value="matrix">
              <Grid2X2 className="max-sm:hidden" />
              Access matrix
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="flex items-center gap-3">
          <AppLink
            href={appRoute.playgroundDemo("connectors")}
            className="flex items-center gap-1 text-muted-foreground hover:text-foreground"
          >
            Original <ArrowUpRight className="size-3.5" />
          </AppLink>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setAccounts([]);
              setLinked(false);
              setQuery("");
              setDetail(false);
              setPreviousGrants({});
            }}
          >
            Empty demo
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Reset demo"
            onClick={() => {
              setAccounts(demo);
              setCatalog(false);
              setPreviousGrants({});
              setActive("repo");
              setLinked(true);
              setQuery("");
              setDetail(false);
              setView("project");
            }}
          >
            <RotateCcw />
          </Button>
        </div>
      </header>
      <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col px-4 py-4 sm:px-8 sm:py-8">
        {catalog && (
          <Catalog
            org={!project}
            accounts={project ? accounts.filter((item) => item.sharing === null) : org}
            back={() => setCatalog(false)}
            add={(item) => {
              setAccounts([...accounts, item]);
              open(item);
            }}
          />
        )}
        {view === "personal" ? (
          <Personal linked={linked} change={setLinked} />
        ) : (
          <>
            <div className={cn("mb-6 flex items-center justify-between gap-4", detail && "max-md:hidden")}>
              <h1 className="text-lg font-semibold tracking-tight sm:text-xl">
                {matrix ? "Project access" : project ? "Convoy connections" : "OpenSana connections"}
              </h1>
              {!!visible.length && (
                <Button size="sm" onClick={() => setCatalog(true)}>
                  <Plus />
                  Add connection
                </Button>
              )}
            </div>
            {!visible.length ? (
              <EmptyConnections view={view} connect={() => setCatalog(true)} />
            ) : matrix ? (
              <AccessMatrix accounts={org} open={open} update={update} />
            ) : (
              <div className="flex min-h-0 flex-1 gap-7 lg:gap-10">
                <aside className={cn("w-full overflow-y-auto md:w-72 md:shrink-0 md:border-r md:pr-5 lg:w-80", detail && "max-md:hidden")}>
                  <SearchBox label="Find a connection" value={query} change={setQuery} />
                  {[false, true].map((shared) => {
                    const items = filtered.filter((item) => (item.sharing !== null) === shared);
                    return (
                      items.length > 0 && (
                        <section key={String(shared)} className="mt-6 space-y-1">
                          <h2 className="mb-2 flex items-center gap-2 px-2 text-xs font-medium text-muted-foreground">
                            {shared ? <Building2 className="size-3.5" /> : <Folder className="size-3.5" />}
                            {shared ? (project ? "Shared by OpenSana" : "Organization connections") : "Project connections"}
                            <span>{items.length}</span>
                          </h2>
                          {items.map((item) => (
                            <button
                              key={item.id}
                              onClick={() => open(item)}
                              className={cn(
                                "flex w-full cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2.5 text-left hover:bg-muted/60",
                                item.id === selected?.id && "md:bg-muted"
                              )}
                            >
                              <Icon provider={item.provider} />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate font-medium">{item.name}</span>
                                <span className="block truncate text-xs text-muted-foreground">{item.provider}</span>
                              </span>
                              {item.expired ? (
                                <CircleAlert aria-label="Expired" className="size-4 text-warning" />
                              ) : (
                                <ChevronRight className="size-3.5 text-muted-foreground" />
                              )}
                            </button>
                          ))}
                        </section>
                      )
                    );
                  })}
                  {!filtered.length && <p className="py-6 text-center text-muted-foreground">No connections found</p>}
                </aside>
                {selected && (
                  <div className={cn("flex min-w-0 flex-1", !detail && "max-md:hidden")}>
                    <Editor
                      linked={linked}
                      personal={() => setView("personal")}
                      key={`${view}-${selected.id}`}
                      inherited={project && selected.sharing !== null}
                      item={selected}
                      update={update}
                      back={() => setDetail(false)}
                      remove={() => {
                        setAccounts(accounts.filter((item) => item.id !== selected.id));
                        setDetail(false);
                      }}
                    />
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}
