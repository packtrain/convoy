import { useEffect, useId, useRef, useState } from "react";
import { useAction, useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ToolInfo, ToolProblem } from "@/convex/integrations/lib/validators";
import { Ban, ChevronRight, Eye, Layers } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { getMutationErrorMessage, showConvexErrorToast } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { card, Notice, SearchBox, signsIn, type Account } from "./presentation";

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
  none: { icon: Ban, name: "None", means: "Agents can’t use any tool." },
  readOnly: { icon: Eye, name: "Read-only", means: "Allow all read-only tools." },
  all: { icon: Layers, name: "All tools", means: "Each change needs approval." },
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
  const [enabledOnly, setEnabledOnly] = useState(false);
  const [pending, setPending] = useState<Preset | null>(null);
  // Without the list only None can be confirmed.
  if (pending && pending !== "none" && !listed) setPending(null);
  /** What was on before a save, and what will be. */
  const [saving, setSaving] = useState<{ from: string[]; on: string[]; preset?: Preset; done?: boolean } | null>(null);
  // An action answers before the page hears of its change, so what was on would show again in between.
  if (saving?.done && (account.operations !== saving.from || (saving.on.length === saving.from.length && saving.on.every((id) => saving.from.includes(id))))) setSaving(null);
  const on = new Set(saving?.on ?? account.operations);
  const isOn = (id: string) => on.has(id);

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (tool: Tool) => {
    if (enabledOnly && !isOn(tool.operation)) return false;
    if (!words.length) return true;
    const text = `${tool.operation} ${tool.name} ${tool.description}`.toLowerCase();
    return words.every((word) => text.includes(word));
  };
  // A tool enabled as a change keeps its approval requirement even if it now only reads.
  const writes = new Set(account.writes);
  const isRead = (tool: ToolInfo) => tool.effect === "read" && !writes.has(tool.operation);
  const reads = tools.filter(isRead);
  const changes = tools.filter((tool) => !isRead(tool));
  const enabledReads = reads.filter((tool) => isOn(tool.operation)).length;
  const visibleReads = reads.filter(matches);
  const visibleChanges = changes.filter(matches);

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
  const covered = pending && pending !== "none"
    ? tools.filter((tool) => (tool.offered || isOn(tool.operation)) && (pending === "all" || tool.effect === "read"))
    : [];
  function confirm() {
    if (!pending) return;
    setPending(null);
    void save({ on: covered.map((tool) => tool.operation), preset: pending }, () =>
      pending === "none" ? access({ ...target, capability: "agent", enabled: false }) : choose({ ...target, preset: pending, review: listed!.review })
    );
  }
  const { limited, readOnly, scopes } = account.access!;
  const canWrite = !limited && (!readOnly || scopes.length === 0);
  // One that was on as a read can go on again as a change, once it's off. The list may be from before that.
  const asChange = (id: string) => writes.has(id) || (canWrite && !isOn(id));
  const problemOf = ({ operation, problem, offered }: Tool) =>
    problem === "unmarked" && asChange(operation) ? null : (problem ?? (offered || isOn(operation) ? null : "dropped"));

  // One with a problem is on, but doesn't run.
  const stopped = tools.filter((tool) => isOn(tool.operation) && problemOf(tool));
  const running = on.size - stopped.length;
  const runningReads = enabledReads - stopped.filter(isRead).length;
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
  const shared = { isOn, problemOf, wasChange: (id: string) => writes.has(id), canWrite, locked, change: (tool: Tool, enabled: boolean) => void change(tool, enabled) };
  return (
    <section className="mt-5">
      {listed && listed.latest !== listed.version && <Update target={target} listed={listed} />}
      <div className="mb-4 flex items-center justify-between gap-3">
        <div aria-live="polite">
          <h2 className="text-base font-semibold">
            {listed ? `${on.size} of ${tools.length} tools enabled` : `${toolCount(on.size)} enabled`}
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {on.size
              ? `${runningReads} without approval · ${running - runningReads} requiring approval${stopped.length ? ` · ${stopped.length} can’t run` : ""}`
              : "Agents can’t use this connection."}
          </p>
        </div>
        <Presets current={current()} noChanges={noChanges} locked={locked} pick={setPending} />
      </div>
      {pending && (
        <PresetConfirmation
          preset={pending}
          on={on}
          covered={covered}
          account={account.name}
          keepsApproval={covered.some((tool) => tool.effect === "read" && writes.has(tool.operation))}
          filtered={enabledOnly || !!words.length}
          confirm={confirm}
          cancel={() => setPending(null)}
        />
      )}
      {(tools.length > 1 || query || enabledOnly) && (
        <div className="mb-4 flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <SearchBox label="Search tools" value={query} change={search} />
          </div>
          <Button variant={enabledOnly ? "default" : "outline"} aria-pressed={enabledOnly} onClick={() => setEnabledOnly(!enabledOnly)}>
            Enabled only
          </Button>
        </div>
      )}
      {!visibleReads.length && !visibleChanges.length && (
        <div className="mb-4 py-6 text-center text-muted-foreground">
          <p>{!tools.length || (enabledOnly && !on.size) ? "No tools enabled yet." : "No tools match these filters."}</p>
          {!!tools.length && (
            <Button
              variant="link"
              onClick={() => {
                search("");
                setEnabledOnly(false);
              }}
            >
              Show all tools
            </Button>
          )}
        </div>
      )}
      {!!visibleReads.length && (
        <ToolGroup key={`reads ${query} ${enabledOnly}`} read tools={visibleReads} total={reads.length} enabled={enabledReads} {...shared} />
      )}
      {!!visibleChanges.length && (
        <ToolGroup key={`changes ${query} ${enabledOnly}`} read={false} tools={visibleChanges} total={changes.length} enabled={on.size - enabledReads} {...shared} />
      )}
      {!!listed?.locked && !query && !enabledOnly && (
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

function toolCount(n: number) {
  return n === 1 ? "1 tool" : `${n} tools`;
}

type ConfirmationProps = {
  preset: Preset;
  on: Set<string>;
  covered: Tool[];
  account: string;
  keepsApproval: boolean;
  filtered: boolean;
  confirm: () => void;
  cancel: () => void;
};

function PresetConfirmation({ preset, on, covered, account, keepsApproval, filtered, confirm, cancel }: ConfirmationProps) {
  const added = covered.filter((tool) => !on.has(tool.operation)).length;
  const removed = on.size + added - covered.length;
  const enable = `Enable ${toolCount(added)}`;
  const disable = `Disable ${toolCount(removed)}`;
  const reads = `Agents can read data available to ${account} without approval${keepsApproval ? ", except with tools that already need it" : ""}.`;
  let title: string;
  let action: string;
  let text: string;
  if (preset === "none") {
    title = `${disable}?`;
    action = disable;
    text = `Agents will lose access to these tools. ${account} will stay connected.`;
  } else if (preset === "readOnly") {
    title = removed ? "Switch to read-only access?" : `Enable ${added} read-only ${added === 1 ? "tool" : "tools"}?`;
    action = removed ? "Use read-only access" : enable;
    text = removed ? `${disable}${added ? ` and enable ${toolCount(added)}` : ""}. ${reads}` : reads;
  } else {
    title = "Enable all tools?";
    action = added ? enable : "Enable all tools";
    text = `${reads} Each change needs approval.`;
    if (covered.some((tool) => tool.effect === "destructive")) text += " Some tools can delete or overwrite data.";
  }
  return (
    <ConfirmDialog
      open
      size="md"
      dialogContentClassName="[overflow-wrap:anywhere]"
      title={title}
      description={filtered ? `${text} This includes tools hidden by filters.` : text}
      onClose={cancel}
      confirm={{ label: action, onClick: confirm }}
    />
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
  // Open the dialog once the select has returned focus to its trigger.
  const selection = useRef<Preset | null>(null);
  const saving = locked(true);
  const { name, means } = current === null ? unknown : current === "custom" ? custom : presets[current];
  return (
    <>
      <span id={id} className="sr-only">Tools agents can use</span>
      <span id={`${id}-means`} className="sr-only">{means}</span>
      <Select
        value={current ?? ""}
        open={open}
        onOpenChange={(next) => setOpen(next && !saving)}
        onValueChange={(preset) => {
          selection.current = preset as Preset;
        }}
      >
        <SelectTrigger
          size="sm"
          aria-labelledby={id}
          aria-describedby={`${id}-means`}
          // Not `disabled`, which would take the keyboard focus away on every save.
          aria-disabled={saving}
          className="shrink-0 cursor-pointer max-sm:self-end text-[13px] font-medium [&_svg]:size-3 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          // Radix also selects by initial when closed.
          onKeyDown={(event) => {
            const shortcut = event.ctrlKey || event.metaKey || event.altKey;
            if (event.key.length === 1 && event.key !== " " && !shortcut) event.preventDefault();
          }}
        >
          <SelectValue placeholder={name}>{name}</SelectValue>
        </SelectTrigger>
        <SelectContent
          position="popper"
          align="end"
          className="w-80 max-w-[calc(100vw-2rem)] rounded-xl p-2"
          onCloseAutoFocus={() => {
            if (selection.current) pick(selection.current);
            selection.current = null;
          }}
        >
          {(Object.keys(presets) as Preset[]).map((preset) => {
            const { icon: Icon, name, means } = presets[preset];
            return (
              <SelectItem
                key={preset}
                value={preset}
                disabled={locked(preset === "none") || (preset === "all" && !!noChanges)}
                className="rounded-lg py-1.5 pl-2 data-[disabled]:text-muted-foreground data-[disabled]:opacity-100"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-background text-violet-600 dark:text-violet-400">
                  <Icon className="size-5" />
                </span>
                <span>
                  <span className="block font-medium">{name}</span>
                  <span className="block text-xs text-muted-foreground">{(preset === "all" && noChanges) || means}</span>
                </span>
              </SelectItem>
            );
          })}
        </SelectContent>
      </Select>
    </>
  );
}

type GroupProps = {
  read: boolean;
  enabled: number;
  total: number;
  tools: Tool[];
  isOn: (id: string) => boolean;
  problemOf: (tool: Tool) => ToolProblem | null;
  wasChange: (id: string) => boolean;
  canWrite: boolean;
  locked: (enabled: boolean) => boolean;
  change: (tool: Tool, enabled: boolean) => void;
};

const disclosure = "size-4 shrink-0 text-muted-foreground group-aria-expanded:rotate-90";

function ToolGroup({ read, enabled, total, tools, isOn, problemOf, wasChange, canWrite, locked, change }: GroupProps) {
  const [shown, show] = useState(page);
  const visible = tools.slice(0, shown);
  return (
    <Collapsible defaultOpen className="mb-4" role="group" aria-label={read ? "Tools that only read" : "Tools that change data"}>
      <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-2 rounded-lg bg-muted px-3 py-2 text-left hover:bg-accent">
        <ChevronRight className={disclosure} />
        <span className="flex flex-1 flex-wrap items-center gap-x-2">
          <span className="font-medium">{read ? "Read-only" : "Changes"}</span>
          <span className="text-xs text-muted-foreground">{read ? "No approval needed" : "Each change needs approval"}</span>
        </span>
        <span className="text-xs whitespace-nowrap text-muted-foreground">{enabled} of {total} on</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="divide-y">
          {visible.map((tool) => {
            const checked = isOn(tool.operation);
            const problem = problemOf(tool);
            return (
              <ToolRow
                key={tool.operation}
                tool={tool}
                checked={checked}
                disabled={locked(checked) || (!!problem && !checked)}
                warning={problem === "unmarked" && !canWrite ? readsOnly : problem && problems[problem]}
                needsApproval={tool.effect === "read" && wasChange(tool.operation)}
                change={(next) => change(tool, next)}
              />
            );
          })}
        </ul>
        {tools.length > visible.length && (
          <Button variant="outline" size="sm" className="mt-3 w-full" onClick={() => show(shown + page)}>
            Show {Math.min(page, tools.length - visible.length)} more of {tools.length}
          </Button>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

type ToolRowProps = {
  tool: Tool;
  checked: boolean;
  disabled: boolean;
  warning: string | null;
  needsApproval: boolean;
  change: (next: boolean) => void;
};

function ToolRow({ tool, checked, disabled, warning, needsApproval, change }: ToolRowProps) {
  const [expanded, setExpanded] = useState(false);
  const { name, operation, description, effect } = tool;
  const details = name !== operation || !!description;
  return (
    <li className="px-3">
      <div className="flex min-h-11 items-center gap-4">
        <button
          type="button"
          className="group flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-3 text-left disabled:cursor-default"
          disabled={!details}
          aria-expanded={details ? expanded : undefined}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronRight className={cn(disclosure, !details && "invisible")} />
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-medium [overflow-wrap:anywhere]">{name}</span>
            {effect === "destructive" && <Badge variant="destructive" className="whitespace-normal">Can delete or overwrite</Badge>}
          </span>
        </button>
        <Switch aria-label={name} checked={checked} disabled={disabled} onCheckedChange={change} />
      </div>
      {(warning || needsApproval) && (
        <p className={cn("pb-3 pl-6 text-xs", warning ? "text-warning" : "text-muted-foreground")}>{warning ?? asked}</p>
      )}
      {expanded && (
        <div className="space-y-1 pb-3 pl-6 text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {description && <p>{description}</p>}
          {name !== operation && <code className="block">{operation}</code>}
        </div>
      )}
    </li>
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
    <div role="status" aria-label="Loading tools" className="mt-5 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="space-y-1.5">
          <Skeleton className="h-5 w-36" />
          <Skeleton className="h-4 w-40" />
        </div>
        <Skeleton className="h-7 w-24 rounded-lg" />
      </div>
      <div className="flex gap-2">
        <Skeleton className="h-8 flex-1" />
        <Skeleton className="h-8 w-28" />
      </div>
      <div>
        <Skeleton className="h-9 w-full" />
        <div className="divide-y">
          {[1, 2, 3, 4, 5].map((index) => (
            <div key={index} className="flex h-11 items-center gap-2 px-3">
              <Skeleton className="size-4" />
              <Skeleton className="h-4 w-32" />
              <Skeleton className="ml-auto h-5 w-8 rounded-full" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
