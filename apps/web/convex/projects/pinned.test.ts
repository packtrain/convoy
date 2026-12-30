import { describe, expect, test } from "vitest";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { createTestContext } from "../../convex-testing";
import { MAX_PINNED_PROJECTS, movePinnedProject } from "../../lib/projects/pinned-projects";
import { errors } from "./errors";

// Its own suite: `users/preferences.test.ts` has no projects or second organization, and `projects/core.test.ts` lists one organization.

/** One user with projects A and B in one organization, and C in another. */
async function setup() {
  const ctx = createTestContext();
  const { user, org, asUser, t } = await ctx.setupOrg();
  const otherOrg = await ctx.organization(user._id);
  const a = await ctx.project(org._id, user._id, { name: "A" });
  const b = await ctx.project(org._id, user._id, { name: "B", color: "#0772df" });
  const c = await ctx.project(otherOrg._id, user._id, { name: "C" });
  const names = async () => (await asUser.query(api.projects.pinned.list, {})).map((pin) => pin.name);
  return { ctx, t, user, org, otherOrg, asUser, a, b, c, names };
}

describe("pinned", () => {
  test("new pins go last, across organizations, and pinning twice changes nothing", async () => {
    const { org, otherOrg, asUser, b, c } = await setup();
    await asUser.mutation(api.projects.pinned.pin, { projectId: c._id });
    await asUser.mutation(api.projects.pinned.pin, { projectId: b._id });
    await asUser.mutation(api.projects.pinned.pin, { projectId: c._id });

    const pins = await asUser.query(api.projects.pinned.list, {});
    expect(pins).toMatchObject([
      { _id: c._id, name: "C", organizationSlug: otherOrg.slug, organizationName: otherOrg.name },
      { _id: b._id, name: "B", color: "#0772df", organizationSlug: org.slug, organizationName: org.name },
    ]);
    expect((await asUser.query(api.users.preferences.get, {})).pinnedProjectIds).toEqual([c._id, b._id]);
  });

  test("a pin opens in the view of the default view list, not of the default task list", async () => {
    const { ctx, t, user, asUser, a, b } = await setup();
    const boardId = await asUser.mutation(api.tasks.lists.create, { projectId: a._id, name: "Board", defaultViewMode: "board" });
    await asUser.mutation(api.tasks.lists.setDefaults, { projectId: a._id, defaultViewListId: boardId });
    await t.run((runCtx) => runCtx.db.patch("taskLists", b.defaultListId as Id<"taskLists">, { defaultViewMode: "board" }));
    await asUser.mutation(api.tasks.lists.setDefaults, { projectId: b._id, defaultViewListId: "backlog" });
    await ctx.userPreferences(user._id, { pinnedProjectIds: [a._id, b._id] });

    const pins = await asUser.query(api.projects.pinned.list, {});
    expect(pins.map((pin) => pin.defaultListView?.defaultViewMode)).toEqual(["board", undefined]);
  });

  test("the first pin leaves every other preference at its default", async () => {
    const { asUser, a } = await setup();
    const before = await asUser.query(api.users.preferences.get, {});
    await asUser.mutation(api.projects.pinned.pin, { projectId: a._id });
    expect(await asUser.query(api.users.preferences.get, {})).toEqual({ ...before, pinnedProjectIds: [a._id] });
  });

  test("moves a pin in front of another or last, and unpins", async () => {
    const { ctx, user, asUser, a, b, c, names } = await setup();
    await ctx.userPreferences(user._id, { pinnedProjectIds: [a._id, b._id, c._id] });

    await asUser.mutation(api.projects.pinned.move, { projectId: c._id, beforeProjectId: a._id });
    expect(await names()).toEqual(["C", "A", "B"]);
    await asUser.mutation(api.projects.pinned.move, { projectId: c._id, beforeProjectId: null });
    expect(await names()).toEqual(["A", "B", "C"]);
    await asUser.mutation(api.projects.pinned.unpin, { projectId: b._id });
    expect(await names()).toEqual(["A", "C"]);
  });

  test("archived, deleted and inaccessible projects are left out, and keep their place", async () => {
    const { ctx, t, user, org, otherOrg, a, b, c, names } = await setup();
    const d = await ctx.project(org._id, user._id, { name: "D" });
    await ctx.userPreferences(user._id, { pinnedProjectIds: [a._id, b._id, c._id, d._id] });
    await t.run(async ({ db }) => {
      await db.patch("projects", a._id, { isArchived: true });
      await db.patch("projects", b._id, { isDeleted: true });
      const membership = await db.query("organizationMembers").withIndex("by_organization_and_user", (q) => q.eq("organizationId", otherOrg._id).eq("userId", user._id)).unique();
      await db.delete("organizationMembers", membership!._id);
    });
    expect(await names()).toEqual(["D"]);

    await t.run((runCtx) => runCtx.db.patch("projects", a._id, { isArchived: false }));
    expect(await names()).toEqual(["A", "D"]);
  });

  test("a project the caller can't open can't be pinned, and pins are the caller's own", async () => {
    const { ctx, t, org, asUser, a } = await setup();
    const teammate = await ctx.user();
    await ctx.orgMember(org._id, teammate._id, "member");
    const asTeammate = ctx.asUser(teammate);
    await expect(asTeammate.mutation(api.projects.pinned.pin, { projectId: a._id })).rejects.toThrow();

    await asUser.mutation(api.projects.pinned.pin, { projectId: a._id });
    expect(await asTeammate.query(api.projects.pinned.list, {})).toEqual([]);
    expect(await t.query(api.projects.pinned.list, {})).toEqual([]);
  });

  test("the limit counts only pins the user can see", async () => {
    const { ctx, t, user, org, otherOrg, asUser, a, b, c } = await setup();
    const pinned: Id<"projects">[] = [];
    pinned.push(c._id);
    while (pinned.length < MAX_PINNED_PROJECTS) pinned.push((await ctx.project(org._id, user._id))._id);
    await ctx.userPreferences(user._id, { pinnedProjectIds: pinned });
    await expect(asUser.mutation(api.projects.pinned.pin, { projectId: a._id })).rejects.toThrow(errors.PINNED_PROJECTS_LIMIT);

    await t.run((runCtx) => runCtx.db.patch("projects", pinned[1], { isDeleted: true }));
    await asUser.mutation(api.projects.pinned.pin, { projectId: a._id });
    expect((await asUser.query(api.users.preferences.get, {})).pinnedProjectIds).toEqual([c._id, ...pinned.slice(2), a._id]);

    await t.run((runCtx) => runCtx.db.patch("organizations", otherOrg._id, { isDeleted: true }));
    await asUser.mutation(api.projects.pinned.pin, { projectId: b._id });
    expect((await asUser.query(api.users.preferences.get, {})).pinnedProjectIds).toEqual([...pinned.slice(2), a._id, b._id]);
  });
});

test("movePinnedProject returns the same list when either project isn't in it", () => {
  const ids = ["a", "b"];
  expect(movePinnedProject(ids, "x", null)).toBe(ids);
  expect(movePinnedProject(ids, "a", "x")).toBe(ids);
  expect(movePinnedProject(ids, "a", "a")).toBe(ids);
});
