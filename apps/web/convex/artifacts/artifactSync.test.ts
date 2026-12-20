/// <reference types="vite/client" />
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { Fragment, Slice } from "@tiptap/pm/model";
import { AttrStep, Mapping, ReplaceStep, Step } from "@tiptap/pm/transform";
import { api, components, internal } from "../_generated/api";
import { createTestContext } from "../../convex-testing";
import { getSchema } from "@tiptap/core";
import { ARTIFACT_SCHEMA_EXTENSIONS, getTaskDescriptionSchema } from "@/lib/tasks/task-description-markdown";
import { artifactContentCodec } from "../lib/contracts/taskDescription";
import type { Id } from "../_generated/dataModel";
import type { DatabaseReader } from "../_generated/server";
import { errors } from "./errors";
import { getAuthenticatedAccess } from "../lib/access/auth";

// Counts access checks, to show a snapshot runs one.
vi.mock("../lib/access/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/access/auth")>();
  return { ...actual, getAuthenticatedAccess: vi.fn(actual.getAuthenticatedAccess) };
});

const schema = getTaskDescriptionSchema();
const insertText = (pos: number, text: string) => new ReplaceStep(pos, pos, new Slice(Fragment.from(schema.text(text)), 0, 0));
const codecOf = (doc: { toJSON(): unknown }) => artifactContentCodec().serialize(doc.toJSON() as Parameters<ReturnType<typeof artifactContentCodec>["serialize"]>[0]);
/** The artifact row with its content from `artifactContents`. */
async function storedArtifact(db: DatabaseReader, id: Id<"artifacts">) {
  const row = await db.get("artifacts", id);
  const body = await db.query("artifactContents").withIndex("by_artifact", (q) => q.eq("artifactId", id)).unique();
  return row && { ...row, content: body?.content };
}
const FIVE = "one\n\ntwo\n\nthree\n\nfour\n\nfive";

async function setup(content = FIVE, taskOverrides: { isArchived?: boolean } = {}, owner: "task" | "project" = "task") {
  const ctx = createTestContext();
  const { project, user, asUser, t, org } = await ctx.setupProject();
  const task = await ctx.task(project._id, user._id, taskOverrides);
  const target = owner === "task" ? { taskId: task._id } : { projectId: project._id };
  const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { ...target, name: "Plan", content });
  return { ctx, project, user, asUser, t, org, task, artifactId };
}

type Client = Awaited<ReturnType<typeof setup>>["asUser"];

/** The doc as a client loads it: the snapshot plus every step after it. */
async function loadDoc(client: Client, id: Id<"artifacts">) {
  const snapshot = await client.query(api.artifacts.artifactSync.getSnapshot, { id });
  if (snapshot.content === null) throw new Error("no doc");
  let doc = schema.nodeFromJSON(JSON.parse(snapshot.content));
  let version = snapshot.version;
  for (;;) {
    const page = await client.query(api.artifacts.artifactSync.getSteps, { id, version });
    if (page.steps.length === 0) return { doc, version };
    for (const step of page.steps) doc = Step.fromJSON(schema, JSON.parse(step)).apply(doc).doc!;
    version = page.version;
  }
}

/** Submits a user's step made at `version`, rebasing it over newer steps as prosemirror-collab does. */
async function submitTyping(client: Client, id: Id<"artifacts">, version: number, step: Step) {
  const first = await client.mutation(api.artifacts.artifactSync.submitSteps, { id, version, clientId: "user", steps: [JSON.stringify(step.toJSON())] });
  if (first.status === "synced") return;
  const theirs = first.steps.map((raw) => Step.fromJSON(schema, JSON.parse(raw)));
  const rebased = step.map(new Mapping(theirs.map((s) => s.getMap())))!;
  const second = await client.mutation(api.artifacts.artifactSync.submitSteps, {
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
const ONE_END = 1 + "one".length;

async function withScheduled<T>(t: Awaited<ReturnType<typeof setup>>["t"], run: () => Promise<T>) {
  vi.useFakeTimers();
  try {
    const result = await run();
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    return result;
  } finally {
    vi.useRealTimers();
  }
}

describe("artifacts.artifactSync", () => {
  test("open creates the doc from the stored Markdown, once; a write before that creates none", async () => {
    const { asUser, artifactId } = await setup("# Plan\n\nhello");
    await asUser.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, content: "# Plan\n\nhello there" });
    expect(await asUser.query(api.artifacts.artifactSync.latestVersion, { id: artifactId })).toBeNull();

    await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });
    await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });

    expect(await asUser.query(api.artifacts.artifactSync.latestVersion, { id: artifactId })).toBe(1);
    expect(texts((await loadDoc(asUser, artifactId)).doc)).toEqual(["Plan", "hello there"]);
  });

  test("open makes an empty artifact a doc with one empty paragraph", async () => {
    const { asUser, artifactId } = await setup("");
    await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });
    expect((await loadDoc(asUser, artifactId)).doc.toJSON()).toEqual({ type: "doc", content: [{ type: "paragraph" }] });
  });

  test("checks live editing permissions; open rejects HTML artifacts and IDs that are no artifact; live writes, updates and replacements are refused on archived tasks", async () => {
    const { ctx, asUser, artifactId, task, org, project, t } = await setup();
    await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });

    const { asUser: outsider } = await ctx.setupUser();
    await expect(outsider.query(api.artifacts.artifactSync.getSnapshot, { id: artifactId })).rejects.toThrow();

    const { user: viewerUser, asUser: viewer } = await ctx.setupUser();
    await ctx.orgMember(org._id, viewerUser._id, "member");
    await ctx.projectMember(project._id, viewerUser._id, "viewer");
    expect(await viewer.query(api.artifacts.artifactSync.latestVersion, { id: artifactId })).toBe(1);
    await expect(viewer.mutation(api.artifacts.artifactSync.open, { id: artifactId })).rejects.toThrow("Permission denied");

    const html = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { taskId: task._id, name: "Report", content: "<p>hi</p>", contentType: "html" });
    await expect(asUser.mutation(api.artifacts.artifactSync.open, { id: html })).rejects.toThrow("Only Markdown artifacts can be edited live");
    await expect(asUser.query(api.artifacts.artifactSync.getSnapshot, { id: task._id })).rejects.toThrow("Document not found");

    const archived = await setup(FIVE, { isArchived: true });
    await expect(archived.asUser.mutation(api.artifacts.artifactSync.open, { id: archived.artifactId })).rejects.toThrow(
      "Artifacts on an archived task are read-only"
    );

    // Archived while an editor is connected: its steps stop landing.
    await t.run((runCtx) => runCtx.db.patch("tasks", task._id, { isArchived: true }));
    // Unarchiving would not make HTML editable, so it keeps the Markdown-only error.
    await expect(asUser.mutation(api.artifacts.artifactSync.open, { id: html })).rejects.toThrow("Only Markdown artifacts can be edited live");
    await expect(
      asUser.mutation(api.artifacts.artifactSync.submitSteps, { id: artifactId, version: 1, clientId: "c", steps: [JSON.stringify(insertText(1, "x").toJSON())] })
    ).rejects.toThrow("Artifacts on an archived task are read-only");

    // MCP and CLI writes are refused too, with or without a live doc, and nothing is written.
    const live = { artifactId, asUser, t, hasDoc: true };
    for (const fixture of [live, { ...archived, hasDoc: false }]) {
      const { artifactId: id, asUser: client, t: db } = fixture;
      expect((await client.query(api.artifacts.artifactSync.getSnapshot, { id })).content !== null).toBe(fixture.hasDoc);
      const before = await db.run((runCtx) => storedArtifact(runCtx.db, id));
      expect(before?.content).toBe(FIVE);
      for (const args of [{ name: "Renamed" }, { content: "new" }, { runId: "run-1" }]) {
        await expect(client.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId: id, ...args })).rejects.toThrow(
          "Artifacts on an archived task are read-only"
        );
      }
      await expect(client.mutation(api.artifacts.artifacts.replaceInTaskArtifact, { artifactId: id, oldString: "one", newString: "uno" })).rejects.toThrow(
        "Artifacts on an archived task are read-only"
      );
      expect(await db.run((runCtx) => storedArtifact(runCtx.db, id))).toEqual(before);
    }
    expect(codecOf((await loadDoc(asUser, artifactId)).doc)).toBe(FIVE);
  });

  test("steps that put a data: image in the doc are refused, however the JSON spells it; a /files/ image goes through and replays", async () => {
    const { asUser, artifactId } = await setup();
    await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });
    // Position 0: before the first paragraph, where a block image fits.
    const image = (src: string) => new ReplaceStep(0, 0, new Slice(Fragment.from(schema.nodes.image.create({ src })), 0, 0));
    const submitJson = (json: unknown, version: number) =>
      asUser.mutation(api.artifacts.artifactSync.submitSteps, { id: artifactId, version, clientId: "c", steps: [JSON.stringify(json)] });
    const submit = (step: Step, version: number) => submitJson(step.toJSON(), version);

    await expect(submit(image("data:image/png;base64,AA=="), 1)).rejects.toThrow(errors.ARTIFACT_DATA_IMAGE);
    expect(await submit(image("/files/k17abc"), 1)).toEqual({ status: "synced" });
    const { doc } = await loadDoc(asUser, artifactId);
    expect(doc.firstChild?.attrs.src).toBe("/files/k17abc");

    const refused: unknown[] = [
      new AttrStep(0, "src", " DATA:image/png;base64,AA==").toJSON(),
      // URL parsing drops a tab inside the scheme.
      image("da\tta:image/png;base64,AA==").toJSON(),
      // A src that isn't a string.
      { ...image("x").toJSON(), slice: { content: [{ type: "image", attrs: { src: ["data:image/png;base64,AA=="] } }] } },
      { stepType: "attr", pos: 0, attr: "src", value: ["data:x"] },
      // Discriminators ProseMirror reads as a key: ["image"] is "image".
      { ...image("x").toJSON(), slice: { content: [{ type: ["image"], attrs: { src: "data:image/png;base64,AA==" } }] } },
      { stepType: ["attr"], pos: 0, attr: "src", value: "data:image/png;base64,AA==" },
    ];
    for (const json of refused) await expect(submitJson(json, 2)).rejects.toThrow(errors.ARTIFACT_DATA_IMAGE);
    expect((await loadDoc(asUser, artifactId)).version).toBe(2);
  });

  test("a snapshot holding a data: image is refused, current or stale, and changes neither the doc nor the read copy", async () => {
    const { asUser, t, artifactId } = await setup("Hi");
    await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });
    await submitTyping(asUser, artifactId, 1, insertText(1, "x"));
    const forged = schema.node("doc", null, [schema.node("paragraph", null, [schema.text("xHi")]), schema.nodes.image.create({ src: "data:image/png;base64,AA==" })]).toJSON();
    // The same image with a discriminator ProseMirror reads as a key.
    const keyed = { ...forged, content: [forged.content[0], { ...forged.content[1], type: ["image"] }] };

    for (const content of [forged, keyed]) {
      for (const version of [2, 1]) {
        await expect(asUser.mutation(api.artifacts.artifactSync.submitSnapshot, { id: artifactId, version, content: JSON.stringify(content) })).rejects.toThrow(
          errors.ARTIFACT_DATA_IMAGE
        );
      }
    }
    expect(codecOf((await loadDoc(asUser, artifactId)).doc)).toBe("xHi");
    expect((await t.run((run) => storedArtifact(run.db, artifactId)))?.content).toBe("Hi");
  });

  test("the server codec's schema is the one ARTIFACT_SCHEMA_EXTENSIONS builds, so editor steps parse", () => {
    expect(Object.keys(artifactContentCodec().schema.nodes)).toEqual(Object.keys(getSchema(ARTIFACT_SCHEMA_EXTENSIONS).nodes));
    expect(Object.keys(artifactContentCodec().schema.marks)).toEqual(Object.keys(getSchema(ARTIFACT_SCHEMA_EXTENSIONS).marks));
  });

  // A project artifact has no task, so its save logs no activity (docs/specs/project-artifacts.md#artifacts).
  test.each(["task", "project"] as const)("a %s artifact's snapshot writes content, preview, updatedBy and updatedAt, logs activity only on a task, and checks access once", async (owner) => {
    const { asUser, artifactId, project, t, user } = await setup("hello", {}, owner);
    await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });
    await submitTyping(asUser, artifactId, 1, insertText(6, " world"));
    const { doc, version } = await loadDoc(asUser, artifactId);
    const before = await t.run((runCtx) => storedArtifact(runCtx.db, artifactId));
    vi.mocked(getAuthenticatedAccess).mockClear();

    await withScheduled(t, () =>
      asUser.mutation(api.artifacts.artifactSync.submitSnapshot, { id: artifactId, version, content: JSON.stringify(doc.toJSON()) })
    );
    expect(getAuthenticatedAccess).toHaveBeenCalledTimes(1);

    const stored = await t.run((runCtx) => storedArtifact(runCtx.db, artifactId));
    expect(stored).toMatchObject({ content: "hello world", preview: "hello world", updatedBy: user._id });
    expect(stored!.updatedAt).toBeGreaterThanOrEqual(before!.updatedAt);
    const listed = await asUser.query(api.artifacts.artifacts.listProjectArtifacts, { projectId: project._id, paginationOpts: { numItems: 10, cursor: null } });
    expect(listed.page.map((artifact) => artifact.preview)).toEqual(owner === "project" ? ["hello world"] : []);
    const logs = await t.run((run) => run.db.query("taskActivityLogs").collect());
    expect(logs.filter((log) => log.eventType === "artifact_updated")).toHaveLength(owner === "task" ? 1 : 0);
  });

  test("open catches up a snapshot the last editor never sent", async () => {
    const { asUser, artifactId, t } = await setup("hello");
    await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });
    await submitTyping(asUser, artifactId, 1, insertText(6, " again"));

    await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });

    const stored = await t.run((runCtx) => storedArtifact(runCtx.db, artifactId));
    expect(stored!.content).toBe("hello again");
    // The card reads the preview, so catching up refreshes it too (docs/specs/project-artifacts.md#artifacts).
    expect(stored!.preview).toBe("hello again");
  });

  test("an agent rewrite keeps a user's concurrent typing in a paragraph it left alone, and stores the doc's Markdown", async () => {
    const { asUser, artifactId, t } = await setup();
    await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });

    await asUser.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, content: "one\n\ntwo\n\nthree\n\nfour\n\nFIVE" });
    await submitTyping(asUser, artifactId, 1, insertText(ONE_END, "?"));

    expect(texts((await loadDoc(asUser, artifactId)).doc)).toEqual(["one?", "two", "three", "four", "FIVE"]);
    const stored = await t.run((runCtx) => storedArtifact(runCtx.db, artifactId));
    expect(stored!.content).toBe("one\n\ntwo\n\nthree\n\nfour\n\nFIVE");
  });

  test("a replace matches the live doc, keeps concurrent typing, and leaves the doc alone when nothing matches", async () => {
    const { asUser, artifactId, t } = await setup();
    await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });
    // Typed, never snapshotted: the read copy doesn't have "one!" yet.
    await submitTyping(asUser, artifactId, 1, insertText(ONE_END, "!"));

    expect(await asUser.mutation(api.artifacts.artifacts.replaceInTaskArtifact, { artifactId, oldString: "one!", newString: "1" })).toEqual({ ok: true });
    await submitTyping(asUser, artifactId, 2, insertText(1 + "one!".length + 2 + "two".length, "?"));
    expect(texts((await loadDoc(asUser, artifactId)).doc)).toEqual(["1", "two?", "three", "four", "five"]);

    const version = await asUser.query(api.artifacts.artifactSync.latestVersion, { id: artifactId });
    expect(await asUser.mutation(api.artifacts.artifacts.replaceInTaskArtifact, { artifactId, oldString: "absent", newString: "x" })).toMatchObject({
      ok: false,
      code: "old_string_not_found",
    });
    expect(await asUser.query(api.artifacts.artifactSync.latestVersion, { id: artifactId })).toBe(version);
    const stored = await t.run((runCtx) => storedArtifact(runCtx.db, artifactId));
    expect(stored!.content).toBe("1\n\ntwo\n\nthree\n\nfour\n\nfive");
  });

  // Not in the replace test above: its five paragraphs and their asserted texts have no code block.
  test("a replace elsewhere keeps a fenced block with its language byte for byte", async () => {
    // The ordered-list fence gained a space per write (OS-2916).
    const fences = "```ts\nconst a = `x`;\n\nlet b;\n```\n\n```mermaid\nflowchart LR\n  A -->|go| B\n```\n\n1. Run:\n   ```bash\n   a\n   ```";
    const { asUser, artifactId, t } = await setup(`Intro\n\n${fences}\n\nOutro`);
    await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });

    expect(await asUser.mutation(api.artifacts.artifacts.replaceInTaskArtifact, { artifactId, oldString: "Outro", newString: "End" })).toEqual({ ok: true });

    expect((await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId }))!.content).toBe(`Intro\n\n${fences}\n\nEnd`);
    const stored = await t.run((runCtx) => storedArtifact(runCtx.db, artifactId));
    expect(stored!.content).toBe(`Intro\n\n${fences}\n\nEnd`);
  });

  test("an agent read and comment anchor see typing no snapshot has covered yet; the web's read copy does not", async () => {
    const { asUser, artifactId } = await setup("hello");
    await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });
    await submitTyping(asUser, artifactId, 1, insertText(6, " live"));

    expect((await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId }))!.content).toBe("hello live");
    expect((await asUser.query(api.artifacts.artifacts.getTaskArtifactSafe, { artifactId }))!.content).toBe("hello");
    // An agent can anchor a comment on the text it just read.
    await expect(asUser.mutation(api.artifacts.artifactComments.create, { artifactId, content: "Why?", anchorText: "live" })).resolves.toBeDefined();
  });

  test("a move keeps the doc; deleting the artifact or its task for good deletes it", async () => {
    const { ctx, asUser, artifactId, project, user, t, task } = await setup("hello");
    await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });
    const target = await ctx.task(project._id, user._id);
    await asUser.mutation(api.artifacts.artifacts.moveTaskArtifact, { artifactId, taskId: target._id });
    expect(await asUser.query(api.artifacts.artifactSync.latestVersion, { id: artifactId })).toBe(1);

    const docVersion = (id: string) => t.run((runCtx) => runCtx.runQuery(components.prosemirrorSync.lib.latestVersion, { id }));
    await withScheduled(t, () => asUser.mutation(api.artifacts.artifacts.deleteTaskArtifact, { artifactId }));
    expect(await docVersion(artifactId)).toBeNull();

    const second = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { taskId: task._id, name: "Notes", content: "hi" });
    await asUser.mutation(api.artifacts.artifactSync.open, { id: second });
    await withScheduled(t, () => t.mutation(internal.tasks.core.permanentlyDelete, { taskId: task._id }));
    expect(await docVersion(second)).toBeNull();
  });

  test("deleting an artifact removes its presence room, an HTML artifact's too", async () => {
    const { asUser, task, t } = await setup();
    const html = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { taskId: task._id, name: "Report", content: "<p>hi</p>", contentType: "html" });
    await asUser.mutation(api.artifacts.artifactSync.heartbeat, { id: html, sessionId: "a" });

    await withScheduled(t, () => asUser.mutation(api.artifacts.artifacts.deleteTaskArtifact, { artifactId: html }));

    const room = await t.run((runCtx) => runCtx.runQuery(components.presence.public.listRoom, { roomId: html }));
    expect(room).toEqual([]);
  });

  // docs/specs/project-artifacts.md#versions: the live paths. Version basics are in artifacts.test.ts.
  describe("versions", () => {
    const page = { numItems: 50, cursor: null };
    const page50 = page;
    const reasons = async (client: Client, artifactId: Id<"artifacts">) =>
      (await client.query(api.artifacts.artifacts.listArtifactVersions, { artifactId, paginationOpts: page })).page.map((version) => [version.reason, version.createdBy]);
    async function snapshot(t: Awaited<ReturnType<typeof setup>>["t"], client: Client, id: Id<"artifacts">) {
      const { doc, version } = await loadDoc(client, id);
      await client.mutation(api.artifacts.artifactSync.submitSnapshot, { id, version, content: JSON.stringify(doc.toJSON()) });
      await t.finishAllScheduledFunctions(vi.runAllTimers);
    }

    test("a person's saves within 10 minutes stay one version; a later save, or another person's, opens a new one", async () => {
      vi.useFakeTimers({ now: new Date("2026-12-17T10:00:00Z") });
      try {
        const { ctx, org, project, asUser, artifactId, t, user } = await setup("hello");
        const other = await ctx.user();
        await ctx.orgMember(org._id, other._id, "member");
        await ctx.projectMember(project._id, other._id, "member");
        const asOther = ctx.asUser(other);
        await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });

        await submitTyping(asUser, artifactId, 1, insertText(6, " a"));
        await snapshot(t, asUser, artifactId);
        vi.advanceTimersByTime(9 * 60_000);
        await submitTyping(asUser, artifactId, 2, insertText(8, "b"));
        await snapshot(t, asUser, artifactId);
        expect(await reasons(asUser, artifactId)).toEqual([["edit", user._id]]);

        vi.advanceTimersByTime(2 * 60_000);
        await submitTyping(asUser, artifactId, 3, insertText(9, "c"));
        await snapshot(t, asUser, artifactId);
        await submitTyping(asOther, artifactId, 4, insertText(10, "d"));
        await snapshot(t, asOther, artifactId);
        expect(await reasons(asUser, artifactId)).toEqual([["edit", other._id], ["edit", user._id], ["edit", user._id]]);

        const [, second, first] = (await asUser.query(api.artifacts.artifacts.listArtifactVersions, { artifactId, paginationOpts: page })).page;
        const read = (versionId: Id<"artifactVersions">) => asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId, versionId });
        expect((await read(first._id))?.content).toBe("hello ab");
        expect((await read(second._id))?.content).toBe("hello abc");
      } finally {
        vi.useRealTimers();
      }
    });

    const bodies = async (client: Client, artifactId: Id<"artifacts">) => {
      const { page } = await client.query(api.artifacts.artifacts.listArtifactVersions, { artifactId, paginationOpts: page50 });
      return Promise.all(
        page.map(async (version) => [version.reason, (await client.query(api.artifacts.artifacts.getTaskArtifact, { artifactId, versionId: version._id }))?.content])
      );
    };

    test.each([
      ["no reopen", false, false],
      ["a reopen", true, false],
      ["an agent writing back what it read", false, true],
    ])("typing no snapshot covered gets a version of its own, so the agent's version keeps the agent's text (%s)", async (_case, reopen, echo) => {
      const { asUser, artifactId, t } = await setup("hello");
      const { key } = await asUser.mutation(api.apiKeys.core.create, { name: "CLI", expiresAt: Date.now() + 86_400_000 });
      await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });
      await t.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, content: "agent", apiKey: key });
      const { version } = await loadDoc(asUser, artifactId);
      await submitTyping(asUser, artifactId, version, insertText(1 + "agent".length, " typed"));
      // The tab closed before its snapshot; the next open catches the read copy up.
      if (reopen) await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });
      // A write that changes nothing must not take the typing into the read copy unrecorded.
      if (echo) await t.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, content: "agent typed", apiKey: key });

      await t.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, content: "second", apiKey: key });

      expect(await bodies(asUser, artifactId)).toEqual([
        ["agent", "second"],
        ["edit", "agent typed"],
        ["agent", "agent"],
        ["edit", "hello"],
      ]);
    });

    test.each(["no typing", "type and undo, then a snapshot", "type and undo, then a reopen"])(
      "a doc whose Markdown the editor spells differently records no edit (%s)",
      async (variant) => {
      vi.useFakeTimers();
      onTestFinished(() => void vi.useRealTimers());
      const { asUser, artifactId, t } = await setup("hello");
      const { key } = await asUser.mutation(api.apiKeys.core.create, { name: "CLI", expiresAt: Date.now() + 86_400_000 });
      // Written before any live doc, as the agent spelled it: the doc serializes it as `- foo` and `**b**`.
      const agentSpelling = "* foo\n\n__b__\n";
      await t.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, content: agentSpelling, apiKey: key });
      await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });
      if (variant !== "no typing") {
        // Inside "foo": the list's paragraph text starts at 3.
        const { version } = await loadDoc(asUser, artifactId);
        await submitTyping(asUser, artifactId, version, insertText(6, "!"));
        await submitTyping(asUser, artifactId, version + 1, new ReplaceStep(6, 7, Slice.empty));
        if (variant.endsWith("snapshot")) await snapshot(t, asUser, artifactId);
        else await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });
        expect((await t.run((runCtx) => storedArtifact(runCtx.db, artifactId)))!.content).toBe(agentSpelling);
      }

      await t.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, content: "second", apiKey: key });

      expect(await bodies(asUser, artifactId)).toEqual([
        ["agent", "second"],
        ["agent", agentSpelling],
        ["edit", "hello"],
      ]);
    });

    test.each([
      [5, false, [["agent", "x"], ["edit", "started!"]]],
      [11, false, [["agent", "x"], ["edit", "started!"], ["edit", "started"]]],
      [11, true, [["agent", "x"], ["edit", "started!"], ["edit", "started"]]],
    ])("typing after %i minutes, then an agent rewrite, keeps the session's last save once the session is over (reopened: %s)", async (minutes, reopen, expected) => {
      vi.useFakeTimers({ now: new Date("2026-12-17T10:00:00Z") });
      onTestFinished(() => void vi.useRealTimers());
      const { asUser, artifactId, t } = await setup("start");
      const { key } = await asUser.mutation(api.apiKeys.core.create, { name: "CLI", expiresAt: Date.now() + 86_400_000 });
      await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });
      await submitTyping(asUser, artifactId, 1, insertText(6, "ed"));
      await snapshot(t, asUser, artifactId);
      vi.advanceTimersByTime(minutes * 60_000);
      await submitTyping(asUser, artifactId, 2, insertText(8, "!"));
      if (reopen) await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });

      await t.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, content: "x", apiKey: key });

      expect(await bodies(asUser, artifactId)).toEqual(expected);
    });

    test.each([false, true])("an artifact from before versions keeps its last save and the typing after it as two versions (reopened: %s)", async (reopen) => {
      const { asUser, artifactId, t } = await setup("legacy");
      const { key } = await asUser.mutation(api.apiKeys.core.create, { name: "CLI", expiresAt: Date.now() + 86_400_000 });
      await t.run(async (run) => {
        for (const version of await run.db.query("artifactVersions").collect()) await run.db.delete("artifactVersions", version._id);
      });
      await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });
      await submitTyping(asUser, artifactId, 1, insertText(1 + "legacy".length, " typed"));
      if (reopen) await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });

      await t.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, content: "agent", apiKey: key });

      expect(await bodies(asUser, artifactId)).toEqual([
        ["agent", "agent"],
        ["edit", "legacy typed"],
        ["edit", "legacy"],
      ]);
    });

    test("your save after your own agent's write, or after a restore, opens a version of its own", async () => {
      vi.useFakeTimers();
      onTestFinished(() => void vi.useRealTimers());
      const { asUser, artifactId, t } = await setup("hello");
      const { key } = await asUser.mutation(api.apiKeys.core.create, { name: "CLI", expiresAt: Date.now() + 86_400_000 });
      await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });
      await t.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, content: "agent", apiKey: key });
      const typeAndSave = async (text: string) => {
        const { doc, version } = await loadDoc(asUser, artifactId);
        await submitTyping(asUser, artifactId, version, insertText(doc.content.size - 1, text));
        await snapshot(t, asUser, artifactId);
      };

      await typeAndSave("!");
      expect((await reasons(asUser, artifactId)).map(([reason]) => reason)).toEqual(["edit", "agent", "edit"]);

      const [, , first] = (await asUser.query(api.artifacts.artifacts.listArtifactVersions, { artifactId, paginationOpts: page50 })).page;
      await asUser.mutation(api.artifacts.artifacts.restoreArtifactVersion, { artifactId, versionId: first._id });
      await typeAndSave("?");
      expect((await reasons(asUser, artifactId)).map(([reason]) => reason)).toEqual(["edit", "restore", "edit", "agent", "edit"]);
    });

    test("an agent rewrite keeps typing no snapshot covered as a version; a restore reaches open editors as steps", async () => {
      const { asUser, artifactId, t } = await setup("hello");
      const { key } = await asUser.mutation(api.apiKeys.core.create, { name: "CLI", expiresAt: Date.now() + 86_400_000 });
      await asUser.mutation(api.artifacts.artifactSync.open, { id: artifactId });
      await submitTyping(asUser, artifactId, 1, insertText(6, " typed"));

      await t.mutation(api.artifacts.artifacts.updateTaskArtifact, { artifactId, content: "agent", apiKey: key });

      const [agent, mine] = (await asUser.query(api.artifacts.artifacts.listArtifactVersions, { artifactId, paginationOpts: page })).page;
      expect(agent.reason).toBe("agent");
      expect((await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId, versionId: mine._id }))?.content).toBe("hello typed");

      const before = (await loadDoc(asUser, artifactId)).version;
      await asUser.mutation(api.artifacts.artifacts.restoreArtifactVersion, { artifactId, versionId: mine._id });
      const after = await loadDoc(asUser, artifactId);
      expect(after.version).toBeGreaterThan(before);
      expect(texts(after.doc)).toEqual(["hello typed"]);
      expect((await t.run((runCtx) => storedArtifact(runCtx.db, artifactId)))!.content).toBe("hello typed");
      expect((await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId, versionId: agent._id }))?.content).toBe("agent");
    });
  });
});
