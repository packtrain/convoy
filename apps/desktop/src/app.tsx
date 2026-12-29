import { useCallback, useEffect, useState } from "react";
import { Spinner } from "@/components/ui/spinner";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { DragStrip } from "@/components/drag-strip";
import { desktopRequest, listConnections, loadConfig, type ConfigInfo, type SavedConnection } from "@/lib/backend";
import { Onboarding } from "./onboarding";
import { Settings } from "./settings";

/** The app's only window. Rust builds it on demand and destroys it on close (docs/specs/desktop-app.md#windows). */
export function App() {
  const [config, setConfig] = useState<ConfigInfo | null>(null);

  const [connections, setConnections] = useState<SavedConnection[]>();
  // Setup's URL form, opened from Settings or an offer; `message` says why when the user didn't ask for it.
  const [setup, setSetup] = useState<{ url?: string; message?: string }>();

  // Setup waits for the CLI's connections, so its first screen doesn't change under the user. Settings doesn't.
  const reload = useCallback(async () => {
    const next = await loadConfig();
    if (next.computer || (next.profiles.length && !next.offer)) setConfig(next);
    setConnections(next.computer ? [] : await listConnections().catch(() => []));
    setConfig(next);
  }, []);

  async function adopt({ url, environmentId }: SavedConnection) {
    const { removed } = await desktopRequest<{ removed?: true }>({ op: "adopt", url, environmentId });
    if (removed) return setSetup({ url, message: "This connection was removed in Convoy. Connect this Mac again." });
    setSetup(undefined);
    await reload();
  }

  // Without a profile that Desktop runs there is no Settings to go to.
  async function decline() {
    await desktopRequest({ op: "decline", environmentIds: connections?.map((item) => item.environmentId) });
    if (!config?.profiles.length) return getCurrentWindow().close();
    await reload();
  }

  useEffect(() => void reload(), [reload]);

  if (!config) {
    return (
      <main className="flex h-screen flex-col">
        <DragStrip />
        <div className="flex flex-1 items-center justify-center">
          <Spinner className="size-5 text-muted-foreground" />
        </div>
      </main>
    );
  }

  const offer = config.offer && Boolean(connections?.length);
  return !config.computer && (config.profiles.length === 0 || setup || offer) ? (
    <Onboarding
      key={setup?.url}
      approval={config.approval ?? undefined}
      connections={connections ?? []}
      form={setup}
      onAdopt={adopt}
      onDecline={offer ? decline : undefined}
      onCancel={setup && (() => setSetup(undefined))}
    />
  ) : (
    <Settings key={config.computer?.environmentId} config={config} connections={connections} onAdopt={adopt} onConnect={() => setSetup({})} onReload={reload} />
  );
}
