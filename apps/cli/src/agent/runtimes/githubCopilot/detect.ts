import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ENV_THREAD_CONTEXT, ENV_THREAD_ID } from "../../../lib/constants.js";
import { resolveExecutable } from "../../sdk/adapters/executable-resolution.js";
import type { ResolvedExecutable } from "../../sdk/types.js";
import type { DetectedCli, RunnerExecutionOptions } from "../contracts.js";

const execFileAsync = promisify(execFile);

/** Env var override for the copilot executable path. */
export const COPILOT_EXECUTABLE_ENV = "CONVOY_COPILOT_EXECUTABLE";

export async function resolveCopilotExecutablePath(): Promise<ResolvedExecutable> {
  const configured = process.env[COPILOT_EXECUTABLE_ENV]?.trim();
  return resolveExecutable("copilot", configured ? { executablePath: configured } : undefined);
}

export function buildCopilotSubprocessEnv(options: Pick<RunnerExecutionOptions, "threadId" | "threadContext">): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.CONVOY_API_KEY;
  // Convoy answers every permission request; this would let Copilot skip asking.
  delete env.COPILOT_ALLOW_ALL;
  env[ENV_THREAD_ID] = options.threadId;
  // Credits the run's `convoy` commands to the thread (docs/specs/agent-attribution.md).
  if (options.threadContext) env[ENV_THREAD_CONTEXT] = options.threadContext;
  return env;
}

/**
 * `copilot --version` prints "GitHub Copilot CLI 1.0.129."; other tools install as `copilot` too (AWS Copilot).
 * No sign-in check: a signed-out run says so.
 */
export async function detectCopilot(): Promise<DetectedCli | null> {
  try {
    const executable = await resolveCopilotExecutablePath();
    const { stdout } = await execFileAsync(executable.command, [...executable.args, "--version"], { timeout: 10_000 });
    const version = String(stdout ?? "").match(/GitHub Copilot CLI (\d+\.\d+\.\d+)/)?.[1];
    return version ? { type: "github-copilot", version } : null;
  } catch {
    return null;
  }
}
