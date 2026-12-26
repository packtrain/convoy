// Runs whole in the required Windows CI step; resolution.test.ts still has POSIX-only cases (OS-2982).
import { Command } from "commander";
import { homedir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import { saveLocalEnvironment } from "./paths.js";
import { refuseSavedOnWindows, windowsRefusal } from "./resolution.js";
import { stubPlatform } from "../../__tests__/test-helpers.js";

describe("Windows refusals (OS-2982)", () => {
  // The real option names; the hook order is covered in command.test.ts.
  const action = (argv: string[]) => {
    const program = new Command().exitOverride().option("--isolated");
    let reached: Command | undefined;
    const leaf = (command: Command) => command.option("--env, --environment <name>").option("--mode <mode>").option("--target <name>").action((...args: unknown[]) => { reached = args.at(-1) as Command; });
    for (const name of ["run", "attach", "connect"]) leaf(program.command(name).argument("[folder]"));
    for (const [root, subs] of [["environment", ["enroll", "unenroll", "list", "status", "enrollment"]], ["remote", ["add"]], ["project", ["add", "list"]]] as const) {
      const parent = program.command(root);
      if (root === "environment") parent.alias("env");
      for (const sub of subs) leaf(parent.command(sub).argument("[name]"));
    }
    program.parse(argv, { from: "user" });
    return reached!;
  };
  it.each([[["run"], "convoy run"], [["env", "status"], "managed Docker"], [["environment", "enrollment"], "managed Docker"],
    [["environment", "enroll", "--env", "demo"], "managed Docker"], [["attach", "--environment", "demo"], "managed Docker"],
    [["attach", "--env", ""], "managed Docker"], [["environment", "enroll", "--environment="], "managed Docker"],
    [["--isolated", "connect"], "--isolated"], [["project", "add", "--mode", "isolated"], "Isolated mode"],
    [["env", "unenroll", "--env", "demo"], "managed Docker"], [["project", "add", "--env", "demo"], "managed Docker"]])("refuses %j", (argv, message) => {
    expect(windowsRefusal(action(argv), "win32")).toContain(message);
    expect(windowsRefusal(action(argv), "linux")).toBeUndefined();
  });
  it.each([[["environment", "enroll"]], [["env", "unenroll"]], [["env", "list"]], [["remote", "add", "vm", "--mode", "isolated"]], [["project", "list"]], [["connect"]],
    // OS-2782: shared registrations run in the Windows service once config.toml passes its check.
    [["project", "add", "--mode", "shared"]], [["project", "add"]]])("allows %j", argv => {
    expect(windowsRefusal(action(argv), "win32")).toBeUndefined();
  });

  it("refuses a saved sandbox and a registration, only on Windows", () => {
    const registration = { identity: "a".repeat(64), organization_id: "org" };
    expect(() => refuseSavedOnWindows({ isolated: true }, undefined, "win32")).toThrow("isolated sandbox");
    expect(() => refuseSavedOnWindows(undefined, true, "win32")).toThrow("isolated sandbox");
    expect(() => refuseSavedOnWindows({ project_isolation: registration }, undefined, "win32")).toThrow("isolated project registration");
    expect(() => refuseSavedOnWindows({}, undefined, "win32")).not.toThrow();
    expect(() => refuseSavedOnWindows({ isolated: true, project_isolation: registration }, true, "linux")).not.toThrow();
  });

  // Sign-in reads only the profile; an isolated machine record refuses where enrollments are read (paths-windows.test.ts).
  it.skipIf(process.platform === "win32")("ignores the machine record", () => {
    saveLocalEnvironment(homedir(), { schema: 1, mode: "isolated" });
    expect(() => refuseSavedOnWindows({}, undefined, "win32")).not.toThrow();
  });
});

describe("the real command tree on Windows (OS-2982)", () => {
  it.each([["run"], ["env", "status", "--env", "demo"], ["environment", "enroll", "--env", "demo"], ["attach", "--env", "demo"], ["tui", "--env", "demo"], ["tui", "--package", "cli.tgz"], ["tui", "--package="], ["tui", "--package", ""],
    ["service", "start", "--env", "demo"], ["keys", "status", "--env", "demo"], ["--isolated", "connect"], ["connect", "--isolated"], ["project", "add", ".", "--mode", "isolated"],
    ["environment", "unenroll", "--env", "demo"], ["project", "add", ".", "--env", "demo"]])("refuses %j before its action", async (...argv) => {
    stubPlatform("win32");
    vi.resetModules(); // registerCommands extends module-level command singletons
    const { registerCommands } = await import("../../cli.js");
    const program = new Command().exitOverride().configureOutput({ writeErr: () => {} }).option("--isolated").action(() => { throw new Error("reached"); });
    registerCommands(program);
    await expect(program.parseAsync(argv, { from: "user" })).rejects.toThrow("unsupported on Windows");
  }, 60_000); // a cold import of the whole CLI
});
