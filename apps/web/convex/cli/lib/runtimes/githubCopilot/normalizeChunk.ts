import type { CliNormalizedEvent } from "@/convex/lib/contracts/validators";
import { isRecord } from "@/lib/type-guards";
import type { RawCliChunk } from "../contracts";
import { acpContentText, defaultAcpTool, normalizeAcpChunk, type AcpToolAdapter } from "../acp/normalizeChunk";

/** Copilot's ACP quirks over the generic mapping. Spec: docs/specs/cli-acp-runtime.md#github-copilot. */

/**
 * The row shows a tool's text: its content blocks, else `rawOutput.content` (a read sends no
 * blocks, and its `detailedContent` is a diff). A denied or failed call says why in `rawOutput.message`.
 */
export const copilotTool: AcpToolAdapter = (update) => {
  const base = defaultAcpTool(update);
  const raw = isRecord(update.rawOutput) ? update.rawOutput : {};
  // An empty read is still a read: its `content` string wins over the object fallback.
  const text = acpContentText(update) || (typeof raw.content === "string" ? raw.content : undefined);
  const message = typeof raw.message === "string" ? raw.message : "";
  return {
    ...base,
    output: text ?? base.output,
    ...(update.status === "failed" ? { errorText: message || text || "Tool failed." } : {}),
  };
};

export function normalizeCopilotChunk(chunk: RawCliChunk): CliNormalizedEvent {
  return normalizeAcpChunk(chunk, copilotTool);
}
