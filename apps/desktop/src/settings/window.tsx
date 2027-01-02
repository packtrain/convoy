import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowUpRight,
  Bot,
  Coffee,
  Monitor,
  Moon,
  Sun,
  FolderClosed,
  LayoutDashboard,
  Pause,
  Pencil,
  Play,
  Settings2,
  Square,
  UserRound,
} from "lucide-react";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "../../../web/components/ui/select";
import { Dialog } from "radix-ui";
import { ask, open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { DragStrip } from "@/components/drag-strip";
import { desktopRequest, type ConfigInfo, type DesktopProject } from "@/lib/backend";
import { agents, Picker } from "../../../web/components/custom/desktop-onboarding";
import { appRoute } from "../../../web/lib/navigation/routes";
import { href } from "../../../web/lib/navigation/target";
import type { Project } from "@/onboarding/step-workspace";
import { Panorama } from "./landscape";

const tabs = [
  ["Overview", LayoutDashboard],
  ["Workspaces", FolderClosed],
  ["Agents", Bot],
  ["Preferences", Settings2],
] as const;
export type Tab = (typeof tabs)[number][0];
type Computer = NonNullable<ConfigInfo["computer"]>;
export type Accessible = Project & { profileKey: string };
interface Account {
  name: string;
  email?: string;
  preferredAgent?: string;
  location: string;
  accessible: Accessible[];
  runs: { threadId: string; projectId: string; title: string; agent: string; started: number; runId?: string }[];
}
interface Status {
  headline: string;
  paused: boolean;
  runs: number;
  /** Threads per connection Desktop runs itself, by profile key. */
  connections?: Record<string, number>;
}
export const nativeOpen = (action: string, profile?: string) => invoke<void>("desktop_open", { action, profile });
export function projectUrl(computer: Computer, project: Project, thread?: string) {
  const { organizationSlug: org, alias } = project;
  return new URL(href(thread ? appRoute.projectThreadDetail(org, alias, thread) : appRoute.project(org, alias)), computer.destination)
    .href;
}
/** `activity`: whether the running threads are on screen. Without them the account is read from the server once a minute. */
export function useComputer(computer: ConfigInfo["computer"], activity: boolean) {
  const watching = useRef(activity);
  useEffect(() => {
    watching.current = activity;
  }, [activity]);
  const [account, setAccount] = useState<Account>();
  const [status, setStatus] = useState<Status>();
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pendingAgent, setPendingAgent] = useState<string>();
  const [agentError, setAgentError] = useState("");
  const agentRevision = useRef(0);
  const [revision, refresh] = useState(0);
  const request = <T,>(input: Record<string, unknown>) =>
    desktopRequest<T>({ url: computer?.url, environmentId: computer?.environmentId, ...input });
  useEffect(() => {
    let live = true,
      pending = false,
      last = 0,
      active = false,
      failed = false,
      count = -1;
    async function read() {
      const next = await invoke<Status>("desktop_status").catch(() => undefined);
      if (!live) return;
      setStatus(next);
      const changed = watching.current && count !== (next?.runs ?? 0);
      const wait = failed || (watching.current && active) ? 5000 : 60000;
      if (!computer || pending || (!changed && Date.now() - last < wait)) return;
      count = next?.runs ?? 0;
      pending = true;
      try {
        const version = agentRevision.current;
        const value = await desktopRequest<Account>({ op: "settings", url: computer.url, environmentId: computer.environmentId });
        active = value.runs.length > 0 || count > 0;
        failed = false;
        if (live) {
          setAccount(current => version === agentRevision.current
            ? value
            : { ...value, preferredAgent: current?.preferredAgent });
          setOffline(false);
        }
      } catch (reason) {
        failed = true;
        console.error(reason);
        if (live) setOffline(true);
      } finally {
        pending = false;
        last = Date.now();
      }
    }
    const focus = () => {
      last = 0;
      void read();
    };
    void read();
    const timer = setInterval(() => {
      if (document.hasFocus()) void read();
    }, 2000);
    window.addEventListener("focus", focus);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener("focus", focus);
    };
  }, [computer, revision]);
  async function run(work: () => Promise<unknown>, onError: (message: string) => void = setError) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await work();
      refresh((n) => n + 1);
    } catch (reason) {
      onError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }
  async function chooseAgent(preferredAgent: string) {
    setPendingAgent(preferredAgent);
    setAgentError("");
    try {
      await request({ op: "update", preferredAgent });
      // A settings read started before the save can finish after it.
      agentRevision.current++;
      setAccount(current => current && { ...current, preferredAgent });
    } catch (reason) {
      setAgentError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setPendingAgent(undefined);
    }
  }
  async function togglePause() {
    if (!computer) return nativeOpen("pause");
    const paused = !status?.paused;
    await request({ op: "pause", paused });
    setStatus(current => current && { ...current, paused });
  }
  // Read every two seconds, so a pause from the menu shows here too.
  return { computer, account, status, paused: status?.paused, offline, busy, error, run, request, togglePause, pendingAgent, chooseAgent, agentError };
}
type State = ReturnType<typeof useComputer>;

function useReturnFocus(open: boolean) {
  const trigger = useRef<HTMLButtonElement>(null);
  const previous = useRef(open);
  useEffect(() => {
    if (previous.current && !open) trigger.current?.focus();
    previous.current = open;
  }, [open]);
  return trigger;
}

export function Frame({
  state,
  tab,
  select,
  children,
  rename,
  footer,
}: {
  state: State;
  tab: Tab;
  select: (tab: Tab) => void;
  children: ReactNode;
  rename: ReactNode;
  footer: ReactNode;
}) {
  const { computer, account, status, paused, offline, error, run, request, busy } = state;
  const serviceUpdate = useServiceUpdate(tab === "Preferences");
  const [editing, edit] = useState(false);
  const renameTrigger = useReturnFocus(editing);
  const [appearance, setAppearance] = useState(() => localStorage.getItem("appearance") ?? "System");
  const [dark, setDark] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches);
  const night = appearance === "System" ? dark : appearance === "Dark";
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const change = () => setDark(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", night);
    document.documentElement.classList.add("settings");
    return () => {
      document.documentElement.classList.add("dark");
      document.documentElement.classList.remove("settings");
    };
  }, [night]);
  const headline = paused ? "Paused" : (status?.headline ?? "Connecting…");
  const name = account?.name ?? computer?.name ?? "This Mac";
  return (
    <main className="flex h-screen flex-col bg-background text-sm text-foreground">
      <header className="relative isolate flex h-44 shrink-0 items-end justify-between gap-3 overflow-hidden px-8 pb-6 text-white">
        <Panorama night={night} moving={!paused && (status?.runs ?? 0) > 0} />
        <div className="absolute inset-x-0 top-0">
          <DragStrip />
        </div>
        <div className="relative min-w-0 drop-shadow-md">
          <div role="status" className="mb-1 flex items-center gap-2 text-[13px] font-medium">
            <span
              className={`size-2 rounded-full ring-4 ring-white/15 ${headline.startsWith("Connected") ? "bg-[#61f49c]" : "bg-amber-300"}`}
            />
            {headline}
          </div>
          {editing ? (
            computer ? (
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const value = String(new FormData(e.currentTarget).get("name")).trim();
                  if (value)
                    void run(async () => {
                      await request({ op: "update", name: value });
                      edit(false);
                    });
                }}
              >
                <input
                  autoFocus
                  className="min-w-0 rounded-lg bg-card px-3 text-foreground"
                  name="name"
                  aria-label="Computer name"
                  required
                  maxLength={100}
                  defaultValue={name}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") edit(false);
                  }}
                />
                <Button size="sm" disabled={busy}>
                  Save
                </Button>
                <Button size="sm" type="button" onClick={() => edit(false)}>
                  Cancel
                </Button>
              </form>
            ) : (
              <div className="rounded-xl bg-card text-foreground">
                {rename}
                <Button size="sm" onClick={() => edit(false)}>
                  Done
                </Button>
              </div>
            )
          ) : (
            <h1 className="flex items-center gap-1 text-[29px] font-semibold tracking-[-.04em]">
              <span className="truncate" title={name}>
                {name}
              </span>
              <Button
                ref={renameTrigger}
                aria-label="Rename computer"
                variant="ghost"
                size="icon"
                className="hover:bg-white/15 hover:text-white"
                onClick={() => edit(true)}
              >
                <Pencil />
              </Button>
            </h1>
          )}
        </div>
        <div className="relative flex shrink-0 gap-2">
          <Button
            disabled={busy || paused === undefined}
            className="border-white/30 bg-black/30 text-white backdrop-blur-md hover:bg-black/50"
            onClick={() => void run(state.togglePause)}
          >
            {paused ? <Play /> : <Pause />}
            {paused ? "Resume" : "Pause"}
          </Button>
          <Button className="bg-[#fffefa] text-[#202824] hover:bg-white" onClick={() => void run(() => nativeOpen("open-web"))}>
            Open Convoy <ArrowUpRight />
          </Button>
        </div>
      </header>
      <nav aria-label="Settings" className="flex gap-7 border-b px-8">
        {tabs.map(([title, Icon]) => (
          <button
            key={title}
            aria-current={tab === title ? "page" : undefined}
            onClick={() => select(title)}
            className={`flex items-center gap-2 border-b-2 py-4 font-medium ${tab === title ? "border-current" : "border-transparent text-muted-foreground hover:text-foreground"}`}
          >
            <Icon size={16} />
            {title}
          </button>
        ))}
      </nav>
      {(error || offline) && (
        <div role="alert" className="flex items-center justify-between gap-3 border-b px-8 py-2 text-destructive">
          <span className="max-h-20 overflow-auto break-words">
            {error || "Couldn’t refresh account and task details. Check your connection and CLI version."}
          </span>
          <Button size="sm" disabled={busy} onClick={() => void run(async () => {})}>
            Check again
          </Button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6" key={tab}>
        {tab === "Overview" && <Activity state={state} />}
        {children}
        {tab === "Preferences" && (
          <Preferences
            serviceUpdate={serviceUpdate}
            state={state}
            appearance={appearance}
            change={(value) => {
              localStorage.setItem("appearance", value);
              setAppearance(value);
            }}
          />
        )}
      </div>
      <footer className="flex shrink-0 items-center gap-2 border-t px-8 py-3 text-[13px] text-muted-foreground">
        <UserRound size={16} />
        <span className="min-w-0 flex-1 truncate">
          {account?.email ?? (computer ? new URL(computer.destination).host : "Set up in Terminal")}
        </span>
        {footer}
      </footer>
    </main>
  );
}

function Activity({ state }: { state: State }) {
  const { account, computer, status, run, request, busy } = state;
  const runs = state.offline ? [] : (account?.runs ?? []);
  return (
    <>
      <h2>Activity</h2>
      <div className="group-card mb-5">
        {runs.length && computer ? (
          runs.map((item) => {
            const project = account?.accessible.find((p) => p._id === item.projectId);
            const agent = agents.find((a) => a.kind === item.agent);
            const Icon = agent?.icon ?? Bot;
            const mins = Math.max(0, Math.floor((Date.now() - item.started) / 60000));
            return (
              // The icon and buttons line up within the first 44px, so a wrapped title only grows the row downward.
              <div className="line" key={item.threadId}>
                <span className="grid size-11 shrink-0 place-items-center self-start rounded-xl bg-orange-500/10">
                  <Icon width={28} height={28} />
                </span>
                <div className="min-w-0 flex-1">
                  <strong>{item.title}</strong>
                  <p>
                    {agent?.name ?? item.agent} · {project?.name} · {mins ? mins + " min" : "Under a minute"}
                  </p>
                </div>
                {project && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-1.5 self-start"
                    onClick={() => void run(() => openUrl(projectUrl(computer, project, item.threadId)))}
                  >
                    View thread <ArrowUpRight />
                  </Button>
                )}
                {item.runId && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-1.5 self-start text-destructive"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        if (
                          await ask("Stop " + item.title + "? Files already changed will stay on this Mac.", {
                            title: "Stop task",
                            cancelLabel: "Cancel", okLabel: "Stop",
                          })
                        )
                          await request({ op: "stopRun", threadId: item.threadId, runId: item.runId });
                      })
                    }
                  >
                    <Square className="size-3 fill-current" />
                    Stop
                  </Button>
                )}
              </div>
            );
          })
        ) : (
          <div className="line">
            <Coffee />
            <div>
              <strong>
                {status?.runs
                  ? status.runs + " active"
                  : state.paused || status?.headline !== "Connected"
                    ? "No active tasks"
                    : "Ready for work"}
              </strong>
              <p>{status?.runs ? "Waiting for thread details." : "Start a thread in Convoy to run a task here."}</p>
            </div>
          </div>
        )}
      </div>
    </>
  );
}

export function SettingSelect({ label, value, disabled, onChange, options }: {
  label: string;
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
  options: { value: string; title: string; icon: ReactNode }[];
}) {
  return (
    <Select value={value} disabled={disabled} onValueChange={onChange}>
      <SelectTrigger aria-label={label} className="min-w-40 gap-4 border-border-strong bg-card px-3 text-[13px] font-medium shadow-xs hover:bg-muted">
        <SelectValue placeholder="Choose an agent" />
      </SelectTrigger>
      <SelectContent position="popper" align="end" scrollButtons={false}
        className="min-w-(--radix-select-trigger-width) [--accent-foreground:var(--foreground)] rounded-xl border bg-card p-1 text-foreground shadow-lg">
        {options.map(option => (
          <SelectItem key={option.value} value={option.value} textValue={option.title}
            className="rounded-lg py-2 pl-2.5 text-[13px] focus:bg-muted focus:text-foreground">
            {option.icon}
            {option.title}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

interface ServiceVersion {
  version: string;
  pendingVersion?: string;
  canUpdate: boolean;
  checkout?: boolean;
}

const stableRelease = /^\d+\.\d+\.\d+$/;

function useServiceUpdate(visible: boolean) {
  const [service, setService] = useState<ServiceVersion | null>();
  const [latest, setLatest] = useState<string | null>();
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    let live = true;
    setLatest(undefined);
    void fetch("https://registry.npmjs.org/@useconvoy/cli/latest", { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error();
        const { version } = await response.json();
        if (live) setLatest(typeof version === "string" && stableRelease.test(version) ? version : null);
      })
      .catch(() => { if (live) setLatest(null); })
      .finally(() => clearTimeout(timeout));
    return () => {
      live = false;
      controller.abort();
      clearTimeout(timeout);
    };
  }, [visible, revision]);

  useEffect(() => {
    if (!visible) return;
    let live = true;
    let sequence = 0;
    async function read() {
      const request = ++sequence;
      const status = await desktopRequest<ServiceVersion | null>({ op: "serviceVersion" }).catch(() => null);
      if (live && request === sequence) setService(status?.version ? status : null);
    }
    void read();
    const timer = setInterval(() => { if (document.hasFocus()) void read(); }, 5000);
    window.addEventListener("focus", read);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener("focus", read);
    };
  }, [visible, revision, updating]);

  async function update() {
    if (!service || !latest || updating) return;
    setError("");
    setUpdating(true);
    try {
      const confirmed = await ask(
        `Install Convoy CLI ${latest} on this Mac? The background service will restart after active runs finish.`,
        { title: "Update background service?", okLabel: "Update service", cancelLabel: "Cancel" }
      );
      if (confirmed) await desktopRequest({ op: "updateService", release: latest });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setUpdating(false);
    }
  }

  return { service, latest, updating, error, update, retry: () => refresh(n => n + 1) };
}

function ServiceRow({ state }: { state: ReturnType<typeof useServiceUpdate> }) {
  const { service, latest, updating, error, update, retry } = state;
  const newer = service && latest && stableRelease.test(service.version) &&
    latest.localeCompare(service.version, "en", { numeric: true }) > 0;
  const pending = service?.pendingVersion;
  const available = newer && !pending && !updating;
  return (
    <div className="line">
      <div className="min-w-0 flex-1 font-medium">
        <span>Background service</span>
        <p role="status">
          {service ? `Version ${service.version}` : service === undefined ? "Checking…" : "Service unavailable"}
          {pending ? ` · Restart pending · ${pending}`
            : available ? ` · ${latest} available`
            : service && latest === null ? " · Couldn’t check for updates" : ""}
        </p>
        {available && !service.canUpdate && (
          <p>{service.checkout ? "This development build uses the checkout CLI." : "Update manually with convoy update in Terminal."}</p>
        )}
        {error && <div role="alert" className="mt-1 text-xs text-destructive">{error}</div>}
      </div>
      {updating ? <span role="status">Updating…</span>
        : available && service.canUpdate ? <Button size="sm" onClick={() => void update()}>Update service</Button>
        : !pending && (service === null || latest === null) ? (
          <Button variant="quiet" size="sm" onClick={retry}>Check again</Button>
        ) : null}
    </div>
  );
}

interface Prefs {
  notifications: boolean;
  keepAwake: boolean;
}
function Preferences({ state, serviceUpdate, appearance, change }: { state: State; serviceUpdate: ReturnType<typeof useServiceUpdate>; appearance: string; change: (s: string) => void }) {
  const [prefs, setPrefs] = useState<Prefs>();
  const [version, setVersion] = useState("");
  const [details, show] = useState(false);
  const [copied, copy] = useState(false);
  useEffect(() => {
    void getVersion().then(setVersion);
    void invoke<Prefs>("desktop_preferences").then(setPrefs);
  }, []);
  const summary = [
    "Convoy Desktop " + version,
    state.status?.headline,
    "Active runs: " + (state.status?.runs ?? 0),
    navigator.userAgent,
  ].join("\n");
  return (
    <>
      <div className="group-card">
        {(["notifications", "keepAwake"] as const).map((key) => {
          const label = key === "notifications" ? "Notifications" : "Keep awake during work";
          return (
            <div key={key} className="line">
              <div className="flex-1">
                {label}
                <p>{key === "notifications" ? "Show connection and memory alerts." : "Prevent idle sleep while tasks are running."}</p>
              </div>
              <Switch
                aria-label={label}
                disabled={!prefs || state.busy}
                checked={!!prefs?.[key]}
                onCheckedChange={(value) =>
                  void state.run(async () =>
                    setPrefs(await invoke<Prefs>("desktop_preferences", { value: { ...prefs, [key]: value } }))
                  )
                }
              />
            </div>
          );
        })}
        <div className="line justify-between">
          Appearance
          <SettingSelect label="Appearance" value={appearance} onChange={change} options={[
            { value: "System", title: "System", icon: <Monitor /> },
            { value: "Light", title: "Light", icon: <Sun /> },
            { value: "Dark", title: "Dark", icon: <Moon /> },
          ]} />
        </div>
      </div>
      <div className="group-card mt-4">
        <div className="line">
          <div className="flex-1 font-medium">
            Convoy Desktop<p>Version {version}</p>
          </div>
          <Button variant="quiet" size="sm" aria-expanded={details} onClick={() => show(!details)}>
            Diagnostics
          </Button>
          <Button variant="quiet" size="sm" onClick={() => void state.run(() => nativeOpen("logs"))}>
            View logs
          </Button>
        </div>
        {details && (
          <div className="line">
            <pre className="flex-1 select-text whitespace-pre-wrap text-xs">{summary}</pre>
            <Button
              size="sm"
              onClick={() =>
                void state.run(async () => {
                  await navigator.clipboard.writeText(summary);
                  copy(true);
                })
              }
            >
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
        )}
        <ServiceRow state={serviceUpdate} />
      </div>
    </>
  );
}

/** A project the CLI added has a profile key of its own. */
export const isSameProject = (accessible: Accessible, { projectId, profileKey }: DesktopProject) =>
  projectId ? accessible._id === projectId : accessible.profileKey === profileKey;

export function Connect({ state, connected, reload }: { state: State; connected: DesktopProject[]; reload: () => Promise<unknown> }) {
  const [id, choose] = useState<string>();
  const [picked, pick] = useState<string>();
  const [error, setError] = useState("");
  const projects = (state.account?.accessible ?? [])
    .filter((p) => !connected.some((project) => isSameProject(p, project)))
    .sort((a, b) => a.organizationName.localeCompare(b.organizationName) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const organizations = new Map(projects.map((p) => [p.organizationSlug, p.organizationName]));
  const project = id ? projects.find((p) => p._id === id) : projects[0];

  const slug = project?.organizationSlug ?? projects[0]?.organizationSlug;
  const workspaces = projects.filter((p) => p.organizationSlug === slug);

  function select(value?: string) {
    choose(value);
    pick(undefined);
    setError("");
  }

  function changeFolder() {
    void state.run(async () => {
      const folder = await open({ directory: true });
      if (folder) {
        pick(folder);
        setError("");
      }
    }, setError);
  }

  function connect() {
    if (!project || state.paused) return;
    setError("");
    void state.run(async () => {
      const folder = await desktopRequest<{ folder: string; identity: string }>({
        op: "folder",
        name: project.name,
        picked,
      });
      await state.request({ op: "add", project: { id: project._id, ...folder } });
      await reload();
      select();
    }, setError);
  }

  return (
    <Dialog.Root open={id !== undefined} onOpenChange={(show) => {
      if (!state.busy) select(show ? projects[0]?._id ?? "" : undefined);
    }}>
      <Dialog.Trigger asChild>
        <Button size="sm" disabled={!state.account || state.busy}>Connect workspace</Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-20 bg-black/40" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 z-20 grid max-h-[calc(100vh-2rem)] w-[min(30rem,calc(100vw-2rem))] -translate-1/2 gap-4 overflow-y-auto rounded-2xl border bg-background p-5 text-sm text-foreground shadow-lg [overflow-wrap:anywhere]"
        >
          <Dialog.Title className="mb-0! text-base font-semibold">Connect workspace</Dialog.Title>
          <fieldset disabled={state.busy} className="grid grid-cols-1 min-w-0 gap-4">
            {organizations.size > 1 && (
              <Picker
                id="organization"
                label="Organization"
                options={Array.from(organizations, ([id, label]) => ({ id, label }))}
                value={slug}
                onChange={(next) => select(projects.find((p) => p.organizationSlug === next)?._id)}
              />
            )}
            {projects.length ? (
              <Picker
                id="project"
                label={organizations.size === 1 ? `Workspace in ${organizations.get(slug)}` : "Workspace"}
                placeholder="Choose a workspace"
                value={project?._id ?? ""}
                options={workspaces.map((p) => ({ id: p._id, label: p.name }))}
                onChange={select}
              />
            ) : (
              <p>No more workspaces to connect.</p>
            )}
            {project && (
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  Convoy can read and edit files in this folder.
                  <p className="mt-1 select-text text-muted-foreground">{picked ?? state.account?.location + "/" + project.name}</p>
                </div>
                <Button variant="quiet" size="sm" onClick={changeFolder}>Change…</Button>
              </div>
            )}
            {state.offline && <p role="alert" className="text-warning">Couldn’t refresh workspaces. Check your connection.</p>}
            {state.paused && <p role="alert" className="text-warning">Resume Convoy to connect a workspace.</p>}
            {error && <div role="alert" className="text-[13px] text-destructive">{error}</div>}
            <div className="flex justify-end gap-2">
              <Dialog.Close asChild>
                <Button size="sm" variant="quiet">Cancel</Button>
              </Dialog.Close>
              {project && (
                <Button size="sm" disabled={state.paused} onClick={connect}>
                  {state.busy ? "Connecting…" : "Connect"}
                </Button>
              )}
            </div>
          </fieldset>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
