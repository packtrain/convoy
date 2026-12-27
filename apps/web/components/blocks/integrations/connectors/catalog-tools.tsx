import { useEffect, useState } from "react";
import { useAction, useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ToolInfo, ToolProblem } from "@/convex/integrations/lib/validators";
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
  unmarked: "Composio doesn’t offer this tool as read-only anymore, so it doesn’t run.",
  paid: "Composio charges for this tool now, so it doesn’t run.",
  dropped: "Composio is retiring this tool, or it needs access that this sign-in doesn’t have.",
};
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

/** Which of the service's read-only tools agents may use, by name (docs/specs/connectors.md#tools-from-the-catalog). */
export function CatalogTools({ projectId, account }: { projectId: Id<"projects">; account: Account }) {
  const target = { projectId, connectionId: account.connectionId };
  const connected = account.health === "Connected";
  const { listed, error, retry } = useTools(target, account.access!.version, connected);
  // Those that were on come first. Switching one later doesn't move its row.
  const [first] = useState(account.operations);
  if (connected && !listed && !error) return <Loading />;
  // Without the gateway, only the names of the tools that are on are known. They can still go off.
  const known = listed?.tools ?? account.operations.map((operation) => ({ operation, name: operation, description: "", problem: null }));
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
      <ToolList target={target} account={account} tools={tools} listed={listed} />
    </>
  );
}

/** Without `listed` the tools can only go off. */
function ToolList({ target, account, tools, listed }: { target: Target; account: Account; tools: ToolInfo[]; listed: Listed | null }) {
  const allow = useAction(api.integrations.tools.allow);
  const access = useMutation(api.integrations.connectors.setAccess);
  const [query, search] = useState("");
  const [count, show] = useState(page);
  /** The names being saved, and where they are going. */
  const [saving, setSaving] = useState<{ operations: string[]; enabled: boolean } | null>(null);
  const isOn = (id: string) => (saving?.operations.includes(id) ? saving.enabled : account.operations.includes(id));

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = tools.filter((tool) => {
    const text = `${tool.operation} ${tool.name} ${tool.description}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const visible = matches.slice(0, count);
  const usable = visible.filter((tool) => !tool.problem).map((tool) => tool.operation);
  const all = usable.length > 0 && usable.every(isOn);
  /** Off also covers the ones that can't run right now, because their mark could come back. */
  const groupNames = (next: boolean) => (next ? usable : visible.map((tool) => tool.operation).filter(isOn));

  async function change(operations: string[], enabled: boolean) {
    setSaving({ operations, enabled });
    try {
      if (enabled) await allow({ ...target, version: account.access!.version, operations: operations.filter((id) => !account.operations.includes(id)) });
      else await access({ ...target, capability: "agent", operations, enabled });
    } catch (error) {
      showConvexErrorToast(error, "Could not update connection");
    } finally {
      setSaving(null);
    }
  }
  const locked = (enabled: boolean) => saving !== null || (!listed && !enabled);
  return (
    <section className="mt-5">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="font-medium">Read-only tools</h2>
        <span className="text-xs text-muted-foreground">
          {account.operations.length} {listed ? `of ${tools.length} on` : "on"}
        </span>
      </div>
      {listed && listed.latest !== listed.version && <Update target={target} listed={listed} />}
      {(tools.length > 8 || query !== "") && (
        <div className="mb-3">
          <SearchBox
            label="Search tools"
            value={query}
            change={(value) => {
              search(value);
              show(page);
            }}
          />
        </div>
      )}
      {visible.length === 0 ? (
        <p className="rounded-xl border px-4 py-6 text-center text-muted-foreground">
          {tools.length === 0 ? "No tool is on for agents." : "No matching tools. Try another search."}
        </p>
      ) : (
        <div className={group} role="group" aria-label="Agent tools">
          {usable.length > 1 && (
            <label className={cn(row, "cursor-pointer bg-muted/30")}>
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{matches.length > visible.length || words.length > 0 ? `These ${all ? groupNames(false).length : usable.length} tools` : "All tools"}</span>
                <span className="block text-xs text-muted-foreground">Every tool shown here. A tool added later starts off.</span>
              </span>
              <Switch checked={all} disabled={locked(all)} onCheckedChange={(next) => void change(groupNames(next), next)} />
            </label>
          )}
          {visible.map(({ operation, name, description, problem }) => {
            const enabled = isOn(operation);
            return (
              <label key={operation} className={cn(row, "cursor-pointer")}>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium [overflow-wrap:anywhere]">{name}</span>
                  {name !== operation && <span className="block font-mono text-[11px] text-muted-foreground [overflow-wrap:anywhere]">{operation}</span>}
                  {problem ? (
                    <span className="mt-0.5 block text-xs text-warning-foreground">{problems[problem]}</span>
                  ) : (
                    description && <span className="mt-0.5 line-clamp-2 text-xs text-muted-foreground" title={description}>{description}</span>
                  )}
                </span>
                <Switch
                  aria-label={name}
                  checked={enabled}
                  disabled={locked(enabled) || (!!problem && !enabled)}
                  onCheckedChange={(next) => void change([operation], next)}
                />
              </label>
            );
          })}
        </div>
      )}
      {matches.length > visible.length && (
        <Button variant="outline" size="sm" className="mt-3 w-full" onClick={() => show(count + page)}>
          Show {Math.min(page, matches.length - visible.length)} more of {matches.length}
        </Button>
      )}
      <p className="mt-2 text-xs text-muted-foreground">
        Project agents run these through Convoy CLI and MCP, on everything {signsIn(account.access!) ? "this account" : account.service.name} can read.{" "}
        {account.access!.readOnly ? "No write access." : "The sign-in could also change data, but Convoy runs only tools marked read-only."}
        {listed && ` Tools version ${listed.version}.`}
      </p>
    </section>
  );
}

/** The connection keeps its tools' version until an admin has seen what a newer one changes. */
function Update({ target, listed }: { target: Target; listed: Listed }) {
  const update = useAction(api.integrations.tools.update);
  const [changes, setChanges] = useState<Changes | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(accept?: string) {
    setBusy(true);
    try {
      const result = await update({ ...target, accept });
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
          {listed.version} → {listed.latest}. Nothing changes until you update.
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
            <ToolNames title="Still on, with a different description or input" tools={changes.changed} />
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
        {tools.map(({ operation, name, problem }) => (
          <li key={operation} className="[overflow-wrap:anywhere]">
            {name}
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
      <div className="mb-3 flex items-center justify-between">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-3 w-16" />
      </div>
      <Skeleton className="mb-3 h-8" />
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
