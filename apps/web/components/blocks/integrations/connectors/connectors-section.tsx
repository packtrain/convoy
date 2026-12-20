"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ConnectionInfo } from "@/convex/integrations/lib/validators";
import { showConvexErrorToast } from "@/lib/errors";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";

type Project = { projectId: Id<"projects"> };
type Sites = Record<ConnectionInfo["kind"], { id: string; name: string }[]>;

export function ConnectorsSection({ projectId }: Project) {
  const settings = useQuery(api.integrations.connectors.settings, { projectId });
  const [adding, setAdding] = useState(false);
  return (
    <div className="max-w-2xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-medium">Reference connector</h3>
          <p className="text-sm text-muted-foreground">Local test data only. No external account needed.</p>
        </div>
        {!adding && settings?.sites && (
          <Button size="sm" onClick={() => setAdding(true)}>
            Add connection
          </Button>
        )}
      </div>
      {adding && settings?.sites && (
        <ConnectionForm sites={settings.sites} projectId={projectId} close={() => setAdding(false)} />
      )}
      {!settings && (
        <div className="space-y-2 rounded-lg border p-4">
          <div className="flex justify-between">
            <Skeleton className="h-5 w-32" />
            <Skeleton className="h-5 w-14" />
          </div>
          <Skeleton className="h-5 w-44" />
          <Skeleton className="h-4 w-56 max-w-full" />
          <div className="flex flex-wrap gap-2">
            <Skeleton className="h-7 w-14" />
            <Skeleton className="h-7 w-32" />
            <Skeleton className="h-7 w-24" />
          </div>
        </div>
      )}
      {settings?.sites === null && (
        <p className="text-sm text-muted-foreground">This deployment isn’t configured for reference connections.</p>
      )}
      {settings?.accounts.map((account) => (
        <ConnectionRow key={account.connectionId} sites={settings.sites} account={account} projectId={projectId} />
      ))}
      {!adding && settings?.sites && !settings.accounts.length && (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
          No accounts connected.
        </p>
      )}
    </div>
  );
}

function ConnectionRow({ projectId, account, sites }: Project & { account: ConnectionInfo; sites: Sites | null }) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const rotate = useMutation(api.integrations.connectors.rotate);
  const disconnect = useMutation(api.integrations.connectors.disconnect);
  async function change(remove: boolean) {
    if (remove && !window.confirm(`Disconnect ${account.name}? Saved reads using this account will stop.`)) return;
    setBusy(true);
    try {
      await (remove ? disconnect : rotate)({ projectId, connectionId: account.connectionId });
      toast.success(remove ? "Account disconnected" : "Credential rotated");
    } catch (error) {
      showConvexErrorToast(error, "Could not update connection");
    } finally {
      setBusy(false);
    }
  }
  if (editing && sites)
    return <ConnectionForm sites={sites} projectId={projectId} account={account} close={() => setEditing(false)} />;
  return (
    <div className="space-y-2 rounded-lg border p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="break-all font-medium">{account.name}</span>
        <span className="text-muted-foreground">{account.kind === "oauth" ? "OAuth" : "API key"}</span>
      </div>
      <p>Allowed sites: {account.resources.join(", ")}</p>
      <code className="block break-all text-xs text-muted-foreground">{account.connectionId}</code>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={busy || !sites} onClick={() => setEditing(true)}>
          Edit
        </Button>
        <Button size="sm" variant="outline" disabled={busy || !sites} onClick={() => change(false)}>
          Rotate credential
        </Button>
        <Button size="sm" variant="ghost" className="text-destructive" disabled={busy} onClick={() => change(true)}>
          Disconnect
        </Button>
      </div>
    </div>
  );
}

function ConnectionForm({
  projectId,
  account,
  sites,
  close,
}: Project & { account?: ConnectionInfo; sites: Sites; close: () => void }) {
  const add = useMutation(api.integrations.connectors.add);
  const edit = useMutation(api.integrations.connectors.edit);
  const [original] = useState(account);
  const [name, setName] = useState(account?.name ?? "");
  const [kind, setKind] = useState<ConnectionInfo["kind"]>(account?.kind ?? "oauth");
  const [resources, setResources] = useState(account?.resources ?? []);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      if (original) {
        const changed = JSON.stringify(resources) !== JSON.stringify(original.resources);
        await edit({
          projectId,
          connectionId: original.connectionId,
          ...(name !== original.name && { name }),
          ...(changed && { resources, expectedResources: original.resources }),
        });
      } else await add({ projectId, name, resources, kind });
      close();
    } catch (error) {
      showConvexErrorToast(error, "Could not save connection");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="space-y-4 rounded-lg border p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Label className="flex-col items-start">
        Connection name
        <Input
          disabled={busy}
          required
          maxLength={80}
          value={name}
          placeholder="Marketing"
          onChange={(event) => setName(event.target.value)}
        />
      </Label>
      {!account && (
        <fieldset className="flex flex-wrap gap-4">
          <legend className="mb-2 text-sm font-medium">Authentication</legend>
          {(["oauth", "apiKey"] as const).map((method) => (
            <Label key={method} className="cursor-pointer">
              <input
                type="radio"
                disabled={busy}
                name="kind"
                checked={kind === method}
                onChange={() => {
                  setKind(method);
                  setResources([]);
                }}
              />
              {method === "oauth" ? "Simulated OAuth" : "API key"}
            </Label>
          ))}
        </fieldset>
      )}
      <fieldset className="flex gap-4">
        <legend className="mb-2 text-sm font-medium">Allowed sites</legend>
        {sites[kind].map(({ id: site, name: label }) => (
          <Label key={site} className="cursor-pointer capitalize">
            <Checkbox
              disabled={busy}
              checked={resources.includes(site)}
              onCheckedChange={(checked) =>
                setResources((current) => (checked ? [...current, site] : current.filter((id) => id !== site)))
              }
            />
            {label}
          </Label>
        ))}
      </fieldset>
      <div className="flex gap-2">
        <Button size="sm" disabled={busy || !name.trim() || !resources.length}>
          Save connection
        </Button>
        <Button size="sm" variant="outline" type="button" disabled={busy} onClick={close}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
