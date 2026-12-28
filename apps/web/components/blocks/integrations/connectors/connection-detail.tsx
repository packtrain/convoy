import { useState } from "react";
import { useMutation } from "convex/react";
import { Ellipsis, Pencil, Unplug } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { showConvexErrorToast } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { type RouteTarget } from "@/lib/navigation";
import { CatalogTools } from "./catalog-tools";
import { GatewayReads, GatewayResources, GatewayRoute } from "./gateway-service";
import { DetailHeader, gatewayBrand, notice, signsIn, type Account, type Entry } from "./presentation";

type Props = {
  projectId: Id<"projects">;
  account: Account;
  accounts: Entry[];
  back: RouteTarget;
  choose: (account: Entry) => void;
  /** Opens the panel for another account, or for the same one with write access. */
  add?: (write?: boolean) => void;
  disconnected: () => void;
  tab: string | null;
  changeTab: (tab: string) => void;
};

export function ConnectionDetail({ projectId, account, accounts, back, choose, add, disconnected, tab, changeTab }: Props) {
  const provider = account.service;
  const reviewed = account.access ? undefined : gatewayBrand(account.provider);
  const first = reviewed ? "resources" : "agent";
  const [dialog, show] = useState<"rename" | "disconnect" | null>(null);
  const [name, setName] = useState(account.name);
  const [busy, setBusy] = useState(false);
  const edit = useMutation(api.integrations.connectors.edit);
  const disconnect = useMutation(api.integrations.connectors.disconnect);
  const target = { projectId, connectionId: account.connectionId };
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
  return (
    <>
      <DetailHeader
        compact={!!account.access}
        back={back}
        account={account}
        accounts={accounts}
        choose={choose}
        add={add && (() => add())}
        actions={
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button className={cn("bg-background", reviewed && "self-start")} variant="outline" size="icon-sm" aria-label="Connection actions" disabled={busy}>
                <Ellipsis />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                onSelect={() => {
                  setName(account.name);
                  show("rename");
                }}
              >
                <Pencil />
                Rename
              </DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onSelect={() => show("disconnect")}>
                <Unplug />
                Disconnect
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />
      {account.problem && <p className={cn(notice, "mt-5")}>{account.problem}</p>}
      <Tabs value={tab === "agent" || (account.route && tab === "route") ? tab : first} onValueChange={changeTab} className={reviewed ? "mt-5" : "mt-2"}>
        <TabsList variant="underline">
          {reviewed && <TabsTrigger value="resources">{provider.resourceLabel}</TabsTrigger>}
          <TabsTrigger value="agent">Agent tools</TabsTrigger>
          {account.route && <TabsTrigger value="route">Connection</TabsTrigger>}
        </TabsList>
        {reviewed && (
          <TabsContent value="resources">
            <GatewayResources projectId={projectId} service={reviewed} account={account} />
          </TabsContent>
        )}
        <TabsContent value="agent">
          {reviewed ? (
            <GatewayReads projectId={projectId} service={reviewed} account={account} />
          ) : (
            <CatalogTools projectId={projectId} account={account} widen={add && (() => add(true))} />
          )}
        </TabsContent>
        {account.route && (
          <TabsContent value="route">
            <GatewayRoute account={account} route={account.route} />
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
      {dialog === "disconnect" && (
        <ConfirmDialog
          open
          title={`Disconnect ${account.name}?`}
          text={[
            account.access && !signsIn(account.access)
              ? "Convoy stops using this connection."
              : `Convoy stops using this connection and asks Composio to revoke the sign-in. If Composio can’t be reached, or the gateway account is expired, blocked or disconnected, remove the sign-in in Composio yourself. ${provider.name} may keep Composio’s access until it expires, so also remove it there if it should end now.`,
            "Saved reads and changes waiting for approval will stop working. Other connections won’t change.",
          ].join(" ")}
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
