import { isRecord } from "../../../sdk/adapters/adapter-interface.js";

/** Longest tool output carried into a seed; the rest is cut from the middle. */
const MAX_OUTPUT_CHARS = 20_000;

export type ResponseItem = Record<string, unknown>;

const text = (value: unknown): string => (typeof value === "string" ? value : "");

function clip(output: string): string {
  if (output.length <= MAX_OUTPUT_CHARS) return output;
  const half = MAX_OUTPUT_CHARS / 2;
  return `${output.slice(0, half)}\n[… ${output.length - MAX_OUTPUT_CHARS} characters cut …]\n${output.slice(-half)}`;
}

function toolCall(callId: string, name: string, args: unknown, output: string): ResponseItem[] {
  return [
    { type: "function_call", name, arguments: JSON.stringify(args ?? {}), call_id: callId },
    { type: "function_call_output", call_id: callId, output: clip(output) },
  ];
}

/** Tool results: a string, or their text parts; encrypted parts are another provider's and stay behind. */
function contentText(parts: unknown): string {
  if (typeof parts === "string") return parts;
  if (!Array.isArray(parts)) return "";
  return parts.flatMap((part) =>
    !isRecord(part) || part.type === "encrypted_content" ? [] : [typeof part.text === "string" ? part.text : JSON.stringify(part)]).join("\n");
}

/**
 * One app-server `ThreadItem` as Responses items for `thread/inject_items` (OS-2846).
 * No item IDs and no reasoning: another provider rejects both. See docs/specs/cli-provider-keys.md.
 */
function toResponseItems(item: Record<string, unknown>, callId: string): ResponseItem[] {
  switch (item.type) {
    case "userMessage": {
      const content = (Array.isArray(item.content) ? item.content : []).flatMap((part): ResponseItem[] =>
        !isRecord(part) ? []
        : part.type === "text" ? [{ type: "input_text", text: text(part.text) }]
        : part.type === "image" && typeof part.url === "string" ? [{ type: "input_image", image_url: part.url }]
        : []);
      return content.length ? [{ type: "message", role: "user", content }] : [];
    }
    case "agentMessage":
    case "plan":
      return text(item.text) ? [{ type: "message", role: "assistant", content: [{ type: "output_text", text: text(item.text) }] }] : [];
    case "commandExecution":
      return toolCall(callId, "exec_command", { cmd: item.command, workdir: item.cwd },
        `Exit code: ${typeof item.exitCode === "number" ? item.exitCode : "unknown"}\nOutput:\n${text(item.aggregatedOutput)}`);
    case "fileChange":
      return toolCall(callId, "apply_patch", { changes: item.changes }, text(item.status));
    case "mcpToolCall":
      return toolCall(callId, `mcp__${text(item.server)}__${text(item.tool)}`, item.arguments,
        isRecord(item.error) ? text(item.error.message) : contentText(isRecord(item.result) ? item.result.content : undefined));
    case "dynamicToolCall":
      return toolCall(callId, text(item.tool), item.arguments, contentText(item.contentItems));
    case "functionCallOutput":
      // Codex lists the output without its call.
      return toolCall(callId, text(item.name), {}, contentText(item.output));
    default:
      // Reasoning, compaction and UI-only items carry nothing another provider can read.
      return [];
  }
}

export type ThreadEntry = { turnId: string; item: Record<string, unknown> };

/** `thread/items/list` entries; malformed ones are dropped. */
export function parseThreadEntries(value: unknown): { entries: ThreadEntry[]; nextCursor?: string } {
  const data = isRecord(value) && Array.isArray(value.data) ? value.data : [];
  const entries = data.flatMap((entry) =>
    isRecord(entry) && typeof entry.turnId === "string" && isRecord(entry.item) ? [{ turnId: entry.turnId, item: entry.item }] : []);
  const nextCursor = isRecord(value) && typeof value.nextCursor === "string" ? value.nextCursor : undefined;
  return { entries, ...(nextCursor ? { nextCursor } : {}) };
}

/** The seed for a new thread, or `compacted` when a compaction hid part of the history. */
export function toSeed(entries: ThreadEntry[], threadId: string): ResponseItem[] | "compacted" {
  if (entries.some((entry) => entry.item.type === "contextCompaction")) return "compacted";
  // Call IDs name the source thread, so seeds carried over several hops never collide.
  return entries.flatMap((entry, index) => toResponseItems(entry.item, `convoy_${threadId}_${index}`));
}
