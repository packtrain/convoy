/// <reference types="vite/client" />
import { describe, expect, test } from "vitest";
import { api } from "../_generated/api";
import { createTestContext } from "../../convex-testing";
import { MAX_ATTACHMENT_SIZE } from "../lib/constants";
import { isStorageReferenced } from "../lib/storageRepo";
import { errors } from "./errors";

async function setup() {
  const ctx = createTestContext();
  const base = await ctx.setupProject();
  const task = await ctx.task(base.project._id, base.user._id);
  const store = (blob: Blob) => base.t.run((run) => run.storage.store(blob));
  return { ...base, ctx, task, store };
}

describe("project files", () => {
  test("an uploaded image becomes a project file whose /files/ link resolves to the blob", async () => {
    const { t, asUser, task, project, user, store } = await setup();
    expect(await asUser.mutation(api.projects.files.generateUploadUrl, { taskId: task._id })).toEqual(expect.any(String));
    const storageId = await store(new Blob(["png bytes"], { type: "image/png" }));

    const result = await asUser.mutation(api.projects.files.createProjectFile, { taskId: task._id, storageId, fileName: "shot.png" });
    if (!result.ok) throw new Error(result.error);
    expect(result.url).toBe(`/files/${result.fileId}`);

    const row = await t.run((run) => run.db.get("projectFiles", result.fileId));
    expect(row).toMatchObject({ projectId: project._id, storageId, fileName: "shot.png", contentType: "image/png", size: 9, createdBy: user._id });
    expect(await t.run((run) => isStorageReferenced(run, storageId))).toBe(true);
    // Public: no identity needed.
    expect(await t.query(api.projects.files.getProjectFileUrl, { fileId: result.fileId })).toBe(await t.run((run) => run.storage.getUrl(storageId)));
  });

  // A project artifact has no task, so its editor uploads against the project (docs/specs/project-artifacts.md).
  test("a project anchor works like a task's; exactly one is required", async () => {
    const { t, asUser, task, project, store } = await setup();
    expect(await asUser.mutation(api.projects.files.generateUploadUrl, { projectId: project._id })).toEqual(expect.any(String));
    const storageId = await store(new Blob(["png bytes"], { type: "image/png" }));
    const result = await asUser.mutation(api.projects.files.createProjectFile, { projectId: project._id, storageId, fileName: "p.png" });
    if (!result.ok) throw new Error(result.error);
    expect((await t.run((run) => run.db.get("projectFiles", result.fileId)))?.projectId).toBe(project._id);

    await expect(asUser.mutation(api.projects.files.generateUploadUrl, {})).rejects.toThrow(errors.PROJECT_FILE_TARGET_REQUIRED);
    await expect(asUser.mutation(api.projects.files.generateUploadUrl, { taskId: task._id, projectId: project._id })).rejects.toThrow(
      errors.PROJECT_FILE_TARGET_REQUIRED
    );
  });

  test("the link survives moving the artifact to another task", async () => {
    const { t, asUser, task, project, user, ctx, store } = await setup();
    const other = await ctx.task(project._id, user._id);
    const storageId = await store(new Blob(["x"], { type: "image/png" }));
    const file = await asUser.mutation(api.projects.files.createProjectFile, { taskId: task._id, storageId, fileName: "a.png" });
    if (!file.ok) throw new Error(file.error);
    const artifactId = await asUser.mutation(api.artifacts.artifacts.createTaskArtifact, { taskId: task._id, name: "Shots", content: `![a](${file.url})` });

    await asUser.mutation(api.artifacts.artifacts.moveTaskArtifact, { artifactId, taskId: other._id });

    expect((await asUser.query(api.artifacts.artifacts.getTaskArtifact, { artifactId }))?.content).toBe(`![a](${file.url})`);
    expect(await t.query(api.projects.files.getProjectFileUrl, { fileId: file.fileId })).toEqual(expect.stringContaining("http"));
  });

  test("unknown or malformed file IDs resolve to null", async () => {
    const { t } = await setup();
    expect(await t.query(api.projects.files.getProjectFileUrl, { fileId: "not-an-id" })).toBeNull();
  });

  test("a blob that isn't an image, or is over the cap, is deleted and refused", async () => {
    const { t, asUser, task, store } = await setup();
    const pdf = await store(new Blob(["%PDF"], { type: "application/pdf" }));
    expect(await asUser.mutation(api.projects.files.createProjectFile, { taskId: task._id, storageId: pdf, fileName: "a.pdf" })).toEqual({
      ok: false,
      error: errors.PROJECT_FILE_IMAGE_ONLY,
    });
    const huge = await store(new Blob([new Uint8Array(MAX_ATTACHMENT_SIZE + 1)], { type: "image/png" }));
    expect(await asUser.mutation(api.projects.files.createProjectFile, { taskId: task._id, storageId: huge, fileName: "big.png" })).toEqual({
      ok: false,
      error: errors.projectFileTooLarge(50),
    });
    expect(await t.run((run) => Promise.all([run.db.system.get("_storage", pdf), run.db.system.get("_storage", huge)]))).toEqual([null, null]);
    expect(await t.run((run) => run.db.query("projectFiles").collect())).toEqual([]);
  });

  test("a blob registered once can't be registered again", async () => {
    const { asUser, task, store } = await setup();
    const storageId = await store(new Blob(["x"], { type: "image/png" }));
    await asUser.mutation(api.projects.files.createProjectFile, { taskId: task._id, storageId, fileName: "a.png" });
    await expect(asUser.mutation(api.projects.files.createProjectFile, { taskId: task._id, storageId, fileName: "a.png" })).rejects.toThrow(
      errors.PROJECT_FILE_NOT_UPLOADED
    );
  });

  test("an unsafe file name is refused and its blob deleted", async () => {
    const { t, asUser, task, store } = await setup();
    const storageId = await store(new Blob(["x"], { type: "image/png" }));
    expect(await asUser.mutation(api.projects.files.createProjectFile, { taskId: task._id, storageId, fileName: "../a.png" })).toEqual({
      ok: false,
      error: errors.PROJECT_FILE_NAME_INVALID,
    });
    expect(await t.run((run) => run.db.system.get("_storage", storageId))).toBeNull();
  });

  test("only the supported image types are accepted", async () => {
    const { asUser, task, store } = await setup();
    for (const type of ["image/x-exe", "constructor", "__proto__"]) {
      const odd = await store(new Blob(["x"], { type }));
      expect(await asUser.mutation(api.projects.files.createProjectFile, { taskId: task._id, storageId: odd, fileName: "a.png" })).toEqual({
        ok: false,
        error: errors.PROJECT_FILE_IMAGE_ONLY,
      });
    }
  });

  test("an API key works in its project; one scoped to another project is refused and leaves the blob", async () => {
    const { ctx, t, org, project, user, asUser, task, store } = await setup();
    const other = await ctx.project(org._id, user._id, { name: "Other", alias: "OTHR" });
    const createKey = (projectId: typeof project._id) =>
      asUser.mutation(api.apiKeys.core.create, {
        name: "Scoped",
        expiresAt: Date.now() + 86_400_000,
        scope: { organizationId: org._id, projectIds: [projectId] },
      });
    const { key: inScope } = await createKey(project._id);
    const { key: outOfScope } = await createKey(other._id);

    expect(await t.mutation(api.projects.files.generateUploadUrl, { taskId: task._id, apiKey: inScope })).toEqual(expect.any(String));
    const mine = await store(new Blob(["x"], { type: "image/png" }));
    expect(await t.mutation(api.projects.files.createProjectFile, { taskId: task._id, storageId: mine, fileName: "a.png", apiKey: inScope })).toMatchObject({
      ok: true,
    });

    const blob = await store(new Blob(["x"], { type: "image/png" }));
    await expect(t.mutation(api.projects.files.generateUploadUrl, { taskId: task._id, apiKey: outOfScope })).rejects.toThrow("Permission denied");
    await expect(
      t.mutation(api.projects.files.createProjectFile, { taskId: task._id, storageId: blob, fileName: "a.png", apiKey: outOfScope })
    ).rejects.toThrow("Permission denied");
    expect(await t.run((run) => run.db.system.get("_storage", blob))).not.toBeNull();
  });

  test("a project viewer can neither get an upload URL nor register a file", async () => {
    const { ctx, org, project, task, store } = await setup();
    const viewer = await ctx.user();
    await ctx.orgMember(org._id, viewer._id, "member");
    await ctx.projectMember(project._id, viewer._id, "viewer");
    const asViewer = ctx.asUser(viewer);
    const storageId = await store(new Blob(["x"], { type: "image/png" }));
    await expect(asViewer.mutation(api.projects.files.generateUploadUrl, { taskId: task._id })).rejects.toThrow("Permission denied");
    await expect(asViewer.mutation(api.projects.files.generateUploadUrl, { projectId: project._id })).rejects.toThrow("Permission denied");
    await expect(asViewer.mutation(api.projects.files.createProjectFile, { taskId: task._id, storageId, fileName: "a.png" })).rejects.toThrow(
      "Permission denied"
    );
  });
});
