import { useState, type ReactNode } from "react";
import { useMutation } from "convex/react";
import { ArrowLeft, Bot, ChevronRight, Ellipsis, Eye, Pencil, RefreshCw, Unplug } from "lucide-react";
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
import { AppLink, type RouteTarget } from "@/lib/navigation";
import { group, Health, Mark, row, Switcher, type Account } from "./presentation";

type Props = {
  projectId: Id<"projects">;
  account: Account;
  accounts: Account[];
  back: RouteTarget;
  choose: (account: Account) => void;
  add: () => void;
  disconnected: () => void;
  tab: string | null;
  changeTab: (tab: string) => void;
  children: ReactNode;
};

export function ConnectionDetail({ projectId, account, accounts, back, choose, add, disconnected, tab, changeTab, children }: Props) {
  const provider = account.service;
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
      <nav aria-label="Connection" className="mb-5 flex items-center gap-2 text-xs text-muted-foreground">
        <AppLink className="flex shrink-0 items-center gap-2 hover:text-foreground" href={back}>
          <ArrowLeft className="size-3.5" />
          Connections
        </AppLink>
        <ChevronRight className="size-3 shrink-0" />
        <span className="hidden sm:inline">{provider.name}</span>
        <ChevronRight className="hidden size-3 sm:block" />
        <Switcher items={accounts} current={account} available={available} choose={choose} add={add} />
      </nav>
      <section className="relative isolate flex items-center gap-3 overflow-hidden rounded-2xl border p-4 sm:gap-5 sm:p-7">
        <div
          aria-hidden
          className={`pointer-events-none absolute inset-0 -z-10 bg-linear-to-r from-current/10 via-current/3 to-current/10 ${provider.tint}`}
        >
          <svg
            className="absolute top-1/2 right-0 hidden -translate-y-1/2 opacity-25 sm:block"
            width="300"
            height="180"
            viewBox="0 0 300 180"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            {Array.from({ length: 18 }, (_, index) => (
              <path key={index} d={`M${index * 15 - 80} 0l170 180`} />
            ))}
          </svg>
        </div>
        <Mark large provider={provider} />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-semibold tracking-tight sm:text-2xl" title={account.name}>
            {account.name}
          </h1>
          <p className="mt-0.5 text-muted-foreground">
            {provider.name} · {account.identity}
          </p>
          <div className="mt-2 flex">
            <Health account={account} />
          </div>
        </div>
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
            <DropdownMenuItem disabled={!available} onSelect={() => show("rotate")}>
              <RefreshCw />
              Rotate credential
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={() => show("disconnect")}>
              <Unplug />
              Disconnect
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </section>
      {account.health === "Expired" && (
        <p className="mt-5 rounded-lg border border-warning/40 bg-warning-soft p-4 text-warning-foreground">
          Access expired. Reconnect this account to resume reads.
        </p>
      )}
      {!available && (
        <p className="mt-5 rounded-lg border border-warning/40 bg-warning-soft p-4 text-warning-foreground">
          Setup is unavailable. Check the deployment settings and encryption key, or disconnect this account.
        </p>
      )}
      <Tabs value={agent && tab === "agent" ? "agent" : "resources"} onValueChange={changeTab} className="mt-5">
        <TabsList variant="underline">
          <TabsTrigger value="resources">{provider.resourceLabel}</TabsTrigger>
          {agent && <TabsTrigger value="agent">Agent tools</TabsTrigger>}
        </TabsList>
        <TabsContent value="resources">
          {children}
          {permission("native")}
        </TabsContent>
        {agent && <TabsContent value="agent">{permission("agent")}</TabsContent>}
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
          text="This deletes the credential and removes access through this connection. Saved reads will stop working. Other connections won’t change."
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
