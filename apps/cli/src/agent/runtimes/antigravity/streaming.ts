import { isRecord } from "../../sdk/adapters/adapter-interface.js";
import { boundToolStrings } from "../acp/streaming.js";

/**
 * Tool update as sent to Convex: agy repeats `rawInput` as `args` and a command's
 * `rawOutput.output` as a text content block, so both copies are dropped before bounding.
 */
export function compactToolUpdate(update: Record<string, unknown>): Record<string, unknown> {
  const { args: _args, ...rest } = update;
  const output = isRecord(update.rawOutput) ? update.rawOutput.output : undefined;
  if (Array.isArray(rest.content) && typeof output === "string") {
    rest.content = rest.content.filter(
      (entry) => !(isRecord(entry) && entry.type === "content" && isRecord(entry.content) && entry.content.text === output)
    );
  }
  return boundToolStrings(rest) as Record<string, unknown>;
}
