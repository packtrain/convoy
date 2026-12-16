import type { Command } from "commander";
import { getFunctionName, type FunctionReference } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// New command group; worktree-setups/commands.test.ts calls other functions, so it cannot be extended.
const { runOneShotCommandMock } = vi.hoisted(() => ({ runOneShotCommandMock: vi.fn() }));

vi.mock("../../lib/one-shot-command.js", () => ({ runOneShotCommand: runOneShotCommandMock }));
vi.mock("../../cli.js", () => ({
  addGlobalOptions: <T extends { option: (...args: string[]) => T }>(cmd: T) =>
    cmd.option("--profile <name>", "Profile key").option("--project <id>", "Project ID"),
}));

import { api } from "../../convex/_generated/api.js";
import { resetCommandOptions } from "../test-helpers.js";
import { createAutomationCommand } from "./create.js";
import { deleteAutomationCommand } from "./delete.js";
import { listAutomationsCommand } from "./list.js";
import { pauseAutomationCommand, resumeAutomationCommand } from "./pause.js";
import { updateAutomationCommand } from "./update.js";

const projects = [
  { _id: "proj_1", name: "Web", alias: "WEB", organizationId: "org_1", organizationName: "Acme", organizationSlug: "acme", role: { name: "org-owner", permissions: ["*"] } },
];
const composer = { prompt: { displayContent: "Review it." }, profileId: "profile_1", pathId: "path_1", cliType: "codex", cliModel: "gpt-5" };
const stored = {
  _id: "auto_1",
  projectId: "proj_1",
  name: "Review PRs",
  paused: false,
  trigger: { kind: "pull_request.opened", conditions: [] },
  actions: [{ kind: "start_thread", composer, background: true }],
  actingUser: { _id: "user_1", name: "Alice" },
};

function invoke(command: Command, options: Record<string, unknown>, args: unknown[] = []): Promise<void> {
  resetCommandOptions(command);
  for (const [key, value] of Object.entries(options)) command.setOptionValue(key, value);
  Reflect.set(command, "optsWithGlobals", () => ({ project: "WEB" }));
  return Reflect.get(command, "_actionHandler").call(command, args);
}

const output = () => vi.mocked(console.log).mock.calls.flat().join("\n");

describe("automations commands", () => {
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

  it("create needs --name, --on, --do, and a profile; it sends the Trigger and one Start a thread Action", async () => {
    await expect(invoke(createAutomationCommand, { on: "pr-opened", do: "thread" })).rejects.toThrow("--name is required");
    await expect(invoke(createAutomationCommand, { name: "Review", on: "issue-opened", do: "thread" })).rejects.toThrow('Invalid --on "issue-opened"');
    query.mockResolvedValueOnce(projects);
    await expect(invoke(createAutomationCommand, { name: "Review", on: "pr-opened", do: "thread" })).rejects.toThrow("--profile-id and --path-id are required");

    query.mockImplementation(async (fn: FunctionReference<"query">) => (getFunctionName(fn) === getFunctionName(api.automations.core.get) ? stored : projects));
    mutation.mockResolvedValueOnce("auto_1");
    // Without --workspace, a new worktree per run, as in the form.
    await invoke(createAutomationCommand, { name: "Review PRs", on: "pr-opened", do: "thread", profileId: "profile_1", pathId: "path_1", foreground: true });
    expect(mutation).toHaveBeenCalledWith(api.automations.core.create, {
      projectId: "proj_1",
      name: "Review PRs",
      trigger: { kind: "pull_request.opened", conditions: [] },
      actions: [{ kind: "start_thread", composer: { prompt: { displayContent: "" }, profileId: "profile_1", pathId: "path_1", workspace: "worktree" }, background: false }],
    });
    expect(output()).toContain("Rule: When a pull request opens, start a thread");
    mutation.mockResolvedValueOnce("auto_1");
    await invoke(createAutomationCommand, { name: "Review PRs", on: "pr-opened", do: "thread", profileId: "profile_1", pathId: "path_1", workspace: "local" });
    expect(mutation.mock.lastCall?.[1].actions).toEqual([
      { kind: "start_thread", composer: { prompt: { displayContent: "" }, profileId: "profile_1", pathId: "path_1", workspace: "local" }, background: true },
    ]);
  });

  it("update keeps the stored composer, and a new runtime drops the old model", async () => {
    query.mockResolvedValue(stored);
    await invoke(updateAutomationCommand, { name: "Renamed" }, ["auto_1"]);
    expect(mutation).toHaveBeenLastCalledWith(api.automations.core.update, { automationId: "auto_1", name: "Renamed" });

    await invoke(updateAutomationCommand, { cliType: "claude-code" }, ["auto_1"]);
    expect(mutation).toHaveBeenLastCalledWith(api.automations.core.update, {
      automationId: "auto_1",
      actions: [{ kind: "start_thread", composer: { prompt: composer.prompt, profileId: "profile_1", pathId: "path_1", cliType: "claude-code" }, background: true }],
    });
  });

  it("list prints each rule; pause, resume, and delete call their mutations", async () => {
    query.mockResolvedValueOnce(projects).mockResolvedValueOnce([stored]);
    await invoke(listAutomationsCommand, {});
    expect(output()).toMatch(/auto_1 {2}Review PRs\n.*When a pull request opens, start a thread/);

    query.mockResolvedValue(stored);
    await invoke(pauseAutomationCommand, {}, ["auto_1"]);
    expect(mutation).toHaveBeenLastCalledWith(api.automations.core.setPaused, { automationId: "auto_1", paused: true });
    await invoke(resumeAutomationCommand, {}, ["auto_1"]);
    expect(mutation).toHaveBeenLastCalledWith(api.automations.core.setPaused, { automationId: "auto_1", paused: false });
    await invoke(deleteAutomationCommand, {}, ["auto_1"]);
    expect(mutation).toHaveBeenLastCalledWith(api.automations.core.remove, { automationId: "auto_1" });
    expect(output()).toContain("Review PRs deleted");
  });
});
