"use client";
import { ArrowLeft, Check, ChevronRight, ExternalLink, RefreshCw, Search, UserRound } from "lucide-react";
import { useState, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { providers, services, type Connection, type Provider } from "./fixtures";
export function Icon({ provider, large = false }: { provider: Provider; large?: boolean }) {
  return (
    <span
      className={cn(
        "grid shrink-0 place-items-center rounded-lg border bg-background shadow-xs",
        large ? "size-12 rounded-xl" : "size-9"
      )}
    >
      <svg aria-hidden viewBox="0 0 24 24" className={large ? "size-7" : "size-5"}>
        {services[provider].icon}
      </svg>
    </span>
  );
}

export function matches(value: string, query: string) {
  return value.toLowerCase().includes(query.trim().toLowerCase());
}
export function toggle(list: string[], item: string) {
  return list.includes(item) ? list.filter((value) => value !== item) : [...list, item];
}
export function SearchBox({ label, value, change }: { label: string; value: string; change: (value: string) => void }) {
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-2.5 top-2 size-4 text-muted-foreground" />
      <Input
        type="search"
        aria-label={label}
        placeholder={`${label}…`}
        value={value}
        onChange={(event) => change(event.target.value)}
        className="h-8 bg-background pl-8 text-sm"
      />
    </div>
  );
}

export function RepositoryPicker({
  account,
  available,
  connected,
  organization,
  inherited,
  cancel,
  save,
}: {
  account: string;
  available: string[];
  connected: string[];
  organization: boolean;
  inherited: boolean;
  cancel: () => void;
  save: (selection: string[]) => void;
}) {
  const [selection, setSelection] = useState(connected);
  const [query, setQuery] = useState("");
  const [consent, setConsent] = useState(false);
  const [refreshed, setRefreshed] = useState(false);
  const results = available.filter((repo) => matches(`${account}/${repo}`, query));
  const added = selection.some((repo) => !connected.includes(repo));
  const removed = connected.filter((repo) => !selection.includes(repo)).length;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
    >
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-md">
        <div className="pr-6">
          <DialogTitle>Choose repositories</DialogTitle>
          <DialogDescription className="mt-1">
            {organization ? "Choose which repositories projects can request." : "Choose which repositories to sync with Convoy."}
          </DialogDescription>
        </div>
        <SearchBox label="Search repositories" value={query} change={setQuery} />
        <div className="min-h-0 overflow-y-auto rounded-lg border">
          <div className="sticky top-0 z-10 flex items-center justify-between border-b bg-muted px-3 py-2 text-xs text-muted-foreground">
            <span>{account}</span>
            <span>{selection.length} selected</span>
          </div>
          {results.map((repo) => (
            <label key={repo} className="flex cursor-pointer items-center gap-2.5 px-3 py-2 hover:bg-muted/60">
              <Checkbox checked={selection.includes(repo)} onCheckedChange={() => setSelection(toggle(selection, repo))} />
              <span className="truncate">
                <span className="text-muted-foreground">{account}/</span>
                {repo}
              </span>
            </label>
          ))}
          {!results.length && (
            <div className="px-4 py-6 text-center">
              <p className="font-medium">{available.length ? "No matching repositories" : "No repositories available"}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {inherited ? "Ask an OpenSana admin to share the repository." : "Check GitHub App access, then refresh this list."}
              </p>
            </div>
          )}
        </div>
        <div className="flex items-center justify-between gap-2">
          {inherited ? (
            <span className="text-xs text-muted-foreground">Access managed by OpenSana</span>
          ) : (
            <Button asChild size="sm" variant="outline">
              <a href="https://github.com/settings/installations" target="_blank" rel="noreferrer">
                <ExternalLink />
                Manage access on GitHub
              </a>
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            aria-label="Refresh repositories"
            onClick={() => {
              setRefreshed(true);
              setQuery("");
            }}
          >
            {refreshed ? <Check /> : <RefreshCw />}
            {refreshed ? "Refreshed" : "Refresh"}
          </Button>
        </div>
        {added && !organization && (
          <label className="flex items-start gap-2 text-xs leading-5">
            <Checkbox className="mt-0.5" checked={consent} onCheckedChange={(checked) => setConsent(checked === true)} />I administer
            these repositories and this project. Everyone in Convoy can read their issues and pull requests.
          </label>
        )}
        {!!removed && (
          <p className="text-xs text-destructive">
            Saving will {organization ? "revoke project access to" : "disconnect"} {removed}{" "}
            {removed === 1 ? "repository" : "repositories"}.
          </p>
        )}
        <DialogFooter className="flex-row justify-end">
          <Button size="sm" variant="outline" onClick={cancel}>
            Cancel
          </Button>
          <Button size="sm" disabled={(!added && !removed) || (added && !organization && !consent)} onClick={() => save(selection)}>
            Save repositories
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
const descriptions: Record<Provider, string> = {
  "Google Analytics": "Compare traffic and check live visitors.",
  GitHub: "Read issues and pull requests across repositories.",
  HubSpot: "Track deals and review pipeline activity.",
  Slack: "Read channel messages and watch for mentions.",
  "Google Drive": "Find files and read shared documents.",
  Linear: "Review issues and upcoming cycles.",
  Figma: "Read design files and review comments.",
  "Google Search Console": "Check search performance and inspect URLs.",
};
const categories = ["All services", ...new Set(providers.map((value) => services[value].category))];
export function Catalog({
  initialProvider,
  add,
  back,
  org,
  accounts,
}: {
  initialProvider?: Provider;
  add: (item: Connection) => void;
  back: () => void;
  org: boolean;
  accounts: Connection[];
}) {
  const [provider, setProvider] = useState<Provider | undefined>(initialProvider);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState(categories[0]);
  const search = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const [name, setName] = useState<string>(initialProvider ?? "");
  const [draft, setDraft] = useState<Connection>();
  if (draft)
    return (
      <RepositoryPicker
        account={draft.account}
        available={services.GitHub.resources}
        connected={[]}
        organization={org}
        inherited={false}
        cancel={() => setDraft(undefined)}
        save={(resources) => add({ ...draft, resources })}
      />
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) back();
      }}
    >
      <DialogContent
        className={cn(
          "flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 shadow-xl",
          provider ? "sm:max-w-[33rem]" : "sm:max-w-[45rem]"
        )}
      >
        <div className="flex shrink-0 items-center gap-3 px-5 pt-4 pb-3 pr-12">
          {provider && (
            <Button aria-label="Back to services" variant="ghost" size="icon-sm" onClick={() => setProvider(undefined)}>
              <ArrowLeft />
            </Button>
          )}
          {provider && <Icon provider={provider} />}
          <div className="min-w-0 flex-1">
            <DialogTitle>{provider ? "Connect " + provider : "Add connection"}</DialogTitle>
            <DialogDescription className="mt-1 text-xs">{org ? "OpenSana organization" : "Convoy project"}</DialogDescription>
          </div>
        </div>
        {provider ? (
          <div className="space-y-3 overflow-y-auto border-t p-5">
            <label className="block space-y-2">
              <span>Connection name</span>
              <Input
                autoFocus
                value={name}
                onFocus={(event) => event.target.select()}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <p className="text-muted-foreground">
              {org ? "OpenSana · No projects have access yet." : "Only available in Convoy."} Choose a demo account to continue.
            </p>
            <div className="-mx-1.5">
              {services[provider].accounts.map((account) => (
                <Button
                  key={account}
                  disabled={!name.trim()}
                  className="flex h-9 w-full justify-start rounded-sm px-1.5 hover:bg-muted dark:hover:bg-muted/50"
                  variant="ghost"
                  onClick={() =>
                    (provider === "GitHub" ? setDraft : add)({
                      id: crypto.randomUUID(),
                      provider,
                      name: name.trim(),
                      account,
                      resources: [],
                      sharing: org ? [] : null,
                      disabledTools: services[provider].tools,
                    })
                  }
                >
                  <UserRound className="text-muted-foreground" />
                  <span className="truncate">{account}</span>
                  <ChevronRight className="ml-auto text-muted-foreground" />
                </Button>
              ))}
            </div>
          </div>
        ) : (
          <Command label="Services" loop className="h-auto min-h-0 bg-background p-0">
            <div className="flex shrink-0 items-center gap-2 border-b px-4 pb-3 [&_[data-slot=command-input-wrapper]]:min-w-0 [&_[data-slot=command-input-wrapper]]:flex-1 [&_[data-slot=command-input-wrapper]]:p-0">
              <CommandInput
                ref={search}
                autoFocus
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
              <CommandList
                ref={results}
                className="h-[min(20.25rem,50dvh)] min-h-0 max-h-none min-w-0 grow p-1.5 [scrollbar-width:thin]"
              >
                <CommandEmpty className="text-muted-foreground">No matches. Try another search or category.</CommandEmpty>
                {providers
                  .filter((value) => category === categories[0] || services[value].category === category)
                  .map((value) => {
                    const count = accounts.filter((item) => item.provider === value).length;
                    return (
                      <CommandItem
                        key={value}
                        value={value}
                        keywords={[descriptions[value], services[value].category, ...services[value].tools, services[value].resource]}
                        showCheckIcon={false}
                        className="gap-3 px-3 py-2"
                        onSelect={() => {
                          setName(value);
                          setProvider(value);
                        }}
                      >
                        <Icon provider={value} />
                        <span className="min-w-0 flex-1">
                          <span className="block font-medium">{value}</span>
                          <span className="block truncate text-xs text-muted-foreground">{descriptions[value]}</span>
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
        )}
      </DialogContent>
    </Dialog>
  );
}
