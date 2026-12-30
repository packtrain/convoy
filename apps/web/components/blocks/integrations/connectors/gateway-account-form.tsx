import { useMemo, useState } from "react";
import { useAction, useMutation, useQueries, useQuery } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { ArrowLeft, ChevronRight, Ellipsis, KeyRound, Unplug, Zap } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { GatewayAccountInfo, GatewayImpact } from "@/convex/integrations/lib/validators";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { showConvexErrorToast } from "@/lib/errors";
import { AppLink, type RouteTarget } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { composio, group, gatewayBrand, healthLabels, Hero, Mark, Notice, row } from "./presentation";

type ProjectId = Id<"projects">;
type Props = {
  organizationId: Id<"organizations">;
  account?: GatewayAccountInfo;
  accounts: GatewayAccountInfo[];
  /** Whether this deployment can store a key. */
  available: boolean;
  back: RouteTarget;
  connection: (projectAlias: string, connectionId: string) => RouteTarget;
  added: (gatewayAccountId: string) => void;
  removed: () => void;
};

export const keysUnavailable =
  "This deployment isn’t set up to add accounts or replace keys. You can still turn off access and disconnect accounts.";

const count = (amount: number) => `${amount} ${amount === 1 ? "connection" : "connections"}`;

const accountProblems: Record<Exclude<GatewayAccountInfo["health"], "connected">, string> = {
  expired: "This API key doesn’t work anymore. Reads through the account are stopped until you replace it.",
  off: "Gateway calls are off on this deployment, so reads through this account are blocked.",
  addedInTest: "This account was added in test mode, so it doesn’t work now that this deployment is in live mode. Add it again to use it.",
  addedInLive: "This account was added in live mode, so it doesn’t work while this deployment is in test mode.",
};

/** One account: its name, its key and the projects that may use it, saved together. */
export function GatewayAccountForm({ organizationId, account, accounts, available, back, connection, added, removed }: Props) {
  const add = useAction(api.integrations.gateways.add);
  const rotate = useAction(api.integrations.gateways.rotate);
  const update = useMutation(api.integrations.gateways.update);
  const disconnect = useMutation(api.integrations.gateways.disconnect);
  // What this admin typed and over which name. Until that is an edit, another admin's rename shows up and is never undone.
  const [typed, type] = useState<{ text: string; from?: string } | null>(null);
  const name = typed && (typed.text.trim() !== typed.from || typed.from === account?.name) ? typed.text : (account?.name ?? "");
  const [typedKey, setKey] = useState("");
  const replaceable = !account || (available && (account.health === "connected" || account.health === "expired"));
  const [wanted, replace] = useState(!account || account.health === "expired");
  const replacing = wanted && replaceable;
  const key = replacing ? typedKey : "";
  // Only what the admin toggled, so a save never repeats a stale list.
  const [toggled, toggle] = useState<Record<ProjectId, boolean>>({});
  const [expanded, expand] = useState<ProjectId | null>(null);
  const [dialog, show] = useState<"save" | "disconnect" | null>(null);
  const [busy, setBusy] = useState(false);

  const projects = account?.projects ?? [];
  // A toggle that matches the account again is no longer a change, whoever caused the match.
  const settled = projects.filter((project) => toggled[project.projectId] === project.enabled);
  if (settled.length > 0)
    toggle((current) => {
      const rest = { ...current };
      for (const { projectId } of settled) delete rest[projectId];
      return rest;
    });
  const changes = projects.filter((project) => (toggled[project.projectId] ?? project.enabled) !== project.enabled);
  const enable = changes.filter((project) => !project.enabled).map((project) => project.projectId);
  const disable = changes.filter((project) => project.enabled).map((project) => project.projectId);
  const stops = changes.filter((project) => project.enabled && project.connections > 0);
  const using = projects.filter((project) => project.connections > 0);
  const impact = useStops(organizationId, account?.gatewayAccountId, !dialog ? [] : dialog === "save" ? stops : using);
  const reviewed = impact?.connections.map((item) => item.connectionId);
  const trimmed = name.trim();
  const taken = accounts.some(
    (item) => item.gatewayAccountId !== account?.gatewayAccountId && item.name.toLowerCase() === trimmed.toLowerCase()
  );
  const dirty = !account || trimmed !== account.name || !!key || changes.length > 0;

  async function perform(action: () => Promise<unknown>, failure: string) {
    setBusy(true);
    try {
      await action();
      show(null);
    } catch (error) {
      showConvexErrorToast(error, failure);
    } finally {
      setBusy(false);
    }
  }
  const save = () =>
    perform(async () => {
      if (!account) {
        added(await add({ organizationId, name: trimmed, gatewayKey: key }));
        return;
      }
      const edited = {
        organizationId,
        gatewayAccountId: account.gatewayAccountId,
        name: trimmed === account.name ? undefined : trimmed,
        enable,
        disable,
        reviewed,
      };
      if (key) {
        await rotate({ ...edited, gatewayKey: key });
        setKey("");
        replace(false);
      } else await update(edited);
      type(null);
      toggle({});
      toast.success("Changes saved");
    }, "Could not save the gateway account");

  return (
    <div className="min-w-0 text-sm">
      <nav aria-label="Gateway account" className="mb-5 flex items-center gap-2 text-xs text-muted-foreground">
        <AppLink className="flex shrink-0 items-center gap-2 hover:text-foreground" href={back}>
          <ArrowLeft className="size-3.5" />
          Gateway accounts
        </AppLink>
        <ChevronRight className="size-3 shrink-0" />
        <span className="truncate text-foreground" aria-current="page">
          {account?.name ?? "New account"}
        </span>
      </nav>
      <Hero
        brand={composio}
        title={account?.name ?? "Add gateway account"}
        subtitle={account ? `Composio · ${account.identity}` : "Composio"}
        health={account && healthLabels[account.health]}
        actions={
          account && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button className="self-start bg-background" variant="outline" size="icon-sm" aria-label="Account actions" disabled={busy}>
                  <Ellipsis />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem variant="destructive" onSelect={() => show("disconnect")}>
                  <Unplug />
                  Disconnect
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )
        }
      />
      {account && account.health !== "connected" && (
        <div className="mt-5">
          <Notice>
            {accountProblems[account.health]}
          </Notice>
        </div>
      )}
      <form
        className="mt-7"
        onSubmit={(event) => {
          event.preventDefault();
          if (stops.length > 0) show("save");
          else void save();
        }}
      >
        <div className="space-y-5">
          <label className="grid gap-2 font-medium">
            <span>Account name</span>
            <Input
              required
              maxLength={80}
              placeholder="Production"
              disabled={busy}
              value={name}
              aria-invalid={taken}
              onChange={(event) => type({ text: event.target.value, from: account?.name })}
            />
            {taken && <span className="block text-xs font-normal text-destructive">Another gateway account has this name.</span>}
          </label>
          {replacing ? (
            <div className="space-y-2">
              <label htmlFor="gateway-key" className="block font-medium">
                API key
              </label>
              <div className="flex gap-2">
                <Input
                  id="gateway-key"
                  type="password"
                  autoComplete="new-password"
                  required={!account}
                  disabled={busy}
                  value={key}
                  onChange={(event) => setKey(event.target.value)}
                />
                {account && account.health !== "expired" && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      replace(false);
                      setKey("");
                    }}
                  >
                    Cancel
                  </Button>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                {account
                  ? "Use another key of the same Composio project. Connections and workspace access stay as they are."
                  : "A project API key, from Composio’s project settings. It reaches everything in that project, so use one made for Convoy."}
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="font-medium">API key</p>
              <div className="flex items-center gap-3 rounded-lg border bg-muted/25 py-2 pr-2 pl-3">
                <KeyRound className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate font-mono text-xs">•••• •••• {account?.keyHint}</span>
                {replaceable && (
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => replace(true)}>
                    Replace key
                  </Button>
                )}
              </div>
              {!available && <p className="text-xs text-muted-foreground">{keysUnavailable}</p>}
            </div>
          )}
        </div>
        {account ? (
          <section className="mt-7">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="font-medium">Workspace access</h2>
              <span className="text-xs text-muted-foreground">
                {projects.filter((project) => toggled[project.projectId] ?? project.enabled).length} of {projects.length} on
              </span>
            </div>
            <div className={group}>
              {projects.map((project) => {
                const on = toggled[project.projectId] ?? project.enabled;
                const open = expanded === project.projectId;
                return (
                  <div key={project.projectId} className="px-4">
                    <div className="flex h-12 items-center gap-3">
                      <span className="flex min-w-0 flex-1 gap-1.5">
                        <span className="truncate font-medium">{project.name}</span>
                        <span className="shrink-0 text-muted-foreground">{project.alias}</span>
                      </span>
                      {project.connections > 0 && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="shrink-0 text-muted-foreground"
                          aria-expanded={open}
                          onClick={() => expand(open ? null : project.projectId)}
                        >
                          {count(project.connections)}
                          <ChevronRight className={cn("transition-transform", open && "rotate-90")} />
                        </Button>
                      )}
                      <Switch
                        aria-label={`Let ${project.name} (${project.alias}) use this account`}
                        checked={on}
                        disabled={busy}
                        onCheckedChange={(checked) => toggle((current) => ({ ...current, [project.projectId]: checked }))}
                      />
                    </div>
                    {open && (
                      <div className="pb-3">
                        <Dependents
                          target={{ organizationId, gatewayAccountId: account.gatewayAccountId, projectId: project.projectId }}
                          href={(connectionId) => connection(project.alias, connectionId)}
                        />
                      </div>
                    )}
                    {!on && project.connections > 0 && (
                      <p className="pb-3 text-xs text-warning">
                        {project.enabled ? `Saving will block ${count(project.connections)}.` : `${count(project.connections)} blocked.`} Other
                        workspaces aren’t affected.
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">Each workspace signs in to its own services. It never sees the API key.</p>
          </section>
        ) : (
          <p className="mt-5 text-muted-foreground">No workspace can use the account until you turn it on in the next step.</p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          {account ? (
            dirty && (
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  type(null);
                  setKey("");
                  replace(account.health === "expired");
                  toggle({});
                }}
              >
                Discard
              </Button>
            )
          ) : (
            <Button type="button" variant="ghost" asChild>
              <AppLink href={back}>Cancel</AppLink>
            </Button>
          )}
          <Button disabled={busy || !dirty || !trimmed || taken || (!account && !key.trim())}>{account ? "Save changes" : "Add account"}</Button>
        </div>
      </form>
      {account && dialog === "save" && (
        <ConfirmDialog
          open
          title="Turn off access?"
          busy={busy}
          disabled={busy}
          dismissible={!busy}
          onClose={() => show(null)}
          confirm={{
            label: "Turn off and save",
            variant: "destructive",
            autoCloseOnClick: false,
            disabled: !impact,
            onClick: () => void save(),
          }}
        >
          <Impact impact={impact}>
            Reads stop for these connections. No other account takes over, and you can turn access back on.
          </Impact>
        </ConfirmDialog>
      )}
      {account && dialog === "disconnect" && (
        <ConfirmDialog
          open
          title={`Disconnect ${account.name}?`}
          dialogContentClassName="[overflow-wrap:anywhere]"
          busy={busy}
          disabled={busy}
          dismissible={!busy}
          onClose={() => show(null)}
          confirm={{
            label: "Disconnect",
            variant: "destructive",
            autoCloseOnClick: false,
            disabled: !impact,
            onClick: () =>
              void perform(async () => {
                await disconnect({ organizationId, gatewayAccountId: account.gatewayAccountId, reviewed });
                toast.success("Gateway account disconnected");
                removed();
              }, "Could not disconnect the gateway account"),
          }}
        >
          <Impact impact={impact}>
            This deletes the key and blocks every connection through the account for good. Adding the key again won’t unblock them. Their
            sign-ins stay in Composio until you remove them there.
          </Impact>
        </ConfirmDialog>
      )}
    </div>
  );
}

type Listed<Item> = Item & { project: string };
type Stops = { connections: Listed<GatewayImpact["connections"][number]>[]; automations: Listed<GatewayImpact["automations"][number]>[] };

/** What stops in the projects, once every answer is in. One query each, as a project can near a transaction's read limit. */
function useStops(
  organizationId: Id<"organizations">,
  gatewayAccountId: Id<"gatewayAccounts"> | undefined,
  projects: GatewayAccountInfo["projects"]
): Stops | undefined {
  const ids = projects.map((project) => project.projectId).join(" ");
  const queries = useMemo(() => {
    const list = gatewayAccountId ? ids.split(" ").filter(Boolean) : [];
    return Object.fromEntries(
      list.map((projectId) => [projectId, { query: api.integrations.gateways.impact, args: { organizationId, gatewayAccountId: gatewayAccountId!, projectId } }])
    );
  }, [ids, organizationId, gatewayAccountId]);
  const results: Record<string, GatewayImpact | Error | undefined> = useQueries(queries);
  const stops: Stops = { connections: [], automations: [] };
  for (const { projectId, name, alias } of projects) {
    const result = results[projectId];
    if (result instanceof Error) throw result;
    if (!result) return undefined;
    const project = `${name} · ${alias}`;
    stops.connections.push(...result.connections.map((item) => ({ ...item, project })));
    stops.automations.push(...result.automations.map((item) => ({ ...item, project })));
  }
  return stops;
}

type Target = FunctionArgs<typeof api.integrations.gateways.impact>;

function Dependents({ target, href }: { target: Target; href: (id: string) => RouteTarget }) {
  const impact = useQuery(api.integrations.gateways.impact, target);
  if (!impact) return <Skeleton className="h-10 w-full rounded-lg" />;
  return impact.connections.map((item) => (
    <AppLink key={item.connectionId} href={href(item.connectionId)} className="flex items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-muted/60">
      <Mark provider={gatewayBrand(item.provider) ?? composio} />
      <span className="min-w-0 flex-1 truncate">{item.name}</span>
      <ChevronRight className="size-4 text-muted-foreground" />
    </AppLink>
  ));
}

/** What stops, so an admin sees it before confirming. */
function Impact({ impact, children }: { impact?: Stops; children: React.ReactNode }) {
  return (
    <div className="space-y-4 text-sm">
      <p className="text-muted-foreground">{children}</p>
      {!impact ? (
        <div role="status" aria-label="Checking what stops" className={group}>
          <div className={row}>
            <Skeleton className="size-9 rounded-lg" />
            <Skeleton className="h-4 w-40" />
          </div>
        </div>
      ) : impact.connections.length === 0 ? (
        <p>No connections use this account.</p>
      ) : (
        <div className={cn(group, "max-h-64 overflow-y-auto")}>
          {impact.connections.map((item) => (
            <div key={item.connectionId} className={cn(row, "py-2")}>
              <Mark provider={gatewayBrand(item.provider) ?? composio} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{item.name}</span>
                <span className="block truncate text-xs text-muted-foreground">{item.project}</span>
              </span>
            </div>
          ))}
          {impact.automations.map((item) => (
            <div key={item.automationId} className={cn(row, "py-2")}>
              <Zap className="mx-2.5 size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{item.name}</span>
                <span className="block truncate text-xs text-muted-foreground">{item.project} · Automation</span>
              </span>
              <span className={cn("shrink-0 text-xs", item.paused ? "text-muted-foreground" : "text-warning")}>
                {item.paused ? "Paused, reads fail on resume" : "Reads will fail"}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
