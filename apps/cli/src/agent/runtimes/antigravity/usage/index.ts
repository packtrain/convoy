import { spawn } from "node:child_process";
import { signalProcessTree } from "../../../sdk/runtime/process-group.js";
import type { ResolvedExecutable } from "../../../sdk/types.js";
import { STDIO_DRAIN_MS } from "../../acp/terminal.js";
import { ANTIGRAVITY_SIGN_IN_MESSAGE } from "../detect.js";
import { parseAntigravityUsage, unavailableUsage } from "./parsers.js";
import type { AntigravityUsageReport } from "./validators.js";

const USAGE_TIMEOUT_MS = 30_000;

export const ANTIGRAVITY_USAGE_UPDATE_MESSAGE =
  "This version of Antigravity can't report account usage. Update agy to 1.5.22 or newer on this machine, then send /usage again.";
export const ANTIGRAVITY_USAGE_FAILED_MESSAGE = "Antigravity did not report its account usage. Send /usage again.";
export const ANTIGRAVITY_USAGE_MANAGED_KEY_MESSAGE = "This project runs Antigravity on a Gemini API key, which has no account quota.";

function toReport(exitCode: number | null, stdout: string, stderr: string): AntigravityUsageReport {
  if (exitCode === 0) return parseAntigravityUsage(stdout) ?? unavailableUsage(ANTIGRAVITY_USAGE_FAILED_MESSAGE);
  if (/please sign in/i.test(stderr)) return unavailableUsage(ANTIGRAVITY_SIGN_IN_MESSAGE);
  // agy before 1.5.22 has no such subcommand and exits without reading a prompt (verified on 1.5.14).
  return unavailableUsage(/unexpected argument "usage"/.test(stderr) ? ANTIGRAVITY_USAGE_UPDATE_MESSAGE : ANTIGRAVITY_USAGE_FAILED_MESSAGE);
}

/**
 * Starts `agy usage --json`: no session, no prompt. The report never rejects; a failed read says why.
 * Spec: docs/specs/cli-antigravity-runtime.md#account-usage
 */
export function startAntigravityUsage(
  executable: ResolvedExecutable, cwd: string, env: NodeJS.ProcessEnv, timeoutMs = USAGE_TIMEOUT_MS,
): { report: Promise<AntigravityUsageReport>; stop: () => void } {
  const child = spawn(executable.command, [...executable.args, "usage", "--json"], {
    cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32",
  });
  // The lookup only reads, so it is killed outright, with whatever a wrapper started.
  const stop = () => void signalProcessTree(child, "SIGKILL");
  const report = new Promise<AntigravityUsageReport>((resolve) => {
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (data: string) => { stdout += data; });
    child.stderr.setEncoding("utf8").on("data", (data: string) => { stderr += data; });
    const timer = setTimeout(stop, timeoutMs);
    const finish = () => {
      clearTimeout(timer);
      resolve(toReport(child.exitCode, stdout, stderr));
    };
    child.once("close", finish);
    // With a PID this is a failed signal, and `close` still comes.
    child.on("error", () => { if (child.pid === undefined) finish(); });
    // `close` waits for every holder of the pipes; one in its own session can hold them forever.
    child.once("exit", () => setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); }, STDIO_DRAIN_MS).unref());
  });
  return { report, stop };
}
