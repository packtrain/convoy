import { EventEmitter } from "node:events";
import { homedir, tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn, spawnSync: vi.fn(), execFile: vi.fn() }));
import { stubPlatform } from "../../__tests__/test-helpers.js";
import { checkLauncher, projectShell, sharedShell, spawnProjectLauncher } from "./launcher.js";
it("forwards abort to the local launcher and waits for its close", async () => {
  const child = Object.assign(new EventEmitter(), { kill: vi.fn() });
  mocks.spawn.mockReturnValue(child);
  const abort = new AbortController();
  let finished = false;
  const result = projectShell("identity", abort.signal).finally(() => { finished = true; });
  const rejection = expect(result).rejects.toThrow();
  abort.abort();
  try { expect(child.kill).toHaveBeenCalledWith("SIGTERM"); expect(finished).toBe(false); }
  finally { child.emit("exit", 1); child.emit("close", 1); await rejection; }
});

it("runs only the runtime login through the launcher's login mode", async () => {
  const child = Object.assign(new EventEmitter(), { kill: vi.fn() });
  mocks.spawn.mockReturnValue(child);
  const result = projectShell("identity", undefined, "codex");
  child.emit("close", 0);
  await result;
  expect(mocks.spawn.mock.calls.at(-1)?.[1]).toEqual(["-n", expect.any(String), "login", "identity", "codex"]);
});

it("tells the launcher whether the service or a foreground connect holds the lease", () => {
  const write = vi.fn();
  mocks.spawn.mockReturnValue({ stdin: { on: vi.fn(), write } });
  const config = { convexUrl: "https://example.convex.cloud", apiKey: "k", projectId: "p", organizationId: "o", profileKey: "a" };
  spawnProjectLauncher("identity", config, "pipe", true);
  spawnProjectLauncher("identity", config, "inherit", true);
  expect(write.mock.calls.map(([line]) => JSON.parse(String(line)).holder)).toEqual(["service", "connect"]);
});

function launcherReply(code: number, stdout: string, stderr = "") {
  const child = Object.assign(new EventEmitter(), {
    stdin: { on: vi.fn(), end: vi.fn() }, stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn(),
  });
  mocks.spawn.mockReturnValue(child);
  queueMicrotask(() => { child.stdout.emit("data", Buffer.from(stdout)); child.stderr.emit("data", Buffer.from(stderr)); child.emit("close", code); });
  return child;
}

it("asks the launcher for a read-only check and says to update an old launcher", async () => {
  const facts = { sandbox: null, holder: null, runtimes: { codex: { state: "ready", home: true, loggedIn: true }, "claude-code": { state: "missing", home: false, loggedIn: false } } };
  const child = launcherReply(0, JSON.stringify(facts));
  await expect(checkLauncher("identity")).resolves.toEqual(facts);
  expect(JSON.parse(String(child.stdin.end.mock.calls[0][0]))).toEqual({ action: "check", identity: "identity" });
  launcherReply(1, "", "Unsupported operation\n");
  await expect(checkLauncher("identity")).rejects.toThrow("Rerun install.py");
});

// POSIX; the Windows shell is below.
it("opens $SHELL in a shared project's folder with inherited stdio, whatever its exit status (OS-2248)", async () => {
  stubPlatform("linux");
  const child = Object.assign(new EventEmitter(), { kill: vi.fn() });
  mocks.spawn.mockReturnValue(child);
  vi.stubEnv("SHELL", "/bin/zsh");
  try {
    const result = sharedShell(tmpdir());
    child.emit("close", 3);
    await result;
  } finally { vi.unstubAllEnvs(); }
  expect(mocks.spawn.mock.calls.at(-1)).toEqual(["/bin/zsh", [], { cwd: tmpdir(), stdio: "inherit" }]);
  await expect(sharedShell("/nonexistent/convoy-project")).rejects.toThrow("Project folder /nonexistent/convoy-project is missing.");
});

it("runs a shared runtime's own login in HOME with inherited stdio (OS-2248)", async () => {
  stubPlatform("linux");
  const child = Object.assign(new EventEmitter(), { kill: vi.fn() });
  mocks.spawn.mockReturnValue(child);
  // Codex, Claude Code and agy sign in through their resolved executable (launcher-shared.test.ts); the rest through /bin/sh.
  const result = sharedShell(tmpdir(), undefined, "opencode");
  child.emit("close", 0);
  await result;
  expect(mocks.spawn.mock.calls.at(-1)).toEqual(["/bin/sh", ["-c", "exec /usr/bin/env opencode auth login"], { cwd: homedir(), stdio: "inherit" }]);
  const failed = sharedShell(tmpdir(), undefined, "cursor");
  child.emit("close", 1);
  await expect(failed).rejects.toThrow("Runtime login exited with status 1.");
});

// OS-2782: Windows has no /bin/sh or /usr/bin/env; the shell is ComSpec, and a login that needs a shell says so.
it("opens ComSpec on Windows, and refuses a sign-in that runs through a shell without spawning anything", async () => {
  stubPlatform("win32");
  const child = Object.assign(new EventEmitter(), { kill: vi.fn() });
  mocks.spawn.mockReset().mockReturnValue(child);
  vi.stubEnv("SHELL", "/usr/bin/bash"); vi.stubEnv("ComSpec", "C:\\Windows\\system32\\cmd.exe");
  try {
    const result = sharedShell(tmpdir());
    child.emit("close", 0);
    await result;
    expect(mocks.spawn.mock.calls.at(-1)).toEqual(["C:\\Windows\\system32\\cmd.exe", [], { cwd: tmpdir(), stdio: "inherit" }]);
    mocks.spawn.mockClear();
    await expect(sharedShell(tmpdir(), undefined, "opencode")).rejects.toThrow("Run opencode auth login yourself");
    await expect(sharedShell(tmpdir(), undefined, "cursor")).rejects.toThrow("Run cursor-agent login yourself");
    expect(mocks.spawn).not.toHaveBeenCalled();
  } finally { vi.unstubAllEnvs(); }
});
