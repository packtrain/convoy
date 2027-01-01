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
});
