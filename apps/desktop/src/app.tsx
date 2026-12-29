import { useCallback, useEffect, useState } from "react";
import { Spinner } from "@/components/ui/spinner";
import { DragStrip } from "@/components/drag-strip";
import { loadConfig, type ConfigInfo } from "@/lib/backend";
import { Onboarding } from "./onboarding";
import { Settings } from "./settings";

/** The app's only window. Rust builds it on demand and destroys it on close (docs/specs/desktop-app.md#windows). */
export function App() {
  const [config, setConfig] = useState<ConfigInfo | null>(null);

  const reload = useCallback(async () => setConfig(await loadConfig()), []);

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

  return !config.computer && config.profiles.length === 0 ? <Onboarding approval={config.approval ?? undefined} /> : <Settings key={config.computer?.environmentId} config={config} onReload={reload} />;
}
