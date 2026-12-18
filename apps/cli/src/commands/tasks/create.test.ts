import { beforeEach, describe, expect, it, vi } from "vitest";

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
import { createTaskCommand } from "./create.js";
import { importIssueCommand } from "./import-issue.js";
import { linkIssueCommand } from "./link-issue.js";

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

describe("tasks create command", () => {
  const query = vi.fn();
  const mutation = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    resetCommandOptions(createTaskCommand);

    query.mockResolvedValueOnce(accessibleProjects);

    mutation.mockResolvedValueOnce({
      taskId: "task_created_1",
      projectId: "proj_web_1",
      organizationId: "org_acme",
      projectAlias: "WEB",
      refNumber: 1,
      refId: "WEB-1",
    });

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

  it("passes parsed create args to tasks.create", async () => {
    // Inside a thread run (docs/specs/agent-attribution.md).
    vi.stubEnv("CONVOY_THREAD_CONTEXT", "signed.context");
    createTaskCommand.setOptionValue("name", "CLI manual test");
    createTaskCommand.setOptionValue("org", "acme");
    createTaskCommand.setOptionValue("taskTypeKey", "bug");
    createTaskCommand.setOptionValue("status", "Triage");
    createTaskCommand.setOptionValue("dueDate", "2026-03-31");
    createTaskCommand.setOptionValue("tags", ["cli,test"]);
    createTaskCommand.setOptionValue("json", true);
    Reflect.set(createTaskCommand, "optsWithGlobals", () => ({ project: "WEB" }));

    await Reflect.get(createTaskCommand, "_actionHandler").call(createTaskCommand, []);

    expect(mutation).toHaveBeenCalledTimes(1);
    expect(mutation).toHaveBeenCalledWith(
      api.tasks.core.create,
      expect.objectContaining({
        projectId: "proj_web_1",
        name: "CLI manual test",
        taskTypeKey: "bug",
        priority: "None",
        status: "Triage",
        dueDate: Date.parse("2026-03-31"),
        tags: ["cli", "test"],
        attributionToken: "signed.context",
      })
    );
    expect(typeof mutation.mock.calls[0]?.[1]?.clientId).toBe("string");
    expect(query).toHaveBeenNthCalledWith(1, api.projects.core.listAccessible, {});
    expect(query).toHaveBeenCalledTimes(1);
    const jsonOutput = vi.mocked(console.log).mock.calls.find(
      ([value]) => typeof value === "string" && value.includes('"taskId"')
    )?.[0];
    expect(JSON.parse(String(jsonOutput))).toEqual({
      taskId: "task_created_1",
      task: {
        _id: "task_created_1",
        projectId: "proj_web_1",
        organizationId: "org_acme",
        projectAlias: "WEB",
        refNumber: 1,
        refId: "WEB-1",
        name: "CLI manual test",
      },
    });
  });

  it("prints created task ref in text output", async () => {
    createTaskCommand.setOptionValue("name", "CLI manual test");
    Reflect.set(createTaskCommand, "optsWithGlobals", () => ({ project: "WEB" }));

    await Reflect.get(createTaskCommand, "_actionHandler").call(createTaskCommand, []);

    expect(console.log).toHaveBeenCalledWith("  WEB-1 CLI manual test");
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("passes --list as listId without normalizing refs", async () => {
    createTaskCommand.setOptionValue("name", "Listed task");
    createTaskCommand.setOptionValue("list", "SPRINT-1");
    Reflect.set(createTaskCommand, "optsWithGlobals", () => ({ project: "WEB" }));

    await Reflect.get(createTaskCommand, "_actionHandler").call(createTaskCommand, []);

    expect(mutation).toHaveBeenCalledWith(
      api.tasks.core.create,
      expect.objectContaining({
        projectId: "proj_web_1",
        listId: "SPRINT-1",
      })
    );
  });

  it("passes raw List IDs unchanged", async () => {
    createTaskCommand.setOptionValue("name", "Listed task");
    createTaskCommand.setOptionValue("list", "nx7b79ahee74yeq64gtx2wxbr1879rnv");
    Reflect.set(createTaskCommand, "optsWithGlobals", () => ({ project: "WEB" }));

    await Reflect.get(createTaskCommand, "_actionHandler").call(createTaskCommand, []);

    expect(mutation).toHaveBeenCalledWith(
      api.tasks.core.create,
      expect.objectContaining({
        listId: "nx7b79ahee74yeq64gtx2wxbr1879rnv",
      })
    );
  });

  it("does not pass listId for subtasks when --list is omitted", async () => {
    createTaskCommand.setOptionValue("name", "Child task");
    createTaskCommand.setOptionValue("parentId", "parent_task_1");
    Reflect.set(createTaskCommand, "optsWithGlobals", () => ({ project: "WEB" }));

    await Reflect.get(createTaskCommand, "_actionHandler").call(createTaskCommand, []);

    expect(mutation).toHaveBeenCalledWith(
      api.tasks.core.create,
      expect.not.objectContaining({ listId: expect.anything() })
    );
    expect(mutation).toHaveBeenCalledWith(
      api.tasks.core.create,
      expect.objectContaining({ parentId: "parent_task_1" })
    );
  });

  it("resolves --label by name to a labelId", async () => {
    query.mockResolvedValueOnce([
      { _id: "label_bug", _creationTime: 1, projectId: "proj_web_1", name: "Bug", color: "#ef4444", rank: "0|h:" },
    ]);
    createTaskCommand.setOptionValue("name", "Labeled task");
    createTaskCommand.setOptionValue("label", "bug");
    Reflect.set(createTaskCommand, "optsWithGlobals", () => ({ project: "WEB" }));

    await Reflect.get(createTaskCommand, "_actionHandler").call(createTaskCommand, []);

    expect(query).toHaveBeenCalledWith(api.tasks.labels.list, { projectId: "proj_web_1" });
    expect(mutation).toHaveBeenCalledWith(
      api.tasks.core.create,
      expect.objectContaining({ labelId: "label_bug" })
    );
  });

  it("resolves --section by name in the --list List, and rejects it on a subtask", async () => {
    query.mockResolvedValueOnce([{ _id: "sec_launch", name: "Launch", color: null, rank: "0|a" }]);
    createTaskCommand.setOptionValue("name", "Sectioned task");
    createTaskCommand.setOptionValue("list", "NOW");
    createTaskCommand.setOptionValue("section", "LAUNCH");
    Reflect.set(createTaskCommand, "optsWithGlobals", () => ({ project: "WEB" }));

    await Reflect.get(createTaskCommand, "_actionHandler").call(createTaskCommand, []);

    expect(query).toHaveBeenCalledWith(api.tasks.sections.list, { projectId: "proj_web_1", listRef: "NOW" });
    expect(mutation).toHaveBeenCalledWith(api.tasks.core.create, expect.objectContaining({ listId: "NOW", sectionId: "sec_launch" }));

    mutation.mockClear();
    query.mockResolvedValueOnce(accessibleProjects);
    createTaskCommand.setOptionValue("parentId", "parent_task_1");
    await expect(Reflect.get(createTaskCommand, "_actionHandler").call(createTaskCommand, [])).rejects.toThrow(
      /Subtasks follow their parent's section/
    );
    expect(mutation).not.toHaveBeenCalled();
  });

  it("rejects scoped List refs before creating a task", async () => {
    createTaskCommand.setOptionValue("name", "Bad list task");
    createTaskCommand.setOptionValue("list", "OTHER/SPRINT-1");
    Reflect.set(createTaskCommand, "optsWithGlobals", () => ({ project: "WEB" }));

    await expect(
      Reflect.get(createTaskCommand, "_actionHandler").call(createTaskCommand, [])
    ).rejects.toThrow(/Cross-project List refs/);

    expect(mutation).not.toHaveBeenCalled();
  });
});

// The same one-shot setup as create: import-issue creates tasks too, through an action.
describe("tasks import-issue command", () => {
  const query = vi.fn();
  const action = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    resetCommandOptions(importIssueCommand);
    query.mockResolvedValueOnce(accessibleProjects);
    runOneShotCommandMock.mockImplementation(async (_cmd, run) => {
      await run({
        client: { query, action, mutation: vi.fn(), subscribe: vi.fn(), close: vi.fn(), client: {} as never },
        config: { convexUrl: "https://example.convex.cloud", apiKey: "sk_user_test", projectId: undefined },
      });
    });
    Reflect.set(importIssueCommand, "optsWithGlobals", () => ({ project: "WEB" }));
  });

  const run = (issue: string) => Reflect.get(importIssueCommand, "_actionHandler").call(importIssueCommand, [issue]);
  const result = (status: "imported" | "tracked") => ({
    imported: status === "imported" ? [{ repositoryId: "repo_1", number: 412, taskId: "task_1", refId: "WEB-7" }] : [],
    tracked: status === "tracked" ? [{ repositoryId: "repo_1", number: 412, taskId: "task_1", refId: "WEB-7" }] : [],
  });

  it("imports owner/repo#n into the --list, attributed to the thread", async () => {
    vi.stubEnv("CONVOY_THREAD_CONTEXT", "signed.context");
    action.mockResolvedValueOnce(result("imported"));
    importIssueCommand.setOptionValue("list", "NEXT");

    await run("acme/web#412");

    expect(action).toHaveBeenCalledWith(api.integrations.github.trackedIssues.importAsTasks, {
      projectId: "proj_web_1",
      issues: [{ owner: "acme", name: "web", number: 412 }],
      listId: "NEXT",
      attributionToken: "signed.context",
    });
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("Imported acme/web#412 as WEB-7"));
  });

  it("takes a GitHub issue URL and says when the issue is already tracked", async () => {
    action.mockResolvedValueOnce(result("tracked"));

    await run("https://github.com/acme/web/issues/412#issuecomment-1");

    expect(action).toHaveBeenCalledWith(
      api.integrations.github.trackedIssues.importAsTasks,
      expect.objectContaining({ issues: [{ owner: "acme", name: "web", number: 412 }] })
    );
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("acme/web#412 is already tracked as WEB-7"));
  });

  it("rejects anything that isn't owner/repo#n or an issue URL", async () => {
    await expect(run("acme/web")).rejects.toThrow(/owner\/repo#number/);
    expect(action).not.toHaveBeenCalled();
  });
});

// import-issue's setup; link-issue resolves the task's ref first, then calls one action.
describe("tasks link-issue command", () => {
  const query = vi.fn();
  const action = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    resetCommandOptions(linkIssueCommand);
    query.mockResolvedValueOnce(accessibleProjects).mockResolvedValueOnce({ results: [{ ref: "WEB-3", task: { _id: "task_3" } }] });
    runOneShotCommandMock.mockImplementation(async (_cmd, run) => {
      await run({
        client: { query, action, mutation: vi.fn(), subscribe: vi.fn(), close: vi.fn(), client: {} as never },
        config: { convexUrl: "https://example.convex.cloud", apiKey: "sk_user_test", projectId: undefined },
      });
    });
    Reflect.set(linkIssueCommand, "optsWithGlobals", () => ({ project: "WEB" }));
  });

  const run = (task: string, issue: string) => Reflect.get(linkIssueCommand, "_actionHandler").call(linkIssueCommand, [task, issue]);
  const result = (status: "linked" | "tracked", refId: string) => ({ status, repositoryId: "repo_1", number: 412, taskId: refId === "WEB-3" ? "task_3" : "task_9", refId });

  it("links owner/repo#n to the task named by its ref", async () => {
    action.mockResolvedValueOnce(result("linked", "WEB-3"));

    await run("WEB-3", "acme/web#412");

    expect(query).toHaveBeenLastCalledWith(api.tasks.core.getByRefs, { refs: ["WEB-3"], projectId: "proj_web_1" });
    expect(action).toHaveBeenCalledWith(api.integrations.github.trackedIssues.link, { taskId: "task_3", issue: { owner: "acme", name: "web", number: 412 } });
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("Linked acme/web#412 to WEB-3"));
  });

  it("says when the project already tracks the issue in another task", async () => {
    action.mockResolvedValueOnce(result("tracked", "WEB-9"));

    await run("WEB-3", "https://github.com/acme/web/issues/412");

    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("acme/web#412 is already tracked as WEB-9"));
    // The link asked for wasn't made.
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
  });

  it("exits 0 when the issue is already on the task asked for", async () => {
    action.mockResolvedValueOnce(result("tracked", "WEB-3"));

    await run("WEB-3", "acme/web#412");

    expect(process.exitCode).toBeUndefined();
  });

  it("rejects anything that isn't owner/repo#n or an issue URL before resolving the task", async () => {
    await expect(run("WEB-3", "acme/web")).rejects.toThrow(/owner\/repo#number/);
    expect(query).not.toHaveBeenCalled();
    expect(action).not.toHaveBeenCalled();
  });
});
