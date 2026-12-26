import { useEffect, useState, type ReactNode } from "react";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { AgentsManager } from "@/components/agents-manager";
import { DragStrip } from "@/components/drag-strip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { setWorkFolder, signOut, type ConfigInfo } from "@/lib/backend";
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
            <p className="break-all text-muted-foreground">{config.computer.folder ?? "No project connected yet"}</p>
            <p>Manage this Mac in Convoy under Settings → Environments.</p>
          </section>
        )}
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
