import { useEffect, useState } from "react";
import { useAction, useMutation } from "convex/react";
import { ArrowUpRight, ChevronDown, RefreshCw, ShieldCheck } from "lucide-react";
import type { FunctionReturnType } from "convex/server";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { wholeAccount } from "@/convex/lib/contracts/integrations";
import type { GatewayAccountOption } from "@/convex/integrations/lib/validators";
import { InfoPopover } from "@/components/custom/info-popover";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { getMutationErrorMessage, showConvexErrorToast } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useLeavingForSignIn } from "../github/linked-github-account";
import { usePicker } from "@/hooks/ui/use-picker";
import { ConnectionTabs } from "./catalog-tools";
import type { Target } from "./pickers";
import { card, composio, gatewayBrand, group, Mark, Notice, row, signsIn, type Account, type GatewayBrand } from "./presentation";

type Resource = { id: string; name: string };
type Workspace = { identity: Resource; resources: Resource[] };
/** What a sign-in to a catalog service asks for, before anyone signs in. */
type Preview = FunctionReturnType<typeof api.integrations.catalog.describe>;

/** One line, as the Connect via field shows it. */
function AccountLabel({ gateway }: { gateway: GatewayAccountOption }) {
  return (
    <span className="flex min-w-0 items-center gap-2 group-aria-expanded/route:items-start">
      <composio.icon className={cn("size-4 shrink-0", composio.tint)} />
      <span className="truncate wrap-anywhere group-aria-expanded/route:whitespace-normal">
        {composio.name} · {gateway.name}
      </span>
    </span>
  );
}

function Custody({ service, scopes = [] }: { service: GatewayBrand; scopes?: string[] }) {
  const added = scopes.filter((scope) => !(service.scopes as readonly string[]).includes(scope));
  return (
    <>
      Issues pass through Composio, which also stores the {service.name} sign-in and may keep a log of each read. The sign-in asks{" "}
      {service.name} for read access only: {service.scopes.join(", ")}.
      {added.length > 0 && ` Composio adds more to it now, so Convoy doesn’t start it: ${added.join(", ")}.`}
    </>
  );
}

type CustodyProps = Pick<Preview, "name" | "signIn" | "readOnly"> & {
  /** Convoy asked only for reading and the service added more. No tool that changes data can go on. */
  extra?: boolean;
};

/** The same for a service of the catalog. */
function CatalogCustody({ name, signIn, readOnly, extra = false }: CustodyProps) {
  if (!signIn) return <>What agents ask {name} passes through Composio, which may keep a log of each call.</>;
  return (
    <>
      Composio handles each tool call, stores the {name} sign-in and may log the call.{" "}
      {readOnly
        ? `The sign-in asks ${name} for read access only.`
        : extra
          ? `Convoy asks for read access, and ${name} can add more to every sign-in. This connection still only reads.`
          : `This sign-in can also change data. Every tool starts off. One that changes data asks the person the agent works for each time, unless a workspace admin allows it for good.`}
    </>
  );
}

/** What the sign-in asks for. More access is always the admin's own choice, never a fallback. */
function AccessChoice({ name, write, disabled, choose }: { name: string; write: boolean; disabled: boolean; choose: (write: boolean) => void }) {
  const options = [
    { value: false, label: "Read only", detail: `The sign-in asks ${name} for read access.` },
    { value: true, label: "Read and change", detail: "Agents can also change data. Each change needs an approval, unless a workspace admin allows it for good." },
  ];
  return (
    <div className={group} role="radiogroup" aria-label="Access">
      {options.map(({ value, label, detail }) => (
        <label key={label} className={cn(row, "cursor-pointer items-start")}>
          <input type="radio" name="access" className="mt-0.5 size-4" checked={write === value} disabled={disabled} onChange={() => choose(value)} />
          <span className="min-w-0 flex-1">
            <span className="block font-medium">{label}</span>
            <span className="block text-xs text-muted-foreground">{detail}</span>
          </span>
        </label>
      ))}
    </div>
  );
}

function WholeAccountWarning({ name }: { name: string }) {
  return (
    <Notice>
      <p className="font-medium">Agents can read everything this account can</p>
      <p>
        A tool you turn on isn’t held to one team, folder or project. If you can, connect a separate {name} account that has access only to
        what agents need.
      </p>
    </Notice>
  );
}

/** What a catalog service's sign-in asks for, read when an account is chosen. */
function usePreview(projectId: Id<"projects">, gatewayAccountId: string | undefined, service: string | null) {
  const describe = useAction(api.integrations.catalog.describe);
  const [loaded, setLoaded] = useState<{ gatewayAccountId: string; preview: Preview | null; error?: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!gatewayAccountId || !service) return;
    let current = true;
    describe({ projectId, gatewayAccountId: gatewayAccountId as Id<"gatewayAccounts">, service, ...(!gatewayBrand(service) && { includeTools: true }) })
      .then((preview) => current && setLoaded({ gatewayAccountId, preview }))
      .catch((error: unknown) => {
        if (current) setLoaded({ gatewayAccountId, preview: null, error: getMutationErrorMessage(error, "Composio didn’t answer.") });
      });
    return () => {
      current = false;
    };
  }, [describe, projectId, gatewayAccountId, service, attempt]);
  const own = loaded?.gatewayAccountId === gatewayAccountId ? loaded : null;
  return {
    preview: own?.preview ?? null,
    error: own?.error,
    retry() {
      setLoaded(null);
      setAttempt((count) => count + 1);
    },
  };
}

function ToolDefaults({ reads, changes }: { reads: number; changes: number }) {
  return (
    <div className="space-y-2">
      <p className="font-medium">Connecting leaves all tools off</p>
      <dl className="space-y-2 text-[13px] leading-5 text-muted-foreground">
        {reads > 0 && (
          <div className="flex flex-wrap justify-between gap-x-3">
            <dt>{reads === 1 ? "1 read-only tool" : `${reads} read-only tools`}</dt>
            <dd>No approval needed</dd>
          </div>
        )}
        {changes > 0 && (
          <div className="flex flex-wrap justify-between gap-x-3">
            <dt>{changes === 1 ? "1 tool that changes data" : `${changes} tools that change data`}</dt>
            <dd>Ask each time by default</dd>
          </div>
        )}
      </dl>
    </div>
  );
}

type PreviewProps = {
  service: Target;
  preview: Preview | null;
  error?: string;
  retry: () => void;
  write: boolean;
  busy: boolean;
  chooseWrite: (write: boolean) => void;
};

function PreviewDetails({ service, preview, error, retry, write, busy, chooseWrite }: PreviewProps) {
  const { name } = service;
  if (error)
    return (
      <Notice>
        <p>{error}</p>
        <Button type="button" size="sm" variant="outline" className="mt-2" onClick={retry}>
          Try again
        </Button>
      </Notice>
    );
  if (!preview)
    return (
      <div role="status" aria-label={`Checking what ${name} offers`} className="space-y-4">
        <Skeleton className="h-22 w-full rounded-lg" />
        <div className="space-y-2">
          <Skeleton className="h-5 w-48" />
          {[0, 1].map((index) => (
            <div key={index} className="flex justify-between">
              <Skeleton className="h-5 w-1/3" />
              <Skeleton className="h-5 w-2/5" />
            </div>
          ))}
        </div>
      </div>
    );
  if (preview.tools + preview.writes === 0) return <Notice>Composio has no tools for {name} right now, so there is nothing to connect.</Notice>;
  const readOnly = preview.readOnly && !write;
  const extra = preview.limited && !write && !readOnly;
  const calendar = service.id === "googlecalendar";
  const changes = preview.limited && !write ? 0 : preview.writes;
  const heading = readOnly
    ? "Read-only sign-in"
    : extra
      ? `${name} may grant more than read access`
      : `This sign-in lets tools read and change ${calendar ? "events" : "data"}`;
  return (
    <>
      {preview.limited && preview.writes > 0 && <AccessChoice name={name} write={write} disabled={busy} choose={chooseWrite} />}
      {preview.signIn ? (
        <Notice>
          <div className="flex items-start gap-1 font-medium">
            {heading}
            {!readOnly && !extra && !write && (
              <InfoPopover label="Why does this sign-in allow changes?">
                {name} has no read-only sign-in that covers most of its tools. You can leave tools that change data off.
              </InfoPopover>
            )}
          </div>
          <p className="mt-1">
            {extra && "This connection still only reads. "}
            {calendar ? "Enabled tools can read every calendar this account can see." : "Enabled tools can read everything this account can."}{" "}
            Use a separate account with limited access.
          </p>
        </Notice>
      ) : (
        <p className="font-medium">No sign-in needed</p>
      )}
      <ToolDefaults reads={write ? preview.allTools : preview.tools} changes={changes} />
    </>
  );
}

/** Where a connection's data goes. Admins only: agents never see the route. */
export function GatewayRoute({ account, route, defaultOpen }: { account: Account; route: GatewayAccountOption; defaultOpen: boolean }) {
  const { service, access } = account;
  const reviewed = gatewayBrand(account.provider);
  return (
    <Collapsible defaultOpen={defaultOpen} className="border-t text-xs">
      <CollapsibleTrigger className="group/route flex w-full cursor-pointer items-start justify-between gap-3 px-4 py-2.5 text-left hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
        <AccountLabel gateway={route} />
        <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground group-hover/route:text-foreground">
          <span className="max-sm:sr-only">Connection details</span>
          <ChevronDown className="size-3.5 group-aria-expanded/route:rotate-180" />
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="px-4 pb-3 wrap-anywhere">
        <p className="mb-1 font-medium">This workspace → Composio → {service.name}</p>
        <p className="max-w-prose leading-relaxed text-muted-foreground">
          {access ? (
            <CatalogCustody name={service.name} readOnly={access.readOnly} signIn={signsIn(access)} extra={access.limited} />
          ) : (
            reviewed && <Custody service={reviewed} />
          )}
        </p>
      </CollapsibleContent>
    </Collapsible>
  );
}

type SetupProps = {
  service: Target;
  projectId: Id<"projects">;
  project: string;
  gateways: GatewayAccountOption[];
  /** The project's connections, to flag a taken name or an account that is already connected. */
  connections: Account[];
  initial: string | null;
  initialWrite: boolean;
  returned: { setupId: string | null; state: string | null };
  /** Keeps the choice in the URL before the browser leaves. */
  remember: (gatewayAccountId: string, write: boolean) => void;
  close: () => void;
  created: (connectionId: string) => void;
};

/** One panel: pick an account, sign in, then review what the project gets (docs/specs/connectors.md#composio). */
export function GatewaySetup({ service, projectId, project, gateways, connections, initial, initialWrite, returned, remember, close, created }: SetupProps) {
  const { mobile, Root, Content, Title, Description } = usePicker();
  const begin = useAction(api.integrations.setups.begin);
  const complete = useAction(api.integrations.setups.complete);
  const cancel = useMutation(api.integrations.setups.cancel);
  const setupId = returned.setupId as Id<"connectorSetups"> | null;
  const { state } = returned;
  const { id: serviceId, name } = service;
  // The services with Convoy's own reads. Any other one always connects as a whole account.
  const reviewed = gatewayBrand(serviceId);
  // Several accounts need a choice; the only one doesn't.
  const [choice, choose] = useState(initial ?? (gateways.length === 1 ? gateways[0].gatewayAccountId : null));
  const [write, setWrite] = useState(initialWrite);
  const [checking, setChecking] = useState(!!setupId && !!state);
  const [verified, setVerified] = useState<Omit<ReviewProps, "service"> | null>(null);
  const [problem, setProblem] = useState(
    !checking && (setupId ?? state) !== null ? `The ${name} sign-in came back incomplete. You can try again.` : null
  );
  const [busy, setBusy] = useLeavingForSignIn();
  // An account that went away is never replaced for the admin: they pick again.
  const selected = gateways.find((item) => item.gatewayAccountId === choice);
  // A reviewed service's access is fixed, so it's only looked up once a sign-in was refused.
  const [refused, setRefused] = useState(false);
  const { preview, error: unknown, retry } = usePreview(projectId, checking ? undefined : selected?.gatewayAccountId, reviewed && !refused ? null : serviceId);
  const connectable = !!selected && (!!reviewed || (!!preview && preview.tools + (preview.limited && !write ? 0 : preview.writes) > 0));

  useEffect(() => {
    if (!setupId || !state) return;
    let current = true;
    complete({ projectId, setupId, service: serviceId, state })
      .then(({ gateway, workspace, access }) => {
        if (!current) return;
        choose(gateway.gatewayAccountId);
        if (workspace) setVerified({ gateway, workspace, setupId, readOnly: access.readOnly });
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
      const { url, setupId } = await begin({ projectId, gatewayAccountId: selected.gatewayAccountId, service: serviceId, ...(write ? { write } : preview && { shown: { readOnly: preview.readOnly, scopes: preview.scopes } }) });
      if (url === null) {
        setVerified({ gateway: selected, workspace: null, setupId, readOnly: true });
        setBusy(false);
        return;
      }
      remember(selected.gatewayAccountId, write);
      window.location.assign(url);
    } catch (error) {
      setProblem(getMutationErrorMessage(error, `Convoy couldn’t start the ${name} sign-in.`));
      setBusy(false);
      // It may say that what the panel showed isn't true anymore.
      setRefused(true);
      retry();
    }
  }
  function leave() {
    if (busy) return;
    // Best effort: the setup also expires on its own.
    const started = verified?.setupId ?? setupId;
    if (started) void cancel({ setupId: started }).catch(() => undefined);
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
        ) : verified ? (
          <Review
            {...verified}
            service={service}
            projectId={projectId}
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
              No gateway account is on for this workspace. Ask an organization admin to turn one on in Organization settings → Gateway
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
            <ConnectionTabs tools={preview?.available?.filter((tool) => write || !tool.requiresWrite)}>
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
                {!reviewed && selected && preview && preview.tools + preview.writes > 0 && (
                  <p className="text-xs text-muted-foreground">
                    {preview.signIn ? "Composio stores your sign-in and may log tool calls." : "Composio may log tool calls."}
                  </p>
                )}
              </div>
              {reviewed && <AccessChoice name={name} write={write} disabled={busy} choose={setWrite} />}
              {reviewed && write && <WholeAccountWarning name={name} />}
              {reviewed && (
                <p className="text-xs text-muted-foreground">
                  {write ? (
                    <>
                      This always covers the {reviewed.whole.toLowerCase()}. For one {reviewed.resource}, choose read only.{" "}
                      <CatalogCustody name={name} signIn readOnly={false} />
                    </>
                  ) : (
                    <>
                      You choose one {reviewed.resource}, or the {reviewed.whole.toLowerCase()}, after you sign in. With the{" "}
                      {reviewed.whole.toLowerCase()}, agents can read everything this account can. For that, sign in with a separate account that
                      has access only to what agents need. <Custody service={reviewed} scopes={preview?.scopes ?? []} />
                    </>
                  )}
                </p>
              )}
              {!reviewed && selected && (
                <PreviewDetails service={service} preview={preview} error={unknown} retry={retry} write={write} busy={busy} chooseWrite={setWrite} />
              )}
            </ConnectionTabs>
            {choice !== null && !selected && <Notice>This workspace can’t use the account shown before. Choose another one.</Notice>}
            {problem && <Notice>{problem}</Notice>}
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={leave}>
                Cancel
              </Button>
              <Button disabled={busy || !connectable} onClick={connect}>
                Connect {name}
                {preview?.signIn !== false && <ArrowUpRight />}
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

type ReviewProps = {
  service: Target;
  gateway: GatewayAccountOption;
  setupId: Id<"connectorSetups">;
  /** Null for a service that needs no sign-in. */
  workspace: Workspace | null;
  /** False for a sign-in that can also change data. It covers the whole account. */
  readOnly: boolean;
};

/** The service's name, or the first number after it that is free. */
function freeName(name: string, connections: Account[]) {
  const taken = new Set(connections.map((other) => other.name.toLowerCase()));
  const options = [name, ...connections.map((_, index) => `${name} ${index + 2}`)];
  return options.find((option) => !taken.has(option.toLowerCase())) ?? name;
}

function Review({
  service,
  projectId,
  setupId,
  workspace,
  readOnly,
  connections,
  autoFocus,
  busy,
  setBusy,
  leave,
  created,
}: ReviewProps & {
  projectId: Id<"projects">;
  connections: Account[];
  autoFocus: boolean;
  /** The panel's own flag, so it can't close while the connection is being created. */
  busy: boolean;
  setBusy: (busy: boolean) => void;
  leave: () => void;
  created: (connectionId: string) => void;
}) {
  const create = useMutation(api.integrations.setups.create);
  const reviewed = gatewayBrand(service.id);
  const identity = reviewed && workspace ? workspace.identity : null;
  const [name, setName] = useState(() => (identity ? identity.name.slice(0, 80) : freeName(service.name, connections)));
  const [resourceId, setResourceId] = useState<string>(reviewed && readOnly ? "" : wholeAccount.id);
  const whole = resourceId === wholeAccount.id;
  const [operations, setOperations] = useState<string[]>([]);
  const [accepted, accept] = useState(false);
  const taken = connections.some((other) => other.name.toLowerCase() === name.trim().toLowerCase());
  // By the service's own ID: two workspaces can share a name.
  const same = connections.filter((other) => identity && other.provider === service.id && other.identityId === identity.id);
  const ready = !busy && !!resourceId && !!name.trim() && !taken && (same.length === 0 || accepted);
  async function save() {
    if (!ready) return;
    setBusy(true);
    try {
      created(await create({ projectId, setupId, name: name.trim(), resourceId, operations: whole ? [] : operations }));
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
          {workspace ? "Signed in to " : "No sign-in needed for "}
          <span className="font-medium">{identity?.name ?? service.name}</span>
        </span>
      </p>
      {workspace && !reviewed && (
        <p className="text-xs text-muted-foreground">
          Convoy can’t see which account this is. If you are signed in to {service.name} with more than one, check that you used the right
          one before you turn on tools.
        </p>
      )}
      {identity && reviewed && readOnly && workspace?.resources.length === 0 && (
        <Notice>
          {identity.name} has no {reviewed.resourceLabel} to grant. Add one there and connect again, or choose the{" "}
          {reviewed.whole.toLowerCase()}.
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
      {reviewed && workspace && readOnly && (
      <div className="space-y-2">
        <label htmlFor="resource" className="block font-medium">
          {service.resourceLabel}
        </label>
        <Select value={resourceId} onValueChange={setResourceId} disabled={busy}>
          <SelectTrigger id="resource" className="w-full">
            <SelectValue placeholder={`Choose a ${reviewed.resource}`} />
          </SelectTrigger>
          <SelectContent position="popper" align="start">
            {workspace.resources.map((resource) => (
              <SelectItem key={resource.id} value={resource.id}>
                {resource.name}
              </SelectItem>
            ))}
            {workspace.resources.length > 0 && <SelectSeparator />}
            <SelectItem value={wholeAccount.id}>{reviewed.whole}, with every tool that only reads</SelectItem>
          </SelectContent>
        </Select>
        {workspace.resources.length === 100 && (
          <p className="text-xs text-muted-foreground">Only the first 100 {reviewed.resource}s are listed.</p>
        )}
      </div>
      )}
      {whole && reviewed && <WholeAccountWarning name={service.name} />}
      {whole ? (
        <div className={card}>
          <span className="min-w-0 flex-1">
            <span className="block font-medium">Agent tools</span>
            <span className="block text-xs text-muted-foreground">
              Every tool starts off. You choose which ones agents can use on the next page.
            </span>
          </span>
        </div>
      ) : reviewed && (
      <div className="space-y-2">
        <p className="font-medium">Agent reads</p>
        <Reads
          service={reviewed}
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
          Workspace agents run these through Convoy CLI and MCP, on this {service.resourceLabel} only. No write access.
        </p>
      </div>
      )}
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
        Workspace agents run these through Convoy CLI and MCP, on the allowed {service.resourceLabel} only. No write access.
      </p>
    </section>
  );
}
