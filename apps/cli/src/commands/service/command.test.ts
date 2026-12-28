import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ open: vi.fn(), tree: vi.fn(async () => {}), outside: vi.fn(), paths: vi.fn(() => ({ directory: "/private", socket: "/private/control.sock", lock: "/private/lock" })), config: vi.fn(() => ({ profiles: {} as Record<string, unknown> })), spawn: vi.fn(), spawnSync: vi.fn(() => ({ status: 0, stderr: "" })), writeJob: vi.fn(), register: vi.fn(), unregister: vi.fn(() => true), removeJob: vi.fn(() => true), systemdRunning: vi.fn(() => true), lingering: vi.fn(() => ({ linger: false, user: "ec2-user" })), request: vi.fn(), mode: vi.fn(() => "isolated"), choose: vi.fn(async () => "shared") }));
vi.mock("../environment/resolution.js", async (original) => ({ ...await original<typeof import("../environment/resolution.js")>(), recordEnvironmentMode: mocks.mode, chooseEnvironmentMode: mocks.choose }));
vi.mock("../../agent/sdk/runtime/process-group.js", async (original) => ({ ...await original<typeof import("../../agent/sdk/runtime/process-group.js")>(), spawnOutsideJob: mocks.outside, killWindowsTree: mocks.tree }));
vi.mock("../../lib/config/toml.js", async (original) => ({ ...await original<typeof import("../../lib/config/toml.js")>(), readConfig: mocks.config, readRegistrationConfig: () => mocks.config() }));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn, spawnSync: mocks.spawnSync, execFile: vi.fn() }));
vi.mock("../project/launcher.js", async (original) => ({ ...await original<typeof import("../project/launcher.js")>(), isProjectEnvironment: () => true }));
vi.mock("./client.js", () => ({ serviceEndpoint: () => "/test", serviceRequest: mocks.request, ServiceClient: { open: mocks.open } }));
vi.mock("./paths.js", () => ({ servicePaths: mocks.paths, verifyPrivateRecord: () => {}, present: () => false, privateFile: () => {},
  LAUNCH_AGENT_LABEL: "build.convoy.service", SYSTEMD_UNIT: "convoy.service", loginJobPath: () => "/home/u/.config/systemd/user/convoy.service",
  writeLoginJob: mocks.writeJob, registerWindowsLogin: mocks.register, unregisterWindowsLogin: mocks.unregister, removeLoginJob: mocks.removeJob, systemdRunning: mocks.systemdRunning, lingering: mocks.lingering }));
import { serviceCommand, startService } from "./command.js";

// The POSIX cases run as Linux everywhere; the Windows ones set win32 themselves.
let restorePlatform: () => void;
beforeEach(() => { restorePlatform = onPlatform("linux"); mocks.tree.mockResolvedValue(undefined); });
afterEach(() => { restorePlatform(); vi.restoreAllMocks(); mocks.spawn.mockReset(); for (const mock of [mocks.open, mocks.tree, mocks.outside, mocks.paths, mocks.mode, mocks.spawnSync, mocks.writeJob, mocks.register, mocks.unregister, mocks.removeJob, mocks.systemdRunning, mocks.lingering]) mock.mockClear(); mocks.request.mockReset(); process.exitCode = undefined; });
function child() {
  return Object.assign(new EventEmitter(), {
    pid: 1234, stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(), unref: vi.fn(),
  });
}
it("exposes the shipped service management commands", () => {
  expect(serviceCommand.commands.map((command) => command.name())).toEqual(["start", "mode", "status", "set", "pause", "reload", "stop", "enable", "disable", "logs", "bridge", "outcome", "runs"]);
});
function onPlatform(value: NodeJS.Platform) { const platform = Object.getOwnPropertyDescriptor(process, "platform")!; Object.defineProperty(process, "platform", { value }); return () => Object.defineProperty(process, "platform", platform); }
const onLinux = () => onPlatform("linux");
it("enables a systemd user unit on Linux and prints the linger command without running it (OS-2466)", async () => {
  const restore = onLinux(), log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    await serviceCommand.parseAsync(["enable"], { from: "user" });
    expect(mocks.writeJob.mock.calls[0][0]).toContain("WantedBy=default.target");
    expect(mocks.spawnSync).toHaveBeenCalledWith("systemctl", ["--user", "enable", "convoy.service"], expect.anything());
    expect(mocks.spawnSync.mock.calls.flat().join(" ")).not.toContain("loginctl");
    expect(log.mock.calls[0][0]).toContain("sudo loginctl enable-linger ec2-user");
    expect(log.mock.calls[0][0]).toContain("stops when you log out");
    await serviceCommand.parseAsync(["disable"], { from: "user" });
    expect(mocks.spawnSync).toHaveBeenLastCalledWith("systemctl", ["--user", "disable", "convoy.service"], expect.anything());
    expect(mocks.removeJob).toHaveBeenCalled();
    expect(log.mock.calls[1][0]).toBe("The service no longer starts at boot or login. A running service keeps running.");
  } finally { restore(); }
});
it("refuses to enable on Linux without systemd", async () => {
  const restore = onLinux(), error = vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.systemdRunning.mockReturnValueOnce(false);
  try {
    await serviceCommand.parseAsync(["enable"], { from: "user" });
    expect(error.mock.calls[0][0]).toContain("no systemd");
    expect(mocks.writeJob).not.toHaveBeenCalled();
    expect(mocks.lingering).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  } finally { restore(); }
});
it("says the service starts at boot when lingering is on", async () => {
  const restore = onLinux(), log = vi.spyOn(console, "log").mockImplementation(() => {});
  mocks.lingering.mockReturnValueOnce({ linger: true, user: "ec2-user" });
  try {
    await serviceCommand.parseAsync(["enable"], { from: "user" });
    expect(log.mock.calls[0][0]).toMatch(/^The service starts at boot \(/);
    expect(log.mock.calls[0][0]).not.toContain("loginctl");
  } finally { restore(); }
});
it("removes the unit and points at a real login when systemctl --user enable fails", async () => {
  const restore = onLinux(), error = vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.spawnSync.mockReturnValueOnce({ status: 1, stderr: "Failed to connect to bus\n" });
  try {
    await serviceCommand.parseAsync(["enable"], { from: "user" });
    expect(error.mock.calls[0][0]).toContain("Failed to connect to bus");
    expect(error.mock.calls[0][0]).toContain("not su or sudo");
    expect(mocks.removeJob).toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  } finally { restore(); }
});
it("enables the LaunchAgent on macOS without systemctl", async () => {
  const restore = onPlatform("darwin"), log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    await serviceCommand.parseAsync(["enable"], { from: "user" });
    expect(mocks.writeJob.mock.calls[0][0]).toContain("<key>RunAtLoad</key>");
    expect(log.mock.calls[0][0]).toMatch(/^The service starts at each login \(/);
    await serviceCommand.parseAsync(["disable"], { from: "user" });
    expect(log.mock.calls[1][0]).toBe("The service no longer starts at login. A running service keeps running.");
    expect(mocks.spawnSync).not.toHaveBeenCalled();
  } finally { restore(); }
});
// OS-2783: a Run value starts a hidden launcher; the command and PATH live in the private service folder.
// Closest: the macOS enable test above, which has no folder check, Run value or rollback.
it("enables the Windows sign-in start after the service folder check, and leaves the files when registering fails", async () => {
  const restore = onPlatform("win32"), log = vi.spyOn(console, "log").mockImplementation(() => {}), error = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("PATH", "C:\\Tools;C:\\Windows"); vi.stubEnv("CODEX_HOME", "C:\\codex"); vi.stubEnv("GITHUB_TOKEN", "secret");
  for (const name of ["CLAUDE_CONFIG_DIR", "CONVOY_ANTIGRAVITY_EXECUTABLE", "CONVOY_CLAUDE_EXECUTABLE", "CONVOY_CODEX_EXECUTABLE", "COPILOT_HOME", "CONVOY_COPILOT_EXECUTABLE"]) vi.stubEnv(name, "");
  try {
    await serviceCommand.parseAsync(["enable"], { from: "user" });
    expect(mocks.paths.mock.invocationCallOrder[0]).toBeLessThan(mocks.writeJob.mock.invocationCallOrder[0]);
    const [content, refresh] = mocks.writeJob.mock.calls[0];
    expect(refresh).toBeUndefined();
    expect(content.split("\r\n").slice(0, 1)).toEqual([process.execPath]);
    expect(content).toMatch(/ service start\r\nPATH=C:\\Tools;C:\\Windows\r\nCODEX_HOME=C:\\codex\r\n$/);
    expect(content).not.toContain("secret");
    expect(mocks.register.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.writeJob.mock.invocationCallOrder[0]);
    expect(log.mock.calls[0][0]).toMatch(/^The service starts at each sign-in\. It is not started now/);
    expect(mocks.spawnSync).not.toHaveBeenCalled();
    mocks.register.mockImplementationOnce(() => { throw new Error("Windows did not let the launcher run."); });
    await serviceCommand.parseAsync(["enable"], { from: "user" });
    expect(error.mock.calls[0][0]).toBe("Windows did not let the launcher run.");
    // CR3 #3: no rollback. A failed enable leaves an earlier or concurrent registration's files; without a Run value they start nothing.
    expect(mocks.unregister).not.toHaveBeenCalled();
    expect(mocks.removeJob).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    // CR1 #3: the Run value goes first; files only after the folder passes its non-creating check.
    mocks.paths.mockClear(); mocks.unregister.mockClear(); mocks.removeJob.mockClear();
    await serviceCommand.parseAsync(["disable"], { from: "user" });
    expect(mocks.paths).toHaveBeenCalledWith(undefined, false);
    expect(mocks.unregister.mock.invocationCallOrder[0]).toBeLessThan(mocks.paths.mock.invocationCallOrder[0]);
    expect(mocks.paths.mock.invocationCallOrder[0]).toBeLessThan(mocks.removeJob.mock.invocationCallOrder[0]);
    expect(log.mock.calls.at(-1)![0]).toBe("The service no longer starts at sign-in. A running service keeps running.");
    mocks.unregister.mockReturnValueOnce(false); mocks.removeJob.mockReturnValueOnce(false);
    await serviceCommand.parseAsync(["disable"], { from: "user" });
    expect(log.mock.calls.at(-1)![0]).toBe("The service was not set to start at sign-in.");
  } finally { vi.unstubAllEnvs(); restore(); }
});
it("settles the mode before starting, and prints it from service mode", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  await serviceCommand.parseAsync(["mode", "--mode", "isolated"], { from: "user" });
  expect(mocks.choose).toHaveBeenCalledWith("isolated", false);
  expect(log).toHaveBeenCalledWith("Mode: shared");
  mocks.spawn.mockImplementation(() => { throw new Error("spawned"); });
  await serviceCommand.parseAsync(["start", "--mode", "shared"], { from: "user" });
  expect(mocks.choose).toHaveBeenLastCalledWith("shared", false);
});
it("waits for readiness before detaching and strips provider environment", async () => {
  vi.stubEnv("CODEX_HOME", "/home/node/.codex-local");
  const worker = child(); mocks.spawn.mockReturnValue(worker); vi.spyOn(console, "log").mockImplementation(() => {});
  const started = startService(true);
  expect(worker.unref).not.toHaveBeenCalled();
  worker.stdout.write("ready\n"); await started;
  expect(worker.unref).toHaveBeenCalledOnce();
  expect(mocks.spawn.mock.calls[0][2]).toMatchObject({ detached: true, cwd: "/", env: { LANG: "C.UTF-8" } });
  expect(Object.keys(mocks.spawn.mock.calls[0][2].env).sort()).toEqual(["HOME", "LANG", "PATH"]);
  vi.unstubAllEnvs();
});
// OS-2986: Windows forwards an allowlist, never the whole environment, and runs in the private service folder.
it("starts the Windows service with the allowlisted environment, in its folder, without a mode record, refreshing only an existing login job", async () => {
  const restore = onPlatform("win32");
  for (const [name, value] of [["USERPROFILE", "C:\\Users\\me"], ["APPDATA", "C:\\Users\\me\\AppData\\Roaming"], ["SystemRoot", "C:\\Windows"],
    ["PATHEXT", ".COM;.EXE"], ["TEMP", "C:\\Users\\me\\AppData\\Local\\Temp"], ["ComSpec", "C:\\Windows\\system32\\cmd.exe"], ["CODEX_HOME", "C:\\codex"],
    ["AWS_BEARER_TOKEN_BEDROCK", "provider-secret"], ["GITHUB_TOKEN", "other-secret"]]) vi.stubEnv(name, value);
  const worker = child(); vi.spyOn(console, "log").mockImplementation(() => {});
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  // -b leaves the terminal's job through the helper; the service writes its readiness to the helper's stdout.
  mocks.outside.mockImplementation(() => ({ helper: worker, stdout: worker.stdout, pid: Promise.resolve(42), started: Promise.resolve({ pid: 42, breakaway: false }) }));
  try {
    const started = startService(true); worker.stdout.write("ready\n"); await started;
    expect(mocks.spawn).not.toHaveBeenCalled();
    const [command, args, options] = mocks.outside.mock.calls[0];
    expect(command).toBe(process.execPath);
    expect(args.at(-1)).toMatch(/service-entrypoint\.(ts|js)$/);
    expect(options).toMatchObject({ cwd: "/private",
      env: { USERPROFILE: "C:\\Users\\me", APPDATA: "C:\\Users\\me\\AppData\\Roaming", SystemRoot: "C:\\Windows", PATHEXT: ".COM;.EXE", ComSpec: "C:\\Windows\\system32\\cmd.exe", CODEX_HOME: "C:\\codex" } });
    expect(options.env).not.toHaveProperty("AWS_BEARER_TOKEN_BEDROCK");
    expect(options.env).not.toHaveProperty("GITHUB_TOKEN");
    expect(options.env).not.toHaveProperty("LANG");
    // A job that forbids leaving it is said, not hidden.
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("stops when the terminal closes"));
    expect(mocks.mode).not.toHaveBeenCalled();
    // OS-2783: after the folder check, and never the Run value.
    expect(mocks.writeJob).toHaveBeenCalledWith(expect.stringMatching(/ service start\r\n/), true);
    expect(mocks.paths.mock.invocationCallOrder[0]).toBeLessThan(mocks.writeJob.mock.invocationCallOrder[0]);
    expect(mocks.register).not.toHaveBeenCalled();
  } finally { vi.unstubAllEnvs(); restore(); }
});
// CR1 #1: before readiness the record may name another, running service.
it("on Windows, Ctrl+C before readiness kills only the starting service, and after it asks the service it started", async () => {
  const restore = onPlatform("win32");
  vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const early = child(); mocks.spawn.mockReturnValueOnce(early);
    const cancelled = startService(false);
    await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledOnce());
    // CR2 #7: cancelling ends the start; a readiness line that arrives during the kill is ignored.
    let finishKill!: () => void;
    mocks.tree.mockImplementationOnce(() => new Promise<void>(resolve => { finishKill = resolve; }));
    process.emit("SIGINT");
    await vi.waitFor(() => expect(mocks.tree).toHaveBeenCalledWith(1234, expect.any(Number)));
    early.stdout.write("ready\n");
    finishKill(); early.emit("exit", 1);
    await expect(cancelled).rejects.toThrow("Service start cancelled");
    expect(console.log).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();

    // CR2 #8: on one authenticated connection, and only while the service there is the child.
    const request = vi.fn(async (operation: { op: string }) => operation.op === "status" ? { pid: 1234 } : {});
    const close = vi.fn();
    mocks.open.mockResolvedValue({ request, close });
    const ready = child(); mocks.spawn.mockReturnValueOnce(ready);
    const running = startService(false);
    await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledTimes(2));
    ready.stdout.write("ready\n");
    await vi.waitFor(() => expect(console.log).toHaveBeenCalled());
    process.emit("SIGINT");
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith({ op: "stop" }));
    expect(mocks.open).toHaveBeenCalledWith("/private/control.sock");
    ready.emit("exit", 0);
    await running;

    // A replacement at the endpoint is not stopped; a rejected stop is reported.
    request.mockClear(); request.mockImplementation(async (operation: { op: string }) => operation.op === "status" ? { pid: 999 } : {});
    const replaced = child(); mocks.spawn.mockReturnValueOnce(replaced);
    const other = startService(false);
    await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledTimes(3));
    replaced.stdout.write("ready\n");
    await vi.waitFor(() => expect(console.log).toHaveBeenCalledTimes(2));
    process.emit("SIGINT");
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith({ op: "status" }));
    expect(request).not.toHaveBeenCalledWith({ op: "stop" });
    replaced.emit("exit", 0);
    await other;

    const { ServiceRejectedError } = await import("./errors.js");
    request.mockImplementation(async (operation: { op: string }) => { if (operation.op === "stop") throw new ServiceRejectedError("Worker cleanup could not be confirmed before the shutdown deadline."); return { pid: 1234 }; });
    const refused = child(); mocks.spawn.mockReturnValueOnce(refused);
    const third = startService(false);
    await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledTimes(4));
    refused.stdout.write("ready\n");
    await vi.waitFor(() => expect(console.log).toHaveBeenCalledTimes(3));
    process.emit("SIGINT");
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith({ op: "stop" }));
    await new Promise(resolve => setTimeout(resolve, 10));
    refused.emit("exit", 0);
    await expect(third).rejects.toThrow("Worker cleanup could not be confirmed");
  } finally { restore(); }
});
// CR3 #3: whichever of the child's exit and the stop reply comes first, a rejected stop is the start's error.
it("on Windows, reports a stop the service rejected even when the child exits first", async () => {
  const restore = onPlatform("win32");
  vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    let refuse!: (error: Error) => void;
    const request = vi.fn((operation: { op: string }) => operation.op === "status" ? Promise.resolve({ pid: 1234 }) : new Promise((_, reject) => { refuse = reject; }));
    mocks.open.mockResolvedValue({ request, close: vi.fn() });
    const worker = child(); mocks.spawn.mockReturnValueOnce(worker);
    const running = startService(false);
    await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalled());
    worker.stdout.write("ready\n");
    await vi.waitFor(() => expect(console.log).toHaveBeenCalled());
    process.emit("SIGINT");
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith({ op: "stop" }));
    worker.emit("exit", 1);
    const { ServiceRejectedError } = await import("./errors.js");
    refuse(new ServiceRejectedError("Worker cleanup could not be confirmed before the shutdown deadline."));
    await expect(running).rejects.toThrow("Worker cleanup could not be confirmed");
  } finally { restore(); }
});
// CR3 #4: a service that neither stops nor can be killed ends the command, which lets go of it.
it("on Windows, gives up on a foreground service whose forced kill failed, before and after readiness", async () => {
  const restore = onPlatform("win32");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  mocks.tree.mockRejectedValue(new Error("helper failed"));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const stuck = child(); mocks.spawn.mockReturnValueOnce(stuck);
    mocks.open.mockResolvedValue({ request: vi.fn(async (operation: { op: string }) => operation.op === "status" ? { pid: 1234 } : {}), close: vi.fn() });
    const running = startService(false);
    const failure = expect(running).rejects.toThrow("could not be stopped");
    stuck.stdout.write("ready\n");
    await vi.advanceTimersByTimeAsync(10);
    process.emit("SIGINT");
    await vi.advanceTimersByTimeAsync(41000);
    await failure;
    expect(stuck.unref).toHaveBeenCalled();

    const early = child(); mocks.spawn.mockReturnValueOnce(early);
    const cancelled = startService(false);
    const refused = expect(cancelled).rejects.toThrow("cancelled");
    await vi.advanceTimersByTimeAsync(10);
    process.emit("SIGINT");
    await vi.advanceTimersByTimeAsync(10);
    await refused;
    expect(early.unref).toHaveBeenCalled();
  } finally { vi.useRealTimers(); restore(); }
});
// CR1 #2: the service outside the job is not our child; until the helper reports it, only the helper can be stopped.
it("on Windows, a timed-out -b stops the helper, then the service it reports", async () => {
  const restore = onPlatform("win32");
  vi.useFakeTimers();
  let report!: (pid: number | undefined) => void;
  const helper = child();
  mocks.outside.mockImplementation(() => ({ helper, stdout: helper.stdout, pid: new Promise(resolve => { report = resolve; }), started: new Promise(() => {}) }));
  try {
    const started = startService(true);
    const failure = expect(started).rejects.toThrow("Service startup timed out");
    // A busy machine needed more than 30 s (OS-2987).
    await vi.advanceTimersByTimeAsync(59000);
    expect(helper.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(helper.kill).toHaveBeenCalled();
    report(42);
    await failure;
    expect(mocks.tree).toHaveBeenCalledWith(42, expect.any(Number));
  } finally { vi.useRealTimers(); restore(); }
});
// CR2 #3: the helper reported the service, then exited abnormally; the PID still names what to stop.
it("on Windows, a -b that fails after the helper reported its PID stops that service, and warns when none was reported", async () => {
  const restore = onPlatform("win32");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.useFakeTimers();
  try {
    const reported = child();
    mocks.outside.mockImplementationOnce(() => ({ helper: reported, stdout: reported.stdout, pid: Promise.resolve(456), started: Promise.reject(new Error("Windows PowerShell could not start the service.")) }));
    const first = expect(startService(true)).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(61000); await first;
    expect(mocks.tree).toHaveBeenCalledWith(456, expect.any(Number));
    const silent = child();
    mocks.outside.mockImplementationOnce(() => ({ helper: silent, stdout: silent.stdout, pid: Promise.resolve(undefined), started: Promise.reject(new Error("Windows PowerShell could not start the service.")) }));
    // The caller learns that it may have started (OS-2981).
    const told = vi.fn(), second = expect(startService(true, true, told)).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(61000); await second;
    expect(told).toHaveBeenCalledWith(expect.stringContaining("convoy service status"), true); expect(warn).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); restore(); }
});
it("on Windows, a -b whose service is ready succeeds even if the helper's report is lost", async () => {
  const restore = onPlatform("win32");
  const helper = child(); vi.spyOn(console, "log").mockImplementation(() => {});
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  mocks.outside.mockImplementation(() => ({ helper, stdout: helper.stdout, pid: Promise.resolve(42), started: Promise.reject(new Error("Windows PowerShell could not start the service.")) }));
  try {
    const started = startService(true); helper.stdout.write("ready\n");
    await expect(started).resolves.toBeUndefined();
    expect(mocks.tree).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("could not confirm"));
    // OS-2785: the TUI takes the lines, since the console holds its frame.
    warn.mockClear(); const lines: string[] = [], next = child();
    mocks.outside.mockImplementation(() => ({ helper: next, stdout: next.stdout, pid: Promise.resolve(42), started: Promise.resolve({ pid: 42, breakaway: false }) }));
    const quiet = startService(true, true, line => lines.push(line)); next.stdout.write("ready\n"); await quiet;
    expect(lines).toEqual([expect.stringContaining("stops when the terminal closes")]);
    expect(warn).not.toHaveBeenCalled();
  } finally { restore(); }
});
it("on Windows, a -b that fails names the helper's cause, and an entrypoint that exits on its own is not killed", async () => {
  const restore = onPlatform("win32");
  try {
    const broken = child();
    mocks.outside.mockImplementationOnce(() => ({ helper: broken, stdout: broken.stdout, pid: Promise.resolve(undefined), started: Promise.reject(new Error("Windows PowerShell could not start the service.")) }));
    const failed = startService(true); broken.stdout.end();
    await expect(failed).rejects.toThrow("Windows PowerShell could not start the service.");
    const running = child();
    mocks.outside.mockImplementationOnce(() => ({ helper: running, stdout: running.stdout, pid: Promise.resolve(42), started: Promise.resolve({ pid: 42, breakaway: true }) }));
    const duplicate = startService(true);
    running.stdout.write(JSON.stringify({ error: "Service already running. Use convoy service status." }) + "\n");
    setTimeout(() => running.stdout.destroy(), 100);
    await expect(duplicate).rejects.toThrow("already running");
    expect(mocks.tree).not.toHaveBeenCalled();
  } finally { restore(); }
});
it("refuses root on POSIX but starts where getuid is missing", async () => {
  const getuid = Object.getOwnPropertyDescriptor(process, "getuid");
  try {
    Object.defineProperty(process, "getuid", { value: () => 0, configurable: true });
    await expect(startService(true)).rejects.toThrow("not root");
    Object.defineProperty(process, "getuid", { value: undefined, configurable: true });
    const worker = child(); mocks.spawn.mockReturnValue(worker); vi.spyOn(console, "log").mockImplementation(() => {});
    const started = startService(true); worker.stdout.write("ready\n"); await started;
    expect(mocks.spawn).toHaveBeenCalledOnce();
  } finally { if (getuid) Object.defineProperty(process, "getuid", getuid); else delete (process as { getuid?: unknown }).getuid; }
});
it.each([
  ["an isolated registration", { project_isolation: { identity: "a".repeat(64), organization_id: "o" } }, "unsupported on Windows"],
  ["a shared registration saved with isolated = true", { project_mode: "shared", isolated: true }, "unsupported on Windows"],
])("refuses %s on Windows before any write, and enable refuses it too", async (_, saved, message = "unsupported on Windows") => {
  const restore = onPlatform("win32"), error = vi.spyOn(console, "error").mockImplementation(() => {});
  const config = { profiles: { a: { name: "A", url: "https://x", api_key: "k", project_id: "p", paths: ["C:\\a"], ...saved } } };
  mocks.config.mockReturnValueOnce(config);
  try {
    await expect(startService(true)).rejects.toThrow(message);
    expect(mocks.paths).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
    // OS-2783 CR2 #5: a sign-in start would only meet the same refusal, unseen.
    mocks.config.mockReturnValueOnce(config);
    await serviceCommand.parseAsync(["enable"], { from: "user" });
    expect(error.mock.calls[0][0]).toContain(message);
    expect(mocks.paths).not.toHaveBeenCalled();
    expect(mocks.writeJob).not.toHaveBeenCalled();
    expect(mocks.register).not.toHaveBeenCalled();
  } finally { restore(); }
});
it("runs the entrypoint itself instead of /usr/bin/flock, with the fixed PATH in isolated mode", async () => {
  const worker = child(); mocks.spawn.mockReturnValue(worker); vi.spyOn(console, "log").mockImplementation(() => {});
  const started = startService(true); worker.stdout.write("ready\n"); await started;
  expect(mocks.spawn.mock.calls[0][0]).toBe(process.execPath);
  expect(mocks.spawn.mock.calls[0][2].env.PATH).toBe("/usr/local/bin:/usr/bin:/bin");
});
it("passes the starting PATH to a shared service so its workers find Homebrew and nvm runtimes", async () => {
  mocks.mode.mockReturnValueOnce("shared");
  vi.stubEnv("PATH", "/opt/homebrew/bin:/Users/me/.nvm/versions/node/v22/bin:/usr/bin:/bin");
  const worker = child(); mocks.spawn.mockReturnValue(worker); vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const started = startService(true); worker.stdout.write("ready\n"); await started;
    expect(mocks.spawn.mock.calls[0][2].env.PATH).toBe("/opt/homebrew/bin:/Users/me/.nvm/versions/node/v22/bin:/usr/bin:/bin");
  } finally { vi.unstubAllEnvs(); }
});
// The login job formats are POSIX; on a Windows host `resolve` gives a C:\ path they escape differently.
it.skipIf(process.platform === "win32").each(["linux", "darwin"] as const)("passes the runtimes' config homes to a shared service, as a foreground connect sees them, on %s (OS-2250)", async (platform) => {
  const restore = onPlatform(platform);
  mocks.mode.mockReturnValueOnce("shared");
  vi.stubEnv("CODEX_HOME", "/home/node/.codex-local"); vi.stubEnv("CLAUDE_CONFIG_DIR", "/home/node/.claude");
  vi.stubEnv("CONVOY_ANTIGRAVITY_EXECUTABLE", "/opt/agy/custom-agy");
  // The service runs in /, so a relative override is made absolute here, where it was typed (CR2 #5).
  vi.stubEnv("CONVOY_CLAUDE_EXECUTABLE", " bin/my-claude ");
  // Else `convoy acp status` and `login` act on another Copilot, or another sign-in, than the service's threads (OS-3221).
  vi.stubEnv("CONVOY_COPILOT_EXECUTABLE", "/opt/copilot"); vi.stubEnv("COPILOT_HOME", ".copilot-local");
  const worker = child(); mocks.spawn.mockReturnValue(worker); vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const started = startService(true); worker.stdout.write("ready\n"); await started;
    expect(mocks.spawn.mock.calls[0][2].env).toMatchObject({ CODEX_HOME: "/home/node/.codex-local", CLAUDE_CONFIG_DIR: "/home/node/.claude",
      CONVOY_ANTIGRAVITY_EXECUTABLE: resolve("/opt/agy/custom-agy"), CONVOY_CLAUDE_EXECUTABLE: resolve("bin/my-claude"),
      CONVOY_COPILOT_EXECUTABLE: resolve("/opt/copilot"), COPILOT_HOME: resolve(".copilot-local") });
    // systemd's Environment= line, or the LaunchAgent's key and string (CR3 #8).
    expect(mocks.writeJob.mock.calls[0][0]).toMatch(platform === "linux" ? `CONVOY_CLAUDE_EXECUTABLE=${resolve("bin/my-claude")}`
      : new RegExp(`<key>CONVOY_CLAUDE_EXECUTABLE</key>\\s*<string>${resolve("bin/my-claude")}</string>`));
  } finally { vi.unstubAllEnvs(); restore(); }
});
it("cleans a background owner when readiness is invalid", async () => {
  const worker = child(); mocks.spawn.mockReturnValue(worker);
  const started = startService(true);
  worker.stdout.write("x".repeat(1025));
  await expect(started).rejects.toThrow("Invalid service readiness");
  expect(worker.kill).toHaveBeenCalledWith("SIGTERM");
});
it("reports a duplicate owner without acknowledging readiness", async () => {
  const worker = child(); mocks.spawn.mockReturnValue(worker);
  const started = startService(true);
  worker.stdout.write(JSON.stringify({ error: "Service already running. Use convoy service status." }) + "\n"); worker.emit("exit", 1);
  await expect(started).rejects.toThrow("already running");
  expect(worker.unref).not.toHaveBeenCalled();
});

it("surfaces a bounded structured startup failure", async () => {
  const worker = child(); mocks.spawn.mockReturnValue(worker);
  const started = startService(true);
  worker.stdout.write(JSON.stringify({ error: "Invalid service registration snapshot. Check project list." }) + "\n");
  worker.emit("exit", 1);
  await expect(started).rejects.toThrow("Invalid service registration snapshot");
});

it("does not hide protocol errors behind the offline log fallback", async () => {
  mocks.request.mockRejectedValue(new Error("Invalid service response. Check versions."));
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await serviceCommand.commands.find((command) => command.name() === "logs")!.parseAsync(["node", "logs"]);
  expect(error).toHaveBeenCalledWith("Invalid service response. Check versions.");
  expect(process.exitCode).toBe(1);
});

it.each([
  ["start", "-b"], ["start", "--background"], ["start", undefined],
])("starts %s with %s through the service launcher", async (name, flag) => {
  const command = serviceCommand.commands.find((entry) => entry.name() === "start");
  expect(command).toBeDefined();
  command!.exitOverride();
  command!.setOptionValue("background", false);
  const worker = child();
  mocks.spawn.mockReturnValue(worker);
  vi.spyOn(console, "log").mockImplementation(() => {});
  const running = command!.parseAsync(["node", name!, ...(flag ? [flag] : [])]);
  await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledOnce());
  expect(mocks.spawn.mock.calls[0][2].detached).toBe(Boolean(flag));
  worker.stdout.write("ready\n");
  if (!flag) worker.emit("exit", 0);
  await running;
  expect(worker.unref).toHaveBeenCalledTimes(flag ? 1 : 0);
});

it("does not put host environment selection into a service mutation frame", async () => {
  const reload = serviceCommand.commands.find(command => command.name() === "reload")!;
  reload.option("--environment <name>");
  mocks.request.mockResolvedValue({ applied: true });
  vi.spyOn(console, "log").mockImplementation(() => {});
  await reload.parseAsync(["--environment", "demo", "--profile", "a", "--interrupt"], { from: "user" });
  expect(mocks.request).toHaveBeenCalledWith("/test", { op: "reconcile", profile: "a", interrupt: true });
});

// Unlike background readiness, foreground ownership must outlast the first child.
it("supervises a foreground update until the replacement exits", async () => {
  const first = child(), next = child();
  mocks.spawn.mockReturnValueOnce(first).mockReturnValueOnce(next);
  const running = startService(false).catch(error => error);
  first.stdout.write("ready\n");
  first.emit("exit", 75);
  await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledTimes(2));
  expect(mocks.spawn.mock.calls[1][2].detached).toBe(false);
  next.stdout.write("ready\n");
  next.emit("exit", 0);
  expect(await running).toBeUndefined();
});

it("shows a pending update in plain service status", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  mocks.request.mockResolvedValue({ pid: 1, version: "1.0.0", pendingVersion: "2.0.0" });
  await serviceCommand.parseAsync(["status"], { from: "user" });
  expect(log.mock.calls.flat().join(" ")).toContain("2.0.0 pending");
});

// A successful foreground replacement stays supervised. Startup failure must settle the updater.
it("reports a failed foreground replacement", async () => {
  const first = child(), next = child();
  mocks.spawn.mockReturnValueOnce(first).mockReturnValueOnce(next);
  const verify = vi.spyOn(await import("./update.js"), "verifyUpdate").mockResolvedValue(undefined);
  const running = startService(false).catch(error => error);
  first.stdout.write("ready\n");
  first.emit("exit", 75);
  await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledTimes(2));
  next.emit("exit", 1);
  await running;
  expect(verify).toHaveBeenCalledWith(mocks.paths(), undefined);
});
