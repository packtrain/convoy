import { isRecord } from "../../sdk/adapters/adapter-interface.js";
import type { ChunkStreamPolicy, ContentChunk } from "../contracts.js";

/** Longest tail kept of any string in a tool payload (t3code keeps the same). */
export const MAX_TOOL_STRING_CHARS = 8_000;

const DELTA_UPDATES = new Set(["agent_message_chunk", "agent_thought_chunk"]);
/** Updates the runner sends without closing the text segment (runner.ts). */
const SEGMENT_SIDE_UPDATES = /"sessionUpdate":"(?:usage_update|plan|available_commands_update)"/;

function parseDelta(chunk: ContentChunk): { params: Record<string, unknown>; kind: string; text: string } | null {
  if (chunk.type !== "session/update") return null;
  let params: unknown;
  try {
    params = JSON.parse(chunk.data);
  } catch {
    return null;
  }
  const update = isRecord(params) && isRecord(params.update) ? params.update : null;
  const kind = typeof update?.sessionUpdate === "string" ? update.sessionUpdate : "";
  const content = isRecord(update?.content) ? update.content : null;
  if (!isRecord(params) || !DELTA_UPDATES.has(kind) || typeof content?.text !== "string") return null;
  return { params, kind, text: content.text };
}

function withDeltaText(params: Record<string, unknown>, text: string): ContentChunk {
  const update = params.update as Record<string, unknown>;
  return {
    type: "session/update",
    data: JSON.stringify({ ...params, update: { ...update, content: { type: "text", text } } }),
  };
}

/** Message and thought chunks are deltas: they wait for a flush window and merge per kind. */
export const acpChunkStreamPolicy: ChunkStreamPolicy = {
  isDeferrable: (chunk) => parseDelta(chunk) !== null,
  coalesce(prev, next) {
    const a = parseDelta(prev);
    const b = parseDelta(next);
    return a && b && a.kind === b.kind ? withDeltaText(a.params, a.text + b.text) : null;
  },
  text: (chunk) => parseDelta(chunk)?.text ?? null,
  withText(chunk, text) {
    const delta = parseDelta(chunk);
    return delta ? withDeltaText(delta.params, text) : chunk;
  },
  // These don't end a text segment, so they leave a held ending for the next delta (OS-3220).
  stream: (chunk) => (chunk.type === "session/update" && SEGMENT_SIDE_UPDATES.test(chunk.data) ? "side" : ""),
};

/**
 * Clips every string to {@link MAX_TOOL_STRING_CHARS} behind a marker, so a clipped file or command
 * never reads as whole. `tail` keeps the end, `head` the start.
 */
export function boundToolStrings(value: unknown, keep: "head" | "tail" = "tail"): unknown {
  if (typeof value === "string") {
    if (value.length <= MAX_TOOL_STRING_CHARS) return value;
    const marker = `[${value.length - MAX_TOOL_STRING_CHARS} characters omitted]`;
    return keep === "tail" ? `${marker}\n${value.slice(-MAX_TOOL_STRING_CHARS)}` : `${value.slice(0, MAX_TOOL_STRING_CHARS)}\n${marker}`;
  }
  if (Array.isArray(value)) return value.map((entry) => boundToolStrings(entry, keep));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, boundToolStrings(entry, keep)]));
  return value;
}

/** A command keeps its newest output; any other tool its head: a patch's file headers, a view's first lines. */
export function boundToolUpdate(update: Record<string, unknown>): unknown {
  return boundToolStrings(update, update.kind === "execute" ? "tail" : "head");
}

/** The chunk row budget (app/chunk-scrub.ts); a scrubbed list would no longer parse. */
const MAX_COMMAND_LIST_CHARS = 100_000;

/**
 * A `session/update` command list as chunk data that parses. Past the budget it keeps names only, and then only the
 * first names that fit: built-ins come first, a workspace's skills after them.
 */
export function commandListData(params: Record<string, unknown>): string {
  const data = JSON.stringify(params);
  const update = isRecord(params.update) ? params.update : {};
  if (data.length <= MAX_COMMAND_LIST_CHARS || !Array.isArray(update.availableCommands)) return data;
  const names = update.availableCommands.flatMap((entry: unknown) => (isRecord(entry) && typeof entry.name === "string" ? [{ name: entry.name }] : []));
  const withNames = (count: number) => JSON.stringify({ ...params, update: { ...update, availableCommands: names.slice(0, count) } });
  let size = withNames(0).length;
  let count = 0;
  // +1 for the comma between entries.
  while (count < names.length && size + JSON.stringify(names[count]).length + 1 <= MAX_COMMAND_LIST_CHARS) size += JSON.stringify(names[count++]).length + 1;
  return withNames(count);
}
