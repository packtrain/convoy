"use client";

import { ArrowLeft, Building2, Check, ChevronRight, CircleAlert, Folder, LockKeyhole, Plus, RotateCcw } from "lucide-react";
import { useRef, useState } from "react";

import { SearchInput } from "@/components/custom/search-input";
import { SettingsPageContainer, SettingsPageHeader, SettingsSectionHeader } from "@/components/custom/settings-layout";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { TitledDialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AppLink, appRoute } from "@/lib/navigation";

import { initial, projects, providers, services, type Connection, type Provider } from "./fixtures";

function Logo({ provider }: { provider: Provider }) {
  return (
    <span className="grid size-10 shrink-0 place-items-center rounded-xl border bg-background shadow-xs">
      <svg aria-hidden viewBox="0 0 24 24" className="size-6">
        {services[provider].icon}
      </svg>
    </span>
  );
}

function toggle(values: string[], value: string) {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
}

function Choices({
  label,
  options,
  selected,
  onChange,
  locked,
  tools,
}: {
  label: string;
  options: string[];
  selected: string[];
  onChange: (values: string[]) => void;
  locked?: string[];
  tools?: boolean;
}) {
  const [query, setQuery] = useState("");
  const matches = options.filter((option) => option.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div className="space-y-2">
      {options.length > 6 && (
        <div className="sticky top-9 z-10 bg-background py-1">
          <SearchInput
            aria-label={`Search ${label}`}
            placeholder={`Search ${label.toLowerCase()}…`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            showClearButton={!!query}
            onClear={() => setQuery("")}
          />
        </div>
      )}
      <div className="divide-y rounded-lg border">
        {!matches.length && <p className="p-5 text-center text-muted-foreground">No matching {label.toLowerCase()}</p>}
        {matches.map((option) => (
          <label key={option} className="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-muted/50">
            {tools ? (
              <>
                <span className="mr-auto">{option}</span>
                {locked?.includes(option) && <span className="text-xs text-muted-foreground">Off in OpenSana</span>}
                <Switch
                  disabled={locked?.includes(option)}
                  checked={selected.includes(option)}
                  onCheckedChange={() => onChange(toggle(selected, option))}
                />
              </>
            ) : (
              <>
                <Checkbox checked={selected.includes(option)} onCheckedChange={() => onChange(toggle(selected, option))} />
                {option}
              </>
            )}
          </label>
        ))}
      </div>
    </div>
  );
}

function Catalog({ connections, choose }: { connections: Connection[]; choose: (provider: Provider) => void }) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All");
  const results = providers.filter(
    (provider) =>
      (category === "All" || services[provider].category === category) && provider.toLowerCase().includes(query.toLowerCase().trim())
  );
  return (
    <>
      <SearchInput
        placeholder="Search connectors…"
        aria-label="Search connectors"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        showClearButton={!!query}
        onClear={() => setQuery("")}
      />
      <div className="flex flex-wrap gap-1">
        {["All", ...new Set(providers.map((provider) => services[provider].category))].map((item) => (
          <Button
            key={item}
            size="sm"
            variant={item === category ? "secondary" : "ghost"}
            aria-pressed={category === item}
            onClick={() => setCategory(item)}
          >
            {item}
          </Button>
        ))}
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {results.map((provider) => {
          const count = connections.filter((item) => item.provider === provider).length;
          return (
            <button
              key={provider}
              className="flex cursor-pointer items-center gap-3 rounded-xl border p-3 text-left hover:border-foreground/25 hover:bg-muted/50"
              onClick={() => choose(provider)}
            >
              <Logo provider={provider} />
              <span className="flex-1 text-sm font-medium">
                {provider}
                <span className="block text-xs font-normal text-muted-foreground">
                  {count ? `${count} connected · Add another` : services[provider].category}
                </span>
              </span>
              <Plus className="size-4 text-muted-foreground" />
            </button>
          );
        })}
        {!results.length && <p className="col-span-full py-10 text-center text-sm text-muted-foreground">No matching connectors</p>}
      </div>
    </>
  );
}

function Editor({
  connection,
  inherited,
  save,
  remove,
  back,
  close,
}: {
  connection: Connection;
  inherited: boolean;
  save: (value: Connection) => void;
  remove: () => void;
  back: () => void;
  close: () => void;
}) {
  const [draft, setDraft] = useState(connection);
  const [confirm, setConfirm] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const [selectedProjects, setSelectedProjects] = useState(connection.sharing === "all" ? [] : (connection.sharing ?? []));
  const service = services[draft.provider];
  const adding = !draft.id;
  const disabledKey = inherited ? "projectDisabledTools" : "disabledTools";
  const disabled = draft[disabledKey] ?? [];
  const locked = inherited ? draft.disabledTools : undefined;
  const enabled = service.tools.filter((tool) => !disabled.includes(tool) && !locked?.includes(tool));
  const sharing = inherited ? null : draft.sharing;
  const valid = draft.name.trim() && draft.resources.length;
  if (confirm)
    return (
      <div className="space-y-5 text-sm">
        <p>
          Disconnect <strong>{connection.name}</strong>? Saved workflows and automations using this connection will stop
          {connection.sharing ? " in every project that uses it" : ""}. Other accounts won’t change.
        </p>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => setConfirm(false)}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={remove}>
            Disconnect
          </Button>
        </div>
      </div>
    );
  if (!draft.account)
    return (
      <div className="space-y-4 overflow-y-auto text-sm">
        <Logo provider={draft.provider} />
        <p>Choose a demo account. No data will be sent to {draft.provider}.</p>
        <div className="divide-y rounded-lg border">
          {service.accounts.map((account) => (
            <button
              key={account}
              className="flex w-full cursor-pointer items-center justify-between p-3 hover:bg-muted/50"
              onClick={() => setDraft({ ...draft, account })}
            >
              {account}
              <ChevronRight className="size-4" />
            </button>
          ))}
        </div>
        <Button variant="ghost" onClick={back}>
          <ArrowLeft /> Catalog
        </Button>
      </div>
    );
  return (
    <div className="flex min-h-0 flex-col text-sm has-[[data-slot=tabs-content]_input[placeholder]]:h-[44rem]">
      <div ref={body} className="-mx-4 min-h-0 flex-auto space-y-4 overflow-y-auto overscroll-contain scroll-pt-24 px-4 pb-4">
        <div className="flex items-center gap-3">
          <Logo provider={draft.provider} />
          <div className="min-w-0 flex-1">
            <p className="font-medium">{draft.provider}</p>
            <p className="truncate text-muted-foreground">{draft.account}</p>
          </div>
          {adding ? (
            <Button variant="outline" size="sm" onClick={() => setDraft({ ...connection })}>
              Change
            </Button>
          ) : (
            !inherited && (
              <Button variant="outline" size="sm" onClick={() => save({ ...connection, expired: false })}>
                Reconnect
              </Button>
            )
          )}
        </div>
        {draft.expired && (
          <p className="rounded-lg bg-warning-soft p-3 text-warning">
            Authorization expired. {inherited ? "Ask an organization admin to reconnect." : "Reconnect this account to resume reports."}
          </p>
        )}
        {inherited ? (
          <div className="space-y-2 rounded-lg bg-muted/60 p-3">
            <p className="flex items-center gap-2 font-medium">
              <LockKeyhole className="size-4" />
              Managed by OpenSana
            </p>
            <p className="break-words text-muted-foreground">
              {service.resource}: {draft.resources.join(", ")}
            </p>
          </div>
        ) : (
          <>
            <label className="block space-y-2 font-medium">
              <span>Connection name</span>
              <Input value={draft.name} maxLength={60} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
            </label>
          </>
        )}
        <Tabs defaultValue={inherited ? "tools" : "resources"} onValueChange={() => body.current?.scrollTo(0, 0)}>
          {!inherited ? (
            <TabsList
              aria-label="Connection access"
              variant="underline"
              className="sticky top-0 z-20 bg-background [&_button]:px-2 max-sm:[&_button]:text-xs"
            >
              <TabsTrigger value="resources">
                {service.resource} <span className="text-muted-foreground">{draft.resources.length}</span>
              </TabsTrigger>
              <TabsTrigger value="tools">
                Tools <span className="text-muted-foreground">{enabled.length}</span>
              </TabsTrigger>
              {sharing !== null && (
                <TabsTrigger value="projects">
                  Projects <span className="text-muted-foreground">{sharing === "all" ? "All" : sharing.length}</span>
                </TabsTrigger>
              )}
            </TabsList>
          ) : (
            <h3 className="font-medium">Tools allowed in Convoy</h3>
          )}
          {!inherited && (
            <TabsContent value="resources">
              <Choices
                label={service.resource}
                options={service.resources}
                selected={draft.resources}
                onChange={(resources) => setDraft({ ...draft, resources })}
              />
            </TabsContent>
          )}
          <TabsContent value="tools">
            <Choices
              tools
              label="Tools"
              options={service.tools}
              selected={enabled}
              locked={locked}
              onChange={(selected) =>
                setDraft({
                  ...draft,
                  [disabledKey]: service.tools.filter(
                    (tool) => !selected.includes(tool) && (!locked?.includes(tool) || disabled.includes(tool))
                  ),
                })
              }
            />
          </TabsContent>
          {sharing !== null && (
            <TabsContent value="projects" className="space-y-2">
              <label className="flex items-center justify-between gap-2 py-1">
                All current and future projects
                <Switch
                  checked={sharing === "all"}
                  onCheckedChange={(all) => {
                    if (sharing !== "all") setSelectedProjects(sharing);
                    setDraft({ ...draft, sharing: all ? "all" : selectedProjects });
                  }}
                />
              </label>
              {sharing !== "all" && (
                <Choices label="Projects" options={projects} selected={sharing} onChange={(sharing) => setDraft({ ...draft, sharing })} />
              )}
            </TabsContent>
          )}
        </Tabs>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t pt-4 max-sm:[&_button]:px-2">
        {!adding && !inherited && (
          <Button className="mr-auto text-destructive" variant="ghost" onClick={() => setConfirm(true)}>
            Disconnect
          </Button>
        )}
        <Button variant="outline" onClick={close}>
          Cancel
        </Button>
        <Button disabled={!valid} onClick={() => save({ ...draft, name: draft.name.trim() })}>
          {adding ? "Connect" : "Save changes"}
        </Button>
      </div>
    </div>
  );
}

export default function ConnectorsPage() {
  const [org, setOrg] = useState(false);
  const [connections, setConnections] = useState(initial);
  const [dialog, setDialog] = useState<Connection | "catalog" | null>(null);
  const [notice, setNotice] = useState("");
  const local = connections.filter((item) => org === (item.sharing !== null));
  const shared = connections.filter((item) => item.sharing === "all" || item.sharing?.includes(projects[0]));
  const close = () => setDialog(null);
  function apply(next: Connection[], message: string) {
    setConnections(next);
    setNotice(message);
    close();
  }
  function group(title: string, items: Connection[], inherited = false) {
    return (
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <SettingsSectionHeader title={title} />
          <span className="text-sm text-muted-foreground">{items.length}</span>
          {inherited && (
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto text-muted-foreground"
              onClick={() => {
                setOrg(true);
                setNotice("");
              }}
            >
              Manage
              <ChevronRight />
            </Button>
          )}
        </div>
        <div className="divide-y overflow-hidden rounded-xl border">
          {items.map((item) => {
            const sharing =
              item.sharing === "all" ? "All projects" : item.sharing?.length === 1 ? item.sharing[0] : `${item.sharing?.length} projects`;
            const target =
              item.resources.length === 1
                ? item.resources[0]
                : `${item.resources.length} ${services[item.provider].resource.toLowerCase()}`;
            return (
              <button
                key={item.id}
                onClick={() => setDialog(item)}
                className="group flex w-full cursor-pointer items-center gap-3 px-3 py-3.5 text-left transition-colors hover:bg-muted/50 focus-visible:outline-offset-[-3px] sm:gap-4 sm:px-4"
              >
                <Logo provider={item.provider} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{item.name}</span>
                  <span className="mt-0.5 block truncate text-[13px] text-muted-foreground">
                    {item.provider} · {target}
                  </span>
                </span>
                {org && <span className="text-xs text-muted-foreground">{sharing}</span>}
                {item.expired ? (
                  <span className="flex items-center gap-1.5 rounded-md bg-warning-soft px-2 py-1 text-xs font-medium text-warning">
                    <CircleAlert className="size-3.5" />
                    Reconnect
                  </span>
                ) : (
                  <span className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="size-1.5 rounded-full bg-success" />
                    <span className="max-sm:sr-only">Connected</span>
                  </span>
                )}
                <ChevronRight className="size-4 shrink-0 text-muted-foreground/60 group-hover:text-foreground" />
              </button>
            );
          })}
          {!items.length && (
            <div className="space-y-3 py-8 text-center text-sm text-muted-foreground">
              <p>No connections yet</p>
              <Button variant="outline" onClick={() => setDialog("catalog")}>
                <Plus />
                Add connection
              </Button>
            </div>
          )}
        </div>
      </section>
    );
  }
  return (
    <main className="h-dvh overflow-y-auto bg-background text-foreground">
      <header className="flex min-h-13 flex-wrap items-center justify-between gap-2 border-b px-4 py-2 sm:px-6">
        <AppLink href={appRoute.playground()} className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" />
          Playground
        </AppLink>
        <Tabs
          value={org ? "org" : "project"}
          onValueChange={(value) => {
            setOrg(value === "org");
            setNotice("");
          }}
        >
          <TabsList aria-label="Settings preview">
            <TabsTrigger value="project">
              <Folder />
              Project
            </TabsTrigger>
            <TabsTrigger value="org">
              <Building2 />
              Organization
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <Button
          size="sm"
          variant="ghost"
          className="text-muted-foreground max-sm:hidden"
          onClick={() => {
            setConnections(initial);
            setNotice("");
            setOrg(false);
          }}
        >
          <RotateCcw />
          Reset demo
        </Button>
      </header>
      <SettingsPageContainer className="space-y-8 px-4 py-8 sm:px-8 sm:py-12">
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            {org ? <Building2 className="size-4" /> : <Folder className="size-4" />}
            {org ? "OpenSana" : "Convoy"}
            <ChevronRight className="size-3.5" />
            {org ? "Organization" : "Project"} settings
          </div>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <SettingsPageHeader
              title="Connectors"
              description={
                org
                  ? "Choose which projects can use each OpenSana connection."
                  : "Manage the accounts and tools available to agents in Convoy."
              }
            />
            <Button size="settings" onClick={() => setDialog("catalog")}>
              <Plus />
              Add connection
            </Button>
          </div>
        </div>
        {notice && (
          <div role="status" className="flex items-center gap-2 rounded-lg bg-muted/60 px-3 py-2 text-sm">
            <Check className="size-4 text-success" />
            {notice}
            <Button size="xs" className="ml-auto" variant="ghost" onClick={() => setNotice("")}>
              Dismiss
            </Button>
          </div>
        )}
        {group(org ? "Organization connections" : "Project connections", local)}
        {!org && group("Shared by OpenSana", shared, true)}
      </SettingsPageContainer>
      {dialog && (
        <TitledDialog
          open
          onClose={close}
          title={dialog === "catalog" ? "Add connection" : dialog.id ? dialog.name : `Connect ${dialog.provider}`}
          size={dialog === "catalog" ? "2xl" : "lg"}
          dialogContentClassName="flex max-h-[min(44rem,calc(100dvh-2rem))] flex-col overflow-hidden [&_[data-slot=dialog-header]]:shrink-0 [&_[data-slot=dialog-header]]:pr-6 [&_[data-slot=dialog-title]]:truncate"
        >
          {dialog === "catalog" ? (
            <div className="min-h-0 overflow-y-auto">
              <Catalog
                connections={local}
                choose={(provider) => setDialog({ id: "", name: provider, provider, resources: [], account: "", sharing: org ? [] : null })}
              />
            </div>
          ) : (
            <Editor
              connection={dialog}
              inherited={!org && dialog.sharing !== null}
              close={close}
              back={() => setDialog("catalog")}
              remove={() =>
                apply(
                  connections.filter((item) => item.id !== dialog.id),
                  `${dialog.name} disconnected`
                )
              }
              save={(value) =>
                apply(
                  value.id
                    ? connections.map((item) => (item.id === value.id ? value : item))
                    : [...connections, { ...value, id: crypto.randomUUID() }],
                  `${value.name} ${value.id ? "updated" : "connected"}`
                )
              }
            />
          )}
        </TitledDialog>
      )}
    </main>
  );
}
