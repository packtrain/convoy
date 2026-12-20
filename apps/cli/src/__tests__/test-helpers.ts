import { onTestFinished } from "vitest";
import { randomBytes } from "node:crypto";
import { connect, type Server } from "node:net";
import { delimiter, join } from "node:path";
import type { Duplex } from "node:stream";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

/** PATH with `directory` first; throws unless each fake resolves there, so a broken fake never runs the real command (OS-2982). */
export function fakeCommandPath(directory: string, names: string[], rest = process.env.PATH ?? ""): string {
  const path = `${directory}${delimiter}${rest}`;
  for (const name of names) {
    // The builtin itself, so a test that mocks node:child_process can still import this file.
    const found = process.getBuiltinModule("node:child_process").execFileSync("/bin/sh", ["-c", 'command -v "$1" || true', "sh", name], { env: { PATH: path }, encoding: "utf8" }).trim();
    if (found !== join(directory, name)) throw new Error(`Fake ${name} resolves to ${found || "nothing"} instead of ${directory}.`);
  }
  return path;
}

/** Fake commands here are `/bin/sh` scripts; Windows runs neither them nor their shebangs. */
export const POSIX_FAKES = "POSIX sh fake commands; Windows equivalents belong to the owning slice (docs/specs/cli-windows.md#test-suite)";

/** Pretends to run on `platform` until the current test ends. */
export function stubPlatform(platform: NodeJS.Platform) {
  const previous = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: platform });
  onTestFinished(() => { Object.defineProperty(process, "platform", previous); });
}

/**
 * For `vi.mock("node:child_process")`: each of `names` runs only its fixture in `folder()`. With no folder,
 * after teardown, it throws, so a late call never reaches the host's command (OS-2982).
 */
export function pinCommands(actual: typeof import("node:child_process"), names: string[], folder: () => string | undefined) {
  const pin = (command: unknown) => {
    if (typeof command !== "string" || !names.includes(command)) return command;
    const directory = folder();
    if (!directory) throw new Error(`${command} ran after its test ended; tests never run the host's ${command}.`);
    return join(directory, command);
  };
  const wrap = <T extends (...args: never[]) => unknown>(original: T) =>
    ((command: unknown, ...rest: unknown[]) => Reflect.apply(original, actual, [pin(command), ...rest])) as unknown as T;
  return { ...actual, spawn: wrap(actual.spawn), spawnSync: wrap(actual.spawnSync), execFile: wrap(actual.execFile) };
}

/** npm's `.cmd` shim for a Node bin, as `npm install -g` wrote it on Windows 11 with npm 11 (OS-2780). */
export function npmCmdShim(relativeScript: string): string {
  return [
    "@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0", "",
    'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ") ELSE (", '  SET "_prog=node"', "  SET PATHEXT=%PATHEXT:;.JS;=;%", ")", "",
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${relativeScript}" %*`, "",
  ].join("\r\n");
}

/** A runnable command running `script` in Node: a shebang file on POSIX, an npm `.cmd` shim on Windows. Returns its path. */
export function writeNodeCommand(directory: string, name: string, script: string): string {
  const { chmodSync, writeFileSync } = process.getBuiltinModule("node:fs");
  if (process.platform !== "win32") {
    const file = join(directory, name);
    writeFileSync(file, `#!/usr/bin/env node\n${script}`, { mode: 0o755 });
    chmodSync(file, 0o755);
    return file;
  }
  writeFileSync(join(directory, `${name}.js`), script);
  writeFileSync(join(directory, `${name}.cmd`), npmCmdShim(`${name}.js`));
  return join(directory, `${name}.cmd`);
}

/** Alive and not a zombie: an orphan killed on Linux can linger until init reaps it. */
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  if (process.platform !== "linux") return true;
  try {
    return !/^\d+ \(.*\) Z/.test(process.getBuiltinModule("node:fs").readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
  }
}

/** Running native `name` binaries (codex, claude), without WMI, which a standard user can be denied. */
export function runtimeProcesses(name: string): number {
  const { execFileSync } = process.getBuiltinModule("node:child_process");
  if (process.platform !== "win32") {
    try {
      return execFileSync("pgrep", ["-x", name], { encoding: "utf8" }).split("\n").filter(Boolean).length;
    } catch (error) {
      // Exit 1 is "none running"; anything else means the count is unknown.
      if ((error as { status?: number }).status === 1) return 0;
      throw error;
    }
  }
  return Number(execFileSync("powershell.exe", ["-NoProfile", "-Command", `@(Get-Process -Name ${name} -ErrorAction SilentlyContinue).Count`], { encoding: "utf8" }));
}

export const codexProcesses = (): number => runtimeProcesses("codex");

/** A folder under the temp folder, removed after the test, failed or not. */
export function testTempDir(prefix: string): string {
  const { mkdtempSync, rmSync } = process.getBuiltinModule("node:fs");
  const dir = mkdtempSync(join(process.getBuiltinModule("node:os").tmpdir(), prefix));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  return dir;
}

/** Scripts need Git Bash on Windows, which MinGit lacks. CI sets VITEST_REQUIRE_GIT_BASH, so losing it fails instead of skipping (OS-2985). */
export async function hasScriptShell(): Promise<boolean> {
  if (process.platform !== "win32") return true;
  const { findGitBash } = await import("../agent/app/script-runner.js");
  if (await findGitBash(process.cwd())) return true;
  if (process.env.VITEST_REQUIRE_GIT_BASH) throw new Error("VITEST_REQUIRE_GIT_BASH is set, but the git on PATH has no Git Bash beside it.");
  return false;
}

/** A test listener's path: a named pipe on Windows, which cannot listen on a file path, else a socket in `directory`. */
export function testSocketPath(directory: string): string {
  return process.platform === "win32" ? `\\\\.\\pipe\\cv-test-${randomBytes(8).toString("hex")}` : join(directory, "s");
}

/** What a client opens to reach a raw test listener: on Windows a string names a service's endpoint record, so the pipe is connected here. */
export function testEndpoint(path: string): string | Duplex {
  return process.platform === "win32" ? connect(path) : path;
}

/** `--import` value for tsx in a spawned test CLI: a file URL, since Windows reads `C:\…` as a URL scheme. */
export const tsxImport = (): string => pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

/** A test service's key for `serviceServer`: on Windows, where clients must prove it; undefined elsewhere. */
export const testServiceKey = (): Buffer | undefined => process.platform === "win32" ? randomBytes(32) : undefined;

/** Listens a test `serviceServer` as the service does and returns what clients open: on Windows its pipe's endpoint record. */
export async function listenTestService(server: Server, directory: string, key?: Buffer): Promise<string> {
  const pipe = process.platform === "win32" ? `\\\\.\\pipe\\convoy-service-${randomBytes(16).toString("hex")}` : join(directory, "s");
  await new Promise<void>(resolve => server.listen(pipe, resolve));
  if (process.platform !== "win32") return pipe;
  const { writePipeEndpoint } = await import("../commands/service/paths.js");
  writePipeEndpoint(join(directory, "control.json"), { pipe, key: key!.toString("hex") });
  return join(directory, "control.json");
}
