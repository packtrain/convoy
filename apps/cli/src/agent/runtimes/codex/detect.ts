import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { CliRuntimeDetectOptions, DetectedCli } from "../contracts.js";
import { satisfiesVersionRange } from "../../sdk/versioning/provider-version.js";
import { resolveCodexExecutablePath } from "./runner.js";

const execFileAsync = promisify(execFile);

/** `thread/fork` with `lastTurnId` and `modelProvider`, verified on this codex-cli (OS-2073, OS-2845). */
export const MIN_CODEX_FORK_VERSION = "0.156.1";

export type AvailableCodexCli = DetectedCli & {
  type: "codex";
};

/**
 * An assigned AWS provider is advertised with its Region so the web picks matching model IDs.
 * The other keys need a fork to switch to, so an older Codex offers none (OS-2845).
 */
export async function detectCodex(options?: CliRuntimeDetectOptions): Promise<AvailableCodexCli | null> {
  try {
    const executable = await resolveCodexExecutablePath();
    const { stdout } = await execFileAsync(
      executable.command,
      [...executable.args, "--version"],
      { timeout: 10_000 }
    );
    // `codex --version` prints e.g. "codex-cli 0.142.3".
    const version = String(stdout ?? "").match(/(\d+\.\d+\.\d+)/)?.[1] ?? "unknown";
    const provider = options?.codexProvider;
    const keys = satisfiesVersionRange(version, `>=${MIN_CODEX_FORK_VERSION}`)
      ? Object.entries(options?.codexKeyProviders ?? {}).map(([name, key]) => ({ name, provider: key.provider, region: key.region }))
      : [];
    return {
      type: "codex",
      version,
      ...(provider ? { provider: provider.provider, region: provider.region } : {}),
      ...(keys.length > 0 ? { keys } : {}),
    };
  } catch {
    return null;
  }
}
