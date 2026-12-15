import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// Spawned CLIs must not inherit the agent shell's bridge identity or its relative tsx tsconfig (OS-2275).
for (const key of Object.keys(process.env)) {
  if (key.startsWith("CONVOY_") || key === "TSX_TSCONFIG_PATH") delete process.env[key];
}

// Each test file runs in a disposable profile, so no test reads or writes the real account (OS-2982).
// Windows keeps its temp folder in the profile, so TMP/TEMP move there only; elsewhere tools like
// Python read them too. macOS gets /tmp for short socket paths.
process.env.VITEST_REAL_TMPDIR ??= process.platform === "darwin" ? "/tmp" : tmpdir();
const root = mkdtempSync(join(process.env.VITEST_REAL_TMPDIR, "cv-"));
const profile = {
  HOME: "h", USERPROFILE: "h", APPDATA: "h/AppData/Roaming", LOCALAPPDATA: "h/AppData/Local",
  XDG_CONFIG_HOME: "h/.config", XDG_DATA_HOME: "h/.local/share", XDG_STATE_HOME: "h/.local/state", XDG_CACHE_HOME: "h/.cache",
  ...process.platform === "win32" ? { TMP: "t", TEMP: "t" } : {},
};
for (const [key, folder] of Object.entries(profile)) {
  process.env[key] = join(root, folder);
  mkdirSync(process.env[key], { recursive: true, mode: 0o700 });
}
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));

// Windows' os.homedir() reads USERPROFILE, so a test's HOME stub would otherwise miss it.
if (process.platform === "win32") {
  const os = createRequire(import.meta.url)("node:os") as typeof import("node:os") & { realHomedir?: () => string };
  os.realHomedir ??= os.homedir;
  const real = os.realHomedir;
  os.homedir = () => process.env.HOME || real();
  syncBuiltinESMExports();
}
