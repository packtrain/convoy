import { useEffect, useState, type ReactNode } from "react";
import { useAction, useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ToolInfo, ToolProblem } from "@/convex/integrations/lib/validators";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { getMutationErrorMessage, showConvexErrorToast } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { group, Notice, row, SearchBox, signsIn, type Account } from "./presentation";

type Listed = FunctionReturnType<typeof api.integrations.tools.list>;
type Changes = FunctionReturnType<typeof api.integrations.tools.update>;
type Target = { projectId: Id<"projects">; connectionId: Id<"connectorConnections"> };

const problems: Record<ToolProblem, string> = {
  unmarked: "Composio doesn’t mark this tool as read-only anymore, so it doesn’t run. Turn it off, then on again to let agents ask for it.",
  paid: "Composio charges for this tool now, so it doesn’t run.",
  gone: "The newest version of these tools doesn’t have this one, so it doesn’t run.",
  dropped: "Composio is retiring this tool, or it needs access that this sign-in doesn’t have.",
};
const readsOnly = "Composio doesn’t mark this tool as read-only anymore, so it doesn’t run. To let agents ask for it, connect again with write access.";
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
  function retry() {
    setLoaded(null);
    setAttempt((count) => count + 1);
  }
  // Another version's list, or what loaded before the gateway stopped, says nothing about what can go on now.
  const own = connected && loaded?.version === version ? loaded : null;
  return { listed: own?.listed ?? null, error: own?.error, retry };
}

/** Which of the service's tools agents may use, by name (docs/specs/connectors.md#tools-from-the-catalog). `widen` starts a sign-in with write access. */
export function CatalogTools({ projectId, account, widen }: { projectId: Id<"projects">; account: Account; widen?: () => void }) {
  const target = { projectId, connectionId: account.connectionId };
  const connected = account.health === "Connected";
  const { listed, error, retry } = useTools(target, account.access!.version, connected);
  // Those that were on come first. Switching one later doesn't move its row.
  const [first] = useState(account.operations);
  if (connected && !listed && !error) return <Loading />;
  // Without the gateway, only the names of the tools that are on are known. They can still go off.
  const known: ToolInfo[] =
    listed?.tools ??
    account.operations.map((operation) => ({ operation, name: operation, description: "", effect: account.writes.includes(operation) ? "write" : "read", problem: null }));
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
      <ToolList target={target} account={account} tools={tools} listed={listed} widen={widen} />
    </>
  );
}

type ListProps = { target: Target; account: Account; tools: ToolInfo[]; listed: Listed | null; widen?: () => void };

/** Without `listed` the tools can only go off. */
function ToolList({ target, account, tools, listed, widen }: ListProps) {
  const allow = useAction(api.integrations.tools.allow);
  const access = useMutation(api.integrations.connectors.setAccess);
  const [query, search] = useState("");
  /** The names being saved, and where they are going. */
  const [saving, setSaving] = useState<{ operations: string[]; enabled: boolean } | null>(null);
  const isOn = (id: string) => (saving?.operations.includes(id) ? saving.enabled : account.operations.includes(id));

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = tools.filter((tool) => {
    const text = `${tool.operation} ${tool.name} ${tool.description}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  // One that an admin turned on as a change needs approval, also if it only reads by now.
  const isRead = (tool: ToolInfo) => tool.effect === "read" && !account.writes.includes(tool.operation);
  const [reads, changes] = [matches.filter(isRead), matches.filter((tool) => !isRead(tool))];

  async function change(operations: string[], enabled: boolean, changes: boolean) {
    setSaving({ operations, enabled });
    try {
      if (enabled) await allow({ ...target, version: account.access!.version, changes, operations: operations.filter((id) => !account.operations.includes(id)) });
      else await access({ ...target, capability: "agent", operations, enabled });
    } catch (error) {
      showConvexErrorToast(error, "Could not update connection");
    } finally {
      setSaving(null);
    }
  }
  const { limited, readOnly, scopes } = account.access!;
  const canWrite = !limited && (!readOnly || scopes.length === 0);
  // One that was on as a read can go on again as a change, once it's off. The list may be from before that.
  const asChange = (id: string) => account.writes.includes(id) || (canWrite && !isOn(id));
  const problemOf = ({ operation, problem }: ToolInfo) => (problem === "unmarked" && asChange(operation) ? null : problem);
  const locked = (enabled: boolean) => saving !== null || (!listed && !enabled);
  const shared = { isOn, problemOf, canWrite, locked, searching: words.length > 0 };
  const total = (own: ToolInfo[]) => `${own.filter((tool) => account.operations.includes(tool.operation)).length} ${listed ? `of ${own.length} on` : "on"}`;
  return (
    <section className="mt-5">
      {listed && listed.latest !== listed.version && <Update target={target} listed={listed} />}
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
        <ToolGroup key={`reads ${query}`} title="Tools that only read" count={total(tools.filter(isRead))} tools={reads} bulk {...shared} change={(ids, enabled) => void change(ids, enabled, false)}>
          Agents run these on their own.
        </ToolGroup>
      )}
      {changes.length > 0 && (
        <ToolGroup key={`changes ${query}`} title="Tools that change data" count={total(tools.filter((tool) => !isRead(tool)))} tools={changes} {...shared} change={(ids, enabled) => void change(ids, enabled, true)}>
          An agent can only ask to use these. The person it works for sees the exact change in Convoy, and it runs once after they approve it.
        </ToolGroup>
      )}
      {!!listed?.locked && !query && (
        <div className={cn(group, row, "mb-6")}>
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

type GroupProps = {
  title: string;
  count: string;
  tools: ToolInfo[];
  /** One switch for all of those shown. Tools that change data go on one by one. */
  bulk?: boolean;
  searching: boolean;
  isOn: (id: string) => boolean;
  problemOf: (tool: ToolInfo) => ToolProblem | null;
  canWrite: boolean;
  locked: (enabled: boolean) => boolean;
  change: (operations: string[], enabled: boolean) => void;
  children: ReactNode;
};

function ToolGroup({ title, count, tools, bulk = false, searching, isOn, problemOf, canWrite, locked, change, children }: GroupProps) {
  const [shown, show] = useState(page);
  const visible = tools.slice(0, shown);
  const usable = visible.filter((tool) => !problemOf(tool)).map((tool) => tool.operation);
  const all = usable.length > 0 && usable.every(isOn);
  /** Off also covers the ones that can't run right now, because their mark could come back. */
  const names = (next: boolean) => (next ? usable : visible.map((tool) => tool.operation).filter(isOn));
  return (
    <section className="mb-6" aria-label={title}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-medium">{title}</h2>
        <span className="shrink-0 text-xs text-muted-foreground">{count}</span>
      </div>
      <p className="mt-0.5 mb-3 text-xs text-muted-foreground">{children}</p>
      <div className={group} role="group" aria-label={title}>
        {bulk && usable.length > 1 && (
          <label className={cn(row, "cursor-pointer bg-muted/30")}>
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{tools.length > visible.length || searching ? `These ${all ? names(false).length : usable.length} tools` : "All tools that only read"}</span>
              <span className="block text-xs text-muted-foreground">Every tool shown here. A tool added later starts off.</span>
            </span>
            <Switch checked={all} disabled={locked(all)} onCheckedChange={(next) => change(names(next), next)} />
          </label>
        )}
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
              </span>
              <Switch aria-label={name} checked={enabled} disabled={locked(enabled) || (!!problem && !enabled)} onCheckedChange={(next) => change([operation], next)} />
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
    <div className={cn(group, row, "mb-3")}>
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
      <Skeleton className="mb-5 h-8" />
      <div className="mb-1.5 flex items-center justify-between">
        <Skeleton className="h-4 w-36" />
        <Skeleton className="h-3 w-16" />
      </div>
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
