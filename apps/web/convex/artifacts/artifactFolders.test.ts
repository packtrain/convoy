/// <reference types="vite/client" />
import { describe, expect, test } from "vitest";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { createTestContext } from "../../convex-testing";
import { errors } from "./errors";

// docs/specs/project-artifacts.md#folders. artifacts.test.ts covers the files themselves; folders are their own module.
const { artifactFolders, artifacts } = api.artifacts;
const firstPage = { numItems: 20, cursor: null };

async function setup() {
  const ctx = createTestContext();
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

    expect(await asViewer.query(artifactFolders.getPath, { projectId, folderId: nested })).toEqual([
      { _id: design, name: "Design" },
      { _id: nested, name: "Design" },
    ]);
    await asUser.mutation(artifactFolders.rename, { folderId: design, name: " zebra " });
    expect((await asUser.query(artifactFolders.list, { projectId })).map((item) => item.name)).toEqual(["archive", "Design", "zebra"]);
    expect((await asUser.query(artifactFolders.getPath, { projectId, folderId: nested }))?.[0].name).toBe("zebra");

    await expect(folder("  ")).rejects.toThrow(errors.ARTIFACT_FOLDER_NAME_REQUIRED);
    await expect(asUser.mutation(artifactFolders.rename, { folderId: design, name: "x".repeat(121) })).rejects.toThrow(errors.artifactFolderNameTooLong(120));

    // The 201st folder in one place is refused, not silently left out of the list.
    await t.run(async (run) => {
      const { _id, _creationTime, ...row } = (await run.db.get("artifactFolders", nested))!;
      void _id;
      void _creationTime;
      for (let index = 0; index < 199; index++) await run.db.insert("artifactFolders", row);
    });
    await expect(folder("One more", design)).rejects.toThrow("At most 200 folders fit in one place");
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
      await expect(as.mutation(artifactFolders.rename, { folderId, name: "Mine" })).rejects.toThrow(denied);
      await expect(as.mutation(artifactFolders.remove, { folderId })).rejects.toThrow(denied);
    }
    for (const as of [asOutsider, t]) {
      expect(await as.query(artifactFolders.list, { projectId })).toEqual([]);
      expect(await as.query(artifactFolders.getPath, { projectId, folderId })).toBeNull();
    }

    // Another project's page doesn't open this folder, and nothing is created across projects.
    expect(await asUser.query(artifactFolders.getPath, { projectId: other._id, folderId })).toBeNull();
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
    expect(await names({})).toEqual(["a doc", "B doc", "Deep doc", "Mine doc", "Root doc", "Second root doc"]);
    expect((await names({ search: "doc", folderId: deep })).sort()).toEqual(["B doc", "Deep doc", "Mine doc", "Root doc", "Second root doc", "a doc"]);
    expect((await names({ search: "deep" }))).toEqual(["Deep doc"]);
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
