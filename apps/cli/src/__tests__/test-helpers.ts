import { onTestFinished } from "vitest";
import { delimiter, join } from "node:path";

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
