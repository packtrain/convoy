import type { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { runOneShotCommandMock } = vi.hoisted(() => ({
  runOneShotCommandMock: vi.fn(),
}));

vi.mock("../../lib/one-shot-command.js", () => ({
  runOneShotCommand: runOneShotCommandMock,
}));

vi.mock("../../cli.js", () => ({
  addGlobalOptions: <T extends { option: (...args: string[]) => T }>(cmd: T) =>
    cmd
      .option("--profile <name>", "Profile key (for profile lookup)")
      .option("--url <url>", "Convex backend URL (overrides config)")
      .option("--api-key <key>", "API key (overrides config)")
      .option("--project <id>", "Project ID (overrides config)"),
}));

import { api } from "../../convex/_generated/api.js";
import { resetCommandOptions } from "../test-helpers.js";
import { createProjectAgentCommand } from "./create.js";
import { AGENT_FILES_NEED_AGENT_THREAD, buildAgentFilesCommand } from "./files.js";
import { listProjectAgentsCommand } from "./list.js";
import { updateProjectAgentCommand } from "./update.js";

const accessibleProjects = [
  {
    _id: "proj_web_1",
    name: "Web",
    alias: "WEB",
    organizationId: "org_acme",
    organizationName: "Acme",
    organizationSlug: "acme",
    role: { name: "org-owner", permissions: ["*"] },
  },
];

const projectAgent = {
  _id: "agent_1",
  _creationTime: 1,
  projectId: "proj_web_1",
  name: "Reviewer",
  description: "Reviews changes",
  prompt: "Review the diff",
  category: "Quality",
  appearance: { color: "#3b82f6" },
  automation: {
    enabled: true,
    cliType: "codex",
    workspace: "worktree",
  },
  createdBy: "user_1",
  updatedBy: "user_1",
  createdAt: 1,
  updatedAt: 1,
  isDeleted: false,
};

function invoke(command: Command, args: unknown[] = []): Promise<void> {
  Reflect.set(command, "optsWithGlobals", () => ({ project: "WEB" }));
  return Reflect.get(command, "_actionHandler").call(command, args);
}

describe("project-agents commands", () => {
  const query = vi.fn();
  const mutation = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    for (const command of [
      listProjectAgentsCommand,
      createProjectAgentCommand,
      updateProjectAgentCommand,
    ]) {
      resetCommandOptions(command);
    }

    runOneShotCommandMock.mockImplementation(async (_cmd, run) => {
      await run({
        client: {
          query,
          mutation,
          subscribe: vi.fn(),
          close: vi.fn(),
          client: {} as never,
        },
        config: {
          convexUrl: "https://example.convex.cloud",
          apiKey: "sk_user_test",
          projectId: undefined,
        },
      });
    });
  });

  it("lists Project agents with strict JSON output", async () => {
    query
      .mockResolvedValueOnce(accessibleProjects)
      .mockResolvedValueOnce([projectAgent]);
    listProjectAgentsCommand.setOptionValue("json", true);

    await invoke(listProjectAgentsCommand);

    expect(query).toHaveBeenNthCalledWith(
      2,
      api.agents.projectAgents.listByProject,
      { projectId: "proj_web_1" }
    );
    const output = vi.mocked(console.log).mock.calls.at(-1)?.[0];
    expect(JSON.parse(String(output))).toEqual([projectAgent]);
  });

  it("creates a Project agent with the complete automation value", async () => {
    query.mockResolvedValueOnce(accessibleProjects);
    mutation.mockResolvedValueOnce("agent_new");
    createProjectAgentCommand.setOptionValue("name", "Reviewer");
    createProjectAgentCommand.setOptionValue("color", "#3b82f6");
    createProjectAgentCommand.setOptionValue("description", "Reviews changes");
    createProjectAgentCommand.setOptionValue("automation", "enabled");
    createProjectAgentCommand.setOptionValue(
      "automationPrompt",
      "Review the diff"
    );
    createProjectAgentCommand.setOptionValue("automationCliType", "codex");
    createProjectAgentCommand.setOptionValue(
      "automationWorkspace",
      "worktree"
    );

    await invoke(createProjectAgentCommand);

    expect(mutation).toHaveBeenCalledWith(api.agents.projectAgents.create, {
      projectId: "proj_web_1",
      name: "Reviewer",
      description: "Reviews changes",
      appearance: { color: "#3b82f6" },
      automation: {
        enabled: true,
        prompt: { displayContent: "Review the diff" },
        cliType: "codex",
        workspace: "worktree",
      },
    });
  });

  it("updates nullable fields and clears automation explicitly", async () => {
    mutation.mockResolvedValueOnce(null);
    updateProjectAgentCommand.setOptionValue("clearDescription", true);
    updateProjectAgentCommand.setOptionValue("clearPrompt", true);
    updateProjectAgentCommand.setOptionValue("clearCategory", true);
    updateProjectAgentCommand.setOptionValue("clearAutomation", true);

    await invoke(updateProjectAgentCommand, ["agent_1"]);

    expect(mutation).toHaveBeenCalledWith(api.agents.projectAgents.update, {
      projectAgentId: "agent_1",
      description: null,
      prompt: null,
      category: null,
      automation: null,
    });
  });

  it("requires --automation when an automation detail is provided", async () => {
    query.mockResolvedValueOnce(accessibleProjects);
    createProjectAgentCommand.setOptionValue("name", "Reviewer");
    createProjectAgentCommand.setOptionValue("color", "#3b82f6");
    createProjectAgentCommand.setOptionValue("automationCliType", "codex");

    await expect(invoke(createProjectAgentCommand)).rejects.toThrow(
      "require --automation"
    );
    expect(mutation).not.toHaveBeenCalled();
  });

  it("rejects empty updates", async () => {
    await expect(
      invoke(updateProjectAgentCommand, ["agent_1"])
    ).rejects.toThrow("No updates provided");
    expect(mutation).not.toHaveBeenCalled();
  });

  describe("files (docs/specs/agent-files.md#cli)", () => {
    const subcommand = (withAgentId: boolean, name: string) =>
      buildAgentFilesCommand(withAgentId).commands.find((command) => command.name() === name)!;

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    /** Real argv parsing: a bullet must reach the backend as text, not as an unknown option. */
    const run = (withAgentId: boolean, argv: string[]) =>
      buildAgentFilesCommand(withAgentId).exitOverride().parseAsync(argv, { from: "user" });

    it("the agent appends a bullet to its own memory through the thread context, with no agent id", async () => {
      vi.stubEnv("CONVOY_THREAD_CONTEXT", "signed.context");
      mutation.mockResolvedValueOnce({ ok: true });

      await run(false, ["append", "MEMORY.md", "--text", "- Ana owns billing"]);

      expect(mutation).toHaveBeenCalledWith(api.agents.agentFiles.editOwn, {
        attributionToken: "signed.context",
        edits: [{ op: "append", path: "MEMORY.md", content: "- Ana owns billing" }],
      });
    });

    it("write clears the file only on an explicit empty --text", async () => {
      vi.stubEnv("CONVOY_THREAD_CONTEXT", "signed.context");
      mutation.mockResolvedValueOnce({ ok: true });

      await run(false, ["write", "MEMORY.md", "--text", ""]);

      expect(mutation).toHaveBeenCalledWith(api.agents.agentFiles.editOwn, {
        attributionToken: "signed.context",
        edits: [{ op: "write", path: "MEMORY.md", content: "" }],
      });
    });

    it("never reads content from a terminal, and refuses empty stdin", async () => {
      vi.stubEnv("CONVOY_THREAD_CONTEXT", "signed.context");
      const { Readable } = await import("node:stream");
      const tty = Object.assign(Readable.from([]), { isTTY: true });
      vi.spyOn(process, "stdin", "get").mockReturnValueOnce(tty as never);
      await expect(run(false, ["write", "MEMORY.md"])).rejects.toThrow("pass --text or --file");

      vi.spyOn(process, "stdin", "get").mockReturnValueOnce(Readable.from([]) as never);
      await expect(run(false, ["append", "MEMORY.md"])).rejects.toThrow("No content on stdin; pass --text or --file");
      expect(mutation).not.toHaveBeenCalled();
    });

    it("list fails for a Project agent that is missing or not accessible", async () => {
      vi.stubEnv("CONVOY_THREAD_CONTEXT", "");
      query.mockResolvedValueOnce(null);

      await expect(run(true, ["list", "agent_1"])).rejects.toThrow("Project agent not found or not accessible.");
    });

    it("fails outside a thread bound to an agent", async () => {
      vi.stubEnv("CONVOY_THREAD_CONTEXT", "");

      await expect(invoke(subcommand(false, "list"))).rejects.toThrow(AGENT_FILES_NEED_AGENT_THREAD);
      expect(query).not.toHaveBeenCalled();
    });

    it("a replace that cannot be placed fails with the backend's message", async () => {
      vi.stubEnv("CONVOY_THREAD_CONTEXT", "signed.context");
      mutation.mockResolvedValueOnce({ ok: false, index: 0, code: "old_string_not_found", message: "oldString was not found in MEMORY.md", occurrences: 0 });
      const replace = subcommand(false, "replace");
      replace.setOptionValue("old", "Ana");
      replace.setOptionValue("new", "Bo");

      await expect(invoke(replace, ["MEMORY.md"])).rejects.toThrow("oldString was not found in MEMORY.md");
      expect(mutation).toHaveBeenCalledWith(api.agents.agentFiles.editOwn, {
        attributionToken: "signed.context",
        edits: [{ op: "replace", path: "MEMORY.md", oldString: "Ana", newString: "Bo", replaceAll: false }],
      });
    });

    it("the agent moves and deletes its own files", async () => {
      vi.stubEnv("CONVOY_THREAD_CONTEXT", "signed.context");
      mutation.mockResolvedValue({ ok: true });

      await run(false, ["move", "runbooks/release.md", "runbooks/deploy.md"]);
      await run(false, ["delete", "notes.md"]);

      expect(mutation).toHaveBeenCalledWith(api.agents.agentFiles.editOwn, {
        attributionToken: "signed.context",
        edits: [{ op: "move", path: "runbooks/release.md", newPath: "runbooks/deploy.md" }],
      });
      expect(mutation).toHaveBeenCalledWith(api.agents.agentFiles.editOwn, {
        attributionToken: "signed.context",
        edits: [{ op: "delete", path: "notes.md" }],
      });
    });

    it("a person reads a named Project agent's memory", async () => {
      vi.stubEnv("CONVOY_THREAD_CONTEXT", "");
      query.mockResolvedValueOnce({ path: "MEMORY.md", content: "- Ana owns billing", bytes: 18 });

      await invoke(subcommand(true, "show"), ["agent_1", "MEMORY.md"]);

      expect(query).toHaveBeenCalledWith(api.agents.agentFiles.readForProjectAgent, { projectAgentId: "agent_1", path: "MEMORY.md" });
      expect(console.log).toHaveBeenCalledWith("- Ana owns billing");
    });
  });
});
