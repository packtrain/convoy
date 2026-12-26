import { useState } from "react";
import { ArrowLeft, ChevronRight, Folder, Plus, Ellipsis, KeyRound, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { projects, health, serviceFor, type Gateway, type Connection } from "./fixtures";
import { Impact } from "./detail";
import { FormField, FieldSelect, ConnectionHeader, Help, Mark, Status, actionable, group, muted } from "./presentation";

export function Organization({
  accounts,
  items,
  selected,
  show,
  creating,
  open,
  remove,
  save,
}: {
  accounts: Gateway[];
  items: Connection[];
  selected?: Gateway;
  show: (id?: string) => void;
  creating: boolean;
  open: (c: Connection) => void;
  remove: (a: Gateway) => void;
  save: (a: Gateway) => void;
}) {
  if (selected || creating)
    return (
      <Access
        key={selected?.id ?? "new"}
        account={selected}
        accounts={accounts}
        items={items}
        open={open}
        back={() => show()}
        remove={remove}
        save={(a) => {
          save(a);
          if (creating) show(a.id);
        }}
      />
    );
  return (
    <>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="mb-1 text-xs text-muted-foreground">OpenSana · Organization</p>
          <h1 className="text-2xl font-semibold tracking-tight">Gateway accounts</h1>
        </div>
        <Button size="sm" onClick={() => show("new")}>
          <Plus />
          Add gateway account
        </Button>
      </div>
      {accounts.length ? (
        <div className={group}>
          {accounts.map((a) => {
            const count = Object.values(a.grants).filter(Boolean).length;
            return (
              <button key={a.id} className={actionable} onClick={() => show(a.id)}>
                <Mark name={a.provider} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{a.name}</span>
                  <span className={muted}>
                    {a.provider} · {count} {count === 1 ? "project" : "projects"}
                  </span>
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
    </>
  );
}
function Access({
  account: a,
  accounts,
  items,
  back,
  open,
  remove,
  save,
}: {
  account?: Gateway;
  accounts: Gateway[];
  items: Connection[];
  back: () => void;
  open: (c: Connection) => void;
  remove: (a: Gateway) => void;
  save: (a: Gateway) => void;
}) {
  const [provider, setProvider] = useState<Gateway["provider"]>(a?.provider ?? "Composio");
  const [name, setName] = useState(a?.name ?? "");
  const [key, setKey] = useState("");
  const [replace, setReplace] = useState(!a || a.expired);
  const [confirm, ask] = useState(false);
  const [grants, edit] = useState<Gateway["grants"]>(a?.grants ?? {});
  const [expanded, expand] = useState("");
  const [saved, notify] = useState(false);
  const dirty = !a || grants !== a.grants || name !== a.name || !!key;
  const taken = accounts.some((x) => x.id !== a?.id && x.provider === provider && x.name.toLowerCase() === name.trim().toLowerCase());
  const validKey = !replace || /^demo_[a-z0-9]{4}$/i.test(key);
  function reset() {
    setName(a?.name ?? "");
    setReplace(!a || a.expired);
    setKey("");
    edit(a?.grants ?? {});
    notify(false);
  }
  return (
    <>
      <nav className="mb-5 flex items-center gap-2 text-xs text-muted-foreground">
        <button className="flex shrink-0 cursor-pointer items-center gap-2 hover:text-foreground" onClick={back}>
          <ArrowLeft size={14} />
          Gateway accounts
        </button>
        <ChevronRight className="size-3 shrink-0" />
        <span className="truncate text-foreground">{a?.name ?? "New account"}</span>
      </nav>
      <ConnectionHeader
        provider={provider}
        name={a?.name ?? "Add gateway account"}
        identity={a?.identity ?? "OpenSana"}
        status={a ? health(a) : undefined}
        context="OpenSana"
      >
        {a && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button className="relative self-start bg-background" variant="outline" size="icon-sm" aria-label="Account actions">
                <Ellipsis />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem variant="destructive" onSelect={() => ask(true)}>
                <Unplug /> Disconnect
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </ConnectionHeader>
      <div className="mt-7 grid gap-5">
        {!a && (
          <FormField id="provider" label="Gateway">
            <FieldSelect
              id="provider"
              value={provider}
              onChange={(v) => {
                setProvider(v as Gateway["provider"]);
                setKey("");
              }}
              options={["Composio", "Treg"].map((value) => ({ label: value, value }))}
            />
          </FormField>
        )}
        <FormField id="name" label="Account name">
          <Input id="name" maxLength={60} value={name} placeholder="e.g. Staging" onChange={(e) => setName(e.target.value)} />
          {taken && <span className="text-xs text-destructive">Choose a different name.</span>}
        </FormField>

        {replace ? (
          <FormField id="key" label="API key">
            <div className="flex gap-2">
              <Input
                type="password"
                autoComplete="new-password"
                id="key"
                value={key}
                placeholder="Demo key only"
                onChange={(e) => setKey(e.target.value)}
              />
              {a && !a.expired && (
                <Button
                  variant="outline"
                  onClick={() => {
                    setReplace(false);
                    setKey("");
                  }}
                >
                  Cancel
                </Button>
              )}
            </div>
            <span className={muted}>{validKey ? "Demo key verified" : "Use demo_6c18. Never enter a real key."}</span>
          </FormField>
        ) : (
          <FormField id="replace-key" label="API key">
            <div className="flex items-center gap-3 rounded-lg border bg-muted/25 py-2 pl-3 pr-2">
              <KeyRound className="size-4 text-muted-foreground" />
              <span className="flex-1 font-mono text-[13px]">•••• •••• {a?.keyHint ?? "4f2a"}</span>
              <Button id="replace-key" variant="outline" size="sm" onClick={() => setReplace(true)}>
                Replace key
              </Button>
            </div>
          </FormField>
        )}
      </div>
      <div className="mb-3 mt-7 flex items-center justify-between">
        <h2 className="flex items-center gap-1.5 font-medium">
          Project access<Help label="project access">Each project authorizes its own services.</Help>
        </h2>
        <span className={muted}>
          {projects.filter((p) => grants[p]).length} of {projects.length} enabled
        </span>
      </div>
      <div className={group}>
        {projects.map((project) => {
          const linked = items.filter((c) => c.project === project && a && c.gateway === a.id);
          return (
            <div key={project} className="px-3 sm:px-4">
              <div className="flex h-12 items-center gap-2 sm:gap-3">
                <Folder className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate font-medium">{project}</span>
                {linked.length > 0 && (
                  <button
                    className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                    aria-expanded={expanded === project}
                    onClick={() => expand(expanded === project ? "" : project)}
                  >
                    <span className="mr-1 hidden -space-x-1 sm:flex">
                      {[...new Set(linked.map((c) => serviceFor(c).name))].slice(0, 3).map((service) => (
                        <span key={service} className="[&>span]:size-6 [&>span]:rounded-md [&_svg]:size-3.5">
                          <Mark name={service} />
                        </span>
                      ))}
                    </span>
                    {linked.length} {linked.length === 1 ? "connection" : "connections"}
                    <ChevronRight size={13} className={cn("transition-transform", expanded === project && "rotate-90")} />
                  </button>
                )}
                <Switch
                  aria-label={"Allow " + project}
                  checked={!!grants[project]}
                  onCheckedChange={(enabled) => {
                    notify(false);
                    edit({ ...grants, [project]: enabled });
                  }}
                />
              </div>
              {expanded === project &&
                linked.map((c) => (
                  <button
                    key={c.id}
                    className={cn(actionable, "mb-2 rounded-lg bg-muted/30 disabled:cursor-default")}
                    onClick={() => open(c)}
                    disabled={dirty}
                  >
                    <Mark name={serviceFor(c).name} />
                    <span className="flex-1">{c.name}</span>
                    <ChevronRight size={14} />
                  </button>
                ))}
              {!grants[project] && linked.length > 0 && (
                <p className="pb-3 text-xs text-warning">
                  {a?.grants[project] ? "Saving will block" : "Access revoked for"} {linked.map((c) => c.name).join(", ")}. Other projects
                  keep their access.
                </p>
              )}
            </div>
          );
        })}
      </div>
      <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
        {saved && !dirty && (
          <span role="status" className="text-xs text-success">
            Changes saved
          </span>
        )}
        {dirty && (
          <Button variant="ghost" onClick={a ? reset : back}>
            {a ? "Discard" : "Cancel"}
          </Button>
        )}
        <Button
          disabled={!dirty || !name.trim() || taken || !validKey}
          onClick={() => {
            const id = a?.id ?? crypto.randomUUID();
            save({
              provider,
              id,
              name: name.trim(),
              keyHint: key.slice(-4) || a?.keyHint,
              grants,
              expired: false,
              identity: a?.identity ?? "demo_" + id.slice(0, 8),
            });
            setName(name.trim());
            setReplace(false);
            setKey("");
            notify(true);
          }}
        >
          {a ? "Save changes" : "Add account"}
        </Button>
      </div>
      {confirm && a && (
        <Impact
          gateway
          name={a.name}
          items={items.filter((c) => c.gateway === a.id)}
          close={() => ask(false)}
          back={() => ask(false)}
          remove={() => remove(a)}
        />
      )}
    </>
  );
}
