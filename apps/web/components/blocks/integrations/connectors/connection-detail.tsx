import { useState, type ReactNode } from "react";
import { useMutation } from "convex/react";
import { Bot, Ellipsis, Eye, Pencil, RefreshCw, Unplug } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { showConvexErrorToast } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { type RouteTarget } from "@/lib/navigation";
import { GatewayReads, GatewayRoute } from "./gateway-service";
import { DetailHeader, gatewayBrand, group, notice, row, type Account, type Entry } from "./presentation";

type Props = {
  projectId: Id<"projects">;
  account: Account;
  accounts: Entry[];
  back: RouteTarget;
  choose: (account: Entry) => void;
  add?: () => void;
  disconnected: () => void;
  tab: string | null;
  changeTab: (tab: string) => void;
  children: ReactNode;
};

export function ConnectionDetail({ projectId, account, accounts, back, choose, add, disconnected, tab, changeTab, children }: Props) {
  const provider = account.service;
  const gateway = gatewayBrand(account.provider);
  const available = account.health !== "Unavailable";
  const [dialog, show] = useState<"rename" | "rotate" | "disconnect" | null>(null);
  const [name, setName] = useState(account.name);
  const [busy, setBusy] = useState(false);
  const edit = useMutation(api.integrations.connectors.edit);
  const rotate = useMutation(api.integrations.connectors.rotate);
  const disconnect = useMutation(api.integrations.connectors.disconnect);
  const access = useMutation(api.integrations.connectors.setAccess);
  const target = { projectId, connectionId: account.connectionId };
  const agent = account.agent !== null;
  async function update(action: () => Promise<unknown>) {
    setBusy(true);
    try {
      await action();
      show(null);
    } catch (error) {
      showConvexErrorToast(error, "Could not update connection");
    } finally {
      setBusy(false);
    }
  }
  function permission(capability: "native" | "agent") {
    const enabled = account[capability];
    if (enabled === null) return null;
    return (
      <Permission
        capability={capability}
        description={provider[capability]}
        enabled={enabled}
        disabled={busy || (account.health !== "Connected" && !enabled)}
        change={(next) => update(() => access({ ...target, capability, enabled: next }))}
      />
    );
  }
  return (
    <>
      <DetailHeader
        back={back}
        account={account}
        accounts={accounts}
        choose={choose}
        add={available ? add : undefined}
        actions={
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button className="self-start bg-background" variant="outline" size="icon-sm" aria-label="Connection actions" disabled={busy}>
                <Ellipsis />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                disabled={!available}
                onSelect={() => {
                  setName(account.name);
                  show("rename");
                }}
              >
                <Pencil />
                Rename
              </DropdownMenuItem>
              {!account.route && (
                <DropdownMenuItem disabled={!available} onSelect={() => show("rotate")}>
                  <RefreshCw />
                  Rotate credential
                </DropdownMenuItem>
              )}
              <DropdownMenuItem variant="destructive" onSelect={() => show("disconnect")}>
                <Unplug />
                Disconnect
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />
      {account.problem && <p className={cn(notice, "mt-5")}>{account.problem}</p>}
      {!available && (
        <p className={cn(notice, "mt-5")}>
          Setup is unavailable. Check the deployment settings and encryption key, or disconnect this account.
        </p>
      )}
      <Tabs value={(agent && tab === "agent") || (account.route && tab === "route") ? tab : "resources"} onValueChange={changeTab} className="mt-5">
        <TabsList variant="underline">
          <TabsTrigger value="resources">{provider.resourceLabel}</TabsTrigger>
          {agent && <TabsTrigger value="agent">Agent tools</TabsTrigger>}
          {account.route && <TabsTrigger value="route">Connection</TabsTrigger>}
        </TabsList>
        <TabsContent value="resources">
          {children}
          {permission("native")}
        </TabsContent>
        {agent && (
          <TabsContent value="agent">
            {gateway ? <GatewayReads projectId={projectId} service={gateway} account={account} /> : permission("agent")}
          </TabsContent>
        )}
        {gateway && account.route && (
          <TabsContent value="route">
            <GatewayRoute service={gateway} route={account.route} />
          </TabsContent>
        )}
      </Tabs>
      {dialog === "rename" && (
        <ConfirmDialog
          open
          title="Rename connection"
          onClose={() => show(null)}
          busy={busy}
          disabled={busy}
          dismissible={!busy}
          confirm={{
            label: "Rename",
            disabled: !name.trim() || name.trim() === account.name,
            autoCloseOnClick: false,
            onClick: () => update(() => edit({ ...target, name: name.trim() })),
          }}
        >
          <Input
            autoFocus
            aria-label="Connection name"
            maxLength={80}
            disabled={busy}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </ConfirmDialog>
      )}
      {dialog === "rotate" && (
        <ConfirmDialog
          open
          title="Rotate credential?"
          text={`Replace the credential for ${account.name}. Resources and permissions stay the same.`}
          busy={busy}
          disabled={busy}
          dismissible={!busy}
          onClose={() => show(null)}
          confirm={{
            label: "Rotate credential",
            autoCloseOnClick: false,
            onClick: () =>
              update(async () => {
                await rotate(target);
                toast.success("Credential rotated");
              }),
          }}
        />
      )}
      {dialog === "disconnect" && (
        <ConfirmDialog
          open
          title={`Disconnect ${account.name}?`}
          text={`${account.route ? `Convoy stops reading through this connection and asks Composio to revoke the sign-in. If Composio can’t be reached, or the gateway account is expired, blocked or disconnected, remove the sign-in in Composio yourself. ${provider.name} may keep Composio’s access until it expires, so also remove it there if it should end now.` : "This deletes the credential and removes access through this connection."} Saved reads will stop working. Other connections won’t change.`}
          dialogContentClassName="[overflow-wrap:anywhere]"
          busy={busy}
          disabled={busy}
          dismissible={!busy}
          onClose={() => show(null)}
          confirm={{
            label: "Disconnect",
            variant: "destructive",
            autoCloseOnClick: false,
            onClick: () =>
              update(async () => {
                await disconnect(target);
                toast.success("Connection disconnected");
                disconnected();
              }),
          }}
        />
      )}
    </>
  );
}

function Permission({
  capability,
  description,
  enabled,
  disabled,
  change,
}: {
  capability: "native" | "agent";
  description?: string;
  enabled: boolean;
  disabled: boolean;
  change: (enabled: boolean) => void;
}) {
  const native = capability === "native";
  const Icon = native ? Eye : Bot;
  return (
    <section className="mt-6">
      <h2 className="mb-3 font-medium">{native ? "In Convoy" : "Read permissions"}</h2>
      <div className={group}>
        <label className={`${row} cursor-pointer`}>
          <Icon className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block font-medium">{native ? "Native viewing" : "Agent reads"}</span>
            <span className="block text-xs text-muted-foreground">{description}</span>
          </span>
          <Switch checked={enabled} disabled={disabled} onCheckedChange={change} />
        </label>
      </div>
    </section>
  );
}
