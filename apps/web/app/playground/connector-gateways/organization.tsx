import { useState } from "react";
import { ArrowLeft, ChevronRight, Folder, KeyRound, Plus, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { projects, health, type Gateway, type Connection } from "./fixtures";
import { Help, Budget, Mark, Status, Notice, actionable, group, muted, row } from "./presentation";

export function Organization({
  accounts,
  items,
  selected,
  show,
  manage,
  save,
  pastSpend,
}: {
  accounts: Gateway[];
  items: Connection[];
  selected?: Gateway;
  show: (id?: string) => void;
  manage: (value: Gateway | Gateway["provider"]) => void;
  save: (a: Gateway) => void;
  pastSpend: number;
}) {
  if (selected)
    return <Access key={selected.id} account={selected} items={items} back={() => show()} manage={() => manage(selected)} save={save} />;
  return (
    <>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="mb-1 text-xs text-muted-foreground">OpenSana · Organization</p>
          <h1 className="text-2xl font-semibold tracking-tight">Gateway accounts</h1>
        </div>
        <Button size="sm" onClick={() => manage("Composio")}>
          <Plus />
          Add gateway account
        </Button>
      </div>
      {accounts.length ? (
        <div className={group}>
          {accounts.map((a) => {
            const count = Object.values(a.grants).filter((g) => g.enabled).length;
            return (
              <button key={a.id} className={actionable} onClick={() => show(a.id)}>
                <Mark name={a.provider} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{a.name}</span>
                  <span className={muted}>
                    {a.provider} · {count} {count === 1 ? "project" : "projects"}
                  </span>
                  <span className="block text-xs text-muted-foreground sm:hidden">
                    ${a.spend.toFixed(2)} / ${a.limit} this month
                  </span>
                </span>
                <span className="hidden w-44 pr-8 sm:block">
                  <Budget account={a} />
                </span>
                <span className="sm:w-24">
                  <Status value={health(a)} />
                </span>
                <ChevronRight size={16} className="text-muted-foreground" />
              </button>
            );
          })}
        </div>
      ) : (
        <div className="rounded-xl border border-dashed p-10 text-center">Add a gateway account to give projects access.</div>
      )}
      <p className={cn(muted, "mt-4")}>
        Mock spend this month · ${accounts.reduce((sum, a) => sum + a.spend, pastSpend).toFixed(2)}
        {pastSpend > 0 && " including disconnected accounts"}
      </p>
    </>
  );
}
function Access({
  account: a,
  items,
  back,
  manage,
  save,
}: {
  account: Gateway;
  items: Connection[];
  back: () => void;
  manage: () => void;
  save: (a: Gateway) => void;
}) {
  const [grants, edit] = useState(a.grants);
  const [saved, notify] = useState(false);
  const dirty = grants !== a.grants;
  const invalid = Object.values(grants).some(
    (g) => g.enabled && (!Number.isFinite(g.limit) || g.limit < 0.01 || g.limit > a.limit || Math.round(g.limit * 100) / 100 !== g.limit)
  );
  return (
    <>
      <button className="mb-5 flex cursor-pointer items-center gap-2 text-xs text-muted-foreground hover:text-foreground" onClick={back}>
        <ArrowLeft size={14} />
        Gateway accounts
      </button>
      <section className="flex flex-wrap items-center gap-4 rounded-2xl border bg-muted/25 p-4 sm:p-6">
        <Mark name={a.provider} large />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-xl font-semibold tracking-tight">{a.name}</h1>
          <p className="mt-1 text-muted-foreground">{a.provider} · OpenSana</p>
          <Status value={health(a)} />
        </div>
        <Button aria-label="Account settings" variant="outline" size="sm" onClick={manage} disabled={dirty}>
          <Settings2 />
          <span className="hidden sm:inline">Account settings</span>
        </Button>
      </section>
      <div className="my-6 space-y-2">
        <h2 className="flex items-center gap-2 font-medium">
          <KeyRound size={15} />
          Account spend this month
          <Help label="account spend">Paid calls stop when the project or account reaches its cap. Both caps reset monthly.</Help>
        </h2>
        <Budget account={a} />
      </div>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 font-medium">
          Project access
          <Help label="project access">Each project connects its own service accounts. Projects don’t share permissions.</Help>
        </h2>
        <span className={muted}>Monthly caps in USD</span>
      </div>
      <div className={group}>
        {projects.map((project) => {
          const grant = grants[project] ?? { enabled: false, limit: 0, spend: 0 };
          const linked = items.filter((c) => c.project === project && c.gateway === a.id);
          function update(patch: Partial<typeof grant>) {
            notify(false);
            edit({ ...grants, [project]: { ...grant, ...patch } });
          }
          return (
            <div key={project} className="p-3 sm:px-4">
              <div className="flex items-center gap-3">
                <Folder className="hidden size-4 text-muted-foreground sm:block" />
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{project}</div>
                  <div className={muted}>
                    {linked.length} {linked.length === 1 ? "connection" : "connections"} · ${grant.spend.toFixed(2)} spent
                  </div>
                </div>
                {grant.enabled ? (
                  <label className="flex items-center gap-1.5 text-muted-foreground">
                    $
                    <Input
                      aria-label={project + " monthly cap"}
                      type="number"
                      step="0.01"
                      min="0.01"
                      max={a.limit}
                      className="w-24 text-foreground"
                      placeholder="Cap"
                      value={grant.limit || ""}
                      onChange={(e) => update({ limit: Number(e.target.value) })}
                    />
                  </label>
                ) : (
                  <span className={muted}>No access</span>
                )}
                <Switch aria-label={"Allow " + project} checked={grant.enabled} onCheckedChange={(enabled) => update({ enabled })} />
              </div>
              {grant.enabled && grant.limit > 0 && grant.spend >= grant.limit && (
                <p className="mt-2 text-xs text-warning">Cap reached. New paid calls are blocked for {project}.</p>
              )}
              {!grant.enabled && linked.length > 0 && (
                <p className="mt-2 text-xs text-warning">
                  {a.grants[project]?.enabled ? "Saving will block" : "Access revoked for"} {linked.map((c) => c.name).join(", ")}. Other
                  projects keep their access.
                </p>
              )}
            </div>
          );
        })}
      </div>
      {invalid && (
        <div className="mt-3">
          <Notice>Set a monthly cap between $0.01 and ${a.limit} for each enabled project.</Notice>
        </div>
      )}
      <div className={cn(row, "justify-end px-0")}>
        {saved && (
          <span role="status" className="mr-auto text-xs text-success">
            Project access saved
          </span>
        )}
        {dirty && (
          <Button variant="ghost" onClick={() => edit(a.grants)}>
            Discard
          </Button>
        )}
        <Button
          disabled={!dirty || invalid}
          onClick={() => {
            save({ ...a, grants });
            notify(true);
          }}
        >
          Save access
        </Button>
      </div>
    </>
  );
}
