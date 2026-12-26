import { useEffect, useState } from "react";
import { useAction, useMutation } from "convex/react";
import { ArrowUpRight, ShieldCheck } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { GatewayAccountOption } from "@/convex/integrations/lib/validators";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { getMutationErrorMessage, showConvexErrorToast } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useLeavingForSignIn } from "../github/linked-github-account";
import { usePicker } from "@/hooks/ui/use-picker";
import { composio, group, linear, Mark, Notice, row, type Account } from "./presentation";

type Resource = { id: string; name: string };
type Workspace = { identity: Resource; teams: Resource[] };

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

const custody = "Issues pass through Composio, which also stores the Linear sign-in and may keep a log of each read.";

/** Where a connection's data goes. Admins only: agents never see the route. */
export function LinearRoute({ route }: { route: GatewayAccountOption }) {
  return (
    <section className="mt-5">
      <div className={cn(group, row)}>
        <RouteLabel gateway={route} detail="This project → Composio → Linear" />
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{custody}</p>
    </section>
  );
}

type SetupProps = {
  projectId: Id<"projects">;
  project: string;
  gateways: GatewayAccountOption[];
  /** The project's connection names, to flag a clash before saving. */
  names: string[];
  initial: string | null;
  returned: { setupId: string | null; state: string | null };
  /** Keeps the choice in the URL before the browser leaves. */
  remember: (gatewayAccountId: string) => void;
  close: () => void;
  created: (connectionId: string) => void;
};

/** One panel: pick an account, sign in, then review what the project gets (docs/specs/connectors.md#composio). */
export function LinearSetup({ projectId, project, gateways, names, initial, returned, remember, close, created }: SetupProps) {
  const { mobile, Root, Content, Title, Description } = usePicker();
  const begin = useAction(api.integrations.setups.begin);
  const complete = useAction(api.integrations.setups.complete);
  const cancel = useMutation(api.integrations.setups.cancel);
  const setupId = returned.setupId as Id<"connectorSetups"> | null;
  const { state } = returned;
  const [choice, choose] = useState<string | undefined>(initial ?? gateways[0]?.gatewayAccountId);
  const [checking, setChecking] = useState(!!setupId && !!state);
  const [verified, setVerified] = useState<{ gateway: GatewayAccountOption; workspace: Workspace } | null>(null);
  const [problem, setProblem] = useState(
    !checking && (setupId ?? state) !== null ? "The Linear sign-in came back incomplete. You can try again." : null
  );
  const [busy, setBusy] = useLeavingForSignIn();
  // A revoked choice is never replaced for the admin: they pick again.
  const selected = gateways.find((item) => item.gatewayAccountId === choice);

  useEffect(() => {
    if (!setupId || !state) return;
    let current = true;
    complete({ projectId, setupId, state })
      .then(({ gateway, workspace }) => {
        if (!current) return;
        choose(gateway.gatewayAccountId);
        if (workspace) setVerified({ gateway, workspace });
        else setProblem("The Linear sign-in wasn’t finished. You can try again.");
      })
      .catch((error: unknown) => {
        if (current) setProblem(getMutationErrorMessage(error, "Convoy couldn’t check the Linear sign-in."));
      })
      .finally(() => {
        if (current) setChecking(false);
      });
    return () => {
      current = false;
    };
  }, [complete, projectId, setupId, state]);

  async function connect() {
    if (!selected) return;
    setBusy(true);
    setProblem(null);
    try {
      const { url } = await begin({ projectId, gatewayAccountId: selected.gatewayAccountId });
      remember(selected.gatewayAccountId);
      window.location.assign(url);
    } catch (error) {
      setProblem(getMutationErrorMessage(error, "Convoy couldn’t start the Linear sign-in."));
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
          <Mark provider={linear} />
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <Title>{verified ? "Review access" : "Connect Linear"}</Title>
            <Description className="mt-1">{subtitle}</Description>
          </div>
        </div>
        {checking ? (
          <div role="status" aria-label="Checking the Linear workspace" className="space-y-5">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-15 w-full" />
            <Skeleton className="h-15 w-full" />
            <Skeleton className="h-15 w-full rounded-xl" />
            <Skeleton className="ml-auto h-9 w-52" />
          </div>
        ) : verified && setupId ? (
          <Review projectId={projectId} setupId={setupId} workspace={verified.workspace} names={names} autoFocus={!mobile} busy={busy} setBusy={setBusy} leave={leave} created={created} />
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
                <div className={cn(group, row)}>
                  <RouteLabel gateway={selected} detail={`${project} → Composio → Linear`} />
                </div>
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
                    <SelectTrigger id="connect-via" className="w-full rounded-xl px-3 data-[size=default]:h-16">
                      <SelectValue placeholder="Choose an account" />
                    </SelectTrigger>
                    <SelectContent position="popper" align="start" className="w-(--radix-select-trigger-width) rounded-xl">
                      {gateways.map((gateway) => (
                        <SelectItem
                          key={gateway.gatewayAccountId}
                          value={gateway.gatewayAccountId}
                          textValue={gateway.name}
                          className="rounded-lg py-2 pr-9 pl-2"
                        >
                          <RouteLabel gateway={gateway} detail={`${project} → Composio → Linear`} />
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </>
              )}
              <p className="text-xs text-muted-foreground">
                Convoy asks Linear for read access only. You choose the team after you sign in. {custody}
              </p>
            </div>
            {!selected && <Notice>This project can’t use the account you picked anymore. Choose another one.</Notice>}
            {problem && <Notice>{problem}</Notice>}
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={leave}>
                Cancel
              </Button>
              <Button disabled={busy || !selected} onClick={connect}>
                Connect Linear
                <ArrowUpRight />
              </Button>
            </DialogFooter>
          </>
        )}
      </Content>
    </Root>
  );
}

function Review({
  projectId,
  setupId,
  workspace,
  names,
  autoFocus,
  busy,
  setBusy,
  leave,
  created,
}: {
  projectId: Id<"projects">;
  setupId: Id<"connectorSetups">;
  workspace: Workspace;
  names: string[];
  autoFocus: boolean;
  /** The panel's own flag, so it can't close while the connection is being created. */
  busy: boolean;
  setBusy: (busy: boolean) => void;
  leave: () => void;
  created: (connectionId: string) => void;
}) {
  const create = useMutation(api.integrations.setups.create);
  const [name, setName] = useState(workspace.identity.name.slice(0, 80));
  const [teamId, setTeamId] = useState("");
  const [agent, setAgent] = useState(false);
  const taken = names.some((other) => other.toLowerCase() === name.trim().toLowerCase());
  async function save() {
    if (busy || !teamId || !name.trim() || taken) return;
    setBusy(true);
    try {
      created(await create({ projectId, setupId, name: name.trim(), teamId, agent }));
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
        <label htmlFor="linear-team" className="block font-medium">
          Linear team
        </label>
        <Select value={teamId} onValueChange={setTeamId} disabled={busy}>
          <SelectTrigger id="linear-team" className="w-full">
            <SelectValue placeholder="Choose a team" />
          </SelectTrigger>
          <SelectContent position="popper" align="start">
            {workspace.teams.map((team) => (
              <SelectItem key={team.id} value={team.id}>
                {team.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {workspace.teams.length === 100 && <p className="text-xs text-muted-foreground">Only the first 100 teams are listed.</p>}
      </div>
      <div className={group}>
        <label className={cn(row, "cursor-pointer")}>
          <span className="min-w-0 flex-1">
            <span className="block font-medium">Agent reads</span>
            <span className="block text-xs text-muted-foreground">
              Project agents can read this team’s issues through Convoy CLI and MCP. No write access.
            </span>
          </span>
          <Switch checked={agent} disabled={busy} onCheckedChange={setAgent} />
        </label>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={leave}>
          Cancel
        </Button>
        <Button disabled={busy || !teamId || !name.trim() || taken}>
          Create connection
        </Button>
      </DialogFooter>
    </form>
  );
}

/** One team per connection, from the list read at sign-in. */
export function LinearTeams({
  projectId,
  account,
}: {
  projectId: Id<"projects">;
  account: Pick<Account, "connectionId" | "resources" | "options" | "health">;
}) {
  const edit = useMutation(api.integrations.connectors.edit);
  const [busy, setBusy] = useState(false);
  async function pick(id: string) {
    setBusy(true);
    try {
      await edit({ projectId, connectionId: account.connectionId, resources: [id], expectedResources: account.resources });
    } catch (error) {
      showConvexErrorToast(error, "Could not change the team");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mt-5">
      <h2 className="mb-3 font-medium">Allowed team</h2>
      <div className={group} role="radiogroup" aria-label="Allowed team">
        {account.options.map((team) => (
          <label key={team.id} className={cn(row, "cursor-pointer")}>
            <input
              type="radio"
              name="team"
              className="size-4"
              checked={account.resources.includes(team.id)}
              disabled={busy || account.health !== "Connected"}
              onChange={() => void pick(team.id)}
            />
            <span className="min-w-0 truncate">{team.name}</span>
          </label>
        ))}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        Teams as of the sign-in. For a newer team, add another connection.
      </p>
    </section>
  );
}
