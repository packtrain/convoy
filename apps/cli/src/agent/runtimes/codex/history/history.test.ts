import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonRpc } from "../../json-rpc.js";
import { readSeed, saveSeed } from "./index.js";

const entry = (turnId: string, item: Record<string, unknown>) => ({ turnId, item, startedAtMs: null, completedAtMs: null });

/** A `thread/items/list` that serves `pages` in order, one per cursor; `thread/read` names `forks`' parents. */
function listing(pages: unknown[][], options: { forks?: Record<string, string>; nextCursor?: (page: number) => string | null } = {}): { rpc: JsonRpc; cursors: unknown[] } {
  const cursors: unknown[] = [];
  const rpc = {
    request: async (method: string, params: Record<string, unknown>) => {
      if (method === "thread/read") return { thread: { id: params.threadId, forkedFromId: options.forks?.[params.threadId as string] ?? null } };
      if (method !== "thread/items/list") throw new Error(method);
      cursors.push(params.cursor);
      const page = typeof params.cursor === "string" ? Number(params.cursor) : 0;
      return { data: pages[page] ?? [], nextCursor: options.nextCursor ? options.nextCursor(page) : page + 1 < pages.length ? String(page + 1) : null };
    },
  } as unknown as JsonRpc;
  return { rpc, cursors };
}

beforeEach(() => {
  vi.stubEnv("HOME", mkdtempSync(join(tmpdir(), "codex-seeds-")));
});

describe("readSeed (OS-2846)", () => {
  it("pages through the history and maps every tool kind to an ID-free call and output", async () => {
    const { rpc, cursors } = listing([
      [
        entry("t1", { type: "userMessage", id: "u", content: [{ type: "text", text: "hi" }, { type: "image", url: "data:image/png;base64,AA" }, { type: "localImage", path: "/x.png" }] }),
        entry("t1", { type: "fileChange", id: "f", changes: [{ path: "a.txt", kind: { type: "add" }, diff: "+a" }], status: "completed" }),
      ],
      [
        entry("t2", { type: "mcpToolCall", id: "m", server: "convoy", tool: "get_task", arguments: { ref: "OS-1" }, result: { content: [{ type: "text", text: "Task OS-1" }] }, error: null }),
        entry("t2", { type: "mcpToolCall", id: "e", server: "convoy", tool: "get_task", arguments: {}, result: null, error: { message: "not found" } }),
        entry("t2", { type: "dynamicToolCall", id: "d", tool: "lookup", arguments: { q: 1 }, contentItems: [{ type: "inputText", text: "TEAL" }] }),
        entry("t2", { type: "plan", id: "p", text: "1. Do it" }),
        entry("t2", { type: "functionCallOutput", id: "o", name: "view_image", namespace: null, output: [{ type: "input_text", text: "SECRET_RESULT" }, { type: "encrypted_content", encrypted_content: "gAAA" }] }),
        entry("t2", { type: "webSearch", id: "w", query: "x" }),
      ],
    ]);
    const seed = await readSeed(rpc, "thread-1");
    expect(cursors).toEqual([undefined, "1"]);
    expect(seed).toEqual([
      { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }, { type: "input_image", image_url: "data:image/png;base64,AA" }] },
      { type: "function_call", name: "apply_patch", arguments: JSON.stringify({ changes: [{ path: "a.txt", kind: { type: "add" }, diff: "+a" }] }), call_id: "convoy_thread-1_1" },
      { type: "function_call_output", call_id: "convoy_thread-1_1", output: "completed" },
      { type: "function_call", name: "mcp__convoy__get_task", arguments: JSON.stringify({ ref: "OS-1" }), call_id: "convoy_thread-1_2" },
      { type: "function_call_output", call_id: "convoy_thread-1_2", output: "Task OS-1" },
      { type: "function_call", name: "mcp__convoy__get_task", arguments: "{}", call_id: "convoy_thread-1_3" },
      { type: "function_call_output", call_id: "convoy_thread-1_3", output: "not found" },
      { type: "function_call", name: "lookup", arguments: JSON.stringify({ q: 1 }), call_id: "convoy_thread-1_4" },
      { type: "function_call_output", call_id: "convoy_thread-1_4", output: "TEAL" },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "1. Do it" }] },
      { type: "function_call", name: "view_image", arguments: "{}", call_id: "convoy_thread-1_6" },
      { type: "function_call_output", call_id: "convoy_thread-1_6", output: "SECRET_RESULT" },
    ]);
  });

  it("cuts a long tool output from the middle", async () => {
    const output = `head${"x".repeat(30_000)}tail`;
    const { rpc } = listing([[entry("t1", { type: "commandExecution", id: "c", command: "cat big", cwd: "/w", aggregatedOutput: output, exitCode: 0 })]]);
    const [, result] = (await readSeed(rpc, "thread-1")) as Array<{ output: string }>;
    expect(result.output.length).toBeLessThan(20_100);
    expect(result.output).toMatch(/^Exit code: 0\nOutput:\nhead[x]+\n\[… \d+ characters cut …\]\n[x]+tail$/);
  });

  it("fails rather than seed part of a history whose cursor does not end", async () => {
    const endless = listing([[entry("t1", { type: "agentMessage", id: "a", text: "x" })]], { nextCursor: (page) => String(page + 1) });
    await expect(readSeed(endless.rpc, "thread-1")).rejects.toThrow("Codex listed more of this thread's history than Convoy can carry over.");
    const stuck = listing([[entry("t1", { type: "agentMessage", id: "a", text: "x" })]], { nextCursor: () => "0" });
    await expect(readSeed(stuck.rpc, "thread-1")).rejects.toThrow("Codex listed more of this thread's history than Convoy can carry over.");
  });

  it("carries a seeded thread's injected history into the next seed, through forks too", async () => {
    // Codex lists none of the injected items: only the seeded thread's own turns.
    const injected = [{ type: "message", role: "user", content: [{ type: "input_text", text: "PELICAN" }] }];
    saveSeed("seeded", injected);
    const later = [entry("t2", { type: "agentMessage", id: "a", text: "TURN2" })];
    const expected = [...injected, { type: "message", role: "assistant", content: [{ type: "output_text", text: "TURN2" }] }];
    expect(await readSeed(listing([later]).rpc, "seeded")).toEqual(expected);
    // An AWS fork of the seeded thread lists its parent's turns, not the injected ones.
    expect(await readSeed(listing([later], { forks: { fork: "seeded" } }).rpc, "fork")).toEqual(expected);
    expect(await readSeed(listing([later]).rpc, "unrelated")).toEqual(expected.slice(1));
  });

  it("fails rather than drop the injected history when the fork chain loops or runs too deep", async () => {
    await expect(readSeed(listing([[]], { forks: { a: "b", b: "a" } }).rpc, "a")).rejects.toThrow("Convoy could not follow the forks this Codex thread came from.");
    const deep = Object.fromEntries(Array.from({ length: 100 }, (_, index) => [`f${index}`, `f${index + 1}`]));
    saveSeed("f100", [{ type: "message", role: "user", content: [] }]);
    await expect(readSeed(listing([[]], { forks: deep }).rpc, "f0")).rejects.toThrow("Convoy could not follow the forks this Codex thread came from.");
  });

  it("fails a branch whose turn Codex did not list", async () => {
    const { rpc } = listing([[entry("t1", { type: "agentMessage", id: "a", text: "x" })]]);
    await expect(readSeed(rpc, "thread-1", "t9")).rejects.toThrow("Codex did not list the turn this branch starts from.");
  });
});
