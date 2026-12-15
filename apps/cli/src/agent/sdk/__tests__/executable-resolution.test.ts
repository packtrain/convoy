import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { npmCmdShim, stubPlatform, writeNodeCommand } from "../../../__tests__/test-helpers.js";
import { findCommand, resolveExecutable } from "../adapters/executable-resolution.js";
import { detectCodex } from "../../runtimes/codex/detect.js";

// No resolver test existed; executable discovery for every runtime routes through here (OS-2780).
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "resolve-"));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

function file(relative: string, content = ""): string {
  const target = join(dir, ...relative.split("/"));
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, content, { mode: 0o755 });
  return target;
}

describe("resolveExecutable on Windows", () => {
  beforeEach(() => stubPlatform("win32"));

  it("runs an npm shim's script with Node, never the batch file", async () => {
    const script = file("node_modules/@openai/codex/bin/codex.js");
    const shim = file("codex.cmd", npmCmdShim("node_modules\\@openai\\codex\\bin\\codex.js"));
    vi.stubEnv("PATH", dir);

    await expect(resolveExecutable("codex")).resolves.toEqual({ command: process.execPath, args: [script], source: "path" });
    await expect(resolveExecutable("codex", { executablePath: shim })).resolves.toEqual({ command: process.execPath, args: [script], source: "configured" });
  });

  it("prefers the node.exe an npm prefix ships beside the shim", async () => {
    const node = file("node.exe");
    const script = file("node_modules/x/cli.js");
    file("codex.cmd", npmCmdShim("node_modules\\x\\cli.js"));
    vi.stubEnv("PATH", dir);

    await expect(resolveExecutable("codex")).resolves.toMatchObject({ command: node, args: [script] });
  });

  it("reads the shim's target verbatim, double spaces included (CR2 #8)", async () => {
    const exe = file("node_modules/agent/bin/my  bin.exe");
    file("node_modules/agent/bin/my bin.exe");
    file("agent.cmd", `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\agent\\bin\\my  bin.exe"   %*\r\n`);
    vi.stubEnv("PATH", dir);

    await expect(findCommand("agent")).resolves.toEqual({ command: exe, args: [] });
  });

  it("runs the native executable an npm shim wraps", async () => {
    const exe = file("node_modules/agent/bin/agent.exe");
    file("agent.cmd", `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\agent\\bin\\agent.exe"   %*\r\n`);
    vi.stubEnv("PATH", dir);

    await expect(resolveExecutable("cursor", { commandCandidates: ["agent"] })).resolves.toEqual({ command: exe, args: [], source: "path" });
  });

  it("skips the extensionless shell script npm writes beside the shim", async () => {
    file("first/codex", "#!/bin/sh\nexec node codex.js \"$@\"\n");
    const exe = file("second/codex.exe");
    vi.stubEnv("PATH", `${join(dir, "first")};${join(dir, "second")}`);

    await expect(resolveExecutable("codex")).resolves.toEqual({ command: exe, args: [], source: "path" });
  });

  it("refuses an override it can't spawn instead of silently using PATH (CR1 #12)", async () => {
    const script = file("override/codex", "#!/bin/sh\n");
    file("path/codex.exe");
    vi.stubEnv("PATH", join(dir, "path"));

    await expect(resolveExecutable("codex", { executablePath: script })).rejects.toThrow(/override.*native \.exe/s);
  });

  // Detection reports any error as "not installed", so the reason must reach the connect output (CR2 #6).
  it("prints the refused override once, through Codex detection", async () => {
    const script = file("override/codex", "#!/bin/sh\n");
    vi.stubEnv("PATH", join(dir, "path"));
    vi.stubEnv("CONVOY_CODEX_EXECUTABLE", script);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(detectCodex()).resolves.toBeNull();
    await expect(detectCodex()).resolves.toBeNull();
    expect(warn.mock.calls.map(([message]) => String(message))).toEqual([expect.stringMatching(/override.*can't run without a shell/)]);
  });

  // A relative override or PATH entry must not run a script relative to the thread's folder (CR1 #2).
  it("binds a relative override and PATH entry to absolute paths", async () => {
    const script = file("tools/node_modules/x/cli.js");
    file("tools/codex.cmd", npmCmdShim("node_modules\\x\\cli.js"));
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    vi.stubEnv("PATH", "tools");

    await expect(resolveExecutable("codex", { executablePath: join("tools", "codex.cmd") })).resolves.toEqual({ command: process.execPath, args: [script], source: "configured" });
    await expect(resolveExecutable("codex")).resolves.toEqual({ command: process.execPath, args: [script], source: "path" });
  });

  it("refuses a wrapper it does not recognize, with guidance, instead of evaluating it", async () => {
    file("codex.cmd", "@echo off\r\ncall %~dp0\\setup.bat\r\nnode \"%~dp0\\codex.js\" %*\r\n");
    vi.stubEnv("PATH", dir);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(resolveExecutable("codex")).rejects.toThrow(/codex\.cmd is not an npm command shim.*native \.exe/s);
    await expect(findCommand("codex")).rejects.toThrow(/not an npm command shim/);
    // Detection swallows the error, so the refusal is printed once where connect shows it (CR1 #5).
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toMatch(/codex\.cmd is not an npm command shim/);
  });

  it.each([
    ["commented-out npm lines before a real command", '@ECHO off\r\nREM SET "_prog=node"\r\nREM "%_prog%"  "%dp0%\\unused.js" %*\r\ncall setup.cmd %*\r\n'],
    ["an npm shim with an added line", npmCmdShim("unused.js").replace("SETLOCAL\r\n", "SETLOCAL\r\nset HTTPS_PROXY=http://proxy\r\n")],
  ])("refuses %s: only npm's whole template counts (CR1 #10)", async (_label, text) => {
    file("unused.js");
    file("codex.cmd", text);
    vi.stubEnv("PATH", dir);
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(findCommand("codex")).rejects.toThrow(/not an npm command shim/);
  });

  it("refuses an npm shim whose program is not Node", async () => {
    file("tool.cmd", npmCmdShim("tool.sh").replace('SET "_prog=node"', 'SET "_prog=bash"'));
    file("tool.sh");
    vi.stubEnv("PATH", dir);

    await expect(findCommand("tool")).rejects.toThrow(/not an npm command shim/);
  });

  it("keeps configured, bundled, then PATH precedence", async () => {
    const configured = file("configured/codex.exe"), bundled = file("bundled/codex.exe");
    file("path/codex.exe");
    vi.stubEnv("PATH", join(dir, "path"));

    await expect(resolveExecutable("codex", { executablePath: configured, bundledBinaryPath: bundled })).resolves.toMatchObject({ command: configured, source: "configured" });
    await expect(resolveExecutable("codex", { executablePath: join(dir, "missing.exe"), bundledBinaryPath: bundled })).resolves.toMatchObject({ command: bundled, source: "bundled" });
    await expect(resolveExecutable("codex", { executablePath: join(dir, "missing.exe") })).resolves.toMatchObject({ command: join(dir, "path", "codex.exe"), source: "path" });
  });
});

describe("resolveExecutable on POSIX", () => {
  it.skipIf(process.platform === "win32")("runs the file itself, with no argv prefix", async () => {
    const codex = file("codex", "#!/bin/sh\n");
    vi.stubEnv("PATH", dir);

    await expect(resolveExecutable("codex")).resolves.toEqual({ command: codex, args: [], source: "path" });
  });
});

describe("a resolved command runs", () => {
  it("passes spaces, Unicode and shell metacharacters as literal arguments", async () => {
    const folder = join(dir, "ünï 日本 a%PATH%b^c&d!e");
    mkdirSync(folder);
    writeNodeCommand(folder, "probe", "console.log(JSON.stringify(process.argv.slice(2)));");
    vi.stubEnv("PATH", `${folder}${delimiter}${process.env.PATH}`);
    const args = ["a b", "x&y|z", "c^d", "%PATH%", "ü日", "\"quoted\"", "trailing\\"];

    const resolved = (await findCommand("probe"))!;
    const output = execFileSync(resolved.command, [...resolved.args, ...args], { encoding: "utf8" });

    expect(JSON.parse(output)).toEqual(args);
  });
});
