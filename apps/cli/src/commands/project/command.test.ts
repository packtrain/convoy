import { expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ shell: vi.fn(), check: vi.fn(), setup: vi.fn(), concurrency: vi.fn(), locate: vi.fn(), recreate: vi.fn(), disconnect: vi.fn(), confirm: vi.fn(), broken: vi.fn(), desktop: vi.fn() }));
vi.mock("@inquirer/prompts", () => ({ confirm: mocks.confirm }));
vi.mock("../environment/setup-entrypoint.js", () => { mocks.setup(); return {}; });
vi.mock("./workflow.js", () => ({ addProject: vi.fn(), listProjects: vi.fn(), removeProject: vi.fn(), checkProject: mocks.check, openProjectShell: mocks.shell, setProjectConcurrency: mocks.concurrency, locateProject: mocks.locate, recreateProject: mocks.recreate, disconnectProject: mocks.disconnect, reconnectProject: vi.fn(), requireBrokenProject: mocks.broken, requireWorkspace: mocks.desktop }));
vi.mock("../../cli.js", () => ({ addGlobalOptions: (value: unknown) => value }));
vi.mock("../environment/index.js", () => ({ targetEnvironment: () => undefined, targetCommands: {} }));
import { projectCommand } from "./command.js";

it("opens the shell through the workflow, which checks the confirmed identity", async () => {
  const command = projectCommand.exitOverride().configureOutput({ writeErr: () => {} });
  await command.parseAsync(["shell", "a", "--expected-identity", "confirmed", "--login", "codex"], { from: "user" });
  expect(mocks.shell).toHaveBeenCalledWith("a", "confirmed", undefined, "codex");
});

it("prints a checklist and fails on a failed check, but JSON always exits 0", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const command = projectCommand.exitOverride().configureOutput({ writeErr: () => {} });
  mocks.check.mockResolvedValue({ profile: "a", checks: [{ id: "sandbox", status: "pass", label: "Sandbox boundary" },
    { id: "codex-login", status: "fail", label: "Codex logged in", fix: "Run project login a --runtime codex." }] });
  try {
    await command.parseAsync(["check", "a"], { from: "user" });
    expect(log.mock.calls.map(([line]) => line)).toEqual(["Project a", "✓ Sandbox boundary", "✗ Codex logged in. Run project login a --runtime codex."]);
    expect(process.exitCode).toBe(1);
    process.exitCode = 0; log.mockClear();
    await command.parseAsync(["check", "a", "--json"], { from: "user" });
    expect(JSON.parse(String(log.mock.calls[0][0]))).toMatchObject({ profile: "a" });
    expect(process.exitCode).toBe(0);
  } finally { log.mockRestore(); process.exitCode = 0; }
});

it("runs guided setup from stdin through a hidden command", async () => {
  await projectCommand.exitOverride().parseAsync(["setup"], { from: "user" });
  expect(mocks.setup).toHaveBeenCalledOnce();
  expect(projectCommand.helpInformation()).not.toContain("setup");
});

it("parses --concurrency as 1-50 or default and passes --interrupt (OS-2612)", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const command = projectCommand.exitOverride().configureOutput({ writeErr: () => {} });
  mocks.concurrency.mockResolvedValue("Saved.");
  try {
    await command.parseAsync(["set", "a", "--concurrency", "default"], { from: "user" });
    await command.parseAsync(["set", "a", "--concurrency", "7", "--interrupt"], { from: "user" });
    expect(mocks.concurrency.mock.calls).toEqual([["a", null, false, true], ["a", 7, true, true]]);
    command.commands.find(sub => sub.name() === "set")!.exitOverride().configureOutput({ writeErr: () => {} });
    for (const value of ["0", "51", "2.5", "1e1"]) await expect(command.parseAsync(["set", "a", "--concurrency", value], { from: "user" })).rejects.toThrow("1 to 50");
    expect(mocks.concurrency).toHaveBeenCalledTimes(2);
  } finally { log.mockRestore(); }
});

// Closest is the concurrency test, whose command never asks. Not a terminal here, so only the flag confirms (OS-3358).
it("changes a project's folder or connection only once it is confirmed, and an unrecognized folder needs its own flag", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {}), error = vi.spyOn(console, "error").mockImplementation(() => {});
  const terminal = process.stdin.isTTY, tty = vi.fn(() => false);
  Object.defineProperty(process.stdin, "isTTY", { configurable: true, get: tty });
  const run = (...args: string[]) => projectCommand.exitOverride().parseAsync(args, { from: "user" });
  const found = { folder: "/new", same: false, identity: "7:7" };
  mocks.locate.mockImplementation(async (_key, _folder, confirmed) => ({ ...found, saved: confirmed !== undefined }));
  mocks.recreate.mockResolvedValue({ folder: "/empty" });
  const project = { folder: "/old", profile: { disconnected: false } };
  mocks.desktop.mockReturnValue(project);
  try {
    await run("locate", "a", "/new", "--yes"); await run("recreate", "a"); await run("disconnect", "a");
    expect(error).toHaveBeenCalledTimes(3);
    expect([mocks.locate.mock.calls, mocks.recreate.mock.calls, mocks.disconnect.mock.calls]).toEqual([[["a", "/new"]], [], []]);
    await run("locate", "a", "/new", "--different-folder");
    expect(mocks.locate).toHaveBeenLastCalledWith("a", "/new", "7:7");
    found.same = true;
    await run("locate", "a", "/new", "--yes"); await run("recreate", "a", "--yes"); await run("disconnect", "a", "--yes");
    expect(mocks.locate).toHaveBeenLastCalledWith("a", "/new", "7:7");
    expect([mocks.recreate.mock.calls, mocks.disconnect.mock.calls]).toEqual([[["a"]], [["a"]]]);
    expect(error).toHaveBeenCalledTimes(3);
    // A working folder changes only from the path the user saw (OS-3415).
    await run("change-folder", "a", "/new"); expect(mocks.locate).toHaveBeenLastCalledWith("a", "/new", undefined, undefined, "/old");
    await run("change-folder", "a", "/new", "--yes"); expect(mocks.locate).toHaveBeenLastCalledWith("a", "/new", "7:7", undefined, "/old");
    expect(error).toHaveBeenCalledTimes(4); error.mockClear();
    // A repair doesn't reconnect a project, so it promises no resumed work then.
    expect(log.mock.calls.filter(([line]) => /resumes/.test(line))).toHaveLength(4);
    project.profile.disconnected = true; log.mockClear();
    await run("locate", "a", "/new", "--yes"); await run("recreate", "a", "--yes");
    expect(log.mock.calls).toEqual([[expect.stringMatching(/until you reconnect/)], [expect.stringMatching(/until you reconnect/)]]);

    // In a terminal, "no" is an answer and not an error, and nothing is asked about a project that can't change.
    process.exitCode = 0; tty.mockReturnValue(true); mocks.confirm.mockResolvedValue(false);
    await run("recreate", "a"); await run("disconnect", "a");
    expect([log.mock.calls.slice(-2), process.exitCode, mocks.confirm.mock.calls.length]).toEqual([[["Nothing changed."], ["Nothing changed."]], 0, 2]);
    mocks.broken.mockImplementation(() => { throw new Error("in place"); }); mocks.desktop.mockImplementation(() => { throw new Error("unknown"); });
    await run("recreate", "a"); await run("disconnect", "a");
    expect([mocks.confirm.mock.calls.length, error.mock.calls.slice(-2)]).toEqual([2, [["in place"], ["unknown"]]]);
    expect([mocks.recreate.mock.calls.length, mocks.disconnect.mock.calls.length]).toEqual([2, 1]);
  } finally { log.mockRestore(); error.mockRestore(); Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: terminal }); process.exitCode = 0; }
});
