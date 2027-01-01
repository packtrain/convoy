/// <reference types="vite/client" />
import { describe, expect, test } from "vitest";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { createTestContext, buildPathEntry } from "../../convex-testing";
import { TRIGGER_CATALOG, type AutomationAction, type AutomationCondition, type StartThreadAction } from "../lib/contracts/automations";
import { errors } from "./errors";
import { GUIDE_PROMPT_MAX } from "../lib/contracts/github";
import type { FunctionArgs } from "convex/server";
import { getDocumentSize } from "convex/values";
import { AUTOMATION_RUNTIME_RESERVE, MAX_AUTOMATION_BYTES, MAX_AUTOMATION_PROMPT_LENGTH, MAX_AUTOMATIONS_PER_PROJECT, MAX_CONDITION_VALUE_LENGTH, MAX_CONDITION_VALUES } from "./lib/constants";

/** A stored Start a thread Action, narrowed. */
function thread(action: AutomationAction): StartThreadAction {
  if (action.kind !== "start_thread") throw new Error(`Expected start_thread, got ${action.kind}`);
  return action;
}

// docs/specs/automations.md#permissions and #stored-shape.

const TRIGGER = { kind: "pull_request.opened" as const, conditions: [] };

function threadAction(profileId: Id<"cliProfiles">, pathId: string, extra: Partial<StartThreadAction["composer"]> = {}): StartThreadAction {
  return { kind: "start_thread", composer: { prompt: { displayContent: "Review it." }, profileId, pathId, ...extra }, background: true };
}

async function setup() {
  const ctx = createTestContext();
  const base = await ctx.setupProject();
  const path = buildPathEntry({ kind: "repo" });
  const profile = await ctx.cliProfile(base.user._id, base.project._id, { paths: [path] });
  const action = threadAction(profile._id, path.id);
  const create = (overrides: Partial<{ name: string; actions: AutomationAction[]; authorizePrecheck: string[]; apiKey: string }> = {}) =>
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
    const { create, member, profile, action, asUser, t, path } = await setup();
    const other = await member("member");
    await expect(create({ actions: [other.action] })).rejects.toThrow(errors.AUTOMATION_PROFILE_NOT_OWNED);
    await expect(create({ actions: [threadAction(profile._id, "gone")] })).rejects.toThrow(errors.AUTOMATION_PATH_NOT_FOUND);
    await expect(create({ actions: [action, action] })).rejects.toThrow(errors.AUTOMATION_ACTIONS);
    await expect(create({ name: " " })).rejects.toThrow(errors.AUTOMATION_NAME_REQUIRED);
    const checked = { ...action, checkScript: "exit 1" };
    for (const checkTimeoutSeconds of [601, 1.5]) {
      await expect(create({ actions: [{ ...checked, checkTimeoutSeconds }], authorizePrecheck: [] })).rejects.toThrow(/whole number/i);
    }
    await expect(create({ actions: [checked] })).rejects.toThrow(/authorize/i);
    const key = await asUser.mutation(api.apiKeys.core.create, { name: "MCP", expiresAt: Date.now() + 86400000 });
    await t.run(({ db }) => db.patch("apiKeys", key.id, { kind: "mcp-oauth" }));
    await expect(create({ actions: [checked], authorizePrecheck: [], apiKey: key.key })).rejects.toThrow(/authorize/i);
    const automationId = await create({ actions: [checked], authorizePrecheck: [] });
    await expect(t.mutation(api.automations.core.update, { automationId, actions: [checked], authorizePrecheck: [], apiKey: key.key })).rejects.toThrow(/authorize/i);
    await asUser.mutation(api.automations.core.update, { automationId, actions: [{ ...checked, background: false }] });
    await expect(asUser.mutation(api.automations.core.update, { automationId, actions: [{ ...checked, checkScript: "exit 0" }] })).rejects.toThrow(/authorize/i);
    const takeover = { automationId, actions: [{ ...other.action, checkScript: checked.checkScript }] };
    await expect(other.asMember.mutation(api.automations.core.update, takeover)).rejects.toThrow(/authorize/i);
    await other.asMember.mutation(api.automations.core.update, { ...takeover, authorizePrecheck: [] });
    await other.asMember.mutation(api.automations.core.update, { automationId, actions: [other.action] });
    expect((await asUser.query(api.automations.core.get, { automationId }))?.actions[0]).not.toHaveProperty("checkScript");
    const taskRule = { automationId: await create(), trigger: { kind: "task.created" as const, conditions: [] }, actions: [checked] };
    await asUser.mutation(api.automations.core.update, { ...taskRule, authorizePrecheck: [path.path] });
    await t.run((ctx) => ctx.db.patch("cliProfiles", profile._id, { paths: [{ ...path, path: "/remapped" }] }));
    await expect(asUser.mutation(api.automations.core.update, taskRule)).rejects.toThrow(/authorize/i);
    await expect(asUser.mutation(api.automations.core.update, { ...taskRule, authorizePrecheck: [path.path] })).rejects.toThrow(/authorize/i);
    await asUser.mutation(api.automations.core.update, { ...taskRule, authorizePrecheck: ["/remapped"] });
    expect((await t.run((ctx) => ctx.db.get("automations", taskRule.automationId)))?.precheckTargets).toEqual([{ id: path.id, path: "/remapped" }]);
    await expect(create({ actions: [{ ...checked, checkScript: "é".repeat(8193) }], authorizePrecheck: [] })).rejects.toThrow(/16 KiB/);
    await create({ actions: [{ ...checked, checkScript: "x".repeat(16384), skipReason: "x".repeat(500) }], authorizePrecheck: [] });
  });

  // OS-3474. Closest: the fit rule below, which never saves a task Action again.
  test("a created task's texts stay when a client doesn't send them, as older ones don't, and null takes one away", async () => {
    const { asUser, project, action } = await setup();
    const task = { kind: "create_task" as const, listKey: "system:backlog" };
    const issue = { kind: "issue.opened" as const, conditions: [] };
    const automationId = await asUser.mutation(api.automations.core.create, { projectId: project._id, name: "Triage", trigger: issue, actions: [{ ...task, title: "Triage {{event.title}}", description: "" }] });
    const saved = async (actions: FunctionArgs<typeof api.automations.core.update>["actions"]) => {
      await asUser.mutation(api.automations.core.update, { automationId, actions });
      return (await asUser.query(api.automations.core.get, { automationId }))!.actions[0];
    };
    expect(await saved([{ ...task, taskTypeKey: "bug" }])).toEqual({ ...task, taskTypeKey: "bug", title: "Triage {{event.title}}", description: "" });
    expect(await saved([{ ...task, title: null }, action])).toEqual({ ...task, description: "" });
    expect(await saved([{ ...task, description: "By {{event.author}}" }])).toEqual({ ...task, description: "By {{event.author}}" });
    expect(await saved([{ ...task, description: null }])).toEqual(task);
    // Nothing is kept for a new one, and null is nothing there.
    const other = await asUser.mutation(api.automations.core.create, { projectId: project._id, name: "Other", trigger: issue, actions: [{ ...task, title: null, description: null }] });
    expect((await asUser.query(api.automations.core.get, { automationId: other }))!.actions).toEqual([task]);
  });

  // Closest: "create refuses another member's profile…" covers one Action's checks; this is the fit rule and the pair.
  test("the fit rule: Create a task fits a pull request or an issue, not a task; it may be followed by Start a thread, not the other way; a Guide fits a pull request only", async () => {
    const { create, action, asUser, project, t, user, ctx, org } = await setup();
    const task = { kind: "create_task" as const, listKey: "system:backlog" };
    const on = (kind: "task.created" | "issue.opened" | "pull_request.opened", actions: AutomationAction[], extra: { outsideAuthors?: boolean } = {}) =>
      asUser.mutation(api.automations.core.create, { projectId: project._id, name: "Triage", trigger: { kind, conditions: [], ...extra }, actions });
    await expect(on("task.created", [task])).rejects.toThrow(errors.automationActionDoesNotFit("Create a task", "a pull request or an issue or a commit or a connection's event", "Task created"));
    await expect(on("issue.opened", [action, task])).rejects.toThrow(errors.AUTOMATION_ACTIONS);
    const automationId = await on("issue.opened", [task, action], { outsideAuthors: true });
    expect(await asUser.query(api.automations.core.get, { automationId })).toMatchObject({ trigger: { outsideAuthors: true }, actions: [task, { kind: "start_thread" }] });
    await on("pull_request.opened", [task]);
    // The switch is for issues, and off is stored as absent.
    await expect(create({})).resolves.toBeDefined();
    await expect(on("pull_request.opened", [action], { outsideAuthors: true })).rejects.toThrow(errors.AUTOMATION_OUTSIDE_AUTHORS_UNSUPPORTED);
    const off = await on("issue.opened", [action], { outsideAuthors: false });
    expect((await asUser.query(api.automations.core.get, { automationId: off }))?.trigger).toEqual({ kind: "issue.opened", conditions: [] });
    // The List and label must be the project's, and the type a built-in one.
    const otherProject = await ctx.project(org._id, user._id);
    const labelId = await t.run((run) =>
      run.db.insert("projectLabels", { projectId: otherProject._id, name: "x", normalizedName: "x", color: "blue", rank: "a", createdBy: user._id, updatedBy: user._id, createdAt: 0, updatedAt: 0 })
    );
    await expect(on("issue.opened", [{ ...task, listKey: "list:nope" }])).rejects.toThrow(errors.AUTOMATION_LIST_NOT_FOUND);
    await expect(on("issue.opened", [{ ...task, labelId }])).rejects.toThrow(errors.AUTOMATION_LABEL_NOT_FOUND);
    await expect(on("issue.opened", [{ ...task, taskTypeKey: "saga" }])).rejects.toThrow(errors.automationTaskTypeUnknown("saga"));

    // Generate a PR Guide needs a pull request, stands alone, and stores no prompt: the run builds it.
    const guide = { kind: "generate_pr_guide" as const, composer: { ...action.composer, prompt: { displayContent: "Ignored" }, workspace: "worktree" as const } };
    await expect(on("issue.opened", [guide])).rejects.toThrow(errors.automationActionDoesNotFit("Generate a PR Guide", "a pull request", "Issue opened"));
    await expect(on("pull_request.opened", [task, guide])).rejects.toThrow(errors.AUTOMATION_ACTIONS);
    // Its prompt detaches HEAD, so it never runs in the member's own checkout.
    await expect(on("pull_request.opened", [{ ...guide, composer: action.composer }])).rejects.toThrow(errors.AUTOMATION_GUIDE_WORKTREE);
    const guideId = await on("pull_request.opened", [guide]);
    expect((await asUser.query(api.automations.core.get, { automationId: guideId }))?.actions).toEqual([
      { kind: "generate_pr_guide", composer: { ...action.composer, prompt: { displayContent: "" }, workspace: "worktree", cliType: "claude-code" } },
    ]);
    // A custom Guide prompt replaces the project's, so it needs text and fits the project's limit.
    await expect(on("pull_request.opened", [{ ...guide, guidePrompt: "  " }])).rejects.toThrow(errors.AUTOMATION_GUIDE_PROMPT_REQUIRED);
    await expect(on("pull_request.opened", [{ ...guide, guidePrompt: "x".repeat(GUIDE_PROMPT_MAX + 1) }])).rejects.toThrow(errors.automationPromptTooLong(GUIDE_PROMPT_MAX));
    const customId = await on("pull_request.opened", [{ ...guide, guidePrompt: "  Two steps at most.  " }]);
    expect((await asUser.query(api.automations.core.get, { automationId: customId }))?.actions[0]).toMatchObject({ kind: "generate_pr_guide", guidePrompt: "Two steps at most." });

    // A thread added to a task-only rule starts from the Trigger's default prompt, as a new one does.
    const taskOnly = await on("issue.opened", [task]);
    const blank = { ...action, composer: { ...action.composer, prompt: { displayContent: "" } } };
    await asUser.mutation(api.automations.core.update, { automationId: taskOnly, actions: [task, blank] });
    const [, added] = (await asUser.query(api.automations.core.get, { automationId: taskOnly }))!.actions;
    expect(thread(added).composer.prompt.displayContent).toBe(TRIGGER_CATALOG["issue.opened"].prompt);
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

  test("conditions are stored trimmed; an unknown field, a wrong operator, a repeated field, and a blank value are refused", async () => {
    const { asUser, project, action } = await setup();
    const save = (conditions: AutomationCondition[]) =>
      asUser.mutation(api.automations.core.create, { projectId: project._id, name: "Review", trigger: { ...TRIGGER, conditions }, actions: [action] });
    const automationId = await save([
      { field: "target_branch", operator: "any_of", values: [" main ", "Main", "release"] },
      { field: "labels", operator: "all_of", values: ["bug", "ui"] },
      { field: "title", operator: "contains", values: ["login"] },
    ]);
    expect((await asUser.query(api.automations.core.get, { automationId }))?.trigger.conditions).toEqual([
      { field: "target_branch", operator: "any_of", values: ["main", "release"] },
      { field: "labels", operator: "all_of", values: ["bug", "ui"] },
      { field: "title", operator: "contains", values: ["login"] },
    ]);
    // Branch and title take the text operators too; each takes one text.
    await save([
      { field: "target_branch", operator: "starts_with", values: ["release/"] },
      { field: "title", operator: "ends_with", values: ["fix"] },
    ]);
    await expect(save([{ field: "labels", operator: "starts_with", values: ["b"] }])).rejects.toThrow(errors.automationConditionOperator("Labels", "starts_with"));
    await expect(save([{ field: "description", operator: "ends_with", values: ["b"] }])).rejects.toThrow(errors.automationConditionOperator("Description", "ends_with"));
    await expect(save([{ field: "target_branch", operator: "contains", values: ["a", "b"] }])).rejects.toThrow(errors.automationConditionValues("Target branch", true));
    await expect(save([{ field: "status", operator: "any_of", values: ["Done"] }])).rejects.toThrow(errors.automationConditionUnknown("status", "Pull request opened"));
    await expect(save([{ field: "author", operator: "all_of", values: ["alice"] }])).rejects.toThrow(errors.automationConditionOperator("Author", "all_of"));
    await expect(save([{ field: "title", operator: "contains", values: ["a", "b"] }])).rejects.toThrow(errors.automationConditionValues("Title", true));
    await expect(save([{ field: "labels", operator: "any_of", values: [" "] }])).rejects.toThrow(errors.automationConditionValues("Labels", false));
    // Past the per-condition caps.
    const many = Array.from({ length: MAX_CONDITION_VALUES + 1 }, (_, index) => `label-${index}`);
    await expect(save([{ field: "labels", operator: "any_of", values: many }])).rejects.toThrow(errors.automationConditionValues("Labels", false));
    await expect(save([{ field: "author", operator: "any_of", values: ["x".repeat(MAX_CONDITION_VALUE_LENGTH + 1)] }])).rejects.toThrow(
      errors.automationConditionValues("Author", false)
    );
    await expect(
      save([
        { field: "labels", operator: "any_of", values: ["bug"] },
        { field: "labels", operator: "all_of", values: ["ui"] },
      ])
    ).rejects.toThrow(errors.AUTOMATION_CONDITION_REPEATED);

    // The task Triggers take their own fields; a status or task type is stored as Convoy spells it.
    const saveTask = (kind: "task.created" | "task.status_changed", conditions: AutomationCondition[]) =>
      asUser.mutation(api.automations.core.create, { projectId: project._id, name: "Develop", trigger: { kind, conditions }, actions: [action] });
    const taskId = await saveTask("task.status_changed", [
      { field: "new_status", operator: "any_of", values: ["in review", "Done"] },
      { field: "old_status", operator: "any_of", values: ["IN PROGRESS"] },
      { field: "task_type", operator: "any_of", values: ["Bug"] },
      { field: "list", operator: "any_of", values: ["list:abc"] },
    ]);
    expect((await asUser.query(api.automations.core.get, { automationId: taskId }))?.trigger.conditions).toEqual([
      { field: "new_status", operator: "any_of", values: ["In Review", "Done"] },
      { field: "old_status", operator: "any_of", values: ["In Progress"] },
      { field: "task_type", operator: "any_of", values: ["bug"] },
      { field: "list", operator: "any_of", values: ["list:abc"] },
    ]);
    await expect(saveTask("task.status_changed", [{ field: "new_status", operator: "any_of", values: ["Doing"] }])).rejects.toThrow(
      errors.automationConditionValueUnknown("New status", "Doing")
    );
    await expect(saveTask("task.created", [{ field: "new_status", operator: "any_of", values: ["Done"] }])).rejects.toThrow(
      errors.automationConditionUnknown("new_status", "Task created")
    );
    await expect(save([{ field: "list", operator: "any_of", values: ["list:abc"] }])).rejects.toThrow(errors.automationConditionUnknown("list", "Pull request opened"));
  });

  // Closest: "a blank prompt…" checks the prompt's character cap; this is the whole rule's stored size.
  test("a rule whose stored size passes the byte budget is refused, so 200 of them fit in one read", async () => {
    const { t, org, user, asUser, project, action } = await setup();
    const commandId = await t.run((run) =>
      run.db.insert("slashCommands", {
        scope: "organization", organizationId: org._id, key: "triage", content: "Triage", autoExpand: false,
        createdBy: user._id, updatedBy: user._id, createdAt: 1, updatedAt: 1, isDeleted: false,
      })
    );
    // Inside every character cap, but three bytes a character.
    const ref = { type: "slash-command" as const, id: commandId, scope: "organization" as const, key: "triage", canonicalKey: "org:triage", displayLabel: "€".repeat(30_000) };
    const heavy = { ...action, composer: { ...action.composer, prompt: { displayContent: "€".repeat(MAX_AUTOMATION_PROMPT_LENGTH), composerDocument: { version: 1 as const, refs: [ref] } } } };
    const conditions = (["target_branch", "labels", "author"] as const).map((field) => ({
      field,
      operator: "any_of" as const,
      values: Array.from({ length: MAX_CONDITION_VALUES }, (_, index) => `${index}`.padEnd(MAX_CONDITION_VALUE_LENGTH, "€")),
    }));
    await expect(
      asUser.mutation(api.automations.core.create, { projectId: project._id, name: "Heavy", trigger: { ...TRIGGER, conditions }, actions: [heavy] })
    ).rejects.toThrow(errors.AUTOMATION_TOO_LARGE);
    // Every cap at its limit in plain text still saves.
    const plain = { ...action, composer: { ...action.composer, prompt: { displayContent: "x".repeat(MAX_AUTOMATION_PROMPT_LENGTH) } } };
    const plainConditions = conditions.map((condition) => ({ ...condition, values: condition.values.map((value) => value.replace(/€/g, "x")) }));
    const automationId = await asUser.mutation(api.automations.core.create, { projectId: project._id, name: "Plain", trigger: { ...TRIGGER, conditions: plainConditions }, actions: [plain] });
    const stored = await t.run((run) => run.db.get("automations", automationId));
    expect(getDocumentSize(stored!)).toBeLessThan(MAX_AUTOMATION_BYTES);
    expect(MAX_AUTOMATIONS_PER_PROJECT * MAX_AUTOMATION_BYTES).toBeLessThan(16 * 1024 * 1024);
  });

  // Closest: "a viewer reads the list and cannot create…" covers who reads Automations; Runs per hour is a project setting.
  test("Runs per hour defaults to 100; a project admin sets it, a member cannot, and it must be 1 to 10,000", async () => {
    const { asUser, project, org, member } = await setup();
    expect(await asUser.query(api.automations.core.runLimit, { projectId: project._id })).toEqual({ runsPerHour: 100, canChange: true });
    await asUser.mutation(api.automations.core.setRunLimit, { projectId: project._id, runsPerHour: 2 });
    // The project's own reads return the doc with the new field.
    expect((await asUser.query(api.projects.core.listByOrganization, { organizationId: org._id })).find((row) => row._id === project._id)?.automations).toEqual({ runsPerHour: 2 });
    const other = await member("member");
    expect(await other.asMember.query(api.automations.core.runLimit, { projectId: project._id })).toEqual({ runsPerHour: 2, canChange: false });
    await expect(other.asMember.mutation(api.automations.core.setRunLimit, { projectId: project._id, runsPerHour: 50 })).rejects.toThrow();
    for (const runsPerHour of [0, 1.5, 10_001]) {
      await expect(asUser.mutation(api.automations.core.setRunLimit, { projectId: project._id, runsPerHour })).rejects.toThrow(errors.RUNS_PER_HOUR_INVALID);
    }
  });

  // Closest: "pause, rename, and delete…" pauses one Automation by hand; archiving pauses them all.
  test("archiving the project pauses its Automations, and unarchiving resumes none", async () => {
    const { asUser, project, create } = await setup();
    const automationId = await create();
    await asUser.mutation(api.projects.core.setArchived, { id: project._id, isArchived: true });
    expect((await asUser.query(api.automations.core.get, { automationId }))?.paused).toBe(true);
    await asUser.mutation(api.projects.core.setArchived, { id: project._id, isArchived: false });
    expect((await asUser.query(api.automations.core.get, { automationId }))?.paused).toBe(true);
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
    expect(thread(saved!.actions[0]).composer.profileId).toBe(other.action.composer.profileId);
  });

  // Closest: "update keeps what is left out…" covers the handover; this is which edit clears an `unavailable` warning.
  test("an unavailable warning stays through edits that cannot fix it, and goes when the thread's target changes", async () => {
    const { t, asUser, create, ctx, user, project } = await setup();
    const automationId = await create();
    const warn = (missing: "checkout" | "path") =>
      t.run((run) => run.db.patch("automations", automationId as Id<"automations">, { lastRun: { at: 1, outcome: "skipped", reason: "unavailable", missing } }));
    const lastRun = async () => (await asUser.query(api.automations.core.get, { automationId }))?.lastRun;
    await warn("checkout");
    await asUser.mutation(api.automations.core.update, { automationId, trigger: { ...TRIGGER, conditions: [{ field: "title", operator: "contains", values: ["fix"] }] } });
    expect(await lastRun()).toMatchObject({ missing: "checkout" });
    const stored = thread((await asUser.query(api.automations.core.get, { automationId }))!.actions[0]);
    await asUser.mutation(api.automations.core.update, { automationId, actions: [{ ...stored, composer: { ...stored.composer, prompt: { displayContent: "Look again." } } }] });
    expect(await lastRun()).toMatchObject({ missing: "checkout" });
    const otherPath = buildPathEntry({ kind: "repo" });
    const otherProfile = await ctx.cliProfile(user._id, project._id, { paths: [otherPath] });
    await asUser.mutation(api.automations.core.update, { automationId, actions: [{ ...stored, composer: { ...stored.composer, profileId: otherProfile._id, pathId: otherPath.id } }] });
    expect(await lastRun()).toBeUndefined();
    // `local` and no workspace are one: a prompt edit from the form, which omits it, keeps the warning.
    const moved = thread((await asUser.query(api.automations.core.get, { automationId }))!.actions[0]);
    await t.run((run) => run.db.patch("automations", automationId as Id<"automations">, { actions: [{ ...moved, composer: { ...moved.composer, workspace: "local" } }] }));
    await warn("checkout");
    await asUser.mutation(api.automations.core.update, { automationId, actions: [{ ...moved, composer: { ...moved.composer, workspace: undefined, prompt: { displayContent: "Again." } } }] });
    expect(await lastRun()).toMatchObject({ missing: "checkout" });
    // A new workspace can fix a path that cannot hold a worktree, and a task Trigger needs no repository checkout.
    await warn("path");
    await asUser.mutation(api.automations.core.update, { automationId, actions: [{ ...moved, composer: { ...moved.composer, workspace: "worktree" } }] });
    expect(await lastRun()).toBeUndefined();
    await warn("checkout");
    await asUser.mutation(api.automations.core.update, { automationId, trigger: { kind: "task.created", conditions: [] } });
    expect(await lastRun()).toBeUndefined();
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
    // The composer's `@` list: names only, so a run (`lastRun`) never changes the answer (OS-3439).
    expect(await viewer.asMember.query(api.automations.core.listNames, { projectId: project._id })).toEqual([
      { _id: automationId, name: "Review PRs", paused: false, triggerKind: "pull_request.opened", createdAt: expect.any(Number) },
    ]);
    await expect(
      viewer.asMember.mutation(api.automations.core.create, { projectId: project._id, name: "Mine", trigger: TRIGGER, actions: [viewer.action] })
    ).rejects.toThrow();
    const outsider = await ctx.user();
    expect(await ctx.asUser(outsider).query(api.automations.core.list, { projectId: project._id })).toEqual([]);
    expect(await ctx.asUser(outsider).query(api.automations.core.listNames, { projectId: project._id })).toEqual([]);
    // An outsider learns nothing from an ID that exists.
    await expect(ctx.asUser(outsider).mutation(api.automations.core.update, { automationId, trigger: TRIGGER })).rejects.toThrow(errors.AUTOMATION_NOT_FOUND);
  });

  // Closest: "create refuses another member's profile…", which covers who and where, not the prompt.
  test("a blank prompt takes the default on create and is refused on update; a new Trigger swaps an unedited default; a long prompt is refused", async () => {
    const { asUser, create, action } = await setup();
    const blank = { ...action, composer: { ...action.composer, prompt: { displayContent: "  " } } };
    const automationId = await create({ actions: [blank] });
    const saved = await asUser.query(api.automations.core.get, { automationId });
    expect(thread(saved!.actions[0]).composer.prompt.displayContent).toBe(TRIGGER_CATALOG["pull_request.opened"].prompt);
    await expect(asUser.mutation(api.automations.core.update, { automationId, actions: [blank] })).rejects.toThrow(errors.AUTOMATION_PROMPT_REQUIRED);
    // A new Trigger swaps an unedited default prompt, as the form does; an edited one stays.
    const prompt = async () => thread((await asUser.query(api.automations.core.get, { automationId }))!.actions[0]).composer.prompt.displayContent;
    await asUser.mutation(api.automations.core.update, { automationId, trigger: { kind: "pull_request.merged", conditions: [] } });
    expect(await prompt()).toBe(TRIGGER_CATALOG["pull_request.merged"].prompt);
    // An Action sent with the Trigger that carries the old default, as `update --on --workspace local` does, swaps too.
    const merged = thread((await asUser.query(api.automations.core.get, { automationId }))!.actions[0]);
    await asUser.mutation(api.automations.core.update, { automationId, trigger: { kind: "pull_request.closed", conditions: [] }, actions: [{ ...merged, composer: { ...merged.composer, workspace: "local" } }] });
    expect(await prompt()).toBe(TRIGGER_CATALOG["pull_request.closed"].prompt);
    const edited = await create();
    await asUser.mutation(api.automations.core.update, { automationId: edited, trigger: { kind: "pull_request.closed", conditions: [] } });
    expect(thread((await asUser.query(api.automations.core.get, { automationId: edited }))!.actions[0]).composer.prompt.displayContent).toBe(action.composer.prompt.displayContent);
    const long = { ...action, composer: { ...action.composer, prompt: { displayContent: "x".repeat(MAX_AUTOMATION_PROMPT_LENGTH + 1) } } };
    await expect(create({ actions: [long] })).rejects.toThrow(errors.automationPromptTooLong(MAX_AUTOMATION_PROMPT_LENGTH));
  });

  // Closest: "a rule whose stored size passes the byte budget is refused…" checks the save; this runs the rule's life at the
  // budget under Convex's real transaction limits: runs add fields, then a rename, then an archive that reads all 200.
  test("a rule at the byte budget renames after its runs add their fields, and archiving 200 of them fits one transaction", async () => {
    const ctx = createTestContext({ transactionLimits: true });
    const { t, org, user, asUser, project } = await ctx.setupProject();
    const path = buildPathEntry({ kind: "repo" });
    const profile = await ctx.cliProfile(user._id, project._id, { paths: [path] });
    const commandId = await t.run((run) =>
      run.db.insert("slashCommands", {
        scope: "organization", organizationId: org._id, key: "triage", content: "Triage", autoExpand: false,
        createdBy: user._id, updatedBy: user._id, createdAt: 1, updatedAt: 1, isDeleted: false,
      })
    );
    const withLabel = (displayLabel: string): AutomationAction => ({
      ...threadAction(profile._id, path.id),
      composer: {
        ...threadAction(profile._id, path.id).composer,
        prompt: { displayContent: "Review it.", composerDocument: { version: 1, refs: [{ type: "slash-command", id: commandId, scope: "organization", key: "triage", canonicalKey: "org:triage", displayLabel }] } },
      },
    });
    const create = (name: string, displayLabel: string) =>
      asUser.mutation(api.automations.core.create, { projectId: project._id, name, trigger: TRIGGER, actions: [withLabel(displayLabel)] });
    const small = await create("Small", "a");
    const base = getDocumentSize((await t.run((run) => run.db.get("automations", small)))!);
    // Three bytes a character: fill the rule to just under what a save allows.
    const fill = Math.floor((MAX_AUTOMATION_BYTES - AUTOMATION_RUNTIME_RESERVE - base) / 3) - 4;
    await expect(create("Too big", `a${"€".repeat(fill + 10)}`)).rejects.toThrow(errors.AUTOMATION_TOO_LARGE);
    const full = await create("Full", `a${"€".repeat(fill)}`);
    await t.run((run) =>
      run.db.patch("automations", full, {
        runCount: 100,
        runWindow: { startedAt: Date.now(), count: 10_000 },
        lastRun: { at: Date.now(), outcome: "skipped", reason: "unavailable", missing: "acting_user" },
      })
    );
    await asUser.mutation(api.automations.core.update, { automationId: full, name: "Full, renamed" });

    const row = (await t.run((run) => run.db.get("automations", full)))!;
    expect(getDocumentSize(row)).toBeLessThanOrEqual(MAX_AUTOMATION_BYTES);
    const { _id, _creationTime, ...copy } = row;
    void [_id, _creationTime];
    for (let batch = 0; batch < 4; batch++) {
      await t.run(async (run) => {
        for (let index = 0; index < (batch === 3 ? 48 : 50); index++) await run.db.insert("automations", { ...copy, lastRun: undefined });
      });
    }
    await asUser.mutation(api.projects.core.setArchived, { id: project._id, isArchived: true });
    const rows = await t.run((run) => run.db.query("automations").collect());
    expect(rows).toHaveLength(MAX_AUTOMATIONS_PER_PROJECT);
    expect(rows.every((automation) => automation.paused)).toBe(true);
  });
});
