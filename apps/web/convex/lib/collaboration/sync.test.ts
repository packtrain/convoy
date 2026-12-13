import { describe, expect, test, vi } from "vitest";
import type { JSONContent } from "@tiptap/core";
import { Fragment, Slice, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Mapping, ReplaceStep, type Step } from "@tiptap/pm/transform";
import { getTaskDescriptionSchema, serializeTaskDescriptionDocAsMarkdown } from "@/lib/tasks/task-description-markdown";
import { diffTopLevelBlocks } from "../contracts/taskDescription";
import { DocumentBusyError, retryOnWriteConflict } from "./sync";

const schema = getTaskDescriptionSchema();
const paragraph = (text: string): JSONContent => (text ? { type: "paragraph", content: [{ type: "text", text }] } : { type: "paragraph" });
const doc = (...texts: string[]) => schema.nodeFromJSON({ type: "doc", content: texts.map(paragraph) });
const markdownKey = (block: ProseMirrorNode) => serializeTaskDescriptionDocAsMarkdown({ type: "doc", content: [block.toJSON() as JSONContent] });
const insertText = (pos: number, text: string) => new ReplaceStep(pos, pos, new Slice(Fragment.from(schema.text(text)), 0, 0));
const texts = (node: ProseMirrorNode) => {
  const out: string[] = [];
  node.forEach((block) => out.push(block.textContent));
  return out;
};

/** A user's step made on `base`, rebased over `steps` the way prosemirror-collab does. */
function applyConcurrent(base: ProseMirrorNode, steps: readonly Step[], userStep: Step): ProseMirrorNode {
  let merged = base;
  for (const step of steps) merged = step.apply(merged).doc!;
  const rebased = userStep.map(new Mapping(steps.map((step) => step.getMap())));
  return rebased!.apply(merged).doc!;
}

describe("diffTopLevelBlocks", () => {
  test("changes only the changed blocks, so typing in a block between them survives", () => {
    const current = doc("one", "two", "three", "four", "five");
    const tr = diffTopLevelBlocks(current, doc("ONE", "two", "three", "four", "FIVE"), markdownKey)!;

    expect(tr.steps).toHaveLength(2);
    expect(texts(tr.doc)).toEqual(["ONE", "two", "three", "four", "FIVE"]);

    // A user typed "!" at the end of "three" against the same version.
    const threeEnd = 1 + "one".length + 2 + "two".length + 2 + "three".length;
    const typing = insertText(threeEnd, "!");
    const typed = typing.apply(current).doc!;
    expect(texts(typed)[2]).toBe("three!");
    expect(texts(applyConcurrent(current, tr.steps, typing))).toEqual(["ONE", "two", "three!", "four", "FIVE"]);
  });

  test("keeps an empty paragraph, which has no Markdown, so typing in it survives", () => {
    const current = doc("one", "two", "");
    const tr = diffTopLevelBlocks(current, doc("ONE", "two"), markdownKey)!;
    const emptyStart = 1 + "one".length + 2 + "two".length + 2;

    expect(texts(applyConcurrent(current, tr.steps, insertText(emptyStart, "typing")))).toEqual(["ONE", "two", "typing"]);
    expect(texts(diffTopLevelBlocks(doc("one", "", "two"), doc("ONE", "two"), markdownKey)!.doc)).toEqual(["ONE", "", "two"]);
    expect(texts(diffTopLevelBlocks(doc("one", ""), doc("one", "two"), markdownKey)!.doc)).toEqual(["one", "two", ""]);
  });

  test("keeps the unchanged middle of a large doc whose first and last blocks changed", () => {
    const middle = Array.from({ length: 3000 }, (_, i) => `block ${i}`);
    const current = doc("first", ...middle, "last");
    const tr = diffTopLevelBlocks(current, doc("FIRST", ...middle, "LAST"), markdownKey)!;

    expect(tr.steps).toHaveLength(2);
    expect(texts(tr.doc)).toEqual(["FIRST", ...middle, "LAST"]);
  });

  test("narrows a changed block to the changed text, so typing earlier in it survives", () => {
    const current = doc("alpha beta gamma");
    const tr = diffTopLevelBlocks(current, doc("alpha beta delta"), markdownKey)!;
    const typing = insertText(1, ">");

    expect(texts(applyConcurrent(current, tr.steps, typing))).toEqual([">alpha beta delta"]);
  });

  test("returns null when no block changed", () => {
    expect(diffTopLevelBlocks(doc("a", "b"), doc("a", "b"), markdownKey)).toBeNull();
  });

  test("keeps a block whose key is unchanged, even if the parsed node differs", () => {
    // Same Markdown key, different nodes: a block that does not round-trip is left as stored.
    const current = doc("kept", "old");
    const tr = diffTopLevelBlocks(current, doc("rewritten", "new"), (block) => (block.textContent === "old" || block.textContent === "new" ? block.textContent : "same"))!;

    expect(tr.steps).toHaveLength(1);
    expect(texts(tr.doc)).toEqual(["kept", "new"]);
  });

  test("inserts and deletes whole blocks", () => {
    expect(texts(diffTopLevelBlocks(doc("a", "c"), doc("a", "b", "c"), markdownKey)!.doc)).toEqual(["a", "b", "c"]);
    expect(texts(diffTopLevelBlocks(doc("a", "b", "c"), doc("a", "c"), markdownKey)!.doc)).toEqual(["a", "c"]);
    expect(texts(diffTopLevelBlocks(doc("a", "b"), doc("x"), markdownKey)!.doc)).toEqual(["x"]);
  });

  test("handles repeated blocks", () => {
    const tr = diffTopLevelBlocks(doc("x", "x", "y", "x"), doc("x", "y", "x", "x"), markdownKey)!;
    expect(texts(tr.doc)).toEqual(["x", "y", "x", "x"]);
  });
});

describe("retryOnWriteConflict", () => {
  const conflict = () => new Error('OptimisticConcurrencyControlFailure: Documents read from or written to the "deltas" table changed while this mutation was being run and on every subsequent retry.');

  test("retries an edit that a collaborator's typing conflicted with (OS-2938)", async () => {
    vi.useFakeTimers();
    try {
      const run = vi.fn().mockRejectedValueOnce(conflict()).mockResolvedValueOnce("ok");
      const result = retryOnWriteConflict(run);
      await vi.runAllTimersAsync();

      await expect(result).resolves.toBe("ok");
      expect(run).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test("gives up with a DocumentBusyError", async () => {
    vi.useFakeTimers();
    try {
      const run = vi.fn().mockRejectedValue(conflict());
      const result = retryOnWriteConflict(run).catch((error: unknown) => error);
      await vi.runAllTimersAsync();

      const error = await result;
      expect(error).toBeInstanceOf(DocumentBusyError);
      expect((error as Error).message).toMatch(/^Document busy/);
      expect(run).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
    }
  });

  test("rethrows any other error at once", async () => {
    const run = vi.fn().mockRejectedValue(new Error("Artifact not found"));

    await expect(retryOnWriteConflict(run)).rejects.toThrow("Artifact not found");
    expect(run).toHaveBeenCalledTimes(1);
  });
});
