/// <reference types="vite/client" />
import { describe, expect, test } from "vitest";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { createTestContext, buildPathEntry } from "../../convex-testing";
import { TRIGGER_CATALOG, type AutomationAction } from "../lib/contracts/automations";
import { errors } from "./errors";
import { MAX_AUTOMATION_PROMPT_LENGTH, MAX_AUTOMATIONS_PER_PROJECT } from "./lib/constants";

// docs/specs/automations.md#permissions and #stored-shape.

const TRIGGER = { kind: "pull_request.opened" as const, conditions: [] };

function threadAction(profileId: Id<"cliProfiles">, pathId: string, extra: Partial<AutomationAction["composer"]> = {}): AutomationAction {
  return { kind: "start_thread", composer: { prompt: { displayContent: "Review it." }, profileId, pathId, ...extra }, background: true };
}

async function setup() {
  const ctx = createTestContext();
  const base = await ctx.setupProject();
  const path = buildPathEntry({ kind: "repo" });
  const profile = await ctx.cliProfile(base.user._id, base.project._id, { paths: [path] });
  const action = threadAction(profile._id, path.id);
  const create = (overrides: Partial<{ name: string; actions: AutomationAction[] }> = {}) =>
    base.asUser.mutation(api.automations.core.create, { projectId: base.project._id, name: "Review PRs", trigger: TRIGGER, actions: [action], ...overrides });
  /** A project member with `role`, their own profile, and an action on it. */
  const member = async (role: "member" | "viewer") => {
    const user = await ctx.user();
    await ctx.orgMember(base.org._id, user._id, "member");
    await ctx.projectMember(base.project._id, user._id, role);
    const memberPath = buildPathEntry({ kind: "repo" });
    const memberProfile = await ctx.cliProfile(user._id, base.project._id, { paths: [memberPath] });
    return { user, asMember: ctx.asUser(user), action: threadAction(memberProfile._id, memberPath.id) };
  };
  return { ...base, ctx, profile, path, action, create, member };
}

describe("automations CRUD", () => {
  test("create stores the wide shape with Run as Me and the default runtime; list and get read it back", async () => {
    const { asUser, project, user, create } = await setup();
    const automationId = await create({ name: "  Review   PRs " });
    const [row] = await asUser.query(api.automations.core.list, { projectId: project._id });
    expect(row).toMatchObject({
      _id: automationId,
      name: "Review PRs",
      paused: false,
      runAs: "member",
      trigger: TRIGGER,
      actingUser: { _id: user._id },
      canManage: true,
    });
    expect(row.actions[0]).toMatchObject({ kind: "start_thread", background: true, composer: { cliType: "claude-code" } });
    expect(await asUser.query(api.automations.core.get, { automationId })).toEqual(row);
    expect(await asUser.query(api.automations.core.get, { automationId: "not-an-id" })).toBeNull();
  });

  test("create refuses another member's profile, a missing path, two actions, and an empty name", async () => {
    const { create, member, profile, action } = await setup();
    const other = await member("member");
    await expect(create({ actions: [other.action] })).rejects.toThrow(errors.AUTOMATION_PROFILE_NOT_OWNED);
    await expect(create({ actions: [threadAction(profile._id, "gone")] })).rejects.toThrow(errors.AUTOMATION_PATH_NOT_FOUND);
    await expect(create({ actions: [action, action] })).rejects.toThrow(errors.AUTOMATION_ONE_ACTION);
    await expect(create({ name: " " })).rejects.toThrow(errors.AUTOMATION_NAME_REQUIRED);
  });

  test("a new worktree needs a repository path", async () => {
    const ctx = createTestContext();
    const { asUser, project, user } = await ctx.setupProject();
    const repo = buildPathEntry({ kind: "repo" });
    const folder = buildPathEntry();
    const profile = await ctx.cliProfile(user._id, project._id, { paths: [{ ...folder }, { ...repo, parentPathId: folder.id }] });
    await expect(
      asUser.mutation(api.automations.core.create, {
        projectId: project._id,
        name: "Review",
        trigger: TRIGGER,
        actions: [threadAction(profile._id, folder.id, { workspace: "worktree" })],
      })
    ).rejects.toThrow(errors.AUTOMATION_WORKTREE_PATH);
  });

  test("conditions are refused until they arrive", async () => {
    const { asUser, project, action } = await setup();
    await expect(
      asUser.mutation(api.automations.core.create, {
        projectId: project._id,
        name: "Review",
        trigger: { ...TRIGGER, conditions: [{ field: "targetBranch", operator: "any_of", values: ["main"] }] },
        actions: [action],
      })
    ).rejects.toThrow(errors.AUTOMATION_CONDITIONS_UNSUPPORTED);
  });

  test("a project holds at most 200 Automations", async () => {
    const { t, project, user, create, action } = await setup();
    await t.run(async (run) => {
      for (let index = 0; index < MAX_AUTOMATIONS_PER_PROJECT; index++) {
        await run.db.insert("automations", { projectId: project._id, name: `a${index}`, paused: false, actingUserId: user._id, runAs: "member", trigger: TRIGGER, actions: [action] });
      }
    });
    await expect(create()).rejects.toThrow(errors.automationLimitReached(MAX_AUTOMATIONS_PER_PROJECT));
  });

  test("update keeps what is left out; new Actions make the saver the Acting user", async () => {
    const { asUser, create, member } = await setup();
    const automationId = await create();
    const other = await member("member");
    // Another member cannot keep the stored profile, which is not theirs.
    await expect(other.asMember.mutation(api.automations.core.update, { automationId, trigger: TRIGGER })).rejects.toThrow(errors.AUTOMATION_PROFILE_NOT_OWNED);
    await other.asMember.mutation(api.automations.core.update, { automationId, actions: [other.action] });
    const saved = await asUser.query(api.automations.core.get, { automationId });
    expect(saved).toMatchObject({ name: "Review PRs", actingUser: { _id: other.user._id } });
    expect(saved?.actions[0].composer.profileId).toBe(other.action.composer.profileId);
  });

  test("pause, rename, and delete take the Acting user or a project admin; a member who is neither is refused", async () => {
    const { asUser, create, member, t } = await setup();
    const automationId = await create();
    const other = await member("member");
    await expect(other.asMember.mutation(api.automations.core.setPaused, { automationId, paused: true })).rejects.toThrow(errors.AUTOMATION_NOT_MANAGER);
    await expect(other.asMember.mutation(api.automations.core.update, { automationId, name: "Mine" })).rejects.toThrow(errors.AUTOMATION_NOT_MANAGER);
    await expect(other.asMember.mutation(api.automations.core.remove, { automationId })).rejects.toThrow(errors.AUTOMATION_NOT_MANAGER);
    expect((await other.asMember.query(api.automations.core.get, { automationId }))?.canManage).toBe(false);

    await asUser.mutation(api.automations.core.setPaused, { automationId, paused: true });
    await asUser.mutation(api.automations.core.update, { automationId, name: "Renamed" });
    expect(await asUser.query(api.automations.core.get, { automationId })).toMatchObject({ paused: true, name: "Renamed" });
    await asUser.mutation(api.automations.core.remove, { automationId });
    expect(await t.run((run) => run.db.query("automations").collect())).toHaveLength(0);
  });

  test("a viewer reads the list and cannot create; an outsider reads nothing", async () => {
    const { create, member, project, ctx } = await setup();
    const automationId = await create();
    const viewer = await member("viewer");
    expect(await viewer.asMember.query(api.automations.core.list, { projectId: project._id })).toHaveLength(1);
    await expect(
      viewer.asMember.mutation(api.automations.core.create, { projectId: project._id, name: "Mine", trigger: TRIGGER, actions: [viewer.action] })
    ).rejects.toThrow();
    const outsider = await ctx.user();
    expect(await ctx.asUser(outsider).query(api.automations.core.list, { projectId: project._id })).toEqual([]);
    // An outsider learns nothing from an ID that exists.
    await expect(ctx.asUser(outsider).mutation(api.automations.core.update, { automationId, trigger: TRIGGER })).rejects.toThrow(errors.AUTOMATION_NOT_FOUND);
  });

  // Closest: "create refuses another member's profile…", which covers who and where, not the prompt.
  test("a blank prompt takes the default on create and is refused on update; a long prompt is refused", async () => {
    const { asUser, create, action } = await setup();
    const blank = { ...action, composer: { ...action.composer, prompt: { displayContent: "  " } } };
    const automationId = await create({ actions: [blank] });
    const saved = await asUser.query(api.automations.core.get, { automationId });
    expect(saved?.actions[0].composer.prompt.displayContent).toBe(TRIGGER_CATALOG["pull_request.opened"].prompt);
    await expect(asUser.mutation(api.automations.core.update, { automationId, actions: [blank] })).rejects.toThrow(errors.AUTOMATION_PROMPT_REQUIRED);
    const long = { ...action, composer: { ...action.composer, prompt: { displayContent: "x".repeat(MAX_AUTOMATION_PROMPT_LENGTH + 1) } } };
    await expect(create({ actions: [long] })).rejects.toThrow(errors.automationPromptTooLong(MAX_AUTOMATION_PROMPT_LENGTH));
  });
});
