import { afterEach, expect, it, vi } from "vitest";

const { browsers, mounts, events, options } = vi.hoisted(() => ({
  options: [] as unknown[],
  browsers: [] as { starting?: Promise<string>; shell: (operation: (signal: AbortSignal) => Promise<void>) => Promise<void> }[],
  mounts: [] as { unmount(): void }[],
  events: [] as string[],
}));
vi.mock("ink", () => ({
  render: (_node: unknown, option: unknown) => {
    events.push("mount");
    options.push(option);
    let exit!: () => void;
    const exited = new Promise<void>(resolve => { exit = resolve; });
    const instance = { unmount: () => exit(), clear: () => {}, cleanup: () => {}, waitUntilExit: () => exited };
    mounts.push(instance);
    return instance;
  },
}));
vi.mock("./app.js", () => ({ App: () => null }));
vi.mock("./workflow.js", () => ({
  Browser: class {
    environmentBusy = false;
    constructor(_targets: unknown, _selected: number, readonly shell: (operation: (signal: AbortSignal) => Promise<void>) => Promise<void>) { browsers.push(this); }
    start() {}
    dispose() {}
  },
}));

import { run } from "./render.js";

const enter = "\u001b[?1049h", leave = "\u001b[?1049l", clear = "\u001b[H\u001b[J";
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

function recordScreen(platform = "linux", env: Record<string, string | undefined> = {}) {
  vi.spyOn(process, "platform", "get").mockReturnValue(platform as NodeJS.Platform);
  for (const name of ["WT_SESSION", "TERM_PROGRAM"]) vi.stubEnv(name, env[name]);
  vi.spyOn(process.stdout, "write").mockImplementation(chunk => {
    if (String(chunk).includes(enter)) events.push("enter");
    if (String(chunk).includes(leave)) events.push("leave");
    if (String(chunk).includes(clear)) events.push(String(chunk).startsWith("\n".repeat(process.stdout.rows ?? 24)) ? "scroll" : "clear");
    return true;
  });
  Object.defineProperty(process.stdin, "setRawMode", { value: () => process.stdin, configurable: true });
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); browsers.length = 0; mounts.length = 0; events.length = 0; options.length = 0; });

it("draws in the alternate screen, restores the shell screen on exit then reports a start still open", async () => {
  recordScreen();
  vi.spyOn(process.stderr, "write").mockImplementation(chunk => { events.push(String(chunk)); return true; });
  const done = run([]);
  await tick();
  vi.spyOn(console, "error").mockImplementation(line => { events.push(line); });
  browsers[0]!.starting = Promise.resolve("It stops with the terminal.");
  mounts[0]!.unmount();
  await done; await tick();
  expect(events).toEqual(["enter", "mount", "leave", "Finishing the service start…\n", "It stops with the terminal."]);
});

// Leaving the alternate screen crashes Windows' own conhost; the fallback scrolls a handoff's output away instead of erasing it. Spec: docs/specs/cli-windows.md#local-in-the-tui
it.each([
  ["Linux", "linux", {}, ["enter", "mount", "leave", "operation", "enter", "mount", "leave"]],
  ["Windows Terminal", "win32", { WT_SESSION: "id" }, ["enter", "mount", "leave", "operation", "enter", "mount", "leave"]],
  ["conhost", "win32", {}, ["scroll", "mount", "clear", "operation", "scroll", "mount", "clear"]],
  ["VS Code opened from Windows Terminal", "win32", { WT_SESSION: "id", TERM_PROGRAM: "vscode" }, ["scroll", "mount", "clear", "operation", "scroll", "mount", "clear"]],
])("hands the shell screen to an operation and returns, in the alternate screen where leaving it is safe: %s", async (_name, platform, env, expected) => {
  recordScreen(platform, env);
  const done = run([]);
  await tick();
  await browsers[0]!.shell(async () => { events.push("operation"); });
  await tick();
  mounts[1]!.unmount();
  await done;
  expect(events).toEqual(expected);
});

// A spinner frame then rewrites one line, not the whole screen. Spec: docs/specs/cli-tui.md#tui-ux-review-cli-01700-os-2547
it("renders incrementally", async () => {
  recordScreen();
  const done = run([]);
  await tick();
  mounts[0]!.unmount();
  await done;
  expect(options[0]).toMatchObject({ incrementalRendering: true });
});
