/// <reference types="vite/client" />
import { describe, expect, test } from "vitest";
import { api } from "../_generated/api";
import { createTestContext } from "../../convex-testing";
import { errors } from "./errors";
import {
  INBOX_LIST_NAME,
  INBOX_LIST_REF,
} from "./lib/lists/resolution";

describe("default Inbox List (OS-842)", () => {
  describe("projects.create", () => {
    test("creates a persisted Inbox List and points defaultListId at it", async () => {
      const ctx = createTestContext();
      const { org, asUser, t } = await ctx.setupOrg();

      const projectId = await asUser.mutation(api.projects.core.create, {
        organizationId: org._id,
        name: "Inbox Project",
        alias: "INB",
      });

      const { project, lists } = await t.run(async (runCtx) => {
        const project = await runCtx.db.get("projects", projectId);
        const lists = await runCtx.db
          .query("taskLists")
          .withIndex("by_project_and_isArchived_and_rank", (q) =>
            q.eq("projectId", projectId).eq("isArchived", false)
          )
          .collect();
        return { project, lists };
      });

      expect(lists).toHaveLength(1);
      const inbox = lists[0];
      expect(inbox.name).toBe(INBOX_LIST_NAME);
      expect(inbox.ref).toBe(INBOX_LIST_REF);
      expect(inbox.isArchived).toBe(false);
      expect(project?.defaultListId).toBe(inbox._id);
      expect(project?.defaultViewListId).toBe(inbox._id);
    });

    test("still adds the creator as project admin", async () => {
      const ctx = createTestContext();
      const { user, org, asUser, t } = await ctx.setupOrg();

      const projectId = await asUser.mutation(api.projects.core.create, {
        organizationId: org._id,
        name: "Inbox Project",
        alias: "INB",
      });

      const membership = await t.run(async (runCtx) =>
        runCtx.db
          .query("projectMembers")
          .withIndex("by_project_and_user", (q) =>
            q.eq("projectId", projectId).eq("userId", user._id)
          )
          .unique()
      );
      expect(membership?.role).toBe("project-admin");
    });
  });

  describe("taskLists.list isDefault", () => {
    test("marks only the default List as isDefault", async () => {
      const ctx = createTestContext();
      const { org, asUser } = await ctx.setupOrg();

      const projectId = await asUser.mutation(api.projects.core.create, {
        organizationId: org._id,
        name: "Inbox Project",
        alias: "INB",
      });
      await asUser.mutation(api.tasks.lists.create, {
        projectId,
        name: "Sprint 10",
      });

      const results = await asUser.query(api.tasks.lists.list, {
        projectId,
        paginationOpts: { numItems: 10, cursor: null },
      });

      const byRef = new Map(results.page.map((l) => [l.ref, l]));
      expect(byRef.get(INBOX_LIST_REF)?.isDefault).toBe(true);
      expect(byRef.get("SPRINT-10")?.isDefault).toBe(false);
    });

    test("setDefaults changes each setting on its own, to a List or Backlog", async () => {
      // setupProject leaves defaultViewListId absent, like a project from before the split.
      const { project, asUser } = await createTestContext().setupProject();
      const sprintId = await asUser.mutation(api.tasks.lists.create, { projectId: project._id, name: "Sprint 10" });
      const holders = async () => {
        const { page } = await asUser.query(api.tasks.lists.list, { projectId: project._id, paginationOpts: { numItems: 10, cursor: null } });
        const lists = [...page, ...(await asUser.query(api.tasks.lists.listSystemLists, { projectId: project._id }))];
        return { task: lists.filter((l) => l.isDefault).map((l) => l.ref), view: lists.filter((l) => l.isDefaultView).map((l) => l.ref) };
      };
      expect(await holders()).toEqual({ task: [INBOX_LIST_REF], view: [INBOX_LIST_REF] });

      await asUser.mutation(api.tasks.lists.setDefaults, { projectId: project._id, defaultListId: sprintId });
      expect(await holders()).toEqual({ task: ["SPRINT-10"], view: [INBOX_LIST_REF] });

      await asUser.mutation(api.tasks.lists.setDefaults, { projectId: project._id, defaultViewListId: "backlog" });
      expect(await holders()).toEqual({ task: ["SPRINT-10"], view: ["BACKLOG"] });

      await asUser.mutation(api.tasks.lists.setDefaults, { projectId: project._id, defaultListId: "backlog", defaultViewListId: sprintId });
      expect(await holders()).toEqual({ task: ["BACKLOG"], view: ["SPRINT-10"] });
    });

    test("setDefaults rejects archived Lists and another project's List", async () => {
      const ctx = createTestContext();
      const { org, asUser } = await ctx.setupOrg();

      const projectId = await asUser.mutation(api.projects.core.create, {
        organizationId: org._id,
        name: "Inbox Project",
        alias: "INB",
      });
      const sprintId = await asUser.mutation(api.tasks.lists.create, {
        projectId,
        name: "Sprint 10",
      });
      await asUser.mutation(api.tasks.lists.archive, { id: sprintId });

      const otherProjectId = await asUser.mutation(api.projects.core.create, { organizationId: org._id, name: "Other", alias: "OTH" });
      const foreignId = await asUser.mutation(api.tasks.lists.create, { projectId: otherProjectId, name: "Elsewhere" });

      for (const setting of ["defaultListId", "defaultViewListId"] as const) {
        await expect(
          asUser.mutation(api.tasks.lists.setDefaults, { projectId, [setting]: sprintId })
        ).rejects.toThrow(/Archived Lists cannot be set as the default/);
        await expect(
          asUser.mutation(api.tasks.lists.setDefaults, { projectId, [setting]: foreignId })
        ).rejects.toThrow(errors.LIST_NOT_FOUND);
      }
    });

    test("setDefaults takes a project member, not a viewer", async () => {
      const ctx = createTestContext();
      const { org, project, asUser } = await ctx.setupProject();
      const viewer = await ctx.user();
      await ctx.projectMember(project._id, viewer._id, "viewer");
      const asViewer = ctx.asUser(viewer);
      const sprintId = await asUser.mutation(api.tasks.lists.create, {
        projectId: project._id,
        name: "Sprint 10",
      });

      const args = { projectId: project._id, defaultViewListId: sprintId };
      await expect(asViewer.mutation(api.tasks.lists.setDefaults, args)).rejects.toThrow();

      const member = await ctx.user();
      await ctx.orgMember(org._id, member._id, "member");
      await ctx.projectMember(project._id, member._id, "member");
      await expect(ctx.asUser(member).mutation(api.tasks.lists.setDefaults, args)).resolves.toBeNull();
    });
  });

  describe("default / last-active protection", () => {
    test("rejects archiving and removing the default List", async () => {
      const ctx = createTestContext();
      const { org, asUser, t } = await ctx.setupOrg();

      const projectId = await asUser.mutation(api.projects.core.create, {
        organizationId: org._id,
        name: "Inbox Project",
        alias: "INB",
      });
      const inboxId = await t.run(async (runCtx) => {
        const project = await runCtx.db.get("projects", projectId);
        return project?.defaultListId;
      });
      if (!inboxId || inboxId === "backlog") throw new Error("expected a default List");

      await expect(
        asUser.mutation(api.tasks.lists.archive, { id: inboxId })
      ).rejects.toThrow(/default task list cannot be archived or deleted/);
      await expect(
        asUser.mutation(api.tasks.lists.remove, { id: inboxId })
      ).rejects.toThrow(/default task list cannot be archived or deleted/);
    });

    // Closest: the rejection above, which has no List that holds only the view setting.
    test.each(["archive", "remove"] as const)("after %s of the default view list, the project opens on the default task list", async (action) => {
      const { project, asUser, t } = await createTestContext().setupProject();
      const sprintId = await asUser.mutation(api.tasks.lists.create, { projectId: project._id, name: "Sprint 10" });
      await asUser.mutation(api.tasks.lists.setDefaults, { projectId: project._id, defaultViewListId: sprintId });

      await asUser.mutation(api.tasks.lists[action], { id: sprintId });

      const stored = await t.run((runCtx) => runCtx.db.get("projects", project._id));
      expect(stored?.defaultViewListId).toBe(project.defaultListId);
      expect(stored?.defaultListId).toBe(project.defaultListId);
    });

    test("allows archiving a non-default, non-last active List", async () => {
      const ctx = createTestContext();
      const { org, asUser, t } = await ctx.setupOrg();

      const projectId = await asUser.mutation(api.projects.core.create, {
        organizationId: org._id,
        name: "Inbox Project",
        alias: "INB",
      });
      const sprintId = await asUser.mutation(api.tasks.lists.create, {
        projectId,
        name: "Sprint 10",
      });

      await asUser.mutation(api.tasks.lists.archive, { id: sprintId });

      const archived = await t.run(async (runCtx) =>
        runCtx.db.get("taskLists", sprintId)
      );
      expect(archived?.isArchived).toBe(true);
    });

    test("rejects archiving the only active List in a project", async () => {
      const ctx = createTestContext();
      const { project, asUser } = await ctx.setupProject({
        project: { defaultListId: undefined },
      });

      const onlyListId = await asUser.mutation(api.tasks.lists.create, {
        projectId: project._id,
        name: "Only List",
      });

      await expect(
        asUser.mutation(api.tasks.lists.archive, { id: onlyListId })
      ).rejects.toThrow(/at least one active List/);
      await expect(
        asUser.mutation(api.tasks.lists.remove, { id: onlyListId })
      ).rejects.toThrow(/at least one active List/);
    });
  });
});
