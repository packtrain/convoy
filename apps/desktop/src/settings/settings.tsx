import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { AgentsManager } from "@/components/agents-manager";
import { DragStrip } from "@/components/drag-strip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { desktopRequest, listProjects, locateProject, setWorkFolder, signOut, type ConfigInfo, type DesktopProject } from "@/lib/backend";
import { loadComputerName, renameComputer } from "@/lib/computer-name";

interface SectionProps {
  config: ConfigInfo;
  onReload: () => Promise<void>;
}

export function Settings({ config, onReload }: SectionProps) {
  return (
    <main className="flex h-screen flex-col">
      <DragStrip />
      <div className="min-h-0 flex-1 overflow-y-auto px-10 pb-6">
        <h1 className="text-[19px] font-semibold tracking-tight">Settings</h1>
        {config.computer && (
          <section className="space-y-2 border-b border-border py-4 text-sm">
            <Label>{config.computer.name}</Label>
            <p>{config.computer.agent}</p>
            <p>Manage this Mac in Convoy under Settings → Environments.</p>
          </section>
        )}
        {config.computer && <ProjectsSection />}
        {config.profiles.length > 0 && <>
          <ComputerNameRow config={config} />
          <WorkFolderRow config={config} onReload={onReload} />
        </>}
        <LaunchAtLoginRow />
        <section className="border-b border-border py-4">
          <Label>Assistants</Label>
          <AgentsManager />
        </section>
        {config.profiles.length > 0 && <SignOutRow config={config} onReload={onReload} />}
      </div>
    </main>
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function ProjectsSection() {
  const [projects, setProjects] = useState<DesktopProject[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  // An older answer never replaces a newer one.
  const load = useCallback(async () => {
    const request = ++latest.current;
    const show = (listed: DesktopProject[] | null, reason: string | null) => {
      if (request !== latest.current) return;
      if (listed) setProjects(listed);
      setError(reason);
    };
    await listProjects().then((listed) => show(listed, null), (reason: unknown) => show(null, errorText(reason)));
  }, []);

  // Someone who just moved a folder in Finder comes back to this window.
  useEffect(() => {
    void load();
    const refresh = () => void load();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [load]);

  return (
    <section className="border-b border-border pt-4">
      <Label>Projects on this Mac</Label>
      {error && (
        <div className="flex items-center gap-3 py-3 text-[12.5px] text-destructive">
          <span className="min-w-0 flex-1">{error}</span>
          <Button variant="quiet" size="sm" onClick={() => void load()}>Check again</Button>
        </div>
      )}
      {projects?.map((project) => <ProjectRow key={project.profileKey} project={project} onChange={load} />)}
      {!error && !projects?.length && (
        <p className="py-4 text-[12.5px] text-muted-foreground">{projects ? "No project connected yet." : "Loading…"}</p>
      )}
    </section>
  );
}

const PROBLEMS: Record<NonNullable<DesktopProject["problem"]>, string> = {
  missing: "Folder missing",
  replaced: "Another folder is in its place",
  unusable: "Convoy can't use this folder",
  relocated: "Folder changed",
  overlap: "Folder overlaps another project's",
  access: "You can't run threads in this project. Ask a project admin",
};

const STATUSES: Record<string, string> = {
  online: "Ready",
  sleeping: "Ready",
  queued: "Waits for another project",
  connecting: "Connecting…",
  retrying: "Connecting…",
};

function statusText({ problem, status, activeRuns }: DesktopProject): string {
  const parts = problem ? [PROBLEMS[problem]] : [];
  if (status === "disconnected") {
    parts.push("Disconnected");
    if (activeRuns > 0) parts.push("Its last turn is finishing");
    else if (!problem) parts.push("Your files are still here");
  } else if (!problem) {
    parts.push(activeRuns > 0 ? "Working" : (STATUSES[status] ?? "Not connected"));
  }
  return parts.join(". ");
}

/** What the row asks the user to confirm. */
interface Confirmation {
  text: string;
  action: string;
  pending: string;
  run: () => Promise<unknown>;
}

function ProjectRow({ project, onChange }: { project: DesktopProject; onChange: () => Promise<void> }) {
  const { profileKey, name, folder, problem, status } = project;
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const actions = useRef<HTMLDivElement>(null);
  const folderBroken = problem !== undefined && problem !== "access";
  // A repair doesn't reconnect a project.
  const queuedWork = status === "disconnected" ? "Queued work waits until you reconnect it." : "Queued work resumes there.";

  function close() {
    setConfirmation(null);
    requestAnimationFrame(() => actions.current?.querySelector("button")?.focus());
  }

  async function run(label: string, action: () => Promise<unknown>) {
    if (pending) return;
    setPending(label);
    setError(null);
    try {
      await action();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setPending(null);
    }
  }

  const change = (label: string, action: () => Promise<unknown>) =>
    run(label, async () => {
      await action();
      close();
      await onChange();
    });

  async function locate() {
    const picked = await openDialog({ directory: true, multiple: false, title: `Where is the ${name} folder?` });
    if (typeof picked !== "string") return;
    const found = await locateProject(profileKey, picked);
    setConfirmation({
      text: found.same
        ? `Use ${found.folder}? It is this project's folder. ${queuedWork}`
        : `Convoy doesn't recognize ${found.folder} as this project's folder. Queued work would run on the files in it.`,
      action: found.same ? "Use folder" : "Use it anyway",
      pending: "Saving…",
      run: async () => {
        if (!(await locateProject(profileKey, picked, found.identity)).saved) throw new Error("That folder changed meanwhile. Choose it again.");
      },
    });
  }

  const recreate: Confirmation = {
    text: `Create a new empty folder, without the project's old files? ${queuedWork}`,
    action: "Create folder",
    pending: "Creating…",
    run: () => desktopRequest({ op: "recreate", profileKey, confirmed: true }),
  };
  const disconnect: Confirmation = {
    text: `Disconnect ${name} from this Mac? A running turn finishes, new work waits, and your files stay.`,
    action: "Disconnect",
    pending: "Disconnecting…",
    run: () => desktopRequest({ op: "disconnect", profileKey, confirmed: true }),
  };

  return (
    <SettingRow
      title={name}
      description={
        confirmation ? (
          <span className="break-words">{confirmation.text}</span>
        ) : (
          <>
            <span className="block break-all font-mono text-foreground/80">{folder}</span>
            <span className="flex items-center gap-1.5">
              {problem && <TriangleAlert aria-hidden className="size-3.5 shrink-0 text-destructive" />}
              {statusText(project)}
            </span>
          </>
        )
      }
      error={error}
    >
      <div ref={actions} className="flex gap-2">
        {confirmation ? (
          <>
            <Button autoFocus variant="quiet" size="sm" disabled={pending !== null} onClick={close}>Cancel</Button>
            <Button size="sm" disabled={pending !== null} onClick={() => void change(confirmation.pending, confirmation.run)}>
              {pending ?? confirmation.action}
            </Button>
          </>
        ) : (
          <>
            {folderBroken && (
              <>
                <Button variant="link" size="sm" disabled={pending !== null} onClick={() => void run("Checking…", locate)}>
                  {pending ?? "Locate…"}
                </Button>
                <Button variant="quiet" size="sm" disabled={pending !== null} onClick={() => setConfirmation(recreate)}>Recreate…</Button>
              </>
            )}
            {status !== "disconnected" ? (
              <Button variant="quiet" size="sm" disabled={pending !== null} onClick={() => setConfirmation(disconnect)}>Disconnect…</Button>
            ) : !folderBroken ? (
              <Button variant="quiet" size="sm" disabled={pending !== null} onClick={() => void change("Reconnecting…", () => desktopRequest({ op: "reconnect", profileKey }))}>
                {pending ?? "Reconnect"}
              </Button>
            ) : null}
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
      await setWorkFolder(primary.key, picked);
      await onReload();
    } catch (reason) {
      setError(errorText(reason));
    }
  }

  return (
    <SettingRow
      title="Work folder"
      description={
        <>
          <span className="block truncate font-mono text-foreground/80" title={folder}>
            {folder ?? "No folder"}
          </span>
          {config.profiles.length > 1 ? `Used by ${primary?.name}. Other connections keep their own folders. ` : null}
          Changing it reconnects this computer and stops its active runs.
        </>
      }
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
    <SettingRow
      title="Launch at login"
      description="Connect this computer when you log in, unless you paused it."
      error={error}
    >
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

  const names = config.profiles.map((profile) => profile.name).join(", ");
  return (
    <SettingRow
      title="Sign out"
      description={
        confirming
          ? `Stops active runs and removes ${names} from this computer, including for the convoy command line. Your folders stay.`
          : "Disconnect this computer from Convoy."
      }
      error={error}
    >
      {confirming ? (
        <div className="flex gap-2">
          <Button variant="quiet" size="sm" disabled={busy} onClick={() => setConfirming(false)}>
            Cancel
          </Button>
          <Button variant="destructive" size="sm" disabled={busy} onClick={() => void confirm()}>
            {busy ? "Signing out…" : "Sign out"}
          </Button>
        </div>
      ) : (
        <Button variant="quiet" size="sm" onClick={() => setConfirming(true)}>
          Sign out…
        </Button>
      )}
    </SettingRow>
  );
}

function SettingRow({
  title,
  description,
  error,
  children,
}: {
  title: string;
  description: ReactNode;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center gap-6 border-b border-border py-4 last:border-b-0">
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px] font-medium">{title}</div>
        <div className="mt-0.5 text-[12.5px] leading-relaxed text-muted-foreground">{description}</div>
        {error ? <div className="mt-1 text-[12.5px] text-destructive">{error}</div> : null}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}
