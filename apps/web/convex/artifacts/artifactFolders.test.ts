/// <reference types="vite/client" />
import { describe, expect, test, vi } from "vitest";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { createTestContext } from "../../convex-testing";
import { errors } from "./errors";
import type { ArtifactBatchMoveResult } from "./lib/validators";

// docs/specs/project-artifacts.md#folders. artifacts.test.ts covers the files themselves; folders are their own module.
const { artifactFolders, artifacts } = api.artifacts;
const firstPage = { numItems: 20, cursor: null };

async function setup(options?: Parameters<typeof createTestContext>[0]) {
  const ctx = createTestContext(options);
  const base = await ctx.setupProject();
  const { org, project } = base;
  const member = await ctx.user();
  await ctx.orgMember(org._id, member._id, "member");
  await ctx.projectMember(project._id, member._id, "member");
  const viewer = await ctx.user();
  await ctx.orgMember(org._id, viewer._id, "member");
  await ctx.projectMember(project._id, viewer._id, "viewer");
  const outsider = await ctx.user();
  await ctx.orgMember(org._id, outsider._id, "member");
  const projectId = project._id;
  const folder = (name: string, parentId?: Id<"artifactFolders">) => base.asUser.mutation(artifactFolders.create, { projectId, name, parentId });
  return { ctx, ...base, projectId, member, asMember: ctx.asUser(member), asViewer: ctx.asUser(viewer), asOutsider: ctx.asUser(outsider), folder };
}

describe("artifact folders", () => {
  test("nest, repeat names, and list one level by name; the path runs from the root down", async () => {
    const { asUser, asViewer, projectId, user, folder, t } = await setup();
    const design = await folder("  Design ");
    const design2 = await folder("Design");
    await folder("archive");
    const nested = await folder("Design", design);

    const root = await asViewer.query(artifactFolders.list, { projectId });
    // Case doesn't split the order, and IDs tell the two Designs apart.
    expect(root.map((item) => item.name)).toEqual(["archive", "Design", "Design"]);
    expect(root.slice(1).map((item) => item._id)).toEqual([design, design2]);
    expect(root[1]).toMatchObject({ visibility: "team", createdBy: user._id });
    expect(root[1]).not.toHaveProperty("nameSortKey");
    expect((await asUser.query(artifactFolders.list, { projectId, parentId: design })).map((item) => item._id)).toEqual([nested]);
    expect(await asUser.query(artifactFolders.list, { projectId, parentId: design2 })).toEqual([]);

    // A search finds them at any depth, each with what is above it.
    expect((await asViewer.query(artifactFolders.search, { projectId, search: " des-" })).map((item) => [item._id, item.path]).sort()).toEqual(
      [[design, []], [design2, []], [nested, [{ _id: design, name: "Design", visibility: "team" }]]].sort()
    );
    expect(await asViewer.query(artifactFolders.search, { projectId, search: " - " })).toEqual([]);

    expect(await asViewer.query(artifactFolders.getPath, { projectId, folderId: nested })).toEqual([
      { _id: design, name: "Design", visibility: "team" },
      { _id: nested, name: "Design", visibility: "team" },
    ]);
    await asUser.mutation(artifactFolders.update, { folderId: design, name: " zebra " });
    expect((await asUser.query(artifactFolders.list, { projectId })).map((item) => item.name)).toEqual(["archive", "Design", "zebra"]);
    expect((await asUser.query(artifactFolders.getPath, { projectId, folderId: nested }))?.[0].name).toBe("zebra");

    await expect(folder("  ")).rejects.toThrow(errors.ARTIFACT_FOLDER_NAME_REQUIRED);
    await expect(asUser.mutation(artifactFolders.update, { folderId: design, name: "x".repeat(121) })).rejects.toThrow(errors.artifactFolderNameTooLong(120));

    // The 201st folder in one place is refused, not silently left out of the list.
    await t.run(async (run) => {
      const { _id, _creationTime, ...row } = (await run.db.get("artifactFolders", nested))!;
      void _id;
      void _creationTime;
      for (let index = 0; index < 199; index++) await run.db.insert("artifactFolders", row);
    });
    await expect(folder("One more", design)).rejects.toThrow("At most 200 folders fit in one place");
  });

  // The test above is about names and order, and its folders are colorless.
  test("a palette color is set, kept through a rename and a move, and cleared; subfolders don't take it", async () => {
    const { asUser, asMember, projectId, folder, t } = await setup();
    const blue = "#3b82f6";
    const folderId = await asUser.mutation(artifactFolders.create, { projectId, name: "Design", color: blue });
    const nested = await folder("Nested", folderId);
    const target = await folder("Target");
    const colorOf = async (id: Id<"artifactFolders">, parentId?: Id<"artifactFolders">) =>
      (await asMember.query(artifactFolders.list, { projectId, parentId })).find((item) => item._id === id)?.color;
    expect(await colorOf(folderId)).toBe(blue);
    expect(await colorOf(nested, folderId)).toBeUndefined();

    await asUser.mutation(artifactFolders.update, { folderId, name: "Brand" });
    await asUser.mutation(artifactFolders.move, { folderId, parentId: target });
    expect(await colorOf(folderId, target)).toBe(blue);

    // A color alone leaves the name and its place in the order.
    await asMember.mutation(artifactFolders.update, { folderId, color: "#fde047" });
    expect(await t.run((run) => run.db.get("artifactFolders", folderId))).toMatchObject({ name: "Brand", nameSortKey: "brand", color: "#fde047" });
    for (const bad of ["#123456", "blue", ""]) {
      await expect(asUser.mutation(artifactFolders.update, { folderId, color: bad })).rejects.toThrow(errors.ARTIFACT_FOLDER_COLOR_INVALID);
      await expect(asUser.mutation(artifactFolders.create, { projectId, name: "Bad", color: bad })).rejects.toThrow(errors.ARTIFACT_FOLDER_COLOR_INVALID);
    }
    // The CLI has no other way to say which ones exist.
    expect(errors.ARTIFACT_FOLDER_COLOR_INVALID).toContain(blue);
    await asUser.mutation(artifactFolders.update, { folderId, color: null });
    expect(await t.run((run) => run.db.get("artifactFolders", folderId))).not.toHaveProperty("color");
  });

  test("only an empty folder is deleted, and a hidden private artifact counts", async () => {
    const { asUser, asMember, projectId, folder, t } = await setup();
    const parent = await folder("Parent");
    const child = await folder("Child", parent);
    await expect(asUser.mutation(artifactFolders.remove, { folderId: parent })).rejects.toThrow(errors.ARTIFACT_FOLDER_NOT_EMPTY);

    const secret = await asMember.mutation(artifacts.createTaskArtifact, { folderId: child, name: "Secret", visibility: "private" });
    expect((await asUser.query(artifacts.listProjectArtifacts, { projectId, folderId: child, paginationOpts: firstPage })).page).toEqual([]);
    // It looks empty to this member. The message names neither the file nor its owner.
    await expect(asUser.mutation(artifactFolders.remove, { folderId: child })).rejects.toThrow(errors.ARTIFACT_FOLDER_NOT_EMPTY);

    await asMember.mutation(artifacts.deleteTaskArtifact, { artifactId: secret });
    await asUser.mutation(artifactFolders.remove, { folderId: child });
    await asUser.mutation(artifactFolders.remove, { folderId: parent });
    expect(await t.run((run) => run.db.query("artifactFolders").collect())).toEqual([]);
    expect(await asUser.query(artifactFolders.getPath, { projectId, folderId: child })).toBeNull();
  });

  // The test above keeps the owner in the project; here they have left, so nobody else could ever empty the folder.
  test("a departed member's private files don't block a delete: they move to the root, still private", async () => {
    const { asUser, asMember, member, projectId, folder, t } = await setup();
    const folderId = await folder("Design");
    const artifactId = await asMember.mutation(artifacts.createTaskArtifact, { folderId, name: "Left behind", visibility: "private" });
    const teamFile = await asUser.mutation(artifacts.createTaskArtifact, { folderId, name: "Shared" });
    await asUser.mutation(api.projects.members.remove, { projectId, userId: member._id });

    // A team file still blocks it, and then nothing moves.
    await expect(asUser.mutation(artifactFolders.remove, { folderId })).rejects.toThrow(errors.ARTIFACT_FOLDER_NOT_EMPTY);
    expect((await t.run((run) => run.db.get("artifacts", artifactId)))?.folderId).toBe(folderId);

    await asUser.mutation(artifacts.deleteTaskArtifact, { artifactId: teamFile });
    await asUser.mutation(artifactFolders.remove, { folderId });
    const left = await t.run((run) => run.db.get("artifacts", artifactId));
    expect(left).toMatchObject({ name: "Left behind", visibility: "private", createdBy: member._id });
    expect(left).not.toHaveProperty("folderId");
  });

  test("viewers read; outsiders, other projects, and bad IDs find nothing", async () => {
    const { ctx, org, user, asUser, asViewer, asOutsider, t, projectId, folder } = await setup();
    const folderId = await folder("Design");
    const other = await ctx.project(org._id, user._id);

    for (const [as, denied] of [
      [asViewer, "Permission denied: task:update"],
      [asOutsider, "Not a member of this workspace"],
    ] as const) {
      await expect(as.mutation(artifactFolders.create, { projectId, name: "Mine" })).rejects.toThrow(denied);
      await expect(as.mutation(artifactFolders.update, { folderId, name: "Mine" })).rejects.toThrow(denied);
      await expect(as.mutation(artifactFolders.update, { folderId, color: "#3b82f6" })).rejects.toThrow(denied);
      await expect(as.mutation(artifactFolders.remove, { folderId })).rejects.toThrow(denied);
    }
    for (const as of [asOutsider, t]) {
      expect(await as.query(artifactFolders.list, { projectId })).toEqual([]);
      expect(await as.query(artifactFolders.search, { projectId, search: "design" })).toEqual([]);
      expect(await as.query(artifactFolders.getPath, { projectId, folderId })).toBeNull();
    }

    // Another project's page doesn't open this folder, and nothing is created across projects.
    expect(await asUser.query(artifactFolders.getPath, { projectId: other._id, folderId })).toBeNull();
    expect(await asUser.query(artifactFolders.search, { projectId: other._id, search: "design" })).toEqual([]);
    await expect(asUser.mutation(artifactFolders.create, { projectId: other._id, parentId: folderId, name: "Cross" })).rejects.toThrow(errors.ARTIFACT_FOLDER_NOT_FOUND);
    await expect(asUser.mutation(artifacts.createTaskArtifact, { projectId: other._id, folderId, name: "Cross" })).rejects.toThrow(errors.ARTIFACT_FOLDER_NOT_FOUND);

    // A mistyped link reads as an empty, missing folder, never as the root.
    await asUser.mutation(artifacts.createTaskArtifact, { projectId, name: "At the root" });
    for (const bad of ["nope", "", projectId]) {
      expect(await asUser.query(artifactFolders.getPath, { projectId, folderId: bad })).toBeNull();
      expect(await asUser.query(artifactFolders.list, { projectId, parentId: bad })).toEqual([]);
      expect((await asUser.query(artifacts.listProjectArtifacts, { projectId, folderId: bad, paginationOpts: firstPage })).page).toEqual([]);
    }
  });

  test("a folder lists its own files with the page's filters and sorts; without one, lists and search cover every folder", async () => {
    const { ctx, user, asUser, asMember, projectId, folder } = await setup();
    const design = await folder("Design");
    const deep = await folder("Deep", design);
    const create = (as: typeof asUser, name: string, args: { folderId?: Id<"artifactFolders">; visibility?: "private"; contentType?: "html" }) =>
      as.mutation(artifacts.createTaskArtifact, { projectId, name, ...args });
    await create(asUser, "Root doc", {});
    await create(asUser, "B doc", { folderId: design });
    await create(asMember, "a doc", { folderId: design, contentType: "html" });
    await create(asMember, "Hidden doc", { folderId: design, visibility: "private" });
    await create(asUser, "Mine doc", { folderId: design, visibility: "private" });
    await create(asUser, "Deep doc", { folderId: deep });
    // Also without a folder, but the task's.
    const task = await ctx.task(projectId, user._id);
    await asUser.mutation(artifacts.createTaskArtifact, { taskId: task._id, name: "Task doc" });

    const names = async (args: Partial<Parameters<typeof asUser.query<typeof artifacts.listProjectArtifacts>>[1]>) =>
      (await asUser.query(artifacts.listProjectArtifacts, { projectId, sort: "name", paginationOpts: firstPage, ...args })).page.map((item) => item.name);

    expect(await names({ folderId: null })).toEqual(["Root doc"]);
    expect(await names({ folderId: design })).toEqual(["a doc", "B doc", "Mine doc"]);
    expect(await names({ folderId: design, sort: "createdAt" })).toHaveLength(3);
    expect(await names({ folderId: design, sort: "updatedAt" })).toHaveLength(3);
    expect(await names({ folderId: design, owner: "private" })).toEqual(["Mine doc"]);
    expect(await names({ folderId: design, owner: "you" })).toEqual(["B doc", "Mine doc"]);
    expect(await names({ folderId: design, owner: "sharedWithYou" })).toEqual(["a doc"]);
    expect(await names({ folderId: design, contentType: "html" })).toEqual(["a doc"]);
    expect(await names({ folderId: deep })).toEqual(["Deep doc"]);

    // Pages follow on at the root, where the index key has no folder.
    await create(asUser, "Second root doc", {});
    const first = await asUser.query(artifacts.listProjectArtifacts, { projectId, sort: "name", folderId: null, paginationOpts: { numItems: 1, cursor: null } });
    expect(first.page.map((item) => item.name)).toEqual(["Root doc"]);
    expect(await names({ folderId: null, paginationOpts: { numItems: 20, cursor: first.continueCursor } })).toEqual(["Second root doc"]);

    // What agents and `@` mentions read: every folder, and still no one else's private file.
    expect((await names({ sort: "updatedAt" })).sort()).toEqual(["B doc", "Deep doc", "Mine doc", "Root doc", "Second root doc", "a doc"]);
    expect((await names({ search: "doc", folderId: deep })).sort()).toEqual(["B doc", "Deep doc", "Mine doc", "Root doc", "Second root doc", "a doc"]);
    expect((await names({ search: "deep" }))).toEqual(["Deep doc"]);
    // A result can be anywhere, so the page asks for its folder's name; other searches and a folder's own list don't read it.
    const where = async (args: Partial<Parameters<typeof asUser.query<typeof artifacts.listProjectArtifacts>>[1]>) =>
      (await asUser.query(artifacts.listProjectArtifacts, { projectId, paginationOpts: firstPage, ...args })).page.map((item) => [item.name, item.folderName]).sort();
    expect(await where({ search: "doc", withFolderNames: true })).toEqual([["B doc", "Design"], ["Deep doc", "Deep"], ["Mine doc", "Design"], ["Root doc", undefined], ["Second root doc", undefined], ["a doc", "Design"]]);
    await asUser.mutation(artifactFolders.update, { folderId: deep, color: "#3b82f6" });
    const [colored] = (await asUser.query(artifacts.listProjectArtifacts, { projectId, paginationOpts: firstPage, search: "deep", withFolderNames: true })).page;
    expect(colored).toMatchObject({ folderName: "Deep", folderColor: "#3b82f6" });
    expect(await where({ search: "deep" })).toEqual([["Deep doc", undefined]]);
    expect(await where({ folderId: deep })).toEqual([["Deep doc", undefined]]);
  });

  test("an artifact knows its folder, and leaves it for a task and back at the root", async () => {
    const { ctx, user, asUser, projectId, folder } = await setup();
    const task = await ctx.task(projectId, user._id);
    const folderId = await folder("Design");
    // A folder alone names the project, and its documents are Team.
    const artifactId = await asUser.mutation(artifacts.createTaskArtifact, { folderId, name: "Spec" });
    const read = () => asUser.query(artifacts.getTaskArtifactSafe, { artifactId });
    expect(await read()).toMatchObject({ projectId, visibility: "team", folderId, folder: { _id: folderId, name: "Design" } });

    await asUser.mutation(artifacts.moveTaskArtifact, { artifactId, taskId: task._id });
    expect(await read()).toMatchObject({ taskId: task._id, folder: null });
    expect(await read()).not.toHaveProperty("folderId");
    await asUser.mutation(artifacts.moveTaskArtifact, { artifactId, taskId: null });
    expect(await read()).not.toHaveProperty("folderId");
    await asUser.mutation(artifactFolders.remove, { folderId });

    const again = await folder("Design");
    await expect(asUser.mutation(artifacts.createTaskArtifact, { taskId: task._id, folderId: again, name: "Both" })).rejects.toThrow(errors.ARTIFACT_FOLDER_PROJECT_ONLY);
  });

  // docs/specs/project-artifacts.md#moving. The tests above never change a parent, and artifacts.test.ts covers moves to and from tasks.
  test("a file moves between folders and the root with everything on it, and a private one stays private", async () => {
    const { ctx, org, asUser, asMember, user, projectId, folder, t } = await setup();
    const design = await folder("Design");
    const deep = await folder("Deep", design);
    const artifactId = await asUser.mutation(artifacts.createTaskArtifact, { projectId, name: "Spec", content: "findings here" });
    await asUser.mutation(artifacts.createTaskArtifact, { folderId: deep, name: "Spec" });
    await asUser.mutation(artifacts.pinArtifact, { artifactId });
    await asUser.mutation(api.artifacts.artifactComments.create, { artifactId, content: "Check this", anchorText: "findings" });
    const secret = await asMember.mutation(artifacts.createTaskArtifact, { projectId, name: "Secret", visibility: "private" });
    const everything = () =>
      t.run(async (run) => ({
        artifact: await run.db.get("artifacts", artifactId),
        pins: await run.db.query("artifactPins").collect(),
        comments: await run.db.query("artifactComments").collect(),
        versions: await run.db.query("artifactVersions").collect(),
      }));
    const before = await everything();
    const move = (folderId: Id<"artifactFolders"> | null, expectedFolderId?: Id<"artifactFolders"> | null) =>
      asMember.mutation(artifacts.moveTaskArtifact, { artifactId, taskId: null, folderId, expectedFolderId });

    // Only the folder changes: not the editor, not the time.
    await move(design, null);
    expect(await everything()).toEqual({ ...before, artifact: { ...before.artifact, folderId: design } });
    await move(deep, design);
    // No folder named: a move to the project leaves it where it is.
    await asMember.mutation(artifacts.moveTaskArtifact, { artifactId, taskId: null });
    expect((await everything()).artifact?.folderId).toBe(deep);

    // It was shown somewhere else, so the move is refused, to another place or to the one it is in.
    for (const expected of [design, null]) {
      await expect(move(null, expected)).rejects.toThrow(errors.ARTIFACT_MOVED);
      await expect(move(deep, expected)).rejects.toThrow(errors.ARTIFACT_MOVED);
    }
    await move(null, deep);
    expect(await everything()).toEqual(before);

    await asMember.mutation(artifacts.moveTaskArtifact, { artifactId: secret, taskId: null, folderId: design });
    expect(await t.run((run) => run.db.get("artifacts", secret))).toMatchObject({ folderId: design, visibility: "private" });
    await expect(asUser.mutation(artifacts.moveTaskArtifact, { artifactId: secret, taskId: null, folderId: null })).rejects.toThrow(errors.ARTIFACT_NOT_FOUND);

    const other = await ctx.project(org._id, user._id);
    const elsewhere = await asUser.mutation(artifactFolders.create, { projectId: other._id, name: "Elsewhere" });
    const gone = await folder("Gone");
    await asUser.mutation(artifactFolders.remove, { folderId: gone });
    for (const bad of [elsewhere, gone]) {
      await expect(asUser.mutation(artifacts.moveTaskArtifact, { artifactId, taskId: null, folderId: bad })).rejects.toThrow(errors.ARTIFACT_FOLDER_NOT_FOUND);
      await expect(asUser.mutation(artifactFolders.move, { folderId: deep, parentId: bad })).rejects.toThrow(errors.ARTIFACT_FOLDER_NOT_FOUND);
    }
  });

  test("a task's artifact moves straight into a folder; a task has no folders", async () => {
    const { ctx, org, user, asUser, projectId, folder, t } = await setup();
    const task = await ctx.task(projectId, user._id);
    const design = await folder("Design");
    const artifactId = await asUser.mutation(artifacts.createTaskArtifact, { taskId: task._id, name: "Spec" });
    await expect(asUser.mutation(artifacts.moveTaskArtifact, { artifactId, taskId: task._id, folderId: design })).rejects.toThrow(errors.ARTIFACT_FOLDER_PROJECT_ONLY);
    // The root is a place in the project too: naming it with a task must not share a private file there.
    const secret = await asUser.mutation(artifacts.createTaskArtifact, { folderId: design, name: "Secret", visibility: "private" });
    await expect(asUser.mutation(artifacts.moveTaskArtifact, { artifactId: secret, taskId: task._id, folderId: null })).rejects.toThrow(errors.ARTIFACT_FOLDER_PROJECT_ONLY);
    expect(await t.run((run) => run.db.get("artifacts", secret))).toMatchObject({ folderId: design, visibility: "private" });
    const other = await ctx.project(org._id, user._id);
    const elsewhere = await asUser.mutation(artifactFolders.create, { projectId: other._id, name: "Elsewhere" });
    await expect(asUser.mutation(artifacts.moveTaskArtifact, { artifactId, taskId: null, folderId: elsewhere })).rejects.toThrow(errors.ARTIFACT_FOLDER_NOT_FOUND);

    await asUser.mutation(artifacts.moveTaskArtifact, { artifactId, taskId: null, folderId: design, expectedTaskId: task._id });
    const moved = await t.run((run) => run.db.get("artifacts", artifactId));
    expect(moved).toMatchObject({ folderId: design, visibility: "team" });
    expect(moved).not.toHaveProperty("taskId");
    expect((await t.run((run) => run.db.get("tasks", task._id)))?.artifactCount).toBe(0);
  });

  test("a folder moves with what it holds, next to a namesake too, but never into itself or below", async () => {
    const { ctx, org, user, asUser, asMember, asViewer, projectId, folder, t } = await setup();
    const design = await folder("Design");
    const q3 = await folder("Q3", design);
    const deep = await folder("Deep", q3);
    const archive = await folder("Archive");
    const namesake = await folder("Q3", archive);
    const artifactId = await asMember.mutation(artifacts.createTaskArtifact, { folderId: q3, name: "Mine", visibility: "private" });
    const move = (folderId: Id<"artifactFolders">, parentId: Id<"artifactFolders"> | null, expectedParentId?: Id<"artifactFolders"> | null) =>
      asUser.mutation(artifactFolders.move, { folderId, parentId, expectedParentId });
    const path = async (folderId: Id<"artifactFolders">) => (await asUser.query(artifactFolders.getPath, { projectId, folderId }))?.map((item) => item._id);

    for (const inside of [design, q3, deep]) await expect(move(design, inside)).rejects.toThrow(errors.ARTIFACT_FOLDER_INTO_ITSELF);
    await move(q3, archive, design);
    expect(await path(deep)).toEqual([archive, q3, deep]);
    expect((await asUser.query(artifactFolders.list, { projectId, parentId: archive })).map((item) => item._id).sort()).toEqual([q3, namesake].sort());
    // What it holds still points at it, so a hidden private file comes along unseen.
    expect(await t.run((run) => run.db.get("artifacts", artifactId))).toMatchObject({ folderId: q3, visibility: "private" });

    await expect(move(q3, null, design)).rejects.toThrow(errors.ARTIFACT_FOLDER_MOVED);
    await expect(move(q3, null, null)).rejects.toThrow(errors.ARTIFACT_FOLDER_MOVED);
    await move(q3, null, archive);
    expect(await path(deep)).toEqual([q3, deep]);
    // Its old parent can go below it now.
    await move(design, deep);
    expect(await path(design)).toEqual([q3, deep, design]);

    await expect(asViewer.mutation(artifactFolders.move, { folderId: q3, parentId: archive })).rejects.toThrow("Permission denied: task:update");
    const other = await ctx.project(org._id, user._id);
    const elsewhere = await asUser.mutation(artifactFolders.create, { projectId: other._id, name: "Elsewhere" });
    await expect(move(q3, elsewhere)).rejects.toThrow(errors.ARTIFACT_FOLDER_NOT_FOUND);

    // A full place takes no more, but a folder already in it stays put without an error.
    await t.run(async (run) => {
      const { _id, _creationTime, ...row } = (await run.db.get("artifactFolders", namesake))!;
      void _id;
      void _creationTime;
      for (let index = 0; index < 199; index++) await run.db.insert("artifactFolders", row);
    });
    await expect(move(q3, archive)).rejects.toThrow("At most 200 folders fit in one place");
    await move(namesake, archive);
  });
});

// docs/specs/project-artifacts.md#private-folders. The tests above have private files in team folders only, and every folder there is everyone's.
describe("private artifact folders", () => {
  async function setupPrivate() {
    const base = await setup();
    const { asMember, projectId, user, ctx } = base;
    // The member owns them; `asUser` is the project's admin, who gets no more than anyone else.
    const mine = await asMember.mutation(artifactFolders.create, { projectId, name: "Mine", visibility: "private" });
    const nested = await asMember.mutation(artifactFolders.create, { projectId, name: "Nested", parentId: mine });
    const task = await ctx.task(projectId, user._id);
    const read = (artifactId: Id<"artifacts">) => base.t.run((run) => run.db.get("artifacts", artifactId));
    return { ...base, mine, nested, task, read };
  }

  test("only the owner and their agents find one, its subfolders, and its files", async () => {
    const { asUser, asMember, asViewer, member, projectId, folder, mine, nested, t } = await setupPrivate();
    await folder("Archive");
    await folder("Notes");
    const secret = await asMember.mutation(artifacts.createTaskArtifact, { folderId: nested, name: "Secret plan" });
    const expiresAt = Date.now() + 24 * 60 * 60 * 1000;
    const { key: ownerKey } = await asMember.mutation(api.apiKeys.core.create, { name: "CLI", expiresAt });
    const { key: adminKey } = await asUser.mutation(api.apiKeys.core.create, { name: "CLI", expiresAt });

    for (const [as, apiKey] of [[asMember, undefined], [t, ownerKey]] as const) {
      const root = await as.query(artifactFolders.list, { projectId, apiKey });
      expect(root.map((item) => [item.name, item.visibility])).toEqual([["Archive", "team"], ["Mine", "private"], ["Notes", "team"]]);
      // The subfolder took its parent's privacy and owner.
      expect(await as.query(artifactFolders.list, { projectId, parentId: mine, apiKey })).toMatchObject([{ _id: nested, visibility: "private", createdBy: member._id }]);
      expect(await as.query(artifactFolders.getPath, { projectId, folderId: nested, apiKey })).toEqual([
        { _id: mine, name: "Mine", visibility: "private" },
        { _id: nested, name: "Nested", visibility: "private" },
      ]);
      expect(await as.query(artifactFolders.search, { projectId, search: "nested", apiKey })).toMatchObject([
        { _id: nested, visibility: "private", path: [{ _id: mine, name: "Mine", visibility: "private" }] },
      ]);
      const listed = await as.query(artifacts.listProjectArtifacts, { projectId, folderId: nested, paginationOpts: firstPage, apiKey });
      expect(listed.page).toMatchObject([{ _id: secret, visibility: "private" }]);
      expect((await as.query(artifacts.listProjectArtifacts, { projectId, search: "secret", paginationOpts: firstPage, apiKey })).page).toHaveLength(1);
      expect(await as.query(artifacts.getTaskArtifactSafe, { artifactId: secret, apiKey })).toMatchObject({ folder: { _id: nested, visibility: "private" } });
    }

    for (const [as, apiKey] of [[asUser, undefined], [asViewer, undefined], [t, adminKey]] as const) {
      expect((await as.query(artifactFolders.list, { projectId, apiKey })).map((item) => item.name)).toEqual(["Archive", "Notes"]);
      expect(await as.query(artifactFolders.list, { projectId, parentId: mine, apiKey })).toEqual([]);
      for (const search of ["mine", "nested"]) expect(await as.query(artifactFolders.search, { projectId, search, apiKey })).toEqual([]);
      for (const folderId of [mine, nested]) {
        expect(await as.query(artifactFolders.getPath, { projectId, folderId, apiKey })).toBeNull();
        expect((await as.query(artifacts.listProjectArtifacts, { projectId, folderId, paginationOpts: firstPage, apiKey })).page).toEqual([]);
      }
      for (const args of [{}, { search: "secret" }]) {
        expect((await as.query(artifacts.listProjectArtifacts, { projectId, paginationOpts: firstPage, apiKey, ...args })).page).toEqual([]);
      }
      expect(await as.query(artifacts.getTaskArtifactSafe, { artifactId: secret, apiKey })).toBeNull();
    }

    // Writes answer as for a folder that isn't there, so none confirms it exists.
    for (const [as, apiKey] of [[asUser, undefined], [t, adminKey]] as const) {
      const design = await asUser.mutation(artifactFolders.create, { projectId, name: "Design" });
      const theirs = await asUser.mutation(artifacts.createTaskArtifact, { projectId, name: "Theirs" });
      for (const attempt of [
        () => as.mutation(artifacts.moveTaskArtifact, { artifactId: theirs, taskId: null, folderId: mine, apiKey }),
        () => as.mutation(artifactFolders.create, { projectId, parentId: mine, name: "Mine too", apiKey }),
        () => as.mutation(artifactFolders.update, { folderId: mine, name: "Yours", apiKey }),
        () => as.mutation(artifactFolders.move, { folderId: nested, parentId: null, apiKey }),
        () => as.mutation(artifactFolders.move, { folderId: design, parentId: mine, apiKey }),
        () => as.mutation(artifactFolders.remove, { folderId: mine, apiKey }),
        () => as.mutation(artifacts.createTaskArtifact, { folderId: mine, name: "Planted", apiKey }),
      ]) {
        await expect(attempt()).rejects.toThrow(errors.ARTIFACT_FOLDER_NOT_FOUND);
      }
    }
  });

  test("a folder's visibility comes from where it is, and hidden folders take no one else's room", async () => {
    const { asUser, asMember, projectId, folder, mine, nested, t } = await setupPrivate();
    const design = await folder("Design");
    const create = (parentId: Id<"artifactFolders">, visibility: "private" | "team") => asMember.mutation(artifactFolders.create, { projectId, parentId, name: "Mixed", visibility });
    await expect(create(design, "private")).rejects.toThrow(errors.ARTIFACT_FOLDER_VISIBILITY);
    await expect(create(mine, "team")).rejects.toThrow(errors.ARTIFACT_FOLDER_VISIBILITY);
    await create(mine, "private");

    // Moves keep it: across is refused, the root and the same kind are fine.
    const move = (folderId: Id<"artifactFolders">, parentId: Id<"artifactFolders"> | null) => asMember.mutation(artifactFolders.move, { folderId, parentId });
    for (const folderId of [mine, nested]) await expect(move(folderId, design)).rejects.toThrow(errors.ARTIFACT_FOLDER_VISIBILITY);
    await expect(move(design, mine)).rejects.toThrow(errors.ARTIFACT_FOLDER_VISIBILITY);
    await move(nested, null);
    expect(await t.run((run) => run.db.get("artifactFolders", nested))).toMatchObject({ visibility: "private" });
    expect(await asUser.query(artifactFolders.list, { projectId })).toMatchObject([{ _id: design }]);
    await move(nested, mine);

    await t.run(async (run) => {
      const { _id, _creationTime, ...row } = (await run.db.get("artifactFolders", mine))!;
      void _id;
      void _creationTime;
      for (let index = 0; index < 199; index++) await run.db.insert("artifactFolders", row);
    });
    await expect(move(nested, null)).rejects.toThrow("At most 200 folders fit in one place");
    await expect(asMember.mutation(artifactFolders.create, { projectId, name: "One more", visibility: "private" })).rejects.toThrow("At most 200 folders fit in one place");
    await folder("Team still fits");
    await asUser.mutation(artifactFolders.create, { projectId, name: "So does the admin's", visibility: "private" });
  });

  test("files in one are private and can't be shared there; moved out, they stay private until the owner shares them", async () => {
    const { asMember, asUser, folder, mine, nested, read } = await setupPrivate();
    const design = await folder("Design");
    const create = (visibility?: "private" | "team") => asMember.mutation(artifacts.createTaskArtifact, { folderId: nested, name: "Draft", visibility });
    await expect(create("team")).rejects.toThrow(errors.ARTIFACT_FOLDER_PRIVATE);
    const first = await create("private");
    const artifactId = await create();
    expect(await read(artifactId)).toMatchObject({ folderId: nested, visibility: "private" });

    const share = () => asMember.mutation(artifacts.updateTaskArtifact, { artifactId, visibility: "team" });
    await expect(asMember.mutation(artifacts.updateTaskArtifact, { artifactId, visibility: "team", name: "Renamed" })).rejects.toThrow(errors.ARTIFACT_FOLDER_PRIVATE);
    await expect(asMember.mutation(artifacts.pinArtifact, { artifactId })).rejects.toThrow(errors.ARTIFACT_PIN_PRIVATE);
    expect(await read(artifactId)).toMatchObject({ name: "Draft", visibility: "private" });

    for (const folderId of [design, null]) {
      await asMember.mutation(artifacts.moveTaskArtifact, { artifactId, taskId: null, folderId: mine });
      await asMember.mutation(artifacts.moveTaskArtifact, { artifactId, taskId: null, folderId });
      expect((await read(artifactId))?.visibility).toBe("private");
      expect(await asUser.query(artifacts.getTaskArtifactSafe, { artifactId })).toBeNull();
      await share();
      expect(await asUser.query(artifacts.getTaskArtifactSafe, { artifactId })).not.toBeNull();
    }

    // Its owner deletes one only when it's empty, as any folder.
    const remove = (folderId: Id<"artifactFolders">) => asMember.mutation(artifactFolders.remove, { folderId });
    for (const folderId of [mine, nested]) await expect(remove(folderId)).rejects.toThrow(errors.ARTIFACT_FOLDER_NOT_EMPTY);
    await asMember.mutation(artifacts.deleteTaskArtifact, { artifactId: first });
    await remove(nested);
    await remove(mine);
  });

  test("a file moved in turns private and loses its pin, for its owner only", async () => {
    const { asMember, asUser, projectId, mine, read, t } = await setupPrivate();
    const artifactId = await asMember.mutation(artifacts.createTaskArtifact, { projectId, name: "Roadmap" });
    await asUser.mutation(artifacts.pinArtifact, { artifactId });
    const before = await read(artifactId);
    await asMember.mutation(artifacts.moveTaskArtifact, { artifactId, taskId: null, folderId: mine, expectedFolderId: null });
    // Not an edit: the time and the editor stay.
    expect(await read(artifactId)).toEqual({ ...before, folderId: mine, visibility: "private" });
    expect(await t.run((run) => run.db.query("artifactPins").collect())).toEqual([]);
    expect(await asUser.query(artifacts.getTaskArtifactSafe, { artifactId })).toBeNull();

    // Else anyone could take a team document away from the team.
    const teamDoc = await asUser.mutation(artifacts.createTaskArtifact, { projectId, name: "Runbook" });
    await asUser.mutation(artifacts.pinArtifact, { artifactId: teamDoc });
    await expect(asMember.mutation(artifacts.moveTaskArtifact, { artifactId: teamDoc, taskId: null, folderId: mine })).rejects.toThrow(errors.ARTIFACT_FOLDER_OWNER_ONLY);
    expect(await read(teamDoc)).toMatchObject({ visibility: "team" });
    expect(await t.run((run) => run.db.query("artifactPins").collect())).toHaveLength(1);
  });

  test("a task is no way around it: its artifact turns private on the way in, for its owner only, and Team in a task", async () => {
    const { asMember, asUser, mine, nested, task, read, t } = await setupPrivate();
    const artifactId = await asMember.mutation(artifacts.createTaskArtifact, { taskId: task._id, name: "Findings" });
    await asMember.mutation(artifacts.moveTaskArtifact, { artifactId, taskId: null, folderId: nested });
    expect(await read(artifactId)).toMatchObject({ folderId: nested, visibility: "private" });
    expect(await asUser.query(artifacts.getTaskArtifactSafe, { artifactId })).toBeNull();

    // Nobody else can send it to a task, and a task named with a folder shares nothing.
    await expect(asUser.mutation(artifacts.moveTaskArtifact, { artifactId, taskId: task._id })).rejects.toThrow(errors.ARTIFACT_NOT_FOUND);
    await expect(asMember.mutation(artifacts.moveTaskArtifact, { artifactId, taskId: task._id, folderId: mine })).rejects.toThrow(errors.ARTIFACT_FOLDER_PROJECT_ONLY);
    expect((await read(artifactId))?.visibility).toBe("private");

    // Its owner can: it leaves the folder and is Team, as any private artifact is.
    await asMember.mutation(artifacts.moveTaskArtifact, { artifactId, taskId: task._id });
    expect(await read(artifactId)).toMatchObject({ taskId: task._id });
    expect(await read(artifactId)).not.toHaveProperty("folderId");
    expect(await asUser.query(artifacts.getTaskArtifactSafe, { artifactId })).not.toBeNull();

    const theirs = await asUser.mutation(artifacts.createTaskArtifact, { taskId: task._id, name: "Theirs" });
    await expect(asMember.mutation(artifacts.moveTaskArtifact, { artifactId: theirs, taskId: null, folderId: mine })).rejects.toThrow(errors.ARTIFACT_FOLDER_OWNER_ONLY);
    expect(await read(theirs)).toMatchObject({ taskId: task._id });
    expect((await t.run((run) => run.db.get("tasks", task._id)))?.artifactCount).toBe(2);
  });
});

// docs/specs/project-artifacts.md#several-at-once. The tests above move and delete one item per call, where a failed check throws.
describe("several artifacts and folders at once", () => {
  const { batch } = api.artifacts;
  const artifact = (id: Id<"artifacts">, expectedFolderId?: Id<"artifactFolders"> | null) => ({ kind: "artifact" as const, id, expectedFolderId });
  const folderItem = (id: Id<"artifactFolders">, expectedFolderId?: Id<"artifactFolders"> | null) => ({ kind: "folder" as const, id, expectedFolderId });

  /** A moved item as the app's Undo sends it. */
  const toUndo = ({ from: { folderId, visibility }, ...item }: ArtifactBatchMoveResult["moved"][number]) => ({ ...item, from: { folderId, visibility } });

  async function setupBatch(options?: Parameters<typeof createTestContext>[0]) {
    const base = await setup(options);
    const { asUser, asMember, projectId, t } = base;
    const create = (name: string, args: { folderId?: Id<"artifactFolders">; taskId?: Id<"tasks"> } = {}, as = asMember) =>
      as.mutation(artifacts.createTaskArtifact, { ...(!args.folderId && !args.taskId && { projectId }), name, ...args });
    const read = (id: Id<"artifacts">) => t.run((run) => run.db.get("artifacts", id));
    const readFolder = (id: Id<"artifactFolders">) => t.run((run) => run.db.get("artifactFolders", id));
    return { ...base, create, read, readFolder, asUser };
  }

  test("a mixed move reports each old place and lost pin, and leaves only what its own check refuses", async () => {
    const { asUser, asMember, projectId, folder, create, read, readFolder, t } = await setupBatch();
    const design = await folder("Design");
    const mine = await asMember.mutation(artifactFolders.create, { projectId, name: "Mine", visibility: "private" });
    const notes = await asMember.mutation(artifactFolders.create, { projectId, name: "Notes", visibility: "private" });
    const pinned = await create("Pinned");
    await asMember.mutation(artifacts.pinArtifact, { artifactId: pinned });
    const nested = await create("Nested", { folderId: design });
    const theirs = await create("Theirs", {}, asUser);
    const moved = await create("Moved", { folderId: design });
    const gone = await create("Gone");
    await asMember.mutation(artifacts.deleteTaskArtifact, { artifactId: gone });

    const result = await asMember.mutation(batch.move, {
      // The same item twice counts once.
      items: [artifact(pinned, null), artifact(pinned, null), folderItem(design), artifact(theirs), artifact(moved, null), artifact(gone), artifact(nested, design), folderItem(notes, null), folderItem(mine)],
      taskId: null,
      folderId: mine,
    });
    expect(result).toEqual({
      moved: [
        { kind: "artifact", id: pinned, from: { taskId: null, folderId: null, visibility: "team" }, unpinned: true },
        { kind: "artifact", id: nested, from: { taskId: null, folderId: design, visibility: "team" }, unpinned: false },
        { kind: "folder", id: notes, from: { taskId: null, folderId: null, visibility: "private" }, unpinned: false },
      ],
      failed: [
        { kind: "folder", id: design, error: errors.ARTIFACT_FOLDER_VISIBILITY },
        { kind: "artifact", id: theirs, error: errors.ARTIFACT_FOLDER_OWNER_ONLY },
        { kind: "artifact", id: moved, error: errors.ARTIFACT_MOVED },
        { kind: "artifact", id: gone, error: errors.ARTIFACT_NOT_FOUND },
        { kind: "folder", id: mine, error: errors.ARTIFACT_FOLDER_INTO_ITSELF },
      ],
    });
    for (const id of [pinned, nested]) expect(await read(id)).toMatchObject({ folderId: mine, visibility: "private" });
    expect(await readFolder(notes)).toMatchObject({ parentId: mine });
    expect(await read(moved)).toMatchObject({ folderId: design, visibility: "team" });
    expect(await read(theirs)).not.toHaveProperty("folderId");

    // Already there is no failure and changes nothing.
    const before = await readFolder(notes);
    expect(await asMember.mutation(batch.move, { items: [artifact(pinned), folderItem(notes)], taskId: null, folderId: mine })).toMatchObject({ moved: [{ id: pinned }, { id: notes }], failed: [] });
    expect(await readFolder(notes)).toEqual(before);

    // Undo takes what the move answered. The private folder had taken two files and a pin from the team.
    const { moved: went } = result;
    expect(await asMember.mutation(batch.undoMove, { items: went.map(toUndo), folderId: mine })).toEqual({
      moved: went.map(({ kind, id }) => ({ kind, id, from: { taskId: null, folderId: mine, visibility: "private" }, unpinned: false })),
      failed: [],
    });
    expect(await read(pinned)).toMatchObject({ visibility: "team" });
    expect(await read(pinned)).not.toHaveProperty("folderId");
    expect(await read(nested)).toMatchObject({ folderId: design, visibility: "team" });
    expect(await readFolder(notes)).toMatchObject({ visibility: "private" });
    expect(await readFolder(notes)).not.toHaveProperty("parentId");
    expect((await t.run((run) => run.db.query("artifactPins").collect())).map((pin) => pin.artifactId)).toEqual([pinned]);
    // A second Undo of the same move finds nothing where it left it.
    expect(await asMember.mutation(batch.undoMove, { items: went.map(toUndo), folderId: mine })).toMatchObject({
      moved: [],
      failed: [{ error: errors.ARTIFACT_MOVED }, { error: errors.ARTIFACT_MOVED }, { error: errors.ARTIFACT_FOLDER_MOVED }],
    });
  });

  // The undo above puts everything back; here each item meets a change made since the move.
  test("an undo says what it can't put back, keeps what was private private, and shares nothing in a private folder", async () => {
    const { asUser, asMember, asViewer, projectId, folder, create, read, readFolder, t } = await setupBatch();
    const design = await folder("Design");
    const old = await folder("Old");
    const outer = await folder("Outer");
    const inner = await folder("Inner", outer);
    const mine = await asMember.mutation(artifactFolders.create, { projectId, name: "Mine", visibility: "private" });
    const orphan = await create("Orphan", { folderId: old });
    const elsewhere = await create("Elsewhere");
    const secret = await asMember.mutation(artifacts.createTaskArtifact, { projectId, name: "Secret", visibility: "private" });
    // From search results a folder and one inside it can go together, and come back in the same order.
    const { moved } = await asMember.mutation(batch.move, { items: [folderItem(outer), folderItem(inner), artifact(orphan), artifact(elsewhere), artifact(secret)], taskId: null, folderId: design });
    await asUser.mutation(artifactFolders.remove, { folderId: old });
    await asUser.mutation(artifacts.moveTaskArtifact, { artifactId: elsewhere, taskId: null, folderId: outer });
    expect(await asViewer.mutation(batch.undoMove, { items: [toUndo(moved[0])], folderId: design })).toMatchObject({ moved: [], failed: [{ error: "Permission denied: task:update" }] });
    expect(await asMember.mutation(batch.undoMove, { items: moved.map(toUndo), folderId: design })).toMatchObject({
      moved: [{ id: outer }, { id: inner }, { id: secret }],
      failed: [{ id: orphan, error: errors.ARTIFACT_OLD_FOLDER_GONE }, { id: elsewhere, error: errors.ARTIFACT_MOVED }],
    });
    expect(await readFolder(inner)).toMatchObject({ parentId: outer });
    expect(await read(orphan)).toMatchObject({ folderId: design, visibility: "team" });
    expect(await read(secret)).toMatchObject({ visibility: "private" });

    // The sidebar filled up meanwhile: the file is back and shared, without its pin.
    const pinned = await create("Pinned");
    await asMember.mutation(artifacts.pinArtifact, { artifactId: pinned });
    const into = await asMember.mutation(batch.move, { items: [artifact(pinned)], taskId: null, folderId: mine });
    await t.run(async (run) => {
      for (let index = 0; index < 20; index++) await run.db.insert("artifactPins", { projectId, artifactId: orphan, name: "Full", contentType: "markdown", pinnedAt: index, pinnedBy: (await run.db.get("artifacts", orphan))!.createdBy });
    });
    expect(await asMember.mutation(batch.undoMove, { items: into.moved.map(toUndo), folderId: mine })).toMatchObject({ moved: [{ id: pinned, unpinned: true }], failed: [] });
    expect(await read(pinned)).toMatchObject({ visibility: "team" });

    // Made private, or shared and pinned, since the move: that was a choice of its own, so the file stays as it is.
    const closed = await create("Closed", { folderId: outer });
    const opened = await asMember.mutation(artifacts.createTaskArtifact, { folderId: mine, name: "Opened" });
    const out = await asMember.mutation(batch.move, { items: [artifact(closed), artifact(opened)], taskId: null, folderId: null });
    await asMember.mutation(artifacts.updateTaskArtifact, { artifactId: closed, visibility: "private" });
    await asMember.mutation(artifacts.updateTaskArtifact, { artifactId: opened, visibility: "team" });
    const error = errors.ARTIFACT_VISIBILITY_CHANGED;
    expect(await asMember.mutation(batch.undoMove, { items: out.moved.map(toUndo), folderId: null })).toMatchObject({ moved: [], failed: [{ id: closed, error }, { id: opened, error }] });
    expect([(await read(closed))?.visibility, (await read(opened))?.visibility]).toEqual(["private", "team"]);

    // The old place comes from the caller, who can't use it to share a file inside a private folder.
    const forged = { kind: "artifact" as const, id: secret, from: { folderId: mine, visibility: "team" as const }, unpinned: false };
    expect(await asMember.mutation(batch.undoMove, { items: [forged], folderId: null })).toMatchObject({ moved: [], failed: [{ error: errors.ARTIFACT_FOLDER_PRIVATE }] });
    expect(await read(secret)).toMatchObject({ visibility: "private" });
  });

  test("files sharing a task keep its counter right, out, onto another task and deleted; a folder never goes on a task", async () => {
    const { ctx, user, asUser, projectId, folder, create, t } = await setupBatch();
    const source = await ctx.task(projectId, user._id);
    const target = await ctx.task(projectId, user._id);
    const files = [];
    for (const name of ["A", "B", "C", "D", "E"]) files.push(await create(name, { taskId: source._id }, asUser));
    const design = await folder("Design");
    const counts = () => t.run(async (run) => [(await run.db.get("tasks", source._id))?.artifactCount, (await run.db.get("tasks", target._id))?.artifactCount]);
    const [a, b, c, d, e] = files.map((id) => artifact(id));

    expect(await asUser.mutation(batch.move, { items: [a, b, folderItem(design)], taskId: target._id })).toMatchObject({
      moved: [{ from: { taskId: source._id, folderId: null } }, { from: { taskId: source._id } }],
      failed: [{ id: design, error: errors.ARTIFACT_FOLDER_PROJECT_ONLY }],
    });
    expect(await counts()).toEqual([3, 2]);
    // Seen in the project, while it is on a task.
    expect(await asUser.mutation(batch.move, { items: [{ ...c, expectedTaskId: null }, d], taskId: null, folderId: design })).toMatchObject({
      moved: [{ id: files[3] }],
      failed: [{ id: files[2], error: errors.ARTIFACT_MOVED }],
    });
    expect(await counts()).toEqual([2, 2]);
    await asUser.mutation(batch.remove, { items: [{ kind: "artifact", id: c.id }, { kind: "artifact", id: e.id }, { kind: "artifact", id: a.id }] });
    expect(await counts()).toEqual([0, 1]);
  });

  test("a mixed delete empties a folder in order, keeps one that isn't empty, and names nothing hidden", async () => {
    const { asUser, asMember, folder, create, t } = await setupBatch();
    const parent = await folder("Parent");
    const child = await folder("Child", parent);
    const full = await folder("Full");
    await asMember.mutation(artifacts.createTaskArtifact, { folderId: full, name: "Secret", visibility: "private" });
    const inChild = await create("In child", { folderId: child });
    const items = [{ kind: "folder" as const, id: full }, { kind: "artifact" as const, id: inChild }, { kind: "folder" as const, id: child }, { kind: "folder" as const, id: parent }];
    expect(await asUser.mutation(batch.remove, { items })).toEqual({ removed: items.slice(1), failed: [{ kind: "folder", id: full, error: errors.ARTIFACT_FOLDER_NOT_EMPTY }] });
    expect((await t.run((run) => run.db.query("artifactFolders").collect())).map((row) => row._id)).toEqual([full]);
  });

  test("takes 1 to 100 items, fills a place to its limit, and lets a viewer change nothing", async () => {
    const { asUser, asViewer, folder, create, readFolder, read, t } = await setupBatch();
    const target = await folder("Target");
    const first = await folder("First");
    const second = await folder("Second");
    const file = await create("Spec");
    for (const items of [[], Array.from({ length: 101 }, () => artifact(file))]) {
      await expect(asUser.mutation(batch.move, { items, taskId: null, folderId: target })).rejects.toThrow("Choose 1 to 100");
      await expect(asUser.mutation(batch.remove, { items: items.map(({ kind, id }) => ({ kind, id })) })).rejects.toThrow("Choose 1 to 100");
    }
    const denied = { failed: [{ id: first, error: "Permission denied: task:update" }, { id: file, error: "Permission denied: task:update" }] };
    expect(await asViewer.mutation(batch.move, { items: [folderItem(first), artifact(file)], taskId: null, folderId: target })).toMatchObject({ moved: [], ...denied });
    expect(await asViewer.mutation(batch.remove, { items: [{ kind: "folder", id: first }, { kind: "artifact", id: file }] })).toMatchObject({ removed: [], ...denied });
    expect(await read(file)).not.toHaveProperty("folderId");

    await t.run(async (run) => {
      const { _id, _creationTime, ...row } = (await run.db.get("artifactFolders", target))!;
      void _id;
      void _creationTime;
      for (let index = 0; index < 199; index++) await run.db.insert("artifactFolders", { ...row, parentId: target });
    });
    expect(await asUser.mutation(batch.move, { items: [folderItem(first), folderItem(second)], taskId: null, folderId: target })).toMatchObject({
      moved: [{ id: first }],
      failed: [{ id: second, error: errors.artifactFolderLimit(200) }],
    });
    expect(await readFolder(second)).not.toHaveProperty("parentId");
  });

  // The mixed cases above hold only items of one project.
  test("an item in a project the caller can't reach counts as not there, and the rest goes through", async () => {
    const { ctx, user, org, asUser, asMember, projectId, folder, create, read, readFolder, t } = await setupBatch();
    const other = await ctx.project(org._id, user._id);
    const hidden = await asUser.mutation(artifacts.createTaskArtifact, { projectId: other._id, name: "Hidden" });
    const hiddenFolder = await asUser.mutation(artifactFolders.create, { projectId: other._id, name: "Hidden" });
    const target = await folder("Target");
    const items = (file: Id<"artifacts">) => [{ kind: "artifact" as const, id: file }, { kind: "artifact" as const, id: hidden }, { kind: "folder" as const, id: hiddenFolder }];
    const failed = [{ kind: "artifact", id: hidden, error: errors.ARTIFACT_NOT_FOUND }, { kind: "folder", id: hiddenFolder, error: errors.ARTIFACT_FOLDER_NOT_FOUND }];

    // No membership there, and an admin's key for this project alone.
    const { key: apiKey } = await asUser.mutation(api.apiKeys.core.create, { name: "Scoped", expiresAt: Date.now() + 86_400_000, scope: { organizationId: org._id, projectIds: [projectId] } });
    for (const [caller, auth] of [[asMember, {}], [t, { apiKey }]] as const) {
      const file = await create("Spec");
      expect(await caller.mutation(batch.move, { items: items(file), taskId: null, folderId: target, ...auth })).toMatchObject({ moved: [{ id: file }], failed });
      expect(await caller.mutation(batch.remove, { items: items(file), ...auth })).toEqual({ removed: [{ kind: "artifact", id: file }], failed });
      expect(await read(file)).toBeNull();
    }
    // An old folder there reads as gone, so the answer doesn't confirm it exists.
    const back = { kind: "folder" as const, id: target, from: { folderId: hiddenFolder, visibility: "team" as const }, unpinned: false };
    expect(await asMember.mutation(batch.undoMove, { items: [back], folderId: null })).toMatchObject({ moved: [], failed: [{ error: errors.ARTIFACT_OLD_FOLDER_GONE }] });
    expect(await read(hidden)).not.toBeNull();
    expect(await readFolder(hiddenFolder)).not.toBeNull();
  });

  // The cascade tests in artifacts.test.ts and artifactComments.test.ts delete one small artifact, without limits.
  test("files too large to read in one transaction are deleted together; their content goes right after", async () => {
    const { asUser, projectId, t } = await setupBatch({ transactionLimits: { bytesRead: 1024 * 1024 } });
    const notes = await asUser.mutation(artifacts.createTaskArtifact, { projectId, name: "Notes", content: "n".repeat(90_000) });
    const items = [{ kind: "artifact" as const, id: notes }];
    // Its comments, versions and content fit one run each, not one together.
    const anchor = { text: "nnn", prefix: "", suffix: "", startOffset: 0, endOffset: 3 };
    for (let index = 0; index < 12; index++) await asUser.mutation(api.artifacts.artifactComments.create, { artifactId: notes, content: "c".repeat(100_000), anchor });
    for (let index = 0; index < 9; index++) await asUser.mutation(artifacts.updateTaskArtifact, { artifactId: notes, content: String(index).repeat(90_000) });
    for (const name of ["A", "B", "C", "D"]) {
      items.push({ kind: "artifact" as const, id: await asUser.mutation(artifacts.createTaskArtifact, { projectId, name, content: "x".repeat(300_000), contentType: "html" }) });
    }
    vi.useFakeTimers();
    try {
      expect(await asUser.mutation(batch.remove, { items })).toEqual({ removed: items, failed: [] });
      await t.finishAllScheduledFunctions(vi.runAllTimers);
    } finally {
      vi.useRealTimers();
    }
    for (const table of ["artifactContents", "artifactComments", "artifactVersions", "artifactVersionContents"] as const) {
      expect(await t.run((run) => run.db.query(table).take(1))).toEqual([]);
    }
  });

  test("several folders moved deep down read the way there once", async () => {
    const { asUser, projectId, folder } = await setupBatch({ transactionLimits: { databaseQueries: 200 } });
    let deep = await folder("Level");
    for (let level = 1; level < 20; level++) deep = await folder("Level", deep);
    const items = [];
    for (let index = 0; index < 12; index++) items.push(folderItem(await folder(`Folder ${index}`)));
    expect(await asUser.mutation(batch.move, { items, taskId: null, folderId: deep })).toMatchObject({ failed: [] });
    // So do the results of a search in there.
    const found = await asUser.query(artifactFolders.search, { projectId, search: "folder" });
    expect(found.map((item) => item.path.length)).toEqual(Array(12).fill(20));
    // And an undo that puts them back in there.
    const { moved } = await asUser.mutation(batch.move, { items, taskId: null, folderId: null });
    expect(await asUser.mutation(batch.undoMove, { items: moved.map(toUndo), folderId: null })).toMatchObject({ failed: [] });
    // Back into two folders by turns, which share the way down.
    const places = [await folder("Left", deep), await folder("Right", deep)];
    const turns = moved.map((item, index) => ({ ...toUndo(item), from: { folderId: places[index % 2], visibility: "team" as const } }));
    await asUser.mutation(batch.move, { items, taskId: null, folderId: null });
    expect(await asUser.mutation(batch.undoMove, { items: turns, folderId: null })).toMatchObject({ failed: [] });
  });
});
