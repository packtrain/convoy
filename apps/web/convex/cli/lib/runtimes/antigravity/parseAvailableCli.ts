import type { ParseResult } from "../contracts";
import type { CliRuntimeAvailableCli } from "../registry";
import { success } from "../shared/parsing";
import { antigravityModels } from "./models";

/** Fail-soft and capped like OpenCode's: a bad model is skipped, never the registration. */
export function parseAntigravityAvailableCli(
  cli: Record<string, unknown>,
  version: string,
): ParseResult<CliRuntimeAvailableCli> {
  const models = antigravityModels.parseModels(cli.models);
  const provider = cli.provider === "gemini" ? { provider: "gemini" as const } : {};
  return success({ type: "antigravity", version, ...provider, ...(models ? { models } : {}) });
}
