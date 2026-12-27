import { useEffect, useId, useState, type ReactNode } from "react";
import { useAction, useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ToolInfo, ToolProblem } from "@/convex/integrations/lib/validators";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { getMutationErrorMessage, showConvexErrorToast } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { card, group, Notice, row, SearchBox, signsIn, type Account } from "./presentation";

type Listed = FunctionReturnType<typeof api.integrations.tools.list>;
type Tool = Listed["tools"][number];
type Changes = FunctionReturnType<typeof api.integrations.tools.update>;
type Target = { projectId: Id<"projects">; connectionId: Id<"connectorConnections"> };

const problems: Record<ToolProblem, string> = {
  unmarked: "Composio doesn’t mark this tool as read-only anymore, so it doesn’t run. Turn it off, then on again to let agents ask for it.",
  paid: "Composio charges for this tool now, so it doesn’t run.",
  gone: "The newest version of these tools doesn’t have this one, so it doesn’t run.",
  dropped: "Composio is retiring this tool, or it needs access that this sign-in doesn’t have.",
};
const readsOnly = "Composio doesn’t mark this tool as read-only anymore, so it doesn’t run. To let agents ask for it, connect again with write access.";
const asked = "Only reads now, but it still needs approval, because it was turned on as a change. To let agents run it on their own, turn it off, then on again.";
const presets = {
  none: { name: "None", means: "Agents can’t use any tool." },
  readOnly: { name: "Read-only", means: "Every tool that only reads, and none that change data." },
  all: { name: "All", means: "Every tool. Each change still needs an approval." },
};
/** Any other mix, so nobody can pick it. */
const custom = { name: "Custom", means: "Your own mix, from the switches below." };
const unknown = { name: "Unknown", means: "The list of tools isn’t there, so you can only turn all of them off." };
type Preset = keyof typeof presets;
/** How many rows one page adds. */
const page = 50;

/** Read when the tab opens or the version changes, not subscribed: the list comes from the gateway. */
function useTools({ projectId, connectionId }: Target, version: string, connected: boolean) {
  const list = useAction(api.integrations.tools.list);
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ version: string; listed?: Listed; error?: string } | null>(null);
  useEffect(() => {
    if (!connected) return;
    let current = true;
    list({ projectId, connectionId })
      .then((listed) => current && setLoaded({ version, listed }))
      .catch((cause: unknown) => {
        if (current) setLoaded({ version, error: getMutationErrorMessage(cause, "Check your connection, then try again.") });
      });
    return () => {
      current = false;
    };
  }, [list, projectId, connectionId, version, connected, attempt]);
  /** Keeps what is on screen until the new list is there. */
  const reload = () => setAttempt((count) => count + 1);
  function retry() {
    setLoaded(null);
    reload();
  }
  // Another version's list, or what loaded before the gateway stopped, says nothing about what can go on now.
  const own = connected && loaded?.version === version ? loaded : null;
  return { listed: own?.listed ?? null, error: own?.error, retry, reload };
}

/** Which of the service's tools agents may use, by name (docs/specs/connectors.md#tools-from-the-catalog). `widen` starts a sign-in with write access. */
export function CatalogTools({ projectId, account, widen }: { projectId: Id<"projects">; account: Account; widen?: () => void }) {
  const target = { projectId, connectionId: account.connectionId };
  const connected = account.health === "Connected";
  const { listed, error, retry, reload } = useTools(target, account.access!.version, connected);
  // Those that were on come first. Switching one later doesn't move its row.
  const [first] = useState(account.operations);
  if (connected && !listed && !error) return <Loading />;
  // Without the gateway, only the names of the tools that are on are known. They can still go off.
  const known: Tool[] =
    listed?.tools ??
    account.operations.map((operation) => ({ operation, name: operation, description: "", effect: account.writes.includes(operation) ? "write" : "read", problem: null, offered: true }));
  const tools = [...known].sort((a, b) => Number(first.includes(b.operation)) - Number(first.includes(a.operation)));
  return (
    <>
      {error && (
        <div className="mt-5">
          <Notice>
            <p>Couldn’t load the tools, so you can only turn off the ones that are on. {error}</p>
            <Button size="sm" variant="outline" className="mt-2" onClick={retry}>
              Try again
            </Button>
          </Notice>
        </div>
      )}
      <ToolList target={target} account={account} tools={tools} listed={listed} reload={reload} widen={widen} />
    </>
  );
}

type ListProps = { target: Target; account: Account; tools: Tool[]; listed: Listed | null; reload: () => void; widen?: () => void };

/** Without `listed` the tools can only go off. */
function ToolList({ target, account, tools, listed, reload, widen }: ListProps) {
  const allow = useAction(api.integrations.tools.allow);
  const choose = useAction(api.integrations.tools.preset);
  const access = useMutation(api.integrations.connectors.setAccess);
  const [query, search] = useState("");
  /** What was on before a save, and what will be. */
  const [saving, setSaving] = useState<{ from: string[]; on: string[]; preset?: Preset; done?: boolean } | null>(null);
  // An action answers before the page hears of its change, so what was on would show again in between.
  if (saving?.done && (account.operations !== saving.from || (saving.on.length === saving.from.length && saving.on.every((id) => saving.from.includes(id))))) setSaving(null);
  const on = new Set(saving?.on ?? account.operations);
  const isOn = (id: string) => on.has(id);

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = tools.filter((tool) => {
    const text = `${tool.operation} ${tool.name} ${tool.description}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  // One that an admin turned on as a change needs approval, also if it only reads by now.
  const isRead = (tool: ToolInfo) => tool.effect === "read" && !account.writes.includes(tool.operation);
  const [reads, changes] = [matches.filter(isRead), matches.filter((tool) => !isRead(tool))];

  async function save(next: { on: string[]; preset?: Preset }, run: () => Promise<unknown>) {
    const started = { ...next, from: account.operations };
    setSaving(started);
    try {
      await run();
      setSaving({ ...started, done: true });
    } catch (error) {
      setSaving(null);
      showConvexErrorToast(error, "Could not update connection");
      // It may have been refused because this list is old.
      if (listed) reload();
    }
  }
  const change = (tool: Tool, enabled: boolean) => {
    const operations = [tool.operation];
    return save({ on: enabled ? [...on, tool.operation] : [...on].filter((id) => id !== tool.operation) }, () =>
      enabled
        ? allow({ ...target, version: account.access!.version, changes: !isRead(tool), operations })
        : access({ ...target, capability: "agent", operations, enabled })
    );
  };
  /** The server works out which tools these are, from the list that `review` stands for. */
  const pick = (preset: Preset) => {
    const covered = tools.filter((tool) => preset !== "none" && (tool.offered || isOn(tool.operation)) && (preset === "all" || tool.effect === "read"));
    return save({ on: covered.map((tool) => tool.operation), preset }, () =>
      preset === "none" ? access({ ...target, capability: "agent", enabled: false }) : choose({ ...target, preset, review: listed!.review })
    );
  };
  const { limited, readOnly, scopes } = account.access!;
  const canWrite = !limited && (!readOnly || scopes.length === 0);
  // One that was on as a read can go on again as a change, once it's off. The list may be from before that.
  const asChange = (id: string) => account.writes.includes(id) || (canWrite && !isOn(id));
  const problemOf = ({ operation, problem, offered }: Tool) =>
    problem === "unmarked" && asChange(operation) ? null : (problem ?? (offered || isOn(operation) ? null : "dropped"));

  const [readers, changers] = [tools.filter((tool) => tool.effect === "read"), tools.filter((tool) => tool.effect !== "read")];
  const complete = (own: Tool[]) => own.every((tool) => !tool.offered || (isOn(tool.operation) && !problemOf(tool)));
  function current(): Preset | "custom" | null {
    if (saving?.preset) return saving.preset;
    if (on.size === 0) return "none";
    if (!listed) return null;
    if (complete(readers) && !changers.some((tool) => isOn(tool.operation))) return "readOnly";
    return canWrite && complete(tools) ? "all" : "custom";
  }
  const noChanges = !listed ? null : !canWrite ? "This sign-in can only read." : changers.length === 0 ? "No tool here changes data." : null;
  const locked = (enabled: boolean) => saving !== null || (!listed && !enabled);
  const shared = { isOn, problemOf, wasChange: (id: string) => account.writes.includes(id), canWrite, locked, change: (tool: Tool, enabled: boolean) => void change(tool, enabled) };
  return (
    <section className="mt-5">
      {listed && listed.latest !== listed.version && <Update target={target} listed={listed} />}
      <Presets current={current()} noChanges={noChanges} locked={locked} pick={(preset) => void pick(preset)} />
      {(tools.length > 8 || query !== "") && (
        <div className="mb-5">
          <SearchBox label="Search tools" value={query} change={search} />
        </div>
      )}
      {matches.length === 0 && (
        <p className="rounded-xl border px-4 py-6 text-center text-muted-foreground">
          {tools.length === 0 ? "No tool is on for agents." : "No matching tools. Try another search."}
        </p>
      )}
      {reads.length > 0 && (
        <ToolGroup key={`reads ${query}`} title="Tools that only read" tools={reads} {...shared}>
          Agents run these on their own.
        </ToolGroup>
      )}
      {changes.length > 0 && (
        <ToolGroup key={`changes ${query}`} title="Tools that change data" tools={changes} {...shared}>
          An agent can only ask to use these. The person it works for sees the exact change in Convoy, and it runs once after they approve it.
        </ToolGroup>
      )}
      {!!listed?.locked && !query && (
        <div className={cn(card, "mb-6")}>
          <span className="min-w-0 flex-1">
            <span className="block font-medium">
              {listed.locked === 1 ? "1 more tool changes data" : `${listed.locked} more tools change data`}
            </span>
            <span className="block text-xs text-muted-foreground">
              This sign-in was only asked to read. To use them, sign in again with more access. That makes a second connection, and this one stays as it is.
            </span>
          </span>
          {widen && (
            <Button size="sm" variant="outline" onClick={widen}>
              Connect with write access
            </Button>
          )}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Project agents use these through Convoy CLI and MCP, on everything {signsIn(account.access!) ? "this account" : account.service.name} can reach.
        {listed && ` Tools version ${listed.version}.`}
      </p>
    </section>
  );
}

type PresetsProps = {
  /** Null when nobody can tell without the list. */
  current: Preset | "custom" | null;
  /** Why All would do nothing that Read-only doesn't. */
  noChanges: string | null;
  locked: (enabled: boolean) => boolean;
  pick: (preset: Preset) => void;
};

/** Says which tools are on, and changes all of them at once, also those that a search hides. */
function Presets({ current, noChanges, locked, pick }: PresetsProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const saving = locked(true);
  const { name, means } = current === null ? unknown : current === "custom" ? custom : presets[current];
  return (
    <div className={cn(card, "mb-5")}>
      <div className="min-w-0 flex-1">
        <p id={id} className="font-medium">Tools agents can use</p>
        <p id={`${id}-means`} className="text-xs text-muted-foreground">{means}</p>
      </div>
      <Select value={current ?? ""} open={open} onOpenChange={(next) => setOpen(next && !saving)} onValueChange={(preset) => pick(preset as Preset)}>
        <SelectTrigger
          aria-labelledby={id}
          aria-describedby={`${id}-means`}
          // Not `disabled`, which would take the keyboard focus away on every save.
          aria-disabled={saving}
          className="w-28 shrink-0 cursor-pointer aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          // Typing a letter on a closed select picks an option, which would save at once.
          onKeyDown={(event) => {
            const shortcut = event.ctrlKey || event.metaKey || event.altKey;
            if (event.key.length === 1 && event.key !== " " && !shortcut) event.preventDefault();
          }}
        >
          <SelectValue placeholder={name}>{name}</SelectValue>
        </SelectTrigger>
        <SelectContent position="popper" align="end" className="max-w-[calc(100vw-2rem)]">
          {(Object.keys(presets) as Preset[]).map((preset) => (
            <SelectItem
              key={preset}
              value={preset}
              disabled={locked(preset === "none") || (preset === "all" && !!noChanges)}
              className="data-[disabled]:text-muted-foreground data-[disabled]:opacity-100"
            >
              <span className="block p-1">
                <span className="block">{presets[preset].name}</span>
                <span className="block text-xs text-muted-foreground">{(preset === "all" && noChanges) || presets[preset].means}</span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

type GroupProps = {
  title: string;
  tools: Tool[];
  isOn: (id: string) => boolean;
  problemOf: (tool: Tool) => ToolProblem | null;
  wasChange: (id: string) => boolean;
  canWrite: boolean;
  locked: (enabled: boolean) => boolean;
  change: (tool: Tool, enabled: boolean) => void;
  children: ReactNode;
};

function ToolGroup({ title, tools, isOn, problemOf, wasChange, canWrite, locked, change, children }: GroupProps) {
  const [shown, show] = useState(page);
  const visible = tools.slice(0, shown);
  return (
    <section className="mb-6" aria-label={title}>
      <h2 className="font-medium">{title}</h2>
      <p className="mt-0.5 mb-3 text-xs text-muted-foreground">{children}</p>
      <div className={group} role="group" aria-label={title}>
        {visible.map((tool) => {
          const { operation, name, description, effect } = tool;
          const [enabled, problem] = [isOn(operation), problemOf(tool)];
          return (
            <label key={operation} className={cn(row, "cursor-pointer")}>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-medium [overflow-wrap:anywhere]">{name}</span>
                  {effect === "destructive" && <Badge variant="destructive">Can delete or overwrite</Badge>}
                </span>
                {name !== operation && <span className="block font-mono text-[11px] text-muted-foreground [overflow-wrap:anywhere]">{operation}</span>}
                {problem ? (
                  <span className="mt-0.5 block text-xs text-warning-foreground">{problem === "unmarked" && !canWrite ? readsOnly : problems[problem]}</span>
                ) : (
                  description && <span className="mt-0.5 line-clamp-2 text-xs text-muted-foreground" title={description}>{description}</span>
                )}
                {!problem && effect === "read" && wasChange(operation) && <span className="mt-0.5 block text-xs text-muted-foreground">{asked}</span>}
              </span>
              <Switch aria-label={name} checked={enabled} disabled={locked(enabled) || (!!problem && !enabled)} onCheckedChange={(next) => change(tool, next)} />
            </label>
          );
        })}
      </div>
      {tools.length > visible.length && (
        <Button variant="outline" size="sm" className="mt-3 w-full" onClick={() => show(shown + page)}>
          Show {Math.min(page, tools.length - visible.length)} more of {tools.length}
        </Button>
      )}
    </section>
  );
}

/** The connection keeps its tools' version until an admin has seen what a newer one changes. */
function Update({ target, listed }: { target: Target; listed: Listed }) {
  const update = useAction(api.integrations.tools.update);
  const [changes, setChanges] = useState<Changes | null>(null);
  // A review can find a newer version than the list did.
  const [latest, setLatest] = useState(listed.latest);
  const [busy, setBusy] = useState(false);
  async function run(accept?: string) {
    setBusy(true);
    try {
      const result = await update({ ...target, accept });
      setLatest(result.latest);
      if (accept === undefined) return setChanges(result);
      setChanges(null);
      toast.success("Tools updated");
    } catch (error) {
      showConvexErrorToast(error, "Could not update the tools");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={cn(card, "mb-3")}>
      <div className="min-w-0 flex-1">
        <p className="font-medium">A newer version of these tools is available</p>
        <p className="text-xs text-muted-foreground">
          {listed.version} → {latest}. Nothing changes until you update.
        </p>
      </div>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void run()}>
        Review update
      </Button>
      {changes && (
        <ConfirmDialog
          open
          title="Update these tools?"
          onClose={() => setChanges(null)}
          busy={busy}
          disabled={busy}
          dismissible={!busy}
          confirm={{ label: "Update tools", autoCloseOnClick: false, onClick: () => void run(changes.review) }}
        >
          <div className="max-h-[50dvh] space-y-4 overflow-y-auto pt-2 text-sm">
            <p className="text-muted-foreground">{`${changes.version} → ${changes.latest}`}</p>
            <ToolNames title="Turned off, because this version doesn’t offer them" tools={changes.removed} />
            <ToolNames title="Still on, and works or is described differently" tools={changes.changed} />
            <p className="text-muted-foreground">
              {changes.removed.length + changes.changed.length === 0 && "The tools that are on work the same. "}
              {changes.added === 0 ? "No new tools." : `${changes.added} new ${changes.added === 1 ? "tool" : "tools"}, off until you turn them on.`}
            </p>
          </div>
        </ConfirmDialog>
      )}
    </div>
  );
}

function ToolNames({ title, tools }: { title: string; tools: ToolInfo[] }) {
  if (tools.length === 0) return null;
  return (
    <div>
      <p className="font-medium">{title}</p>
      <ul className="mt-1 text-muted-foreground">
        {tools.map(({ operation, name, effect, problem }) => (
          <li key={operation} className="[overflow-wrap:anywhere]">
            <span className="mr-2">{name}</span>
            {effect === "destructive" && <Badge variant="destructive">Can delete or overwrite</Badge>}
            {name !== operation && <span className="block font-mono text-[11px]">{operation}</span>}
            {problem && <span className="block text-xs">{problems[problem]}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Loading() {
  return (
    <div role="status" aria-label="Loading tools" className="mt-5">
      <div className={cn(card, "mb-5")}>
        <div className="flex-1 space-y-1.5">
          <Skeleton className="h-4 w-36" />
          <Skeleton className="h-3 w-3/5" />
        </div>
        <Skeleton className="h-8 w-28 rounded-lg" />
      </div>
      <Skeleton className="mb-5 h-8" />
      <Skeleton className="mb-1.5 h-4 w-36" />
      <Skeleton className="mb-3 h-3 w-48" />
      <div className={group}>
        {[1, 2, 3, 4, 5].map((index) => (
          <div key={index} className={row}>
            <div className="flex-1 space-y-1.5">
              <Skeleton className="h-4 w-36" />
              <Skeleton className="h-3 w-3/4" />
            </div>
            <Skeleton className="h-5 w-9 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}
