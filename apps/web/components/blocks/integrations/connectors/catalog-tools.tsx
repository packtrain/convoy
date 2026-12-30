import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useAction, useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ToolInfo, ToolProblem } from "@/convex/integrations/lib/validators";
import { coversTool, type ToolPermission } from "@/convex/lib/contracts/integrations";
import { Ban, ChevronRight, Eye, Layers, Zap } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { getMutationErrorMessage, showConvexErrorToast } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { AlwaysAllowDialog } from "./always-allow-dialog";
import { card, Notice, SearchBox, signsIn, type Account } from "./presentation";

type Listed = FunctionReturnType<typeof api.integrations.tools.list>;
type Tool = Listed["tools"][number];
type Changes = FunctionReturnType<typeof api.integrations.tools.update>;
type Target = { projectId: Id<"projects">; connectionId: Id<"connectorConnections"> };

const problems: Record<ToolProblem, string> = {
  unmarked: "Composio doesn’t mark this tool as read-only anymore, so it doesn’t run. Choose Ask first to let agents ask for it.",
  paid: "Composio charges for this tool now, so it doesn’t run.",
  gone: "The newest version of these tools doesn’t have this one, so it doesn’t run.",
  dropped: "Composio is retiring this tool, or it needs access that this sign-in doesn’t have.",
};
const readsOnly = "Composio doesn’t mark this tool as read-only anymore, so it doesn’t run. To let agents ask for it, connect again with write access.";
const asked = "Only reads now, but it still needs approval, because it was turned on as a change. To let agents run it on their own, turn it off, then on again.";
const presets = {
  none: { icon: Ban, name: "None", means: "Agents can’t use any tool." },
  readOnly: { icon: Eye, name: "Read-only", means: "Allow all read-only tools." },
  ask: { icon: Layers, name: "All tools, ask first", means: "Each change needs approval." },
  always: { icon: Zap, name: "All tools, always allow", means: "Changes run without approval. Tools that can delete ask first, unless you include them." },
};
/** Any other mix, so nobody can pick it. */
const custom = { name: "Custom", means: "Your own mix, from the settings below." };
const unknown = { name: "Unknown", means: "The list of tools isn’t there, so you can only turn all of them off." };
type Preset = keyof typeof presets;
const isAll = (preset: Preset | null): preset is ToolPermission => preset === "ask" || preset === "always";
/** What a tool that changes data does when an agent calls it. */
const settings = { off: "Off", ask: "Ask first", always: "Always allow" };
type Setting = keyof typeof settings;
const hidden = " This includes tools hidden by filters.";
/** How many rows one page adds. */
const page = 50;

/** Read when the connection opens or the version changes, not subscribed: the list comes from the gateway. */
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
    account.operations.map((operation) => ({ operation, name: operation, description: "", effect: account.writes.includes(operation) ? "write" : "read", problem: null, offered: true, always: false }));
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

/** The settings that a save leads to, as on the connection. */
type Next = { on: string[]; writes: string[]; always: string[]; preset?: Preset };

/** Without `listed` the tools can only go off. */
function ToolList({ target, account, tools, listed, reload, widen }: ListProps) {
  const allow = useAction(api.integrations.tools.allow);
  const choose = useAction(api.integrations.tools.preset);
  const access = useMutation(api.integrations.connectors.setAccess);
  const [query, search] = useState("");
  const [enabledOnly, setEnabledOnly] = useState(false);
  const [pending, setPending] = useState<Preset | null>(null);
  /** The one tool that an admin wants to run without asking. */
  const [allowing, setAllowing] = useState<Tool | null>(null);
  if (allowing && !listed) setAllowing(null);
  // Without the list only None can be confirmed.
  if (pending && pending !== "none" && !listed) setPending(null);
  // Once a list says that a tool can delete, only an admin who knew that allowed it.
  const deletes = new Set(tools.filter((tool) => tool.effect === "destructive").map(({ operation }) => operation));
  const allowed = account.always.filter((item) => !listed || coversTool(item, item.operation, deletes.has(item.operation))).map(({ operation }) => operation);
  /** What was on before a save, and what will be. */
  const [saving, setSaving] = useState<(Next & { from: string[]; done?: boolean }) | null>(null);
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));
  // An action answers before the page hears of its change, so what was on would show again in between.
  if (saving?.done && (account.operations !== saving.from || (same(saving.on, saving.from) && same(saving.always, allowed)))) setSaving(null);
  const on = new Set(saving?.on ?? account.operations);
  const isOn = (id: string) => on.has(id);
  const always = new Set(saving?.always ?? allowed);

  const match = toolSearch(query);
  const matches = (tool: Tool) => (!enabledOnly || isOn(tool.operation)) && match(tool);
  // A tool enabled as a change keeps its approval requirement even if it now only reads.
  const writes = new Set(saving?.writes ?? account.writes);
  const isRead = (tool: ToolInfo) => tool.effect === "read" && !writes.has(tool.operation);
  const reads = tools.filter(isRead);
  const changes = tools.filter((tool) => !isRead(tool));
  const enabledReads = reads.filter((tool) => isOn(tool.operation)).length;
  const visibleReads = reads.filter(matches);
  const visibleChanges = changes.filter(matches);

  async function save(next: Next, run: () => Promise<unknown>) {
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
  /** `ask` and `always` are for a tool that changes data. A read is on or off. */
  const change = (tool: Tool, setting: Setting | "on") => {
    const { operation, effect } = tool;
    const operations = [operation];
    const without = (ids: Set<string>) => [...ids].filter((id) => id !== operation);
    const changing = setting === "ask" || setting === "always";
    const next = {
      on: setting === "off" ? without(on) : [...without(on), operation],
      writes: changing ? [...without(writes), operation] : without(writes),
      always: setting === "always" ? [...always, operation] : without(always),
    };
    return save(next, () => {
      if (setting === "off") return access({ ...target, capability: "agent", operations, enabled: false });
      const enable = { ...target, version: account.access!.version, changes: !isRead(tool), operations };
      if (setting === "on") return allow(enable);
      return allow({ ...enable, permission: setting, ...(setting === "always" && effect === "destructive" && { destructive: true }) });
    });
  };
  const set = (tool: Tool, setting: Setting | "on") => (setting === "always" ? setAllowing(tool) : void change(tool, setting));
  const covered = pending && pending !== "none"
    ? tools.filter((tool) => (tool.offered || isOn(tool.operation)) && (isAll(pending) || tool.effect === "read"))
    : [];
  const deleting = covered.filter((tool) => tool.effect === "destructive").length;
  function confirm(destructive = false) {
    if (!pending) return;
    setPending(null);
    const next = {
      on: covered.map((tool) => tool.operation),
      writes: covered.filter((tool) => !isRead(tool)).map((tool) => tool.operation),
      always: pending === "always" ? covered.filter((tool) => !isRead(tool) && (destructive || tool.effect !== "destructive")).map((tool) => tool.operation) : [],
    };
    void save({ ...next, preset: pending }, () => {
      if (pending === "none") return access({ ...target, capability: "agent", enabled: false });
      const chosen = { ...target, review: listed!.review };
      if (pending === "readOnly") return choose({ ...chosen, preset: pending });
      return choose({ ...chosen, preset: "all", permission: pending, ...(pending === "always" && { destructive }) });
    });
  }
  const { limited, readOnly, scopes } = account.access!;
  const canWrite = !limited && (!readOnly || scopes.length === 0);
  // One that was on as a read can go on again as a change, once it's off. The list may be from before that.
  const asChange = (id: string) => writes.has(id) || (canWrite && !isOn(id));
  const problemOf = ({ operation, problem, offered }: Tool) =>
    problem === "unmarked" && asChange(operation) ? null : (problem ?? (offered || isOn(operation) ? null : "dropped"));

  // One with a problem is on, but doesn't run.
  const stopped = tools.filter((tool) => isOn(tool.operation) && problemOf(tool));
  const running = tools.filter((tool) => isOn(tool.operation) && !problemOf(tool));
  const alone = running.filter((tool) => isRead(tool) || always.has(tool.operation)).length;
  const [readers, changers] = [tools.filter((tool) => tool.effect === "read"), tools.filter((tool) => tool.effect !== "read")];
  const complete = (own: Tool[]) => own.every((tool) => !tool.offered || (isOn(tool.operation) && !problemOf(tool)));
  function current(): Preset | "custom" | null {
    if (saving?.preset) return saving.preset;
    if (on.size === 0) return "none";
    if (!listed) return null;
    if (complete(readers) && !changers.some((tool) => isOn(tool.operation))) return "readOnly";
    if (!canWrite || !complete(tools)) return "custom";
    // Those that delete are the admin's own choice.
    const mild = changes.filter((tool) => isOn(tool.operation) && tool.effect !== "destructive");
    if (always.size === 0) return "ask";
    return mild.every((tool) => always.has(tool.operation)) ? "always" : "custom";
  }
  const noChanges = !listed ? null : !canWrite ? "This sign-in can only read." : changers.length === 0 ? "No tool here changes data." : null;
  const filtered = enabledOnly || !!query.trim();
  const locked = (enabled: boolean) => saving !== null || (!listed && !enabled);
  const shared = { isOn, problemOf, wasChange: (id: string) => writes.has(id), isAlways: (id: string) => always.has(id), canWrite, locked, set };
  return (
    <section className="mt-6">
      {listed && listed.latest !== listed.version && <Update target={target} listed={listed} />}
      <div className="mb-4 flex items-center justify-between gap-3">
        <div aria-live="polite">
          <div className="flex flex-wrap items-baseline gap-x-2.5">
            <h2 className="text-base font-semibold">Agent tools</h2>
            <span className="text-xs text-muted-foreground tabular-nums">
              {listed ? `${on.size} of ${tools.length} tools enabled` : `${toolCount(on.size)} enabled`}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {on.size
              ? `${alone} without approval · ${running.length - alone} requiring approval${stopped.length ? ` · ${stopped.length} can’t run` : ""}`
              : "Agents can’t use this connection."}
          </p>
        </div>
        <Presets current={current()} noChanges={noChanges} locked={locked} pick={setPending} />
      </div>
      {allowing && (
        <AlwaysAllowDialog
          connection={account.name}
          tool={{ name: allowing.name, destructive: allowing.effect === "destructive" }}
          confirm={() => void change(allowing, "always")}
          cancel={() => setAllowing(null)}
        />
      )}
      {pending === "always" && (
        <AlwaysAllowDialog
          connection={account.name}
          deleting={deleting}
          note={`Agents can also read all data available to ${account.name}.${filtered ? hidden : ""}`}
          confirm={confirm}
          cancel={() => setPending(null)}
        />
      )}
      {pending && pending !== "always" && (
        <PresetConfirmation
          preset={pending}
          on={on}
          covered={covered}
          account={account.name}
          keepsApproval={covered.some((tool) => tool.effect === "read" && writes.has(tool.operation))}
          filtered={filtered}
          confirm={() => confirm()}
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
        Workspace agents use these through Convoy CLI and MCP, on everything {signsIn(account.access!) ? "this account" : account.service.name} can reach.
        {listed && ` Tools version ${listed.version}.`}
      </p>
    </section>
  );
}

function toolCount(n: number) {
  return n === 1 ? "1 tool" : `${n} tools`;
}

type ConfirmationProps = {
  preset: Exclude<Preset, "always">;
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
      description={filtered ? text + hidden : text}
      onClose={cancel}
      confirm={{ label: action, onClick: confirm }}
    />
  );
}

/** Radix also selects by initial when closed. */
function ignoreInitials(event: KeyboardEvent) {
  const shortcut = event.ctrlKey || event.metaKey || event.altKey;
  if (event.key.length === 1 && event.key !== " " && !shortcut) event.preventDefault();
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
          onKeyDown={ignoreInitials}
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
                disabled={locked(preset === "none") || (isAll(preset) && !!noChanges)}
                className="rounded-lg py-1.5 pl-2 data-[disabled]:text-muted-foreground data-[disabled]:opacity-100"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-background text-violet-600 dark:text-violet-400">
                  <Icon className="size-5" />
                </span>
                <span>
                  <span className="block font-medium">{name}</span>
                  <span className="block text-xs text-muted-foreground">{(isAll(preset) && noChanges) || means}</span>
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
  isAlways: (id: string) => boolean;
  canWrite: boolean;
  locked: (enabled: boolean) => boolean;
  set: (tool: Tool, setting: Setting | "on") => void;
};

const disclosure = "size-4 shrink-0 text-muted-foreground group-aria-expanded:rotate-90";

function toolSearch(query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return (tool: ToolInfo) => {
    if (!words.length) return true;
    const text = `${tool.operation} ${tool.name} ${tool.description}`.toLowerCase();
    return words.every((word) => text.includes(word));
  };
}

export function ConnectionTabs({ tools, children }: { tools?: ToolInfo[]; children: ReactNode }) {
  const [query, search] = useState("");
  if (!tools?.length) return children;
  const matches = tools.filter(toolSearch(query));
  return (
    <Tabs defaultValue="connection" className="gap-4">
      <TabsList variant="underline" aria-label="Connection setup">
        <TabsTrigger value="connection">Connection</TabsTrigger>
        <TabsTrigger value="tools">Tools ({tools.length})</TabsTrigger>
      </TabsList>
      <TabsContent value="connection" className="space-y-5">
        {children}
      </TabsContent>
      <TabsContent value="tools" className="space-y-3">
        <SearchBox label="Search tools" value={query} change={search} />
        <div key={query} className="h-[min(40dvh,22rem)] overflow-y-auto">
          {!matches.length && <p className="text-muted-foreground">No tools match your search.</p>}
          {[true, false].map((read) => {
            const group = matches.filter((tool) => (tool.effect === "read") === read);
            return group.length > 0 && (
              <ToolGroupList key={String(read)} read={read} tools={group} count={group.length}>
                {(tool) => <ToolRow key={tool.operation} tool={tool} />}
              </ToolGroupList>
            );
          })}
        </div>
      </TabsContent>
    </Tabs>
  );
}

function ToolGroup({ read, enabled, total, tools, isOn, problemOf, wasChange, isAlways, canWrite, locked, set }: GroupProps) {
  const alone = tools.filter((tool) => isAlways(tool.operation)).length;
  const hint = read ? "No approval needed" : alone ? `${alone} without approval` : "Each change needs approval";
  return (
    <ToolGroupList read={read} tools={tools} count={`${enabled} of ${total} on`} hint={hint}>
      {(tool) => {
        const checked = isOn(tool.operation);
        const problem = problemOf(tool);
        const needsApproval = wasChange(tool.operation) && !isAlways(tool.operation);
        const disabled = locked(checked) || (!!problem && !checked);
        const { name, operation } = tool;
        const offered = !locked(false) && canWrite && tool.offered && (!problem || problem === "unmarked");
        return (
          <ToolRow
            key={tool.operation}
            tool={tool}
            warning={problem === "unmarked" && !canWrite ? readsOnly : problem && problems[problem]}
            needsApproval={tool.effect === "read" && needsApproval}
          >
            {read ? (
              <Switch aria-label={name} checked={checked} disabled={disabled} onCheckedChange={(next) => set(tool, next ? "on" : "off")} />
            ) : (
              <ChangeSetting
                name={name}
                // One that is on as a read, and changes data now, does neither.
                value={!checked ? "off" : !wasChange(operation) ? null : isAlways(operation) ? "always" : "ask"}
                disabled={disabled}
                always={offered}
                ask={offered || (!locked(false) && wasChange(operation))}
                set={(setting) => set(tool, setting)}
              />
            )}
          </ToolRow>
        );
      }}
    </ToolGroupList>
  );
}

function ToolGroupList<T extends ToolInfo>({ read, tools, count, hint, children }: {
  read: boolean;
  tools: T[];
  count: ReactNode;
  hint?: string;
  children: (tool: T) => ReactNode;
}) {
  const [shown, show] = useState(page);
  const visible = tools.slice(0, shown);
  return (
    <Collapsible defaultOpen className="mb-4" role="group" aria-label={read ? "Tools that only read" : "Tools that change data"}>
      <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-2 rounded-lg bg-muted px-3 py-2 text-left hover:bg-accent">
        <ChevronRight className={disclosure} />
        <span className="flex flex-1 flex-wrap items-center gap-x-2">
          <span className="font-medium">{read ? "Read-only" : "Changes"}</span>
          {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
        </span>
        <span className="text-xs whitespace-nowrap text-muted-foreground">{count}</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="divide-y">
          {visible.map(children)}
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
  tool: ToolInfo;
  warning?: string | null;
  needsApproval?: boolean;
  /** The control at the end. */
  children?: ReactNode;
};

type ChangeSettingProps = {
  name: string;
  /** Null for one that is on but neither asks nor runs. */
  value: Setting | null;
  disabled: boolean;
  /** Whether it can go there. One that isn't on offer anymore can still go back to asking. */
  ask: boolean;
  always: boolean;
  set: (setting: Setting) => void;
};

/** What a tool that changes data does: nothing, ask each time, or run. */
function ChangeSetting({ name, value, disabled, set, ...can }: ChangeSettingProps) {
  // Only after the select returned the focus, because Always allow opens a dialog.
  const selection = useRef<Setting | null>(null);
  const [open, setOpen] = useState(false);
  return (
    <Select
      value={value ?? ""}
      open={open}
      onOpenChange={(next) => setOpen(next && !disabled)}
      onValueChange={(setting) => {
        selection.current = setting as Setting;
      }}
    >
      {/* One width, so they line up. Only Off is muted, or the others look disabled. */}
      <SelectTrigger
        variant="badge"
        aria-label={name}
        // Not `disabled`, which would take the keyboard focus away on every save.
        aria-disabled={disabled}
        onKeyDown={ignoreInitials}
        className={cn("w-32 shrink-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-50", value !== "off" && "font-medium text-foreground")}
      >
        <SelectValue placeholder="On">
          {value === "always" && <Zap className="size-3 text-violet-600 dark:text-violet-400" />}
          {value ? settings[value] : "On"}
        </SelectValue>
      </SelectTrigger>
      <SelectContent
        position="popper"
        align="end"
        onCloseAutoFocus={() => {
          if (selection.current) set(selection.current);
          selection.current = null;
        }}
      >
        {(Object.keys(settings) as Setting[]).map((setting) => (
          <SelectItem key={setting} value={setting} disabled={setting !== "off" && !can[setting]}>
            {settings[setting]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function ToolRow({ tool, warning, needsApproval, children }: ToolRowProps) {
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
        {children}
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
            <ToolNames title="Back to Ask first, because they can delete or overwrite data now" tools={changes.changed.filter(({ operation }) => changes.asking.includes(operation))} />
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
    <div role="status" aria-label="Loading tools" className="mt-6 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-baseline gap-x-2.5">
            <Skeleton className="h-5 w-20" />
            <Skeleton className="h-3 w-28" />
          </div>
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
