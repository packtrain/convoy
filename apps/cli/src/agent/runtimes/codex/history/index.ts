import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CONFIG_DIR_NAME } from "../../../../lib/constants.js";
import { isRecord } from "../../../sdk/adapters/adapter-interface.js";
import type { JsonRpc } from "../../json-rpc.js";
import { parseThreadEntries, toSeed, type ResponseItem, type ThreadEntry } from "./parsers.js";

/** Guards a cursor that never ends. */
const MAX_PAGES = 1_000;
/** Guards a fork chain that loops. */
const MAX_FORK_DEPTH = 100;

/** Injected seeds by Codex thread ID: `thread/items/list` never lists them (OS-2846). */
const seedFile = (threadId: string) =>
  join(homedir(), CONFIG_DIR_NAME, "codex-seeds", `${threadId.replace(/[^\w-]/g, "_")}.json`);

/** Keeps the items injected into `threadId`, so the next hop can carry them again. */
export function saveSeed(threadId: string, items: ResponseItem[]): void {
  const file = seedFile(threadId);
  mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(items), { mode: 0o600 });
}

function loadSeed(threadId: string): ResponseItem[] | undefined {
  try {
    const items: unknown = JSON.parse(readFileSync(seedFile(threadId), "utf8"));
    return Array.isArray(items) ? items.filter(isRecord) : undefined;
  } catch {
    return undefined;
  }
}

/** The seed injected into the thread, or into the thread it was forked from. */
async function injectedPrefix(rpc: JsonRpc, threadId: string): Promise<ResponseItem[]> {
  const seen = new Set<string>();
  let id: unknown = threadId;
  while (typeof id === "string") {
    // A loop or a chain past the limit could hide a seed; never present that as the whole history.
    if (seen.has(id) || seen.size >= MAX_FORK_DEPTH) throw new Error("Convoy could not follow the forks this Codex thread came from.");
    seen.add(id);
    const saved = loadSeed(id);
    if (saved) return saved;
    const read = await rpc.request("thread/read", { threadId: id });
    id = isRecord(read) && isRecord(read.thread) ? read.thread.forkedFromId : undefined;
  }
  return [];
}

async function listEntries(rpc: JsonRpc, threadId: string): Promise<ThreadEntry[]> {
  const entries: ThreadEntry[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const parsed = parseThreadEntries(await rpc.request("thread/items/list", { threadId, ...(cursor ? { cursor } : {}) }));
    entries.push(...parsed.entries);
    cursor = parsed.nextCursor;
    if (!cursor) return entries;
    if (seen.has(cursor)) break;
    seen.add(cursor);
  }
  throw new Error("Codex listed more of this thread's history than Convoy can carry over.");
}

/**
 * A thread's history as Responses items, through `throughTurnId` for a branch, or
 * `compacted`. Seeds a new thread on another provider (OS-2846).
 */
export async function readSeed(rpc: JsonRpc, threadId: string, throughTurnId?: string): Promise<ResponseItem[] | "compacted"> {
  let entries = await listEntries(rpc, threadId);
  if (throughTurnId !== undefined) {
    const last = entries.map((entry) => entry.turnId).lastIndexOf(throughTurnId);
    if (last < 0) throw new Error("Codex did not list the turn this branch starts from.");
    entries = entries.slice(0, last + 1);
  }
  const seed = toSeed(entries, threadId);
  return seed === "compacted" ? seed : [...(await injectedPrefix(rpc, threadId)), ...seed];
}
