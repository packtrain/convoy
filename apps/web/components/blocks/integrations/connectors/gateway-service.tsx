import { useEffect, useState } from "react";
import { useAction, useMutation } from "convex/react";
import { ArrowUpRight, RefreshCw, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { GatewayAccountOption } from "@/convex/integrations/lib/validators";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { getMutationErrorMessage, showConvexErrorToast } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useLeavingForSignIn } from "../github/linked-github-account";
import { usePicker } from "@/hooks/ui/use-picker";
import { composio, group, Mark, Notice, row, type Account, type GatewayBrand } from "./presentation";

type Resource = { id: string; name: string };
type Workspace = { identity: Resource; resources: Resource[] };

/** One line, as the Connect via field shows it. */
function AccountLabel({ gateway }: { gateway: GatewayAccountOption }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <composio.icon className={cn("size-4 shrink-0", composio.tint)} />
      <span className="truncate">
        {composio.name} · {gateway.name}
      </span>
    </span>
  );
}

function RouteLabel({ gateway, detail }: { gateway: GatewayAccountOption; detail: string }) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-3 text-left">
      <Mark provider={composio} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">
          {composio.name} · {gateway.name}
        </span>
        <span className="block truncate text-xs text-muted-foreground">{detail}</span>
      </span>
    </span>
  );
}

function Custody({ service }: { service: GatewayBrand }) {
  return (
    <>
      Issues pass through Composio, which also stores the {service.name} sign-in and may keep a log of each read. The sign-in asks{" "}
      {service.name} for read access only: {service.scopes.join(", ")}.
    </>
  );
}

/** Where a connection's data goes. Admins only: agents never see the route. */
export function GatewayRoute({ service, route }: { service: GatewayBrand; route: GatewayAccountOption }) {
  return (
    <section className="mt-5">
      <div className={cn(group, row)}>
        <RouteLabel gateway={route} detail={`This project → Composio → ${service.name}`} />
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        <Custody service={service} />
      </p>
    </section>
  );
}

type SetupProps = {
  service: GatewayBrand;
  projectId: Id<"projects">;
  project: string;
  gateways: GatewayAccountOption[];
  /** The project's connections, to flag a taken name or an account that is already connected. */
  connections: Account[];
  initial: string | null;
  returned: { setupId: string | null; state: string | null };
  /** Keeps the choice in the URL before the browser leaves. */
  remember: (gatewayAccountId: string) => void;
  close: () => void;
  created: (connectionId: string) => void;
};

/** One panel: pick an account, sign in, then review what the project gets (docs/specs/connectors.md#composio). */
export function GatewaySetup({ service, projectId, project, gateways, connections, initial, returned, remember, close, created }: SetupProps) {
  const { mobile, Root, Content, Title, Description } = usePicker();
  const begin = useAction(api.integrations.setups.begin);
  const complete = useAction(api.integrations.setups.complete);
  const cancel = useMutation(api.integrations.setups.cancel);
  const setupId = returned.setupId as Id<"connectorSetups"> | null;
  const { state } = returned;
  const { id: serviceId, name } = service;
  // Several accounts need a choice; the only one doesn't.
  const [choice, choose] = useState(initial ?? (gateways.length === 1 ? gateways[0].gatewayAccountId : null));
  const [checking, setChecking] = useState(!!setupId && !!state);
  const [verified, setVerified] = useState<{ gateway: GatewayAccountOption; workspace: Workspace } | null>(null);
  const [problem, setProblem] = useState(
    !checking && (setupId ?? state) !== null ? `The ${name} sign-in came back incomplete. You can try again.` : null
  );
  const [busy, setBusy] = useLeavingForSignIn();
  // An account that went away is never replaced for the admin: they pick again.
  const selected = gateways.find((item) => item.gatewayAccountId === choice);

  useEffect(() => {
    if (!setupId || !state) return;
    let current = true;
    complete({ projectId, setupId, service: serviceId, state })
      .then(({ gateway, workspace }) => {
        if (!current) return;
        choose(gateway.gatewayAccountId);
        if (workspace) setVerified({ gateway, workspace });
        else setProblem(`The ${name} sign-in wasn’t finished. You can try again.`);
      })
      .catch((error: unknown) => {
        if (current) setProblem(getMutationErrorMessage(error, `Convoy couldn’t check the ${name} sign-in.`));
      })
      .finally(() => {
        if (current) setChecking(false);
      });
    return () => {
      current = false;
    };
  }, [complete, projectId, setupId, serviceId, name, state]);

  async function connect() {
    if (!selected) return;
    setBusy(true);
    setProblem(null);
    try {
      const { url } = await begin({ projectId, gatewayAccountId: selected.gatewayAccountId, service: serviceId });
      remember(selected.gatewayAccountId);
      window.location.assign(url);
    } catch (error) {
      setProblem(getMutationErrorMessage(error, `Convoy couldn’t start the ${name} sign-in.`));
      setBusy(false);
    }
  }
  function leave() {
    if (busy) return;
    // Best effort: the setup also expires on its own.
    if (setupId) void cancel({ setupId }).catch(() => undefined);
    close();
  }
  const subtitle = verified ? `${project} · Composio · ${verified.gateway.name}` : project;
  return (
    <Root
      open
      onOpenChange={(open) => {
        if (!open) leave();
      }}
    >
      <Content className="flex max-h-[calc(100dvh-2rem)] flex-col gap-5 overflow-y-auto max-md:px-4 max-md:pb-[calc(1rem+env(safe-area-inset-bottom))] md:max-w-md">
        <div className="flex items-center gap-3 md:pr-6">
          <Mark provider={service} />
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <Title>{verified ? "Review access" : `Connect ${name}`}</Title>
            <Description className="mt-1">{subtitle}</Description>
          </div>
        </div>
        {checking ? (
          <div role="status" aria-label={`Checking the ${name} sign-in`} className="space-y-5">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-15 w-full" />
            <Skeleton className="h-15 w-full" />
            <Skeleton className="h-45 w-full rounded-xl" />
            <Skeleton className="ml-auto h-9 w-52" />
          </div>
        ) : verified && setupId ? (
          <Review
            service={service}
            projectId={projectId}
            setupId={setupId}
            workspace={verified.workspace}
            connections={connections}
            autoFocus={!mobile}
            busy={busy}
            setBusy={setBusy}
            leave={leave}
            created={created}
          />
        ) : gateways.length === 0 ? (
          <>
            {problem && <Notice>{problem}</Notice>}
            <p className="text-sm text-muted-foreground">
              No gateway account is on for this project. Ask an organization admin to turn one on in Organization settings → Gateway
              accounts.
            </p>
            <DialogFooter>
              <Button variant="outline" onClick={leave}>
                Close
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <div className="space-y-2">
              {gateways.length === 1 && selected ? (
                <>
                  <p className="font-medium">Connect via</p>
                  <div className="flex h-8 items-center rounded-lg border px-2.5 text-sm">
                    <AccountLabel gateway={selected} />
                  </div>
                </>
              ) : (
                <>
                  <label htmlFor="connect-via" className="block font-medium">
                    Connect via
                  </label>
                  <Select
                    value={selected?.gatewayAccountId ?? ""}
                    onValueChange={(value) => {
                      choose(value);
                      setProblem(null);
                    }}
                    disabled={busy}
                  >
                    <SelectTrigger id="connect-via" className="w-full">
                      <SelectValue placeholder="Choose an account" />
                    </SelectTrigger>
                    <SelectContent position="popper" align="start" className="w-(--radix-select-trigger-width)">
                      {gateways.map((gateway) => (
                        <SelectItem
                          key={gateway.gatewayAccountId}
                          value={gateway.gatewayAccountId}
                          textValue={gateway.name}
                        >
                          <AccountLabel gateway={gateway} />
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </>
              )}
              <p className="text-xs text-muted-foreground">
                You choose the {service.resourceLabel} after you sign in. <Custody service={service} />
              </p>
            </div>
            {choice !== null && !selected && <Notice>This project can’t use the account shown before. Choose another one.</Notice>}
            {problem && <Notice>{problem}</Notice>}
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={leave}>
                Cancel
              </Button>
              <Button disabled={busy || !selected} onClick={connect}>
                Connect {name}
                <ArrowUpRight />
              </Button>
            </DialogFooter>
          </>
        )}
      </Content>
    </Root>
  );
}

/** Reviewed reads, one switch each, and one for all of those listed. A read added to a later version starts off. */
function Reads({
  service,
  on,
  disabled,
  change,
}: {
  service: GatewayBrand;
  on: string[];
  disabled: (enabled: boolean) => boolean;
  change: (operations: string[], enabled: boolean) => void;
}) {
  const ids = Object.keys(service.operations);
  const all = ids.every((id) => on.includes(id));
  return (
    <div className={group} role="group" aria-label="Agent reads">
      <label className={cn(row, "cursor-pointer bg-muted/30")}>
        <span className="min-w-0 flex-1">
          <span className="block font-medium">All tools</span>
          <span className="block text-xs text-muted-foreground">Everything listed here. A tool added later starts off.</span>
        </span>
        <Switch checked={all} disabled={disabled(all)} onCheckedChange={(next) => change(ids, next)} />
      </label>
      {Object.entries(service.operations).map(([id, { label, description }]) => {
        const enabled = on.includes(id);
        return (
          <label key={id} className={cn(row, "cursor-pointer")}>
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{label}</span>
              <span className="block text-xs text-muted-foreground">{description}</span>
            </span>
            <Switch checked={enabled} disabled={disabled(enabled)} onCheckedChange={(next) => change([id], next)} />
          </label>
        );
      })}
    </div>
  );
}

function Review({
  service,
  projectId,
  setupId,
  workspace,
  connections,
  autoFocus,
  busy,
  setBusy,
  leave,
  created,
}: {
  service: GatewayBrand;
  projectId: Id<"projects">;
  setupId: Id<"connectorSetups">;
  workspace: Workspace;
  connections: Account[];
  autoFocus: boolean;
  /** The panel's own flag, so it can't close while the connection is being created. */
  busy: boolean;
  setBusy: (busy: boolean) => void;
  leave: () => void;
  created: (connectionId: string) => void;
}) {
  const create = useMutation(api.integrations.setups.create);
  const [name, setName] = useState(workspace.identity.name.slice(0, 80));
  const [resourceId, setResourceId] = useState("");
  const [operations, setOperations] = useState<string[]>([]);
  const [accepted, accept] = useState(false);
  const taken = connections.some((other) => other.name.toLowerCase() === name.trim().toLowerCase());
  // By the service's own ID: two workspaces can share a name.
  const same = connections.filter((other) => other.provider === service.id && other.identityId === workspace.identity.id);
  const ready = !busy && !!resourceId && !!name.trim() && !taken && (same.length === 0 || accepted);
  async function save() {
    if (!ready) return;
    setBusy(true);
    try {
      created(await create({ projectId, setupId, name: name.trim(), resourceId, operations }));
    } catch (error) {
      showConvexErrorToast(error, "Could not create connection");
      setBusy(false);
    }
  }
  return (
    <form
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p className="flex items-center gap-2 text-sm">
        <ShieldCheck className="size-4 shrink-0 text-success" />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          Signed in to <span className="font-medium">{workspace.identity.name}</span>
        </span>
      </p>
      {workspace.resources.length === 0 && (
        <Notice>
          {workspace.identity.name} has no {service.resourceLabel} to grant. Add one there, then connect again.
        </Notice>
      )}
      {same.length > 0 && (
        <Notice>
          <p className="font-medium">This account is already connected</p>
          {same.map((other) => (
            <p key={other.connectionId} className="[overflow-wrap:anywhere]">
              {[other.name, other.via].filter(Boolean).join(" · ")}
            </p>
          ))}
          <label className="mt-2 flex cursor-pointer items-start gap-2">
            <Checkbox className="mt-0.5" checked={accepted} disabled={busy} onCheckedChange={(checked) => accept(checked === true)} />
            Create another connection with its own permissions
          </label>
        </Notice>
      )}
      <label className="grid gap-2 font-medium">
        <span>Connection name</span>
        <Input
          autoFocus={autoFocus}
          required
          maxLength={80}
          disabled={busy}
          value={name}
          aria-invalid={taken}
          onChange={(event) => setName(event.target.value)}
        />
        {taken && <span className="block text-xs font-normal text-destructive">Another connection has this name.</span>}
      </label>
      <div className="space-y-2">
        <label htmlFor="resource" className="block font-medium">
          {service.resourceLabel}
        </label>
        <Select value={resourceId} onValueChange={setResourceId} disabled={busy}>
          <SelectTrigger id="resource" className="w-full">
            <SelectValue placeholder={`Choose a ${service.resource}`} />
          </SelectTrigger>
          <SelectContent position="popper" align="start">
            {workspace.resources.map((resource) => (
              <SelectItem key={resource.id} value={resource.id}>
                {resource.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {workspace.resources.length === 100 && (
          <p className="text-xs text-muted-foreground">Only the first 100 {service.resource}s are listed.</p>
        )}
      </div>
      <div className="space-y-2">
        <p className="font-medium">Agent reads</p>
        <Reads
          service={service}
          on={operations}
          disabled={() => busy}
          change={(ids, enabled) =>
            setOperations((current) => {
              const others = current.filter((id) => !ids.includes(id));
              return enabled ? [...others, ...ids] : others;
            })
          }
        />
        <p className="text-xs text-muted-foreground">
          Project agents run these through Convoy CLI and MCP, on this {service.resourceLabel} only. No write access.
        </p>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={leave}>
          Cancel
        </Button>
        <Button disabled={!ready}>Create connection</Button>
      </DialogFooter>
    </form>
  );
}

type DetailProps = { projectId: Id<"projects">; service: GatewayBrand; account: Account };

/** One resource per connection, from the list read at sign-in or at the last refresh. */
export function GatewayResources({ projectId, service, account }: DetailProps) {
  const edit = useMutation(api.integrations.connectors.edit);
  const refresh = useAction(api.integrations.connectors.refresh);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const title = `Allowed ${service.resourceLabel}`;
  const disabled = busy || refreshing || account.health !== "Connected";
  const gone = !account.options.some(({ id }) => account.resources.includes(id));
  async function reload() {
    setRefreshing(true);
    try {
      await refresh({ projectId, connectionId: account.connectionId });
      toast.success("List refreshed");
    } catch (error) {
      showConvexErrorToast(error, "Could not refresh the list");
    } finally {
      setRefreshing(false);
    }
  }
  async function pick(id: string) {
    setBusy(true);
    try {
      await edit({ projectId, connectionId: account.connectionId, resources: [id], expectedResources: account.resources });
    } catch (error) {
      showConvexErrorToast(error, `Could not change the ${service.resource}`);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mt-5">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="font-medium">{title}</h2>
        <Button variant="outline" size="sm" disabled={disabled} onClick={() => void reload()}>
          <RefreshCw className={cn(refreshing && "animate-spin")} />
          Refresh
        </Button>
      </div>
      {gone && (
        <div className="mb-3">
          <Notice>
            The allowed {service.resource} is no longer in the list. It may have been deleted, or this sign-in can’t see it anymore. The
            permission stays until you choose another {service.resource}.
          </Notice>
        </div>
      )}
      {account.options.length > 0 && (
        <div className={group} role="radiogroup" aria-label={title}>
          {account.options.map((resource) => (
            <label key={resource.id} className={cn(row, "cursor-pointer")}>
              <input
                type="radio"
                name="resource"
                className="size-4"
                checked={account.resources.includes(resource.id)}
                disabled={disabled}
                onChange={() => void pick(resource.id)}
              />
              <span className="min-w-0 truncate">{resource.name}</span>
            </label>
          ))}
        </div>
      )}
      <p className="mt-2 text-xs text-muted-foreground">
        Refresh to see new or renamed {service.resource}s. It doesn’t change which one is allowed.
        {account.options.length >= 100 && ` Only the first 100 ${service.resource}s and the allowed one are listed.`}
      </p>
    </section>
  );
}

/** Which reviewed reads agents may run. A connection that stopped working can only lose them. */
export function GatewayReads({ projectId, service, account }: DetailProps) {
  const access = useMutation(api.integrations.connectors.setAccess);
  const [busy, setBusy] = useState(false);
  async function change(operations: string[], enabled: boolean) {
    setBusy(true);
    try {
      await access({ projectId, connectionId: account.connectionId, capability: "agent", operations, enabled });
    } catch (error) {
      showConvexErrorToast(error, "Could not update connection");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mt-6">
      <h2 className="mb-3 font-medium">Read permissions</h2>
      <Reads
        service={service}
        on={account.operations}
        disabled={(enabled) => busy || (account.health !== "Connected" && !enabled)}
        change={(operations, enabled) => void change(operations, enabled)}
      />
      <p className="mt-2 text-xs text-muted-foreground">
        Project agents run these through Convoy CLI and MCP, on the allowed {service.resourceLabel} only. No write access.
      </p>
    </section>
  );
}
