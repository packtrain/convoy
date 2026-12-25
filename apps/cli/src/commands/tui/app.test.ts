import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import { loaded } from "../../__tests__/loaded-machine.mjs";

// Drivers get one limit, and the test's sits above it, so a slow driver fails with its own output (OS-2278).
// Windows starts processes slowly: eight drivers at once took 50 to 60 s on four CPUs.
const DRIVER_MS = process.platform === "win32" ? 180_000 : 60_000;
// Each test waits on its own driver process, so they run concurrently; serially the file took ~4 min.
vi.setConfig({ testTimeout: DRIVER_MS + 5000, maxConcurrency: 8 });
const fixture = (name: string) => fileURLToPath(new URL(`./__tests__/${name}`, import.meta.url));
const tsx = (driver: string, args: string[] = [], env: Record<string, string> = {}) =>
  promisify(execFile)(process.execPath, ["--import", "tsx", fixture(driver), ...args], { timeout: DRIVER_MS, env: { ...process.env, ...env } });
const python = (script: string, args: string[] = [], env: Record<string, string> = {}) =>
  promisify(execFile)("python3", [fixture(script), ...args], { timeout: DRIVER_MS, cwd: tmpdir(), env: { ...process.env, ...env } });

it.concurrent("renders and handles keys, resize and terminal restoration in the Node renderer", async () => {
  const result = await tsx("app.ts", [], { FORCE_COLOR: "1" });
  expect(result.stdout).toContain("Terminal keyboard, resize and detach checks passed");
});

it.concurrent("renders the design palette and fills in truecolor terminals", async () => {
  const result = await tsx("app.ts", [], { FORCE_COLOR: "3", COLORTERM: "truecolor" });
  expect(result.stdout).toContain("Terminal keyboard, resize and detach checks passed");
});

it.concurrent.each(["resize", "small-detach", "paste", "destination", "export-resize", "overwrite", "confirm-resize", "spacing"])("detail handles %s", async scenario => {
  const result = await tsx("app.ts", [scenario], { FORCE_COLOR: "1" });
  expect(result.stdout).toContain("Terminal keyboard, resize and detach checks passed");
});

it.concurrent.each([["110x34", "1"], ["80x24", "0"]])("lays out the main views at %s, FORCE_COLOR=%s", async (size, color) => {
  const result = await tsx("frames.tsx", [size], { FORCE_COLOR: color });
  expect(result.stdout).toContain(`Frame checks passed: ${size}`);
});

it.concurrent("handles contextual actions with a real socket and two independent clients", async () => {
  const result = await tsx("actions.tsx", [], { FORCE_COLOR: "1" });
  expect(result.stdout).toContain("Action confirmation, two-client state, saved logs, restart, resize and detach checks passed");
});

it.concurrent("refuses out-of-range concurrency instead of truncating it (OS-2612)", async () => {
  const result = await tsx("concurrency.tsx");
  expect(result.stdout).toContain("Concurrency dialog checks passed");
});

it.concurrent.each(["menu", "busy", "duplicate", "outcome", "small", "success", "rejection", "failure"])("renders review regression %s", async scenario => {
  const result = await tsx("action-review.tsx", [scenario]);
  expect(result.stdout).toContain("Review renderer checks passed");
});

it.skipIf(process.platform !== "linux").concurrent.each(["normal", "pause-shell", "nonzero", "launch-failure", "SIGTERM", "SIGHUP", "pending-SIGTERM", "pending-SIGHUP"])("hands the real PTY to a project shell: %s", async scenario => {
  const result = await python("projects.py", [scenario]);
  expect(result.stdout).toContain(`PTY project checks passed: ${scenario}`);
});

it.concurrent.each(["normal", "cancel", "leave", "small", "link", "access", "remount", "mouse"])("guided onboarding renderer: %s", async scenario => {
  const result = await tsx("onboarding.tsx", [scenario]);
  expect(result.stdout.match(/Onboarding renderer checks passed/g)).toHaveLength(1);
});

it.concurrent.each(["shared", "missing", "install", "failed"])("Add project's first-setup mode choice: %s", async scenario => {
  const result = await tsx("onboarding-mode.tsx", [scenario]);
  expect(result.stdout).toContain(`Onboarding mode checks passed: ${scenario}`);
});

it.skipIf(process.platform !== "linux").concurrent("records guided onboarding in a real PTY", async () => {
  const result = await python("onboarding-terminal.py");
  expect(result.stdout).toContain("PTY onboarding passed");
  expect(result.stdout).toMatch(/PTY recording: \/tmp\/convoy-onboarding-[^\s]+\.log/);
});

it.concurrent.each(["sidebar-names", "target-incompatible", "creation-form", "form-visibility", "form-paging", "repository-form", "button-arrows", "project-order", "workspace-dropdown", "deployments", "popup", "input-enter", "entry-row", "entry-row-space", "entry-plus", "clone", "reuse-repos", "reuse-many-repos", "discovery-cancel", "discovery-unmount", "defaults", "defaults-billing", "overrides", "narrow", "recovery", "uncertain", "link-back", "pending", "ctrl-c", "safe-preflight"])("onboarding review regression: %s", async scenario => {
  const result = await tsx("onboarding-review.tsx", [scenario]);
  expect(result.stdout).toContain("Onboarding review checks passed: " + scenario);
});

// `diagnostics` runs a fake `docker` script, which Windows can't.
it.concurrent.each(["update", "cancel", "narrow", "failure", "unpublished", "transport", "create", "create-local", "retained", "probe-retry", "probe-start", ...process.platform === "win32" ? [] : ["diagnostics"], "installed", "cursor"])("environment renderer: %s", async scenario => {
  const result = await tsx("environments.tsx", [scenario]);
  expect(result.stdout).toContain("Environment renderer checks passed: " + scenario);
});

it.skipIf(process.platform !== "linux").concurrent.each(["normal", "detach"])("records environment maintenance in a real PTY: %s", async scenario => {
  const result = await python("environments-terminal.py", [scenario]);
  expect(result.stdout).toContain("PTY environments passed");
});

it.concurrent.each(["sidebar", "no-add-environment", "scope", "local", "error", "project", "draft", "stopped", "progress", "network", "restricted-network", "separation", "buttons", "stop-result", "delete-confirm", "delete-success", "warnings", "warning-layout", "warning-layout-narrow", "sidebar-views", "sidebar-arrows", "sidebar-loading", "mouse", "mouse-buttons"])("TUI navigation guidelines: %s", async scenario => {
  const result = await tsx("navigation.tsx", [scenario], { FORCE_COLOR: "1" });
  expect(result.stdout).toContain("Navigation checks passed: " + scenario);
});

it.concurrent.each(["unsupported", "shared", "shared-stale", "status-error", "status-reconnect", "offline", "unknown-mode", "assign", "leave", "rejection", "narrow", "narrow-forms", "vanish", "add", "add-iam", "add-iam-docker", "keyless", "add-anthropic", "add-rejected", "rotate", "disable-rollback", "remove", "project", "project-reload", "project-saved", "project-cursor", "add-gemini", "project-antigravity", "environment-reload", "mouse", "details", "details-shared", "details-narrow", "cursor"])("runtime credentials renderer: %s", async scenario => {
  const result = await tsx("credentials.tsx", [scenario]);
  expect(result.stdout).toContain("Credential renderer checks passed: " + scenario);
});

it.skipIf(process.platform !== "linux").concurrent("records runtime credential management in a real PTY", async () => {
  const result = await python("credentials-terminal.py");
  expect(result.stdout).toContain("PTY credentials passed");
});

it.concurrent.each(["batch", "failure", "status-error", "local", "loading", "highlight", "mouse"])("agent runtimes renderer: %s", async scenario => {
  const result = await tsx("runtimes.tsx", [scenario], { FORCE_COLOR: "3", COLORTERM: "truecolor" });
  expect(result.stdout).toContain("Runtime renderer checks passed: " + scenario);
});

// A loaded machine, simulated: tsx starts late, or Scheduler ticks lag behind the drivers' timers (OS-2278).
const lagging = loaded({ LOADED_TICK_MS: "100", FORCE_COLOR: "1" });

it.concurrent("gives a driver that starts slower than Vitest's default its own time limit", async () => {
  const result = await tsx("runtimes.tsx", ["local"], loaded({ LOADED_START_MS: "6000" }));
  expect(result.stdout).toContain("Runtime renderer checks passed: local");
});

it.concurrent.for([
  ["app.ts", "overwrite", "Terminal keyboard, resize and detach checks passed"],
  ["actions.tsx", "", "Action confirmation, two-client state"],
  ["onboarding.tsx", "normal", "Onboarding renderer checks passed"],
  ["onboarding-review.tsx", "project-order", "Onboarding review checks passed: project-order"],
  ["environments.tsx", "probe-start", "Environment renderer checks passed: probe-start"],
  ["navigation.tsx", "restricted-network", "Navigation checks passed: restricted-network"],
  ["credentials.tsx", "project", "Credential renderer checks passed: project"],
  ["runtimes.tsx", "batch", "Runtime renderer checks passed: batch"],
])("binds each key to the latest frame when Scheduler lags: %s %s", async ([driver, scenario, passed], { expect }) => {
  const result = await tsx(driver, scenario ? [scenario] : [], lagging);
  expect(result.stdout).toContain(passed);
});

it.skipIf(process.platform !== "linux").concurrent("gives a PTY driver's first frame a slow start's time", async () => {
  const result = await python("projects.py", ["normal"], loaded({ LOADED_START_MS: "10000" }));
  expect(result.stdout).toContain("PTY project checks passed: normal");
});

it.skipIf(process.platform !== "linux").concurrent.for([
  ["environments-terminal.py", "detach", "PTY environments passed"],
  ["onboarding-terminal.py", "", "PTY onboarding passed"],
  ["credentials-terminal.py", "", "PTY credentials passed"],
  ["projects.py", "pause-shell", "PTY project checks passed: pause-shell"],
])("binds each key to the latest frame in a real PTY when Scheduler lags: %s %s", async ([script, scenario, passed], { expect }) => {
  const result = await python(script, scenario ? [scenario] : [], lagging);
  expect(result.stdout).toContain(passed);
});
