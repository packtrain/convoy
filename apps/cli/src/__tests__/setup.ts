import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, vi } from "vitest";

// Spawned CLIs must not inherit the agent shell's bridge identity or its relative tsx tsconfig (OS-2275).
for (const key of Object.keys(process.env)) {
  if (key.startsWith("CONVOY_") || key === "TSX_TSCONFIG_PATH") delete process.env[key];
}

// Each test file runs in a disposable profile, so no test reads or writes the real account (OS-2982).
// Windows keeps its temp folder in the profile, so TMP/TEMP move there only; elsewhere tools like
// Python read them too. macOS gets /tmp for short socket paths.
process.env.VITEST_REAL_TMPDIR ??= process.platform === "darwin" ? "/tmp" : tmpdir();
// The canonical spelling: on Windows the long one, as Git prints it (CI's TEMP is an 8.3 name); on macOS /private/tmp, since
// private-state checks refuse a HOME under the /tmp link (OS-2784).
const base = realpathSync.native(process.env.VITEST_REAL_TMPDIR);
const root = mkdtempSync(join(base, "cv-"));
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

// Test repos stay byte-exact: Git for Windows' system config sets core.autocrlf=true (checkpoint.test.ts covers it).
Object.assign(process.env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.autocrlf", GIT_CONFIG_VALUE_0: "false" });

// vi.waitFor gives up after 1 s by default, less than a process start takes on a busy Windows machine. Vitest has no setting for it.
if (process.platform === "win32") {
  const { waitFor } = vi;
  vi.waitFor = (callback, options) => waitFor(callback, typeof options === "number" ? options : { timeout: 30_000, ...options });
}

// Windows' os.homedir() reads USERPROFILE, so a test's HOME stub would otherwise miss it.
if (process.platform === "win32") {
  const os = createRequire(import.meta.url)("node:os") as typeof import("node:os") & { realHomedir?: () => string };
  os.realHomedir ??= os.homedir;
  const real = os.realHomedir;
  os.homedir = () => process.env.HOME || real();
  syncBuiltinESMExports();
}
