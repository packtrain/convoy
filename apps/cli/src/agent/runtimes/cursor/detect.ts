import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { DetectedCli } from "../contracts.js";
import { resolveCursorExecutablePath } from "./runner.js";

const execFileAsync = promisify(execFile);

export type AvailableCursorCli = DetectedCli & {
  type: "cursor";
};

/** `cursor-agent --version` prints a bare line like "2025.09.18-7ae6800". */
export function parseCursorVersion(stdout: string): string {
  const line = stdout
    .split("\n")
    .map((entry) => entry.trim())
    .find((entry) => entry.length > 0);
  return line && /^\d{4}\.\d{2}\.\d{2}/.test(line) ? line : "unknown";
}

async function cursorVersion(): Promise<string> {
  const executable = await resolveCursorExecutablePath();
  const { stdout } = await execFileAsync(executable.command, [...executable.args, "--version"], {
    timeout: 10_000,
  });
  return parseCursorVersion(String(stdout ?? ""));
}

export async function detectCursorAgent(): Promise<AvailableCursorCli | null> {
  try {
    return { type: "cursor", version: await cursorVersion() };
  } catch {
    return null;
  }
}

/** Oldest cursor-agent whose in-memory credential store Convoy checked (OS-2017). */
const MANAGED_KEY_MIN_VERSION = "2026.08.11";
let managedKeyProbe: Promise<string | undefined> | null = null;

/**
 * Undefined when the installed cursor-agent can take a managed key; else the
 * version to name. Older builds may write the key into the project HOME.
 */
export function unsupportedManagedKeyVersion(): Promise<string | undefined> {
  managedKeyProbe ??= cursorVersion().then(
    (version) => (version !== "unknown" && version.slice(0, 10) >= MANAGED_KEY_MIN_VERSION ? undefined : version),
    () => "unknown",
  );
  return managedKeyProbe;
}

let flagProbe: Promise<{ trust: boolean; approveMcps: boolean }> | null = null;

/**
 * Which optional flags the installed cursor-agent knows, read from `--help`.
 * Older builds (2025.09.x) reject `--trust`. `--approve-mcps` loads the
 * project's `.cursor/mcp.json` in print mode. Memoized per process.
 */
export function supportedCursorFlags(): Promise<{ trust: boolean; approveMcps: boolean }> {
  flagProbe ??= (async () => {
    try {
      const executable = await resolveCursorExecutablePath();
      const probe = execFileAsync(executable.command, [...executable.args, "--help"], { timeout: 10_000 });
      probe.child.stdin?.end();
      const { stdout } = await probe;
      const help = String(stdout ?? "");
      return { trust: help.includes("--trust"), approveMcps: help.includes("--approve-mcps") };
    } catch {
      return { trust: false, approveMcps: false };
    }
  })();
  return flagProbe;
}

/** Test-only: reset the memoized probes. */
export function resetTrustFlagProbeForTests(): void {
  flagProbe = null;
  managedKeyProbe = null;
}
