import { Fragment, useCallback, useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { LogOut, TriangleAlert, ChevronRight, Ellipsis, FolderClosed } from "lucide-react";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { AgentsManager } from "@/components/agents-manager";
import { SettingSelect, Frame, useComputer, Connect, isSameProject, nativeOpen, projectUrl, type Tab } from "./window";
import { DropdownMenu, Popover } from "radix-ui";
import { ask } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { AGENT_CATALOG } from "@/lib/agent-catalog";
import { agents } from "../../../web/components/custom/desktop-onboarding";
import { StatusChip, type StatusTone } from "@/components/status-chip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import {
  desktopRequest,
  listProjects,
  locateProject,
  setWorkFolder,
  signOut,
  type ConfigInfo,
  type DesktopProject,
  type SavedConnection,
} from "@/lib/backend";
import { loadComputerName, renameComputer } from "@/lib/computer-name";
import { cn } from "@/lib/utils";

interface SectionProps {
  config: ConfigInfo;
  onReload: () => Promise<void>;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Statuses that end without the user doing anything here. */
const PASSING = ["connecting", "retrying", "queued", "failed"];
const REFRESH_MS = 5_000;

type Listing = Awaited<ReturnType<typeof listProjects>>;

interface SettingsProps extends SectionProps {
  /** What the CLI connected on this Mac, while Desktop runs only profiles. Undefined until it answers. */
  connections?: SavedConnection[];
  onAdopt: (connection: SavedConnection) => Promise<void>;
  /** Opens setup's sign-in. */
  onConnect: () => void;
}

export function Settings({ config, connections, onAdopt, onConnect, onReload }: SettingsProps) {
  const [projects, setProjects] = useState<DesktopProject[] | null>(null);
  const [limit, setLimit] = useState<{ saved: number; applied: boolean }>();
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [settled, setSettled] = useState(0);
  // The row last used: only it asks, answers Escape and takes the focus back.
  const [active, setActive] = useState<string | null>(null);
  const section = useRef<HTMLElement>(null);
  const latest = useRef(0);

  // An older answer never replaces a newer one. Null when it failed or is the older one.
  const load = useCallback(async () => {
    const request = ++latest.current;
    const show = (listed: Listing | null, reason: string | null) => {
      if (request !== latest.current) return;
      if (listed) {
        setProjects(listed.projects);
        setLimit(listed.concurrency === undefined ? undefined : { saved: listed.concurrency, applied: listed.applied !== false });
      }
      setError(reason);
      setSettled(request);
    };
    return listProjects(config.computer).then(
      (listed) => {
        show(listed, null);
        return request === latest.current ? listed : null;
      },
      (reason: unknown) => {
        show(null, errorText(reason));
        return null;
      }
    );
  }, [config.computer]);

  const state = useComputer(config.computer);
  const runs = state.status?.runs;
  // A pause takes the projects out of the service, so they read as stopped until the list is read again.
  const now = state.status && `${runs} ${state.paused}`;
  const last = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (config.computer && now && last.current && now !== last.current) void load();
    last.current = now;
  }, [now, load, config.computer]);

  // Someone who just moved a folder in Finder comes back to this window.
  useEffect(() => {
    if (!config.computer) return;
    void load();
    const refresh = () => void load();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [load, config.computer]);

  // Each answer, a failure too, plans the next one, only while something is about to change and someone looks.
  useEffect(() => {
    if (limit?.applied !== false && !projects?.some(({ activeRuns, status }) => activeRuns > 0 || PASSING.includes(status))) return;
    const timer = setTimeout(() => {
      if (document.hasFocus()) void load();
    }, REFRESH_MS);
    return () => clearTimeout(timer);
  }, [projects, limit, settled, load]);

  async function checkAgain() {
    if (checking) return;
    setChecking(true);
    section.current?.focus();
    await load();
    setChecking(false);
  }

  // Desktop has one computer, so one takeover at a time, whichever tab shows.
  const [adopting, setAdopting] = useState<string>();
  const [adoptError, setAdoptError] = useState<{ url: string; text: string }>();
  async function adopt(connection: SavedConnection) {
    setAdopting(connection.url);
    setAdoptError(undefined);
    try {
      await onAdopt(connection);
    } catch (reason) {
      setAdoptError({ url: connection.url, text: errorText(reason) });
    } finally {
      setAdopting(undefined);
    }
  }

  const { account, computer, run, request, busy } = state;
  const [tab, select] = useState<Tab>("Overview");
  useEffect(() => {
    if (tab === "Workspaces" && computer) void load();
  }, [tab, computer, load]);
  const agent = agents.find((a) => a.name === computer?.agent)?.kind;
  const profiles = config.profiles;
  return (
    <Frame
      state={state}
      tab={tab}
      select={select}
      rename={<ComputerNameRow config={config} />}
      footer={
        computer ? (
          <Button
            variant="outline"
            className="gap-2 border-border-strong bg-card text-foreground shadow-xs dark:bg-card"
            size="sm"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                // Asks only with a fresh list, since the question names what else disconnects.
                const added = (await listProjects(computer)).projects.filter((project) => project.source === "cli" || project.hasCliProfile);
                const cli = added.length > 0 &&
                  ` That includes workspaces set up in Terminal: ${added.map((project) => project.name).join(", ")}. They stay registered on this Mac, and ones added before it was connected can start again with their own keys. Connect this Mac again to bring them back.`;
                if (
                  !(await ask(
                    `Sign out of ${account?.email ?? "Convoy"} on ${account?.name ?? computer.name}? This stops active work, removes this computer from Convoy and disconnects its workspaces.${cli || ""} Local files and separate CLI profiles stay.`,
                    { title: "Sign out", cancelLabel: "Cancel", okLabel: "Sign out", kind: "warning" }
                  ))
                )
                  return;
                await request({ op: "signOut", confirmed: true });
                await onReload();
              })
            }
          >
            <LogOut className="size-3.5" /> Sign out…
          </Button>
        ) : (
          <SignOutRow config={config} onReload={onReload} />
        )
      }
    >
      {(tab === "Overview" || tab === "Workspaces") && (
        <>
          {tab === "Overview" && !computer && connections && (
            <Connections connections={connections} busy={adopting} error={adoptError} onAdopt={(item) => void adopt(item)} onConnect={onConnect} />
          )}
          <div className="mb-2 flex flex-wrap items-center justify-between">
            <h2 className="mb-0!">Connected workspaces</h2>
            {tab === "Overview" ? (
              <Button variant="ghost" size="sm" onClick={() => select("Workspaces")}>
                Manage <ChevronRight />
              </Button>
            ) : (
              computer && projects && <Connect state={state} connected={projects} reload={load} />
            )}
          </div>
          <section ref={section} tabIndex={-1} aria-label="Workspaces on this Mac" className="group-card">
            {error && (
              <div className="line text-destructive">
                <span role="alert" className="flex-1">
                  {error}
                </span>
                <Button variant="quiet" size="sm" disabled={checking} onClick={() => void checkAgain()}>
                  Check again
                </Button>
              </div>
            )}
            {computer &&
              projects?.map((project) => {
                const accessible = account?.accessible.find((p) => isSameProject(p, project));
                return (
                  <ProjectRow
                    key={project.profileKey}
                    url={accessible && projectUrl(computer, accessible)}
                    project={state.paused && project.status !== "disconnected" ? { ...project, status: "paused" } : project}
                    active={active === project.profileKey}
                    onActive={() => setActive(project.profileKey)}
                    onChange={load}
                  />
                );
              })}
            {profiles.map((p) => (
              <SettingRow key={p.key} title={p.name} description={p.paths.join(", ")}>
                <span>Set up in Terminal</span>
              </SettingRow>
            ))}
            {!error && !projects?.length && !profiles.length && (
              <div className="line">{projects ? "No workspaces connected yet." : "Loading workspaces…"}</div>
            )}
          </section>
          {tab === "Workspaces" && account && (
            <div className="group-card mt-4">
              <SettingRow
                title="Default location for new workspaces"
                icon={<FolderClosed className="size-6 text-muted-foreground" />}
                description={account.location}
              >
                <Button
                  size="sm"
                  variant="quiet"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const folder = await openDialog({ directory: true });
                      if (folder) await request({ op: "location", folder });
                    })
                  }
                >
                  Change…
                </Button>
              </SettingRow>
            </div>
          )}
          {tab === "Workspaces" && profiles.length > 0 && <WorkFolderRow config={config} onReload={onReload} />}
        </>
      )}
      {tab === "Agents" && (
        <>
          <h2>Agents</h2>
          <AgentsManager />
          {account && (
            <div className="group-card mt-4">
              <SettingRow title="Preferred agent" description={
                state.agentError ? <span role="alert" className="text-destructive">Couldn’t save preferred agent. {state.agentError}</span>
                  : state.pendingAgent ? <span role="status">Saving…</span>
                  : "Used for new threads on this computer when available."
              }>
                <SettingSelect
                  label="Preferred agent"
                  disabled={busy || !!state.pendingAgent}
                  value={state.pendingAgent ?? account.preferredAgent ?? ""}
                  onChange={state.chooseAgent}
                  options={AGENT_CATALOG.map(({ kind, title }) => {
                    const Icon = agents.find(item => item.kind === kind)?.icon;
                    return {
                      value: kind,
                      title: !state.pendingAgent && !account.preferredAgent && agent === kind ? title + " (setup)" : title,
                      icon: Icon && <Icon width={16} height={16} />,
                    };
                  })}
                />
              </SettingRow>
            </div>
          )}
        </>
      )}
      {tab === "Preferences" && (
        <>
          <h2>Preferences</h2>
          <div className="group-card mb-4">
            {limit && (
              <ThreadsAtOnceRow
                limit={limit}
                onSaved={(saved, applied) => {
                  setLimit({ saved, applied });
                  void load();
                }}
                onReload={load}
              />
            )}
            <LaunchAtLoginRow />
          </div>
        </>
      )}
    </Frame>
  );
}

/** Setup asks the same first; this stays after "Not now". Spec: docs/specs/desktop-onboarding.md#a-mac-the-cli-connected */
function Connections({ connections, busy, error, onAdopt, onConnect }: {
  connections: SavedConnection[];
  /** The URL of the one being taken over. */
  busy?: string;
  error?: { url: string; text: string };
  onAdopt: (connection: SavedConnection) => void;
  onConnect: () => void;
}) {
  return (
    <section aria-label="Connections on this Mac" className="mb-5">
      <div className="group-card">
        {connections.map((connection) => (
          <SettingRow
            key={connection.url}
            title={`Manage this Mac from the app${connections.length > 1 ? ` · ${new URL(connection.url).host}` : ""}`}
            description={`Convoy already runs on this Mac as “${connection.name}”. Add it here to see its workspaces and pause it.`}
            error={error?.url === connection.url && error.text}
          >
            <Button size="sm" disabled={busy !== undefined} onClick={() => onAdopt(connection)}>
              {busy === connection.url ? <Pending label="Connecting…" /> : "Add to this app"}
            </Button>
          </SettingRow>
        ))}
        {!connections.length && (
          <SettingRow title="Connect this Mac" description="Sign in through the browser to see and manage this Mac’s workspaces here.">
            <Button variant="quiet" size="sm" onClick={onConnect}>
              Connect…
            </Button>
          </SettingRow>
        )}
      </div>
      {connections.length > 0 && (
        <Button variant="link" size="sm" className="mt-1 px-0 text-muted-foreground" disabled={busy !== undefined} onClick={onConnect}>
          Use a different Convoy server
        </Button>
      )}
    </section>
  );
}

interface ThreadsAtOnceRowProps {
  /** A new object with every read that worked. */
  limit: { saved: number; applied: boolean };
  onSaved: (value: number, applied: boolean) => void;
  onReload: () => Promise<Listing | null>;
}

/** Spec: docs/specs/desktop-app.md#threads-at-once */
function ThreadsAtOnceRow({ limit, onSaved, onReload }: ThreadsAtOnceRowProps) {
  const { saved, applied } = limit;
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<"range" | "failed" | "unknown" | null>(null);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const helpId = useId();
  const noteId = useId();
  const errorId = useId();

  // Only a later read shows that it was saved after all: `saved` can be the number typed again before that.
  const [read, setRead] = useState(limit);
  if (read !== limit) {
    setRead(limit);
    if (error && error !== "range" && Number(draft) === saved) edit(null);
  }

  // Enter and Escape select the number, so the next one replaces it. A new value drops the selection.
  useEffect(() => {
    if (draft === null && document.activeElement === input.current) input.current?.select();
  }, [draft, saved]);

  function edit(next: string | null) {
    setDraft(next);
    setError(null);
  }

  async function save() {
    if (draft === null || saving) return;
    const text = draft.trim(),
      next = Number(text);
    if (text === "") return edit(null);
    if (!/^\d+$/.test(text) || next < 1 || next > 50) return setError("range");
    setError(null);
    // Also when it equals `saved`: after a read that failed, the computer may have another number.
    setSaving(true);
    try {
      onSaved(next, (await desktopRequest<{ applied: boolean }>({ op: "concurrency", value: next })).applied);
      setDraft(null);
    } catch (reason) {
      console.error(reason);
      // It can be saved without an answer, so only a read can tell.
      const now = await onReload();
      if (now?.concurrency === next) {
        onSaved(next, now.applied !== false);
        setDraft(null);
      } else setError(now ? "failed" : "unknown");
    } finally {
      setSaving(false);
    }
  }

  const errors = {
    range: "Enter a whole number from 1 to 50.",
    failed: `Not saved, still ${saved}. Enter it again.`,
    unknown: "It may not be saved. Enter it again.",
  };

  return (
    <SettingRow
      title={
        <span className="flex items-center gap-1">
          Threads at once
          {!applied && !saving && (
            <Popover.Root>
              <Popover.Trigger
                aria-label="Thread limit may differ"
                className="grid size-5 cursor-pointer place-items-center rounded text-warning hover:bg-muted focus-visible:ring-2"
              >
                <TriangleAlert size={15} />
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content
                  aria-label="Thread limit may differ"
                  sideOffset={6}
                  className="z-50 w-72 rounded-xl border bg-card p-3 text-[13px] text-foreground shadow-lg"
                >
                  <strong>Saved {saved}-thread limit</strong>
                  <p>The background service reported a different limit or didn’t send one. Convoy checks again every 5 seconds.</p>
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
          )}
        </span>
      }
      description={
        <>
          <span id={helpId}>Maximum simultaneous threads across all workspaces on this Mac (1 to 50).</span>
          <span className="sr-only" id={noteId} role="status">
            {!applied && !saving && "The active thread limit may differ from the saved limit."}
          </span>
        </>
      }
      error={error && <span id={errorId}>{errors[error]}</span>}
    >
      <div className="flex items-center gap-3">
        <span role="status" className="flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
          {saving && <Pending label="Saving…" />}
        </span>
        <Input
          ref={input}
          aria-label="Threads at once"
          aria-describedby={`${helpId} ${noteId} ${errorId}`}
          aria-invalid={error !== null}
          inputMode="numeric"
          className="w-16 text-center tabular-nums focus-visible:ring-3 focus-visible:ring-ring/30"
          value={draft ?? String(saved)}
          // Not disabled: that would drop the focus.
          readOnly={saving}
          // Not onChange: React skips it when the same number is typed again.
          onInput={(event) => edit(event.currentTarget.value)}
          // Leaving saves a new number. Only Enter repeats a save that failed.
          onBlur={() => {
            if (!error) void save();
          }}
          onMouseDown={(event) => {
            // The first click selects the number, as Tab does.
            if (document.activeElement === event.currentTarget) return;
            event.preventDefault();
            event.currentTarget.focus();
            event.currentTarget.select();
          }}
          onKeyDown={(event) => {
            // An open project question listens on the window, also while this saves.
            if (event.key === "Escape") event.stopPropagation();
            if (saving || (event.key !== "Enter" && event.key !== "Escape")) return;
            event.currentTarget.select();
            if (event.key === "Enter") void save();
            else edit(null);
          }}
        />
      </div>
    </SettingRow>
  );
}

function Pending({ label }: { label: string }) {
  return (
    <>
      <Spinner aria-hidden className="size-3.5" />
      {label}
    </>
  );
}

const PROBLEMS: Record<NonNullable<DesktopProject["problem"]>, string> = {
  missing: "Folder missing",
  replaced: "Another folder is in its place",
  unusable: "A link, a file, or a folder Convoy can't write in",
  overlap: "Folder overlaps another workspace's",
  access: "You can't run threads in this workspace. Ask a workspace admin",
};

const STATUSES: Record<string, { label: string; tone: StatusTone }> = {
  online: { label: "Ready", tone: "success" },
  sleeping: { label: "Ready", tone: "success" },
  queued: { label: "Waiting to run", tone: "muted" },
  connecting: { label: "Connecting…", tone: "muted" },
  retrying: { label: "Connecting…", tone: "muted" },
  paused: { label: "Paused", tone: "muted" },
  stopped: { label: "Not running", tone: "muted" },
  blocked: { label: "Couldn't start", tone: "warning" },
  failed: { label: "Couldn't start. Convoy tries again while work waits.", tone: "warning" },
};

function ProjectStatus({ project: { problem, status, activeRuns } }: { project: DesktopProject }) {
  const disconnected =
    status !== "disconnected"
      ? []
      : ["Disconnected", ...(activeRuns > 0 ? ["Its last turn is finishing"] : problem ? [] : ["Your files are still here"])];
  if (problem) {
    return (
      <span className="flex items-start gap-1.5 text-destructive">
        <TriangleAlert aria-hidden className="mt-[3px] size-3.5 shrink-0" />
        {sentences(PROBLEMS[problem], ...disconnected)}
      </span>
    );
  }
  if (disconnected.length) return <StatusChip tone="muted" label={sentences(...disconnected)} />;
  const { label, tone } =
    activeRuns > 0
      ? { label: "Working", tone: "success" as const }
      : (STATUSES[status] ?? { label: "Not connected", tone: "muted" as const });
  return <StatusChip tone={tone} label={label} />;
}

/** One sentence reads as a label; more than one end with a period. */
function sentences(...parts: string[]): string {
  const text = parts.join(". ");
  return text.includes(". ") ? `${text}.` : text;
}

/** Breaks after a slash before it breaks a name. */
function FolderPath({ path }: { path: string }) {
  const parts = path.split("/");
  return (
    <>
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index > 0 && (
            <>
              /<wbr />
            </>
          )}
          {part}
        </Fragment>
      ))}
    </>
  );
}

type Action = "open" | "locate" | "recreate" | "disconnect" | "reconnect";

/** What the row asks the user to confirm. */
interface Confirmation {
  /** What the text is about; the question closes when it changes. */
  facts: string;
  text: ReactNode;
  action: string;
  pending: string;
  run: () => Promise<unknown>;
}

/** The confirm button appears where the pointer is, so the second half of a double-click must not press it. */
const DOUBLE_CLICK_MS = 500;

interface ProjectRowProps {
  url?: string;
  project: DesktopProject;
  active: boolean;
  onActive: () => void;
  onChange: () => Promise<unknown>;
}

function ProjectRow({ url, project, active, onActive, onChange }: ProjectRowProps) {
  const { profileKey, name, folder, problem, status } = project;
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [pending, setPending] = useState<{ action: Action | "confirm"; label?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const actions = useRef<HTMLDivElement>(null);
  const started = useRef<Action | null>(null);
  const askedAt = useRef(0);
  const pathId = useId();
  const questionId = useId();
  const folderBroken = problem !== undefined && problem !== "access";
  // The CLI moves, repairs and removes it.
  const cli = project.source === "cli";
  const disconnected = status === "disconnected";
  const facts = JSON.stringify([folder, problem, disconnected]);
  if (confirmation && !pending && (!active || confirmation.facts !== facts)) setConfirmation(null);
  // A repair doesn't reconnect a project.
  const queuedWork = disconnected ? "Queued work waits until you reconnect it." : "Queued work resumes there.";

  // Focus goes to Cancel, then back to the button that asked, or to what replaced it. A disabled or removed button, or a
  // click on the text, drops it on an ancestor. This waits for the action, and leaves focus alone when the user moved on.
  useEffect(() => {
    const row = actions.current;
    if (pending || !row || !started.current) return;
    const focused = document.activeElement;
    const lost = active && (!focused || focused.contains(row) || row.contains(focused));
    const target = confirmation ? "cancel" : started.current;
    if (lost) (row.querySelector<HTMLElement>(`[data-action="${target}"]`) ?? row.querySelector("button"))?.focus();
    if (confirmation) document.getElementById(questionId)?.scrollIntoView({ block: "nearest" });
    else started.current = null;
  }, [active, confirmation, pending, questionId]);

  // On the window: a click on the question takes the focus out of the row.
  useEffect(() => {
    if (!confirmation || pending) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmation, pending]);

  function ask(next: Confirmation) {
    askedAt.current = performance.now();
    setError(null);
    setConfirmation(next);
  }

  function cancel() {
    setError(null);
    setConfirmation(null);
  }

  async function run(action: Action | "confirm", label: string | undefined, work: () => Promise<unknown>) {
    if (pending) return;
    if (action !== "confirm") started.current = action;
    onActive();
    setPending({ action, label });
    setError(null);
    try {
      await work();
    } catch (reason) {
      // The row may be out of date, which is why it failed.
      await onChange();
      setError(errorText(reason));
    } finally {
      setPending(null);
    }
  }

  async function locate() {
    const picked = await openDialog({ directory: true, multiple: false, title: `Where is the ${name} folder?` });
    if (typeof picked !== "string") return;
    setPending({ action: "locate", label: "Checking…" });
    const check = (confirmed?: string) =>
      folderBroken
        ? locateProject(profileKey, picked, confirmed)
        : desktopRequest<Awaited<ReturnType<typeof locateProject>>>({
            op: "change",
            profileKey,
            previous: folder,
            folder: picked,
            confirmed,
          });
    const found = await check();
    ask({
      facts,
      text: found.same ? (
        <>
          Use <FolderPath path={found.folder} /> from now on? It is this workspace's folder. {queuedWork}
        </>
      ) : (
        <>
          Convoy doesn't recognize <FolderPath path={found.folder} /> as this workspace's folder.{" "}
          {disconnected ? "Queued work waits until you reconnect it, then runs" : "Queued work would run"} on the files in it. Use it
          anyway?
        </>
      ),
      action: "Use this folder",
      pending: "Saving…",
      run: async () => {
        if (!(await check(found.identity)).saved) throw new Error("That folder changed meanwhile. Choose it again.");
      },
    });
  }

  const recreate: Confirmation = {
    facts,
    text:
      problem === "missing"
        ? `Create a new empty folder at its old place, or in the default location if that isn't possible? The workspace's old files won't be in it. ${queuedWork}`
        : `Create a new empty folder in the default location? What is at the path above stays as it is. ${queuedWork}`,
    action: "Create folder",
    pending: "Creating…",
    run: () => desktopRequest({ op: "recreate", profileKey, confirmed: true }),
  };
  const disconnect: Confirmation = {
    facts,
    text: `Disconnect ${name} from this Mac? A running turn finishes, new work waits, and your files stay.`,
    action: "Disconnect",
    pending: "Disconnecting…",
    run: () => desktopRequest({ op: "disconnect", profileKey, confirmed: true }),
  };

  const confirm = ({ pending: label, run: work }: Confirmation, byPointer: boolean) => {
    if (byPointer && performance.now() - askedAt.current < DOUBLE_CLICK_MS) {
      actions.current?.querySelector<HTMLElement>('[data-action="cancel"]')?.focus();
      return;
    }
    void run("confirm", label, async () => {
      await work();
      await onChange();
      setConfirmation(null);
    });
  };

  /** Several rows have the same buttons, and two projects can have the same name: each says its project and folder. */
  const button = (
    action: Action,
    label: string,
    onClick: () => void,
    look?: Pick<ComponentProps<typeof Button>, "variant" | "className">
  ) => {
    const busy = pending?.action === action && pending.label;
    return (
      <Button
        data-action={action}
        aria-describedby={pathId}
        variant="quiet"
        size="sm"
        aria-label={busy ? undefined : label.replace(/^\w+/, (verb) => `${verb} ${name}`)}
        disabled={pending !== null}
        onClick={onClick}
        {...look}
        className={cn(look?.className, busy && "disabled:opacity-100")}
      >
        {busy ? <Pending label={busy} /> : label}
      </Button>
    );
  };
  const asking = (action: Action, next: Confirmation) => () => {
    started.current = action;
    onActive();
    ask(next);
  };

  return (
    <SettingRow
      title={name}
      icon={<FolderClosed className="size-6 text-muted-foreground" />}
      description={
        <>
          <span className="flex flex-wrap items-center gap-x-3">
            <span id={pathId} className={cn("min-w-0 select-text [overflow-wrap:anywhere]", problem === "missing" && "text-destructive")}>
              <FolderPath path={folder} />
            </span>
            {cli && <span className="shrink-0">Set up in Terminal</span>}
            {folderBroken && !confirmation && <span role="status"><ProjectStatus project={project} /></span>}
          </span>
          {confirmation && (
            <span id={questionId} className="block scroll-mb-4 text-foreground [overflow-wrap:anywhere]">
              {confirmation.text}
            </span>
          )}
        </>
      }
      error={error}
    >
      <div ref={actions} className="flex items-center gap-2">
        {confirmation ? (
          <>
            <Button
              data-action="cancel"
              aria-describedby={`${pathId} ${questionId}`}
              variant="quiet"
              size="sm"
              disabled={pending !== null}
              onClick={cancel}
            >
              Cancel
            </Button>
            {/* A click from the keyboard has no click count. */}
            <Button
              aria-describedby={`${pathId} ${questionId}`}
              size="sm"
              disabled={pending !== null}
              className="disabled:opacity-100"
              onClick={(event) => confirm(confirmation, event.detail > 0)}
            >
              {pending?.label ? <Pending label={pending.label} /> : confirmation.action}
            </Button>
          </>
        ) : (
          <>
            {pending?.label && pending.action !== "locate" && (
              <span role="status" className="flex items-center gap-2">
                <Pending label={pending.label} />
              </span>
            )}
            {!folderBroken && !pending?.label && (
              <span role="status" className="max-w-48 text-right">
                <ProjectStatus project={project} />
              </span>
            )}
            {folderBroken && !cli &&
              button("locate", "Locate", () => void run("locate", undefined, locate), {
                variant: "link",
                className: "pr-0 text-warning",
              })}
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <Button variant="ghost" size="icon" aria-label={"Actions for " + name} aria-describedby={pathId} disabled={!!pending}>
                  <Ellipsis />
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Content
                align="end"
                sideOffset={4}
                className="z-10 min-w-44 rounded-xl border bg-card p-1 text-sm text-foreground shadow-lg [&_[role=menuitem]]:cursor-pointer [&_[role=menuitem]]:rounded-lg [&_[role=menuitem]]:px-3 [&_[role=menuitem]]:py-2 [&_[data-highlighted]]:bg-muted"
              >
                {url && (
                  <DropdownMenu.Item onSelect={() => void run("open", undefined, () => openUrl(url))}>Open workspace</DropdownMenu.Item>
                )}
                {!folderBroken && (
                  <DropdownMenu.Item onSelect={() => void run("open", undefined, () => nativeOpen("folder", profileKey))}>
                    Show in Finder
                  </DropdownMenu.Item>
                )}
                {!folderBroken && !cli && (
                  <DropdownMenu.Item onSelect={() => void run("locate", undefined, locate)}>Change folder…</DropdownMenu.Item>
                )}
                {folderBroken && !cli && <DropdownMenu.Item onSelect={asking("recreate", recreate)}>Recreate…</DropdownMenu.Item>}
                <DropdownMenu.Item onSelect={() => void run("open", undefined, () => nativeOpen("folder-access"))}>
                  Folder permissions…
                </DropdownMenu.Item>
                {cli ? null : !disconnected ? (
                  <DropdownMenu.Item className="text-destructive" onSelect={asking("disconnect", disconnect)}>
                    Disconnect…
                  </DropdownMenu.Item>
                ) : (
                  !folderBroken && (
                    <DropdownMenu.Item
                      onSelect={() =>
                        void run("reconnect", "Reconnecting…", async () => {
                          await desktopRequest({ op: "reconnect", profileKey });
                          await onChange();
                        })
                      }
                    >
                      Reconnect
                    </DropdownMenu.Item>
                  )
                )}
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          </>
        )}
      </div>
    </SettingRow>
  );
}

function ComputerNameRow({ config }: { config: ConfigInfo }) {
  const [saved, setSaved] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [note, setNote] = useState<string | null>("Loading…");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadComputerName(config)
      .then((loaded) => {
        if (cancelled) return;
        setSaved(loaded);
        setName(loaded ?? "");
        setNote(loaded === null ? "You can name this computer once it has connected." : null);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setNote(null);
        setError(errorText(reason));
      });
    return () => {
      cancelled = true;
    };
  }, [config]);

  async function save() {
    const next = name.trim();
    if (saved === null || saving) return;
    if (next === "" || next === saved) {
      setName(saved);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await renameComputer(config, saved, next);
      setSaved(next);
      setName(next);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingRow
      title="Computer name"
      description={note ?? "How this computer appears when you choose where to run work."}
      error={error}
    >
      <Input
        aria-label="Computer name"
        className="w-56"
        value={name}
        disabled={saved === null || saving}
        onChange={(event) => setName(event.target.value)}
        onBlur={() => void save()}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
    </SettingRow>
  );
}

function WorkFolderRow({ config, onReload }: SectionProps) {
  const [error, setError] = useState<string | null>(null);
  const primary = config.profiles.find((profile) => profile.key === config.primaryProfile);
  const folder = primary?.paths[0];

  async function change() {
    if (!primary) return;
    setError(null);
    try {
      const picked = await openDialog({ directory: true, multiple: false, defaultPath: folder, title: "Choose a work folder" });
      if (typeof picked !== "string" || picked === folder) return;
      if (!(await setWorkFolder(primary.key, picked))) {
        const confirmed = await ask(
          `Changing the work folder reconnects ${primary.name} and stops its active runs. Your files stay where they are.`,
          { title: "Change work folder?", kind: "warning", okLabel: "Stop runs and change folder", cancelLabel: "Cancel" }
        );
        if (!confirmed) return;
        await setWorkFolder(primary.key, picked, true);
      }
      await onReload();
    } catch (reason) {
      setError(errorText(reason));
    }
  }

  return (
    <SettingRow
      title={config.profiles.length > 1 && primary ? `Work folder for ${primary.name}` : "Work folder"}
      description={<span className="select-text" title={folder}>{folder ?? "No folder"}</span>}
      error={error}
    >
      <Button variant="quiet" size="sm" onClick={() => void change()}>
        Change…
      </Button>
    </SettingRow>
  );
}

function LaunchAtLoginRow() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    isEnabled()
      .then(setEnabled)
      .catch((reason: unknown) => setError(errorText(reason)));
  }, []);

  async function toggle(next: boolean) {
    setEnabled(next); // optimistic; revert on failure
    setError(null);
    try {
      await (next ? enable() : disable());
    } catch (reason) {
      setEnabled(!next);
      setError(errorText(reason));
    }
  }

  return (
    <SettingRow title="Launch at login" description="Connect this computer when you log in, unless you paused it." error={error}>
      <Switch
        aria-label="Launch at login"
        disabled={enabled === null}
        checked={enabled ?? false}
        onCheckedChange={(next) => void toggle(next)}
      />
    </SettingRow>
  );
}

function SignOutRow({ config, onReload }: SectionProps) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await signOut(config.profiles.map((profile) => profile.key));
      await onReload();
    } catch (reason) {
      setError(errorText(reason));
      setBusy(false);
    }
  }

  if (!confirming) {
    return (
      <Button variant="outline" className="gap-2 border-border-strong text-foreground" size="sm" onClick={() => setConfirming(true)}>
        <LogOut className="size-3.5" /> Sign out…
      </Button>
    );
  }
  const names = config.profiles.map((profile) => profile.name).join(", ");
  return (
    <SettingRow
      title="Sign out"
      description={`Stops active runs and removes ${names} from this computer, also in Terminal. Your folders stay.`}
      error={error}
    >
      <div className="flex gap-2">
        <Button variant="quiet" size="sm" disabled={busy} onClick={() => setConfirming(false)}>
          Cancel
        </Button>
        <Button variant="destructive" size="sm" disabled={busy} onClick={() => void confirm()}>
          {busy ? "Signing out…" : "Sign out"}
        </Button>
      </div>
    </SettingRow>
  );
}

function SettingRow({
  icon,
  title,
  description,
  error,
  children,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description: ReactNode;
  error?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="line">
      {icon}
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium">{title}</div>
        <div className="mt-0.5 text-[13px] text-muted-foreground">{description}</div>
        {error ? (
          <div role="alert" className="mt-1 text-[12.5px] text-destructive">
            {error}
          </div>
        ) : null}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}
