import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Command } from "commander";
import { getFunctionName, type FunctionReference } from "convex/server";

// New command group; tasks/update.test.ts covers a different mutation, so it cannot be extended.
const { runOneShotCommandMock } = vi.hoisted(() => ({ runOneShotCommandMock: vi.fn() }));

vi.mock("../../../lib/one-shot-command.js", () => ({ runOneShotCommand: runOneShotCommandMock }));

vi.mock("../../../cli.js", () => ({
  addGlobalOptions: <T extends { option: (...args: string[]) => T }>(cmd: T) =>
    cmd.option("--profile <name>", "Profile key").option("--project <id>", "Project ID"),
}));

import { api } from "../../../convex/_generated/api.js";
import { resetCommandOptions } from "../../test-helpers.js";
import { setRecurrenceCommand } from "./set.js";
import { pauseRecurrenceCommand, resumeRecurrenceCommand } from "./pause.js";
import { removeRecurrenceCommand } from "./remove.js";
import { runRecurrenceCommand } from "./run.js";
import { occurrencesCommand } from "../occurrences.js";
import { formatLastRun, formatRunsOn } from "../formatters.js";

const rule = { every: 2, unit: "month", weekdays: [1], dayOfMonth: 15, month: 0, time: "10:00" };
const stored = {
  _id: "rec_1", taskId: "task_1", rule, timezone: "Asia/Tokyo", paused: false, firstSlotAt: 1, nextFireAt: 2, updatedAt: 1,
  actingUser: { name: "Alice", isMember: true },
  occurrences: [
    { _id: "task_3", clientId: "c3", refId: "OS-3", name: "Weekly review", status: "To Do", slotAt: Date.parse("2026-12-03T12:00:00Z") },
    { _id: "task_2", clientId: "c2", refId: "OS-2", name: "Weekly review", status: "Done", slotAt: Date.parse("2026-11-30T09:00:00Z") },
  ],
};

describe("tasks recurrence commands", () => {
  const query = vi.fn();
  const mutation = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    query.mockReset();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    runOneShotCommandMock.mockImplementation(async (_cmd, run) => {
      await run({
        client: { query, mutation, subscribe: vi.fn(), close: vi.fn(), client: {} as never },
        config: { convexUrl: "https://example.convex.cloud", apiKey: "sk_user_test", projectId: undefined },
      });
    });
  });

  const run = async (command: Command, options: Record<string, string | number> = {}) => {
    resetCommandOptions(command);
    for (const [key, value] of Object.entries(options)) command.setOptionValue(key, value);
    await Reflect.get(command, "_actionHandler").call(command, ["task_1"]);
  };

  it("set on a plain task needs --every and defaults the timezone to this machine's", async () => {
    query.mockResolvedValue(null);
    await expect(run(setRecurrenceCommand, { at: "08:00" })).rejects.toThrow("--every is required");

    await run(setRecurrenceCommand, { every: "1w", on: "fri" });
    expect(mutation).toHaveBeenCalledWith(api.tasks.recurrences.core.set, {
      taskId: "task_1",
      rule: { every: 1, unit: "week", weekdays: [5], dayOfMonth: 1, month: 0, time: "09:00" },
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
  });

  it("set on a Recurring task keeps the flags it was not given", async () => {
    query.mockResolvedValue(stored);

    await run(setRecurrenceCommand, { day: "20" });

    expect(mutation).toHaveBeenCalledWith(api.tasks.recurrences.core.set, {
      taskId: "task_1",
      rule: { ...rule, dayOfMonth: 20 },
      timezone: "Asia/Tokyo",
    });
    const output = vi.mocked(console.log).mock.calls.flat().join("\n");
    expect(output).toContain("Recurrence updated");
    expect(output).toContain("Repeat: every 2mo on day 15 at 10:00 Asia/Tokyo");
  });

  // Not in the test above: it checks the rule flags, and this one rejects a flag pair.
  it("set --list and --under-task pick where Occurrences go, and not both at once; --no-date-prefix drops the prefix; --background starts background threads", async () => {
    query.mockResolvedValue({ ...stored, targetList: { ref: "SPRINT", name: "Sprint", gone: false } });

    await run(setRecurrenceCommand, { list: "SPRINT" });
    expect(mutation).toHaveBeenLastCalledWith(api.tasks.recurrences.core.set, { taskId: "task_1", rule, timezone: "Asia/Tokyo", targetList: "SPRINT" });
    expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain("Create in: Sprint (SPRINT)");
    await run(setRecurrenceCommand, { underTask: true } as never);
    expect(mutation).toHaveBeenLastCalledWith(api.tasks.recurrences.core.set, { taskId: "task_1", rule, timezone: "Asia/Tokyo", targetList: null });
    // The List was deleted since: the rule-only save prints where Occurrences go now.
    query.mockResolvedValue({ ...stored, targetList: { ref: null, name: null, gone: true } });
    await run(setRecurrenceCommand, {});
    expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain("Create in: a deleted List: occurrences go to the default List");
    await expect(run(setRecurrenceCommand, { list: "SPRINT", underTask: true } as never)).rejects.toThrow("Use --list or --under-task, not both");
    // --no-date-prefix names Occurrences after the task alone.
    await run(setRecurrenceCommand, { datePrefix: false } as never);
    expect(mutation).toHaveBeenLastCalledWith(api.tasks.recurrences.core.set, { taskId: "task_1", rule, timezone: "Asia/Tokyo", datePrefix: false });
    await run(setRecurrenceCommand, { background: true } as never);
    expect(mutation).toHaveBeenLastCalledWith(api.tasks.recurrences.core.set, { taskId: "task_1", rule, timezone: "Asia/Tokyo", backgroundThread: true });
  });

  // New: the --list test covers a different flag group.
  it("set --start-thread with --profile-id, --path-id, --prompt and the runtime flags stores the composer over the stored one", async () => {
    query.mockResolvedValue(null);
    await expect(run(setRecurrenceCommand, { every: "1d", prompt: "Triage" })).rejects.toThrow("--profile-id and --path-id are required");

    const thread = { prompt: { displayContent: "Old" }, profileId: "profile_1", pathId: "path_1", cliType: "codex", cliModel: "gpt-5", profileName: "laptop", path: "/code", available: true };
    query.mockResolvedValue({ ...stored, startThread: true, thread });
    await run(setRecurrenceCommand, { startThread: true, prompt: "Triage", cliMode: "plan" } as never);
    expect(mutation).toHaveBeenLastCalledWith(api.tasks.recurrences.core.set, {
      taskId: "task_1",
      rule,
      timezone: "Asia/Tokyo",
      startThread: true,
      thread: { prompt: { displayContent: "Triage" }, profileId: "profile_1", pathId: "path_1", cliType: "codex", cliModel: "gpt-5", mode: "plan" },
    });
    expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain("Runs on: laptop · /code, as Alice");
    await run(setRecurrenceCommand, { checkScript: "exit 1", checkPath: "/repo", skipReason: "No work", checkTimeout: 180 });
    expect(mutation.mock.lastCall?.[1]).toMatchObject({ checkScript: "exit 1", authorizedPath: "/repo", skipReason: "No work", checkTimeoutSeconds: 180 });
    await run(setRecurrenceCommand, { checkScript: false } as never);
    expect(mutation.mock.lastCall?.[1]).toMatchObject({ checkScript: null });

    // A new runtime drops the old one's model; --no-start-thread sends only the switch.
    await run(setRecurrenceCommand, { cliType: "claude-code" });
    expect(mutation.mock.lastCall?.[1].thread).toEqual({ prompt: { displayContent: "Old" }, profileId: "profile_1", pathId: "path_1", cliType: "claude-code" });
    await run(setRecurrenceCommand, { startThread: false } as never);
    expect(mutation).toHaveBeenLastCalledWith(api.tasks.recurrences.core.set, { taskId: "task_1", rule, timezone: "Asia/Tokyo", startThread: false });
    // --workspace patches the composer too; only local and worktree are valid.
    await run(setRecurrenceCommand, { workspace: "worktree" } as never);
    expect(mutation.mock.lastCall?.[1].thread).toMatchObject({ profileId: "profile_1", cliModel: "gpt-5", workspace: "worktree" });
    await expect(run(setRecurrenceCommand, { workspace: "cloud" } as never)).rejects.toThrow('Invalid --workspace "cloud". Use local or worktree.');
    expect(formatRunsOn({ startThread: true, thread: { ...thread, workspace: "worktree" }, actingUser: stored.actingUser, agentGone: true })).toBe(
      "laptop · /code · new worktree, as Alice: the agent is gone, set another with `tasks update --delegate-to-agent`"
    );

    query.mockResolvedValue({ ...stored, startThread: true, thread: { ...thread, available: false } });
    await run(setRecurrenceCommand, {});
    expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain("the CLI profile is gone, pass --profile-id and --path-id");
    const lastRun = { outcome: "skipped" as const, reason: "unavailable" as const, slotAt: 0, missing: "cli_profile" as const };
    expect(formatLastRun({ lastRun, actingUser: stored.actingUser, skippedSinceSpawn: 0 })).toBe("skipped, the CLI profile is gone, slot 1970-01-01T00:00:00.000Z");
    expect(formatLastRun({ lastRun: { ...lastRun, missing: "agent" }, actingUser: stored.actingUser, skippedSinceSpawn: 0 })).toBe(
      "skipped, the agent is gone, slot 1970-01-01T00:00:00.000Z"
    );
  });

  // New: the composer test above stores no workflow, and --workflow resolves a name with two more queries.
  it("set --workflow takes an ID or a name and --no-workflow clears it; Runs on names it and a gone one", async () => {
    const thread = { prompt: { displayContent: "Old" }, profileId: "profile_1", pathId: "path_1", cliType: "codex", profileName: "laptop", path: "/code", available: true, workflow: null };
    const workflows = [{ _id: "wf_1", name: "Release" }, { _id: "wf_2", name: "Triage" }, { _id: "wf_3", name: "triage" }];
    const answers: Record<string, unknown> = {
      "workflows/core:listByProject": workflows,
      "tasks/core:getById": { _id: "task_1", projectId: "project_2" },
      "tasks/recurrences/core:get": { ...stored, startThread: true, thread },
    };
    query.mockImplementation(async (ref: FunctionReference<"query">) => answers[getFunctionName(ref)]);
    // Resolved in the task's project, with no command project configured.
    await run(setRecurrenceCommand, { workflow: "release" });
    expect(query).toHaveBeenCalledWith(api.workflows.core.listByProject, { projectId: "project_2" });
    expect(mutation.mock.lastCall?.[1].thread).toMatchObject({ profileId: "profile_1", workflowId: "wf_1" });
    await run(setRecurrenceCommand, { workflow: "wf_2" });
    expect(mutation.mock.lastCall?.[1].thread).toMatchObject({ workflowId: "wf_2" });
    await expect(run(setRecurrenceCommand, { workflow: "Triage" })).rejects.toThrow('Several workflows are named "Triage"');
    await expect(run(setRecurrenceCommand, { workflow: "Nope" })).rejects.toThrow('Workflow "Nope" not found');

    const withWorkflow = { ...thread, workflowId: "wf_1", workflow: { name: "Release", gone: false } };
    query.mockResolvedValue({ ...stored, startThread: true, thread: withWorkflow });
    await run(setRecurrenceCommand, { workflow: false } as never);
    expect(mutation.mock.lastCall?.[1].thread).not.toHaveProperty("workflowId");
    await run(setRecurrenceCommand, { prompt: "New" });
    expect(mutation.mock.lastCall?.[1].thread).toMatchObject({ workflowId: "wf_1" });
    expect(formatRunsOn({ startThread: true, thread: withWorkflow, actingUser: stored.actingUser })).toBe("laptop · /code · workflow Release, as Alice");
    // A Workflow run ignores Background thread, so Runs on names it only for a plain thread.
    expect(formatRunsOn({ startThread: true, thread: withWorkflow, actingUser: stored.actingUser, backgroundThread: true })).toBe("laptop · /code · workflow Release, as Alice");
    expect(formatRunsOn({ startThread: true, thread, actingUser: stored.actingUser, backgroundThread: true })).toBe("laptop · /code · background thread, as Alice");
    expect(formatRunsOn({ startThread: true, thread: { ...withWorkflow, workflow: { name: "Release", gone: true } }, actingUser: stored.actingUser })).toBe(
      "laptop · /code · workflow Release, as Alice: the workflow is gone, pass --workflow or --no-workflow"
    );
    const lastRun = { outcome: "skipped" as const, reason: "unavailable" as const, slotAt: 0, missing: "workflow" as const };
    expect(formatLastRun({ lastRun, actingUser: stored.actingUser, skippedSinceSpawn: 0 })).toBe("skipped, the workflow is gone, slot 1970-01-01T00:00:00.000Z");
    expect(formatLastRun({ lastRun: { ...lastRun, missing: "workflow_invalid" }, actingUser: stored.actingUser, skippedSinceSpawn: 0 })).toBe(
      "skipped, the workflow cannot run, slot 1970-01-01T00:00:00.000Z"
    );
  });

  it("pause, resume and remove send their one change", async () => {
    query.mockResolvedValue(stored);

    await run(pauseRecurrenceCommand);
    await run(resumeRecurrenceCommand);
    await run(removeRecurrenceCommand);

    expect(mutation.mock.calls).toEqual([
      [api.tasks.recurrences.core.set, { taskId: "task_1", paused: true }],
      [api.tasks.recurrences.core.set, { taskId: "task_1", paused: false }],
      [api.tasks.recurrences.core.remove, { taskId: "task_1" }],
    ]);
  });

  it("run passes the thread context and the caller's --profile-id and --path-id, and prints the new Occurrence", async () => {
    vi.stubEnv("CONVOY_THREAD_CONTEXT", "signed.context");
    mutation.mockResolvedValue({ ok: true, occurrenceId: "task_4", refId: "OS-4" });

    await run(runRecurrenceCommand);

    expect(mutation).toHaveBeenCalledWith(api.tasks.recurrences.core.runNow, { taskId: "task_1", attributionToken: "signed.context" });
    expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain("Created OS-4 (task_4)");
    // Not the Acting user: the Occurrence runs on the caller's own profile and path.
    await run(runRecurrenceCommand, { profileId: "prof_2", pathId: "path_2" });
    expect(mutation).toHaveBeenLastCalledWith(api.tasks.recurrences.core.runNow, {
      taskId: "task_1", profileId: "prof_2", pathId: "path_2", attributionToken: "signed.context",
    });
    await expect(run(runRecurrenceCommand, { profileId: "prof_2" })).rejects.toThrow("Pass --profile-id and --path-id together");
    await run(runRecurrenceCommand, { skipPrecheck: true } as never);
    expect(mutation.mock.lastCall?.[1]).toMatchObject({ skipPrecheck: true });
    mutation.mockResolvedValueOnce({ ok: true, pending: true, requestId: "request_1" });
    await run(runRecurrenceCommand);
    expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain("Precheck pending: request_1");
    vi.unstubAllEnvs();
  });

  it("run fails with the server's reason when the Acting user is gone", async () => {
    mutation.mockResolvedValue({ ok: false, message: "Alice is no longer in this project" });
    await expect(run(runRecurrenceCommand)).rejects.toThrow("Alice is no longer in this project");
  });

  it("occurrences lists the kept Occurrences newest first, up to --limit, and rejects a plain task", async () => {
    query.mockResolvedValue(stored);

    await run(occurrencesCommand, { limit: "1" });

    const output = vi.mocked(console.log).mock.calls.flat().join("\n");
    expect(output).toContain("OS-3       To Do        2026-12-03T12:00:00.000Z  Weekly review (task_3)");
    expect(output).not.toContain("OS-2");
    query.mockResolvedValue(null);
    await expect(run(occurrencesCommand)).rejects.toThrow("This task does not repeat");
    await expect(run(occurrencesCommand, { limit: "0" })).rejects.toThrow('Invalid limit "0"');
  });
});
