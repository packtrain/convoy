/// <reference types="vite/client" />
import { describe, expect, test, vi } from "vitest";
import type { JSONContent } from "@tiptap/core";
import { Fragment, Slice } from "@tiptap/pm/model";
import { Mapping, ReplaceStep, Step } from "@tiptap/pm/transform";
import { api, components, internal } from "../_generated/api";
import { createTestContext } from "../../convex-testing";
import { getTaskDescriptionSchema } from "@/lib/tasks/task-description-markdown";
import type { Id } from "../_generated/dataModel";

const schema = getTaskDescriptionSchema();
const paragraphs = (...texts: string[]): JSONContent => ({
  type: "doc",
  content: texts.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});
const insertText = (pos: number, text: string) => new ReplaceStep(pos, pos, new Slice(Fragment.from(schema.text(text)), 0, 0));

async function setup(description: JSONContent = paragraphs("one", "two", "three", "four", "five")) {
  const ctx = createTestContext();
  const { project, user, asUser, t, org } = await ctx.setupProject();
  const task = await ctx.task(project._id, user._id, { description: JSON.stringify(description) });
  return { ctx, project, user, asUser, t, org, task };
}

type Client = Awaited<ReturnType<typeof setup>>["asUser"];

/** The doc as a client loads it: the snapshot plus every step after it. */
async function loadDoc(client: Client, id: Id<"tasks">) {
  const snapshot = await client.query(api.tasks.sync.getSnapshot, { id });
  if (snapshot.content === null) throw new Error("no doc");
  let doc = schema.nodeFromJSON(JSON.parse(snapshot.content));
  let version = snapshot.version;
  // getSteps returns at most 100 deltas a call.
  for (;;) {
    const page = await client.query(api.tasks.sync.getSteps, { id, version });
    if (page.steps.length === 0) return { doc, version };
    for (const step of page.steps) doc = Step.fromJSON(schema, JSON.parse(step)).apply(doc).doc!;
    version = page.version;
  }
}

/** Submits a user's step made at `version`, rebasing it over newer steps as prosemirror-collab does. */
async function submitTyping(client: Client, id: Id<"tasks">, version: number, step: Step) {
  const first = await client.mutation(api.tasks.sync.submitSteps, { id, version, clientId: "user", steps: [JSON.stringify(step.toJSON())] });
  if (first.status === "synced") return;
  const theirs = first.steps.map((raw) => Step.fromJSON(schema, JSON.parse(raw)));
  const rebased = step.map(new Mapping(theirs.map((s) => s.getMap())))!;
  const second = await client.mutation(api.tasks.sync.submitSteps, {
    id,
    version: version + theirs.length,
    clientId: "user",
    steps: [JSON.stringify(rebased.toJSON())],
  });
  expect(second.status).toBe("synced");
}

const texts = (doc: { forEach: (fn: (node: { textContent: string }) => void) => void }) => {
  const out: string[] = [];
  doc.forEach((block) => out.push(block.textContent));
  return out;
};

describe("tasks.sync", () => {
  test("open creates the doc from the stored description, once", async () => {
    const { asUser, task } = await setup(paragraphs("hello"));

    expect((await asUser.query(api.tasks.sync.getSnapshot, { id: task._id })).content).toBeNull();
    await asUser.mutation(api.tasks.sync.open, { id: task._id });
    await asUser.mutation(api.tasks.sync.open, { id: task._id });

    const snapshot = await asUser.query(api.tasks.sync.getSnapshot, { id: task._id });
    expect(snapshot).toEqual({ version: 1, content: JSON.stringify(paragraphs("hello")) });
  });

  test("open syncs a legacy plain-text description as a paragraph", async () => {
    const ctx = createTestContext();
    const { project, user, asUser } = await ctx.setupProject();
    const task = await ctx.task(project._id, user._id, { description: "plain old text" });

    await asUser.mutation(api.tasks.sync.open, { id: task._id });

    const { doc } = await loadDoc(asUser, task._id);
    expect(texts(doc)).toEqual(["plain old text"]);
  });

  test("checks task permissions: outsiders can't read, viewers can't write", async () => {
    const { ctx, asUser, task, org, project } = await setup();
    await asUser.mutation(api.tasks.sync.open, { id: task._id });

    const { asUser: outsider } = await ctx.setupUser();
    await expect(outsider.query(api.tasks.sync.getSnapshot, { id: task._id })).rejects.toThrow();
    await expect(outsider.query(api.tasks.sync.latestVersion, { id: task._id })).rejects.toThrow();

    const { user: viewerUser, asUser: viewer } = await ctx.setupUser();
    await ctx.orgMember(org._id, viewerUser._id, "member");
    await ctx.projectMember(project._id, viewerUser._id, "viewer");
    expect(await viewer.query(api.tasks.sync.latestVersion, { id: task._id })).toBe(1);
    await expect(
      viewer.mutation(api.tasks.sync.submitSteps, { id: task._id, version: 1, clientId: "v", steps: [JSON.stringify(insertText(1, "x").toJSON())] })
    ).rejects.toThrow("Permission denied");
    await expect(viewer.mutation(api.tasks.sync.open, { id: task._id })).rejects.toThrow("Permission denied");
  });

  test("rejects a doc ID that is no task", async () => {
    const { asUser } = await setup();
    await expect(asUser.query(api.tasks.sync.getSnapshot, { id: "not-a-doc" })).rejects.toThrow("Document not found");
  });

  test("a snapshot updates the description read copy, its search text and the activity log", async () => {
    const { asUser, task, t } = await setup(paragraphs("hello"));
    await asUser.mutation(api.tasks.sync.open, { id: task._id });
    await submitTyping(asUser, task._id, 1, insertText(6, " world"));
    const { doc, version } = await loadDoc(asUser, task._id);

    vi.useFakeTimers();
    try {
      await asUser.mutation(api.tasks.sync.submitSnapshot, { id: task._id, version, content: JSON.stringify(doc.toJSON()) });
      await t.finishAllScheduledFunctions(vi.runAllTimers);
    } finally {
      vi.useRealTimers();
    }

    const stored = await t.run((runCtx) => runCtx.db.get("tasks", task._id));
    expect(JSON.parse(stored!.description!)).toEqual(paragraphs("hello world"));
    expect(stored!.searchText).toContain("hello world");
    const logs = await asUser.query(api.tasks.activity.listByTask, { taskId: task._id, paginationOpts: { numItems: 10, cursor: null } });
    expect(logs.page.some((log) => log.eventType === "description_edited")).toBe(true);
  });

  test("a snapshot that an agent edit overtook does not roll the read copy back", async () => {
    const { asUser, task, t } = await setup(paragraphs("hello"));
    await asUser.mutation(api.tasks.sync.open, { id: task._id });
    await submitTyping(asUser, task._id, 1, insertText(6, "!"));
    const { doc, version } = await loadDoc(asUser, task._id);

    await asUser.mutation(api.tasks.core.update, { id: task._id, description: "hello! from the agent" });
    await asUser.mutation(api.tasks.sync.submitSnapshot, { id: task._id, version, content: JSON.stringify(doc.toJSON()) });

    const stored = await t.run((runCtx) => runCtx.db.get("tasks", task._id));
    expect(JSON.parse(stored!.description!)).toEqual(paragraphs("hello! from the agent"));
  });

  test("open catches up a snapshot the last editor never sent", async () => {
    const { asUser, task, t } = await setup(paragraphs("hello"));
    await asUser.mutation(api.tasks.sync.open, { id: task._id });
    await submitTyping(asUser, task._id, 1, insertText(6, " again"));

    await asUser.mutation(api.tasks.sync.open, { id: task._id });

    expect(await asUser.query(api.tasks.sync.getSnapshot, { id: task._id })).toMatchObject({ version: 2 });
    const stored = await t.run((runCtx) => runCtx.db.get("tasks", task._id));
    expect(JSON.parse(stored!.description!)).toEqual(paragraphs("hello again"));
  });

  test("an agent replace and open read every step, past the 100 deltas getSteps returns at once", async () => {
    const { asUser, task, t } = await setup(paragraphs("hello"));
    await asUser.mutation(api.tasks.sync.open, { id: task._id });
    let end = 1 + "hello".length;
    for (let version = 1; version <= 101; version++) await submitTyping(asUser, task._id, version, insertText(end++, "x"));
    await submitTyping(asUser, task._id, 102, insertText(end, " needle"));

    await asUser.mutation(api.tasks.sync.open, { id: task._id });
    const caughtUp = await t.run((runCtx) => runCtx.db.get("tasks", task._id));
    expect(JSON.parse(caughtUp!.description!)).toEqual(paragraphs(`hello${"x".repeat(101)} needle`));

    expect(await asUser.mutation(api.tasks.core.replaceInDescription, { id: task._id, oldString: "needle", newString: "pin" })).toEqual({ ok: true });
    expect(texts((await loadDoc(asUser, task._id)).doc)).toEqual([`hello${"x".repeat(101)} pin`]);
  });

  test("rejects steps that are not steps, and snapshots ahead of the doc or outside the schema", async () => {
    const { asUser, task, t } = await setup(paragraphs("hello"));
    await asUser.mutation(api.tasks.sync.open, { id: task._id });

    await expect(asUser.mutation(api.tasks.sync.submitSteps, { id: task._id, version: 1, clientId: "c", steps: ["not json"] })).rejects.toThrow("Invalid step");
    const valid = [JSON.stringify(insertText(6, "!").toJSON())];
    await expect(asUser.mutation(api.tasks.sync.submitSteps, { id: task._id, version: 999, clientId: "c", steps: valid })).rejects.toThrow("Steps are ahead of the document");
    await expect(asUser.mutation(api.tasks.sync.submitSteps, { id: task._id, version: 0.5, clientId: "c", steps: valid })).rejects.toThrow("Steps are ahead of the document");
    await expect(
      asUser.mutation(api.tasks.sync.submitSnapshot, { id: task._id, version: 999, content: JSON.stringify(paragraphs("future")) })
    ).rejects.toThrow("Snapshot is ahead of the document");
    await expect(
      asUser.mutation(api.tasks.sync.submitSnapshot, { id: task._id, version: 1, content: JSON.stringify({ type: "doc", content: [{ type: "bogus" }] }) })
    ).rejects.toThrow("Invalid snapshot");

    await asUser.mutation(api.tasks.sync.open, { id: task._id });
    await asUser.mutation(api.tasks.core.update, { id: task._id, description: "still works" });
    const stored = await t.run((runCtx) => runCtx.db.get("tasks", task._id));
    expect(JSON.parse(stored!.description!)).toEqual(paragraphs("still works"));
  });

  test("an agent's Markdown read sees typing no snapshot has covered yet", async () => {
    const { asUser, task, project } = await setup(paragraphs("hello"));
    await asUser.mutation(api.tasks.sync.open, { id: task._id });
    await submitTyping(asUser, task._id, 1, insertText(6, " live"));
    const ref = `${project.alias}-${task.refNumber}`;

    expect((await asUser.query(api.tasks.core.getById, { id: task._id, descriptionFormat: "markdown" }))!.description).toBe("hello live");
    const { results } = await asUser.query(api.tasks.core.getByRefs, { refs: [ref], projectId: project._id, descriptionFormat: "markdown" });
    expect(results[0].task!.description).toBe("hello live");
  });

  test("permanently deleting a task deletes its doc", async () => {
    const { asUser, task, t } = await setup(paragraphs("hello"));
    await asUser.mutation(api.tasks.sync.open, { id: task._id });
    await submitTyping(asUser, task._id, 1, insertText(6, "!"));

    vi.useFakeTimers();
    try {
      await t.mutation(internal.tasks.core.permanentlyDelete, { taskId: task._id });
      await t.finishAllScheduledFunctions(vi.runAllTimers);
    } finally {
      vi.useRealTimers();
    }

    const remaining = await t.run((runCtx) => runCtx.runQuery(components.prosemirrorSync.lib.latestVersion, { id: task._id }));
    expect(remaining).toBeNull();
  });

  test("a replace that matches nothing leaves the live doc alone, even where Markdown would merge two lists", async () => {
    const list = (text: string): JSONContent => ({
      type: "bulletList",
      content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text }] }] }],
    });
    const twoLists: JSONContent = { type: "doc", content: [list("a"), list("b"), list("a")] };
    const { asUser, task } = await setup(twoLists);
    await asUser.mutation(api.tasks.sync.open, { id: task._id });

    expect(await asUser.mutation(api.tasks.core.replaceInDescription, { id: task._id, oldString: "absent", newString: "x" })).toMatchObject({ ok: false, code: "old_string_not_found" });
    expect(await asUser.mutation(api.tasks.core.replaceInDescription, { id: task._id, oldString: "a", newString: "x" })).toMatchObject({ ok: false, code: "multiple_matches" });

    expect(await asUser.query(api.tasks.sync.latestVersion, { id: task._id })).toBe(1);
    expect((await loadDoc(asUser, task._id)).doc.toJSON()).toEqual(twoLists);
  });

  test("an agent rewrite of blocks around a paragraph keeps a user's concurrent typing in it", async () => {
    const { asUser, task, t } = await setup();
    await asUser.mutation(api.tasks.sync.open, { id: task._id });
    // The user typed "!" at the end of "three" while the agent's update was in flight.
    const threeEnd = 1 + "one".length + 2 + "two".length + 2 + "three".length;

    await asUser.mutation(api.tasks.core.update, { id: task._id, description: "ONE\n\ntwo\n\nthree\n\nfour\n\nFIVE" });
    await submitTyping(asUser, task._id, 1, insertText(threeEnd, "!"));

    const { doc } = await loadDoc(asUser, task._id);
    expect(texts(doc)).toEqual(["ONE", "two", "three!", "four", "FIVE"]);
    // The agent's mutation stored its own read copy; transform does not fire onSnapshot.
    const stored = await t.run((runCtx) => runCtx.db.get("tasks", task._id));
    expect(JSON.parse(stored!.description!)).toEqual(paragraphs("ONE", "two", "three", "four", "FIVE"));
  });

  test("an agent replace keeps a user's concurrent typing in another paragraph", async () => {
    const { asUser, task } = await setup();
    await asUser.mutation(api.tasks.sync.open, { id: task._id });
    const oneEnd = 1 + "one".length;

    expect(await asUser.mutation(api.tasks.core.replaceInDescription, { id: task._id, oldString: "four", newString: "4" })).toEqual({ ok: true });
    await submitTyping(asUser, task._id, 1, insertText(oneEnd, "?"));

    expect(texts((await loadDoc(asUser, task._id)).doc)).toEqual(["one?", "two", "three", "4", "five"]);
  });
});
