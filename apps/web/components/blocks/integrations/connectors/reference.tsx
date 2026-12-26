import { useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ManagedConnection as ConnectionInfo } from "@/convex/integrations/lib/validators";
import { showConvexErrorToast } from "@/lib/errors";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogFooter } from "@/components/ui/dialog";
import { ArrowLeft, Globe } from "lucide-react";
import { group, Mark, reference, row, SearchBox } from "./presentation";
import { usePicker } from "@/hooks/ui/use-picker";
import { cn } from "@/lib/utils";
type Project = { projectId: Id<"projects"> };
type ReferenceAccount = Pick<ConnectionInfo, "connectionId" | "name" | "kind" | "resources" | "native">;
export type Sites = Record<ConnectionInfo["kind"], { id: string; name: string }[]>;

type ReferenceProps = Project & { sites: Sites; account: ReferenceAccount };

export function ReferenceSites({ projectId, sites, account }: ReferenceProps) {
  const [editing, setEditing] = useState(false);
  return (
    <section className="mt-5">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="font-medium">
          Allowed sites <span className="ml-1 text-muted-foreground">{account.resources.length}</span>
        </h2>
        <Button size="sm" onClick={() => setEditing(true)}>
          Choose sites
        </Button>
      </div>
      <div className={group}>
        {account.resources.map((resourceId) => (
          <div key={resourceId} className={cn(row, "min-h-12")}>
            <Globe className="size-4 shrink-0 text-muted-foreground" />
            <span className="flex-1 capitalize">{resourceId}</span>
            {account.native && <SiteView projectId={projectId} connectionId={account.connectionId} resourceId={resourceId} />}
          </div>
        ))}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Reference sites return local test counts. No external account is connected.</p>
      {editing && <ReferenceSetup projectId={projectId} sites={sites} account={account} close={() => setEditing(false)} />}
    </section>
  );
}

type SetupProps = Project & { sites: Sites; close: () => void; back?: () => void } & (
    | { account: ReferenceAccount; created?: never }
    | { account?: never; created: (id: string) => void }
  );

export function ReferenceSetup({ projectId, account, sites, close, created, back }: SetupProps) {
  const { mobile, Root, Content, Title, Description } = usePicker();
  const add = useMutation(api.integrations.connectors.add);
  const edit = useMutation(api.integrations.connectors.edit);
  const [original] = useState(account);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<ConnectionInfo["kind"]>(account?.kind ?? "oauth");
  const [mode, setMode] = useState<"native" | "tools" | "hybrid">("hybrid");
  const [resources, setResources] = useState(account?.resources ?? []);
  const [query, search] = useState("");
  const [busy, setBusy] = useState(false);
  const options = sites[kind].filter((site) => site.name.toLowerCase().includes(query.trim().toLowerCase()));
  async function save() {
    if (busy || !resources.length) return;
    setBusy(true);
    try {
      if (original) {
        await edit({ projectId, connectionId: original.connectionId, resources, expectedResources: original.resources });
        close();
      } else {
        const id = await add({ projectId, name: name.trim(), resources, kind, mode });
        created?.(id);
      }
    } catch (error) {
      showConvexErrorToast(error, "Could not save connection");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Root
      open
      {...(mobile && { dismissible: !busy })}
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <Content className="flex max-h-[calc(100dvh-2rem)] flex-col gap-4 overflow-y-auto max-md:px-4 max-md:pb-[calc(1rem+env(safe-area-inset-bottom))] md:max-w-md">
        <div className="flex items-center gap-3 md:pr-6">
          {back && (
            <Button disabled={busy} aria-label="Back to services" variant="ghost" size="icon-sm" onClick={back}>
              <ArrowLeft />
            </Button>
          )}
          {!original && <Mark provider={reference} />}
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <Title>{original ? "Choose sites" : "Connect Reference"}</Title>
            <Description className="mt-1">
              {original ? `Changes apply to all reads through ${original.name}.` : "Local test data only. Access starts off."}
            </Description>
          </div>
        </div>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          {!original && (
            <>
              <label className="block space-y-2 font-medium">
                <span>Connection name</span>
                <Input
                  autoFocus={!mobile}
                  required
                  maxLength={80}
                  placeholder="Marketing"
                  disabled={busy}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <fieldset disabled={busy} className="flex flex-wrap gap-4">
                <legend className="mb-2 font-medium">Authentication</legend>
                {(["oauth", "apiKey"] as const).map((method) => (
                  <label key={method} className="flex cursor-pointer items-center gap-2">
                    <input
                      type="radio"
                      name="kind"
                      disabled={busy}
                      checked={kind === method}
                      onChange={() => {
                        setKind(method);
                        setResources([]);
                        search("");
                      }}
                    />
                    {method === "oauth" ? "Simulated OAuth" : "Test API key"}
                  </label>
                ))}
              </fieldset>
              <fieldset disabled={busy} className="flex flex-wrap gap-3">
                <legend className="mb-2 font-medium">Supported features</legend>
                {(["hybrid", "native", "tools"] as const).map((value) => (
                  <label key={value} className="flex cursor-pointer items-center gap-2">
                    <input type="radio" name="mode" disabled={busy} checked={mode === value} onChange={() => setMode(value)} />
                    {value === "hybrid" ? "Both" : value === "native" ? "Native only" : "Agent tools only"}
                  </label>
                ))}
              </fieldset>
            </>
          )}
          <SearchBox label="Search sites" value={query} change={search} />
          <div className="max-h-48 overflow-y-auto rounded-lg border">
            <div className="sticky top-0 z-10 flex justify-between border-b bg-muted px-3 py-2 text-xs text-muted-foreground">
              <span>Allowed sites</span>
              {resources.length} selected
            </div>
            {options.map((site) => (
              <label key={site.id} className="flex cursor-pointer items-center gap-2.5 px-3 py-2 hover:bg-muted/60">
                <Checkbox
                  disabled={busy}
                  checked={resources.includes(site.id)}
                  onCheckedChange={(checked) =>
                    setResources((current) => (checked ? [...current, site.id] : current.filter((id) => id !== site.id)))
                  }
                />
                {site.name}
              </label>
            ))}
            {!options.length && (
              <p className="p-4 text-center text-muted-foreground">{query ? "No matching sites" : "No sites available"}</p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button disabled={busy || (!original && !name.trim()) || !resources.length}>
              {original ? "Save sites" : "Save connection"}
            </Button>
          </DialogFooter>
        </form>
      </Content>
    </Root>
  );
}
function SiteView({ projectId, connectionId, resourceId }: Project & { connectionId: ConnectionInfo["connectionId"]; resourceId: string }) {
  const view = useMutation(api.integrations.connectors.view);
  const [count, setCount] = useState<number>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const name = resourceId === "north" ? "North" : "South";
  async function load() {
    setBusy(true);
    setCount(undefined);
    setError(undefined);
    try {
      const result = await view({ projectId, connectionId, resourceId });
      if ("error" in result) setError(result.error);
      else setCount(result.count);
    } catch (error) {
      showConvexErrorToast(error, "Could not read site");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center justify-end gap-3">
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {count !== undefined && (
        <output>
          {name}: {count}
        </output>
      )}
      <Button size="sm" variant="outline" onClick={load} disabled={busy}>
        View {name}
      </Button>
    </div>
  );
}
