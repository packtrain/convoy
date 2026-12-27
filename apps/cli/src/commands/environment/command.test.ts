import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubPlatform } from "../../__tests__/test-helpers.js";
const mocks = vi.hoisted(() => ({ open: vi.fn(), load: vi.fn(), run: vi.fn(), operation: vi.fn(), save: vi.fn(), forward: vi.fn() }));
vi.mock("../remote/ssh.js", () => ({ sshForward: mocks.forward, sshBridge: vi.fn(), remoteVersion: vi.fn() }));
// Saved remotes on a Windows host are slice 12 (OS-2987); here only the hook order matters.
vi.mock("../remote/paths.js", () => ({ readRemote: (name: string) => ({ name, host: "dev@vm" }), readRemotes: () => [{ name: "vm", host: "dev@vm" }] }));
vi.mock("../service/client.js", () => ({ configureServiceTransport: vi.fn(), ServiceClient: { open: mocks.open } }));
vi.mock("./docker.js", () => ({ bridge: vi.fn() }));
vi.mock("./workflow.js", () => ({ loadEnvironment: mocks.load, runEnvironment: mocks.run, EnvironmentController: class { operation = mocks.operation; } }));
vi.mock("./paths.js", () => ({ environmentDirectory: () => "/state", readEnvironment: () => ({ name: "demo" }), saveEnvironment: mocks.save, withEnvironmentLock: (_: string, action: () => Promise<unknown>) => action(), environmentExists: (name: string) => name === "demo" }));
import { registerEnvironmentCommands } from "./command.js";
import { registerRemoteCommands } from "../remote/command.js";
import { disableConnectEvents, emitConnectEvent } from "../../lib/connect-events.js";

// Docker environments run on Linux and macOS hosts; the Windows refusals have their own block.
beforeEach(() => stubPlatform("linux"));

describe("on Windows (OS-2982)", () => {
  const reached = vi.fn();
  beforeEach(() => { reached.mockClear(); stubPlatform("win32"); });
  afterEach(() => vi.restoreAllMocks());
  // The real hooks in the real order: remote first, then the Windows gate, then Docker.
  const program = () => {
    const root = new Command().exitOverride().configureOutput({ writeErr: () => {} }).option("--isolated");
    root.command("connect").option("--isolated").option("--json").action(reached);
    root.command("project").command("add [folder]").option("--mode <mode>").action(reached);
    root.command("attach").action(reached);
    root.command("tui").option("--env, --environment <name>").action(reached);
    registerRemoteCommands(root); registerEnvironmentCommands(root);
    return root;
  };

  it.each([["run"], ["run", "--env", "demo", "--no-attach"], ["env", "status", "--env", "demo"], ["environment", "rebuild", "--environment", "demo"],
    ["environment", "enroll", "--env", "demo"], ["attach", "--env", "demo"], ["attach", "--target", "demo"], ["tui", "--env", "demo"],
    ["--isolated", "connect"], ["connect", "--isolated"], ["project", "add", "--mode", "isolated"]])("refuses %j before any side effect", async (...args) => {
    await expect(program().parseAsync(args, { from: "user" })).rejects.toThrow("unsupported on Windows");
    for (const mock of [reached, mocks.run, mocks.load, mocks.operation, mocks.open]) expect(mock).not.toHaveBeenCalled();
  });

  it("turns on connect's JSON events first, so a supervisor still gets the failure", async () => {
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      await expect(program().parseAsync(["connect", "--isolated", "--json"], { from: "user" })).rejects.toThrow("unsupported on Windows");
      emitConnectEvent({ event: "status", status: "failed", message: "refused" }); // what bin/convoy.ts does with the error
      expect(write).toHaveBeenCalledWith(expect.stringContaining('"status":"failed"'));
    } finally { disableConnectEvents(); }
  });

  it("keeps foreground commands and Linux remotes, isolated mode included", async () => {
    // A shared local registration too (OS-2782); a Linux remote's is forwarded below.
    for (const args of [["connect"], ["attach"], ["project", "add", "--mode", "shared"]]) await program().parseAsync(args, { from: "user" });
    expect(reached).toHaveBeenCalledTimes(3);
    mocks.forward.mockResolvedValue(0);
    vi.spyOn(process, "exit").mockImplementation(code => { throw new Error(`exit ${code}`); });
    await expect(program().parseAsync(["project", "add", "/srv/app", "--remote", "vm", "--mode", "isolated"], { from: "user" })).rejects.toThrow("exit 0");
    expect(mocks.forward).toHaveBeenCalledOnce();
  });
});
it("does not require a live service handshake to inspect retained operational logs", async () => {
  mocks.load.mockResolvedValue({ name: "demo" }); mocks.open.mockRejectedValue(new Error("Service unavailable"));
  const command = new Command(); const logs = vi.fn();
  command.command("service").command("logs").action(logs);
  registerEnvironmentCommands(command);
  await command.parseAsync(["service", "logs", "--environment", "demo"], { from: "user" });
  expect(logs).toHaveBeenCalledOnce(); expect(mocks.open).not.toHaveBeenCalled();
});

it.each(["environment", "env"])("accepts %s status with --env as the required environment", async (name) => {
  const program = new Command().exitOverride();
  registerEnvironmentCommands(program);
  const status = program.commands.find(c => c.name() === "environment")!.commands.find(c => c.name() === "status")!;
  const action = vi.fn();
  status.action(action);
  await program.parseAsync([name, "status", "--env", "demo"], { from: "user" });
  expect(action.mock.calls[0][0].environment).toBe("demo");
});

it("accepts both option spellings on run and every target command", () => {
  for (const flag of ["--environment", "--env"]) {
    const program = new Command();
    for (const name of ["attach", "service", "project", "keys"]) {
      program.command(name).command("child").command("nested");
    }
    registerEnvironmentCommands(program);
    const visit = (command: Command) => {
      // Enrollment transport and Desktop always run on the local machine; `list` asks Convoy about a project's environments.
      if (!["environment", "enrollment", "desktop", "list"].includes(command.name())) {
        expect(command.parseOptions([flag, "demo"]).unknown).toEqual([]);
        expect(command.opts().environment).toBe("demo");
        expect(command.opts()).not.toHaveProperty("env");
      }
      command.commands.forEach(visit);
    };
    program.commands.forEach(visit);
  }
});

it("accepts a local package without a published version", async () => {
  const program = new Command().exitOverride().configureOutput({ writeErr: () => {} });
  registerEnvironmentCommands(program);
  const update = program.commands.find(c => c.name() === "environment")!.commands.find(c => c.name() === "update")!;
  const action = vi.fn(); update.action(action);
  await program.parseAsync(["env", "update", "--env", "test", "--package", "/tmp/local package.tgz", "--interrupt"], { from: "user" });
  expect(action.mock.calls[0][0]).toMatchObject({ package: "/tmp/local package.tgz", interrupt: true });
});

it("leaves targeted keys rules to the keys command, so --env accepts an Anthropic key like --remote (OS-2020)", async () => {
  mocks.load.mockResolvedValue({ name: "demo" });
  mocks.open.mockResolvedValue({ hello: { capabilities: ["host-cli-v1"] }, close: vi.fn() });
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const command = new Command(); const add = vi.fn();
  command.command("keys").command("add <name>").option("--provider <provider>").option("--auth <mode>").action(add);
  registerEnvironmentCommands(command);
  await command.parseAsync(["keys", "add", "work", "--provider", "anthropic", "--auth", "api-key", "--env", "demo"], { from: "user" });
  expect(add).toHaveBeenCalledOnce(); error.mockRestore();
});

it("passes --mode and repeated --mount to run", async () => {
  mocks.run.mockResolvedValue({ name: "demo" }); mocks.operation.mockResolvedValue({});
  vi.spyOn(console, "log").mockImplementation(() => {}); vi.spyOn(console, "error").mockImplementation(() => {});
  const program = new Command().exitOverride().configureOutput({ writeErr: () => {} });
  registerEnvironmentCommands(program);
  await program.parseAsync(["run", "--env", "demo", "--mode", "shared", "--mount", "/a", "--mount", "/b", "--no-attach"], { from: "user" });
  expect(mocks.run).toHaveBeenCalledWith("demo", expect.objectContaining({ mode: "shared", mounts: ["/a", "/b"] }));
});

it.each([[["--mount", "/a", "--mount", "/b"], ["/a", "/b"]], [["--no-mounts"], []], [[], undefined]])("rebuild %j replaces, clears or keeps the mounts", async (flags, mounts) => {
  mocks.operation.mockReset().mockResolvedValue({}); vi.spyOn(console, "log").mockImplementation(() => {});
  const program = new Command().exitOverride();
  registerEnvironmentCommands(program);
  await program.parseAsync(["env", "rebuild", "--env", "demo", "--interrupt", ...flags], { from: "user" });
  expect(mocks.operation.mock.calls[0][2].mounts).toEqual(mounts);
});

it("rebuild refuses --mount with --no-mounts", async () => {
  mocks.operation.mockReset(); const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const program = new Command().exitOverride();
  registerEnvironmentCommands(program);
  await program.parseAsync(["env", "rebuild", "--env", "demo", "--interrupt", "--mount", "/a", "--no-mounts"], { from: "user" });
  expect(error).toHaveBeenCalledWith(expect.stringContaining("--no-mounts"));
  expect(mocks.operation).not.toHaveBeenCalled();
  process.exitCode = 0;
});

it("saves the record after a failed rebuild, so it describes the container that now exists (round 1 #3)", async () => {
  mocks.save.mockReset(); vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.operation.mockReset().mockImplementation(async (environment: { mounts?: string[] }) => { environment.mounts = ["/b"]; throw new Error("start failed"); });
  const program = new Command().exitOverride();
  registerEnvironmentCommands(program);
  await program.parseAsync(["env", "rebuild", "--env", "demo", "--interrupt", "--mount", "/b"], { from: "user" });
  expect(mocks.save).toHaveBeenCalledWith("/state", expect.objectContaining({ mounts: ["/b"] }));
  process.exitCode = 0;
});

// A bad token fails before Docker is consulted for the managed target (CR round 3 #6).
it.each(["", "nodot"])("enroll --env refuses token %j before loading the environment", async (token) => {
  mocks.load.mockClear();
  const program = new Command();
  registerEnvironmentCommands(program);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await program.parseAsync(["environment", "enroll", "--env", "demo", "--token", token], { from: "user" });
    expect(error).toHaveBeenCalledWith(expect.stringContaining("not an enrollment token"));
    expect(mocks.load).not.toHaveBeenCalled();
  } finally { error.mockRestore(); process.exitCode = undefined; }
});
