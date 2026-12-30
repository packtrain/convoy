import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ forward: vi.fn(), version: vi.fn(), transport: vi.fn(), during: undefined as (() => void) | undefined }));
// `during` runs once inside the save's access check, which takes seconds on Windows. Elsewhere no real check runs: it needs PowerShell.
const windows = process.platform === "win32";
vi.mock("../service/paths.js", async (original) => {
  const actual = await original<typeof import("../service/paths.js")>();
  return { ...actual, verifyPrivateRecord: (...args: Parameters<typeof actual.verifyPrivateRecord>) => {
    if (args[2]?.fresh) { const during = mocks.during; mocks.during = undefined; during?.(); }
    if (windows) actual.verifyPrivateRecord(...args);
  } };
});
vi.mock("./ssh.js", () => ({ sshForward: mocks.forward, remoteVersion: mocks.version, sshBridge: vi.fn() }));
vi.mock("../service/client.js", () => ({ configureServiceTransport: mocks.transport }));
import { stubPlatform } from "../../__tests__/test-helpers.js";
import { registerRemoteCommands } from "./command.js";
import { workspaceOption } from "../../lib/argv.js";
import { readRemotes, saveRemotes } from "./paths.js";
import { isTailnet, setTargetRemote, targetRemote } from "./resolution.js";
import { environmentDirectory, saveEnvironment } from "../environment/paths.js";

let home: string, previous: string | undefined;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "cv-remote-")); previous = process.env.HOME; process.env.HOME = home; vi.clearAllMocks(); process.exitCode = undefined; });
afterEach(() => { setTargetRemote(); process.env.HOME = previous; rmSync(home, { recursive: true, force: true }); process.exitCode = undefined; });

function program() {
  const root = new Command().exitOverride().option("--project <id>").addOption(workspaceOption());
  const add = vi.fn(), status = vi.fn(), keys = vi.fn();
  root.command("project").alias("workspace").command("add <path>").option("--profile-key <key>").option("--reuse").option("--env, --environment <name>").action(add);
  const service = root.command("service");
  service.command("status").option("--json").action(status);
  service.command("statusline").action(vi.fn());
  root.command("attach").action(vi.fn());
  root.command("keys").command("rotate <name>").option("--stdin").action(keys);
  registerRemoteCommands(root);
  return { root, add, status, keys };
}

it("checks the installation before saving a private target", async () => {
  mocks.version.mockResolvedValue({ version: "0.108.0" });
  await program().root.parseAsync(["remote", "add", "vm", "--host", "dev@vm", "--command", "/opt/my convoy"], { from: "user" });
  expect(readRemotes(home)).toEqual([{ name: "vm", host: "dev@vm", command: "/opt/my convoy" }]);
  // Windows reports no mode bits; service/paths-windows.test.ts covers its access rules.
  if (process.platform !== "win32") expect(statSync(join(home, ".convoy", "remotes.json")).mode & 0o777).toBe(0o600);
});

it("saves the install path the version check found", async () => {
  mocks.version.mockResolvedValue({ version: "0.112.0", command: "/opt/convoy/node_modules/.bin/convoy" });
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  await program().root.parseAsync(["remote", "add", "vm", "--host", "vm"], { from: "user" });
  expect(readRemotes(home)).toEqual([{ name: "vm", host: "vm", command: "/opt/convoy/node_modules/.bin/convoy" }]);
  expect(log).toHaveBeenCalledWith(expect.stringContaining("at /opt/convoy/node_modules/.bin/convoy")); log.mockRestore();
});

it.each([
  ["100.101.102.103", true], ["dev@100.64.0.1", true], ["100.128.0.1", false], ["::ffff:100.100.1.1", true],
  ["fd7a:115c:a1e0::1", true], ["ssh://dev@[fd7a:115c:a1e0:ab12::1]:22", true], ["fd7a:115c:a1e1::1", false],
  ["dev@box.tail1234.ts.net", true], ["ssh://box.tail1234.ts.net:2222/", true], ["box.ts.net.example.com", false],
  ["192.168.1.20", false], ["8.8.8.8", false], ["build-box", false],
])("classifies %s as tailnet: %s (OS-2786)", (host, tailnet) => {
  expect(isTailnet(host)).toBe(tailnet);
});

it("labels tailnet targets in remote list (OS-2786)", async () => {
  saveRemotes([{ name: "vm", host: "dev@vm" }, { name: "ts", host: "box.tail1234.ts.net" }], home);
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  await program().root.parseAsync(["remote", "list", "--json"], { from: "user" });
  expect(JSON.parse(String(log.mock.calls[0][0]))).toEqual([{ name: "vm", host: "dev@vm", transport: "ssh" }, { name: "ts", host: "box.tail1234.ts.net", transport: "ssh · Tailscale" }]);
  await program().root.parseAsync(["remote", "list"], { from: "user" });
  expect(log.mock.calls[1][0]).toBe(["NAME  HOST                 TRANSPORT", "vm    dev@vm               ssh", "ts    box.tail1234.ts.net  ssh · Tailscale"].join("\n"));
  // Container and command columns appear only when a target has one.
  saveRemotes([{ name: "vm", host: "dev@vm", container: "app" }], home);
  await program().root.parseAsync(["remote", "list"], { from: "user" });
  expect(log.mock.calls[2][0]).toBe("NAME  HOST    CONTAINER  TRANSPORT\nvm    dev@vm  app        ssh");
  // The path comes from the remote's own output, so its control characters stay out of the table (OS-2981).
  const command = "/opt/\u001b[31mbin\t/\u202econvoy";
  saveRemotes([{ name: "vm", host: "dev@vm", command }], home);
  await program().root.parseAsync(["remote", "list"], { from: "user" });
  expect(log.mock.calls[3][0]).toBe("NAME  HOST    COMMAND            TRANSPORT\nvm    dev@vm  /opt/bin / convoy  ssh");
  await program().root.parseAsync(["remote", "list", "--json"], { from: "user" });
  expect(JSON.parse(String(log.mock.calls[4][0]))[0].command).toBe(command);
  log.mockRestore();
});

it("keeps control characters from the target out of what add prints (OS-2981)", async () => {
  const command = "/opt/\u001b[31mbin/convoy";
  mocks.version.mockResolvedValue({ version: "0.273.0\u001b[2J", command }); mocks.forward.mockResolvedValue(0);
  const lines: string[] = [], error = vi.spyOn(console, "error").mockImplementation(() => {});
  const log = vi.spyOn(console, "log").mockImplementation(line => { lines.push(String(line)); });
  await program().root.parseAsync(["remote", "add", "vm", "--host", "vm"], { from: "user" });
  expect(lines[0]).toBe("Saved remote vm: Convoy 0.273.0 on vm at /opt/bin/convoy. Use --target vm.");
  expect(readRemotes(home)[0].command).toBe(command); log.mockRestore(); error.mockRestore();
});

it("does not save a target it cannot reach", async () => {
  mocks.version.mockRejectedValue(new Error("SSH to vm failed: Permission denied (publickey)."));
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await program().root.parseAsync(["remote", "add", "vm", "--host", "vm"], { from: "user" });
  expect(error).toHaveBeenCalledWith("SSH to vm failed: Permission denied (publickey). vm was not saved."); error.mockRestore();
  expect(readRemotes(home)).toEqual([]); expect(process.exitCode).toBe(1);
});

it("forwards non-protocol commands with their exact arguments", async () => {
  saveRemotes([{ name: "vm", host: "vm" }], home);
  mocks.forward.mockResolvedValue(3);
  const exit = vi.spyOn(process, "exit").mockImplementation(() => { throw new Error("exited"); });
  const { root, add } = program();
  await expect(root.parseAsync(["project", "add", "/srv/my repo", "--remote", "vm", "--reuse", "--profile-key", "a"], { from: "user" })).rejects.toThrow("exited");
  expect(mocks.forward).toHaveBeenCalledWith({ name: "vm", host: "vm" }, ["project", "add", "--profile-key", "a", "--reuse", "--", "/srv/my repo"]);
  expect(exit).toHaveBeenCalledWith(3); expect(add).not.toHaveBeenCalled(); exit.mockRestore();
});

it("runs protocol commands locally through the SSH bridge", async () => {
  saveRemotes([{ name: "vm", host: "vm" }], home);
  const { root, status } = program();
  await root.parseAsync(["service", "status", "--remote", "vm", "--json"], { from: "user" });
  expect(mocks.transport).toHaveBeenCalledOnce(); expect(status).toHaveBeenCalledOnce(); expect(mocks.forward).not.toHaveBeenCalled();
});

it("rejects combining a remote with a managed environment", async () => {
  saveRemotes([{ name: "vm", host: "vm" }], home);
  await expect(program().root.parseAsync(["project", "add", "x", "--remote", "vm", "--env", "demo"], { from: "user" })).rejects.toThrow("either --remote or --environment");
});

it("forwards root options given before the command", async () => {
  saveRemotes([{ name: "vm", host: "vm" }], home);
  mocks.forward.mockResolvedValue(0);
  const exit = vi.spyOn(process, "exit").mockImplementation(() => { throw new Error("exited"); });
  await expect(program().root.parseAsync(["--project", "intended", "project", "add", "/srv/repo", "--remote", "vm"], { from: "user" })).rejects.toThrow("exited");
  expect(mocks.forward).toHaveBeenCalledWith({ name: "vm", host: "vm" }, ["--project", "intended", "project", "add", "--", "/srv/repo"]);
  // The workspace names arrive as the project ones, once, so an older remote CLI knows them.
  await expect(program().root.parseAsync(["--workspace", "intended", "workspace", "add", "/srv/repo", "--remote", "vm"], { from: "user" })).rejects.toThrow("exited");
  expect(mocks.forward).toHaveBeenLastCalledWith({ name: "vm", host: "vm" }, ["--project", "intended", "project", "add", "--", "/srv/repo"]);
  exit.mockRestore();
});

it("matches protocol commands by whole names", async () => {
  saveRemotes([{ name: "vm", host: "vm" }], home);
  mocks.forward.mockResolvedValue(0);
  const exit = vi.spyOn(process, "exit").mockImplementation(() => { throw new Error("exited"); });
  await expect(program().root.parseAsync(["service", "statusline", "--remote", "vm"], { from: "user" })).rejects.toThrow("exited");
  expect(mocks.forward).toHaveBeenCalledOnce(); expect(mocks.transport).not.toHaveBeenCalled();
  exit.mockRestore();
});

it("keeps a target saved by another command during the SSH check", async () => {
  mocks.version.mockImplementation(async () => { saveRemotes([{ name: "other", host: "other" }], home); return { version: "0.108.0" }; });
  await program().root.parseAsync(["remote", "add", "vm", "--host", "vm"], { from: "user" });
  expect(readRemotes(home).map(remote => remote.name)).toEqual(["other", "vm"]);
});

// The test above saves another name, before the save starts (OS-2987).
it("refuses a name another command saved during the save's own access check", async () => {
  stubPlatform("win32");
  mocks.version.mockResolvedValue({ version: "0.108.0" });
  mocks.during = () => saveRemotes([{ name: "vm", host: "first" }], home);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await program().root.parseAsync(["remote", "add", "vm", "--host", "second"], { from: "user" });
  expect(readRemotes(home)).toEqual([{ name: "vm", host: "first" }]);
  expect(process.exitCode).toBe(1); expect(error).toHaveBeenCalledWith("vm is already saved, for first. Choose another name, or run convoy remote remove vm first.");
  error.mockRestore();
});

it("removes only the target it found, not one saved under its name since (OS-2987)", async () => {
  stubPlatform("win32");
  saveRemotes([{ name: "vm", host: "first" }], home);
  mocks.during = () => saveRemotes([{ name: "vm", host: "second" }], home);
  const error = vi.spyOn(console, "error").mockImplementation(() => {}), log = vi.spyOn(console, "log").mockImplementation(() => {});
  await program().root.parseAsync(["remote", "remove", "vm"], { from: "user" });
  expect(readRemotes(home)).toEqual([{ name: "vm", host: "second" }]);
  expect(process.exitCode).toBe(1); expect(log).not.toHaveBeenCalled();
  expect(error).toHaveBeenCalledWith("Remote vm changed while it was being removed. Check convoy remote list, then try again.");
  error.mockRestore(); log.mockRestore();
});

it("names the saved targets when the one to remove is unknown (OS-2981)", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await program().root.parseAsync(["remote", "remove", "old"], { from: "user" });
  saveRemotes([{ name: "vm", host: "vm" }], home);
  await program().root.parseAsync(["remote", "remove", "old"], { from: "user" });
  expect(error.mock.calls.flat()).toEqual(["No saved remote named old. None are saved. Add one with convoy remote add <name> --host <ssh-destination>.", "No saved remote named old. Saved: vm."]);
  expect(process.exitCode).toBe(1); error.mockRestore();
});

it("says which machine the mode question is about, in a terminal only (OS-2981)", async () => {
  mocks.version.mockResolvedValue({ version: "0.273.0" }); mocks.forward.mockResolvedValue(0);
  const tty = [process.stdin.isTTY, process.stdout.isTTY];
  process.stdin.isTTY = process.stdout.isTTY = true;
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try { await program().root.parseAsync(["remote", "add", "vm", "--host", "vm"], { from: "user" }); }
  finally { [process.stdin.isTTY, process.stdout.isTTY] = tty; }
  expect(log.mock.calls.flat()).toEqual([expect.stringContaining("Saved remote vm"),
    "If vm asks how to separate projects, the answer applies to vm, not to this computer.", "Next: open vm in convoy tui."]);
  expect(mocks.forward).toHaveBeenCalledWith({ name: "vm", host: "vm" }, ["service", "mode"], undefined, true);
  log.mockRestore();
});

it("rejects a relative remote command", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await program().root.parseAsync(["remote", "add", "vm", "--host", "vm", "--command", "bin/convoy"], { from: "user" });
  error.mockRestore();
  expect(process.exitCode).toBe(1); expect(mocks.version).not.toHaveBeenCalled();
});

it("runs keys on the host against the remote's service, never forwarding the secret input (OS-2020)", async () => {
  saveRemotes([{ name: "vm", host: "dev@vm" }], home);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const { root, keys } = program();
  await root.parseAsync(["keys", "rotate", "work", "--stdin", "--remote", "vm"], { from: "user" });
  expect(keys).toHaveBeenCalledOnce(); expect(mocks.forward).not.toHaveBeenCalled(); expect(mocks.transport).toHaveBeenCalledOnce();
  expect(targetRemote()).toEqual({ name: "vm", host: "dev@vm" });
  expect(error).toHaveBeenCalledWith(expect.stringContaining("dev@vm")); error.mockRestore();
});

// Managed environment records are POSIX state; Windows refuses managed Docker.
const posix = it.skipIf(process.platform === "win32");
function saveEnvironmentNamed(name: string) {
  saveEnvironment(environmentDirectory(name, home), { schema: 1, name, owner: "00000000-0000-4000-8000-000000000000", daemon: "engine", version: "0.119.0", deployment: "", domains: "" });
}

it("routes --target to a saved remote and does not forward it (OS-2215)", async () => {
  saveRemotes([{ name: "vm", host: "vm" }], home);
  mocks.forward.mockResolvedValue(0);
  const exit = vi.spyOn(process, "exit").mockImplementation(() => { throw new Error("exited"); });
  await expect(program().root.parseAsync(["project", "add", "/srv/repo", "--target", "vm"], { from: "user" })).rejects.toThrow("exited");
  expect(mocks.forward).toHaveBeenCalledWith({ name: "vm", host: "vm" }, ["project", "add", "--", "/srv/repo"]);
  exit.mockRestore();
});

posix("routes --target to a managed environment as --environment (OS-2215)", async () => {
  saveEnvironmentNamed("demo");
  const { root, status } = program();
  await root.parseAsync(["service", "status", "--target", "demo"], { from: "user" });
  expect(status.mock.calls[0][0]).toMatchObject({ environment: "demo" });
  expect(mocks.transport).not.toHaveBeenCalled(); expect(mocks.forward).not.toHaveBeenCalled();
});

posix("rejects a --target name used by both lists, naming the explicit flags (OS-2215)", async () => {
  saveRemotes([{ name: "demo", host: "vm" }], home); saveEnvironmentNamed("demo");
  await expect(program().root.parseAsync(["service", "status", "--target", "demo"], { from: "user" })).rejects.toThrow("Use --env demo or --remote demo");
});

it("rejects an unknown --target and --target with another target flag (OS-2215)", async () => {
  await expect(program().root.parseAsync(["service", "status", "--target", "nope"], { from: "user" })).rejects.toThrow("No environment or remote named nope");
  saveRemotes([{ name: "vm", host: "vm" }], home);
  await expect(program().root.parseAsync(["project", "add", "x", "--target", "vm", "--remote", "vm"], { from: "user" })).rejects.toThrow("one of --target");
});

posix("refuses a remote name already used by a managed environment (OS-2215)", async () => {
  saveEnvironmentNamed("demo");
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await program().root.parseAsync(["remote", "add", "demo", "--host", "vm"], { from: "user" });
  expect(error).toHaveBeenCalledWith(expect.stringContaining("Environment demo already uses this name")); error.mockRestore();
  expect(readRemotes(home)).toEqual([]); expect(mocks.version).not.toHaveBeenCalled();
});

it("sets the mode on the remote over ssh after saving it", async () => {
  mocks.version.mockResolvedValue({ version: "0.140.0", command: "/opt/convoy/node_modules/.bin/convoy" });
  mocks.forward.mockResolvedValue(0);
  vi.spyOn(console, "log").mockImplementation(() => {});
  await program().root.parseAsync(["remote", "add", "vm", "--host", "vm", "--mode", "isolated"], { from: "user" });
  const saved = { name: "vm", host: "vm", command: "/opt/convoy/node_modules/.bin/convoy" };
  expect(readRemotes(home)).toEqual([saved]);
  expect(mocks.forward).toHaveBeenCalledWith(saved, ["service", "mode", "--mode", "isolated"], undefined, true);
  vi.mocked(console.log).mockRestore();
});

it("keeps the remote and fails when its mode setup fails", async () => {
  mocks.version.mockResolvedValue({ version: "0.140.0" });
  mocks.forward.mockResolvedValue(1);
  vi.spyOn(console, "log").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await program().root.parseAsync(["remote", "add", "vm", "--host", "vm", "--mode", "isolated"], { from: "user" });
  expect(readRemotes(home)).toEqual([{ name: "vm", host: "vm" }]);
  expect(error).toHaveBeenCalledWith(expect.stringContaining("convoy service mode --remote vm")); expect(process.exitCode).toBe(1);
  error.mockRestore(); vi.mocked(console.log).mockRestore();
});

it("skips the mode without a terminal or --mode, and fails an explicit --mode on a remote CLI that predates it", async () => {
  mocks.version.mockResolvedValue({ version: "0.140.0" });
  await program().root.parseAsync(["remote", "add", "vm", "--host", "vm"], { from: "user" });
  expect(mocks.forward).not.toHaveBeenCalled();
  mocks.version.mockResolvedValue({ version: "0.139.0" });
  vi.spyOn(console, "log").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await program().root.parseAsync(["remote", "add", "old", "--host", "old", "--mode", "isolated"], { from: "user" });
  expect(mocks.forward).not.toHaveBeenCalled();
  expect(readRemotes(home).map(remote => remote.name)).toEqual(["vm", "old"]);
  expect(error).toHaveBeenCalledWith(expect.stringContaining("predates --mode")); expect(process.exitCode).toBe(1);
  error.mockRestore(); vi.mocked(console.log).mockRestore();
});
