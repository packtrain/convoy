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
import { listTasksCommand } from "./list.js";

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

describe("tasks list command", () => {
  const query = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    resetCommandOptions(listTasksCommand);

    query.mockResolvedValueOnce(accessibleProjects).mockResolvedValueOnce([]);

    runOneShotCommandMock.mockImplementation(async (_cmd, run) => {
      await run({
        client: {
          query,
          mutation: vi.fn(),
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

  it("passes resolved project, archive filter, and status to listByProject", async () => {
    listTasksCommand.setOptionValue("org", "acme");
    listTasksCommand.setOptionValue("archived", true);
    listTasksCommand.setOptionValue("status", "Plan Review");
    listTasksCommand.setOptionValue("json", true);
    Reflect.set(listTasksCommand, "optsWithGlobals", () => ({ project: "WEB" }));

    await Reflect.get(listTasksCommand, "_actionHandler").call(listTasksCommand, []);

    expect(query).toHaveBeenNthCalledWith(1, api.projects.core.listAccessible, {});
    expect(query).toHaveBeenCalledWith(api.tasks.core.listByProject, {
      projectId: "proj_web_1",
      archiveFilter: "archived",
      status: "Plan Review",
    });
  });

  it("passes --list and --recurring to listByProject", async () => {
    listTasksCommand.setOptionValue("list", "SPRINT-1");
    listTasksCommand.setOptionValue("recurring", true);
    Reflect.set(listTasksCommand, "optsWithGlobals", () => ({ project: "WEB" }));

    await Reflect.get(listTasksCommand, "_actionHandler").call(listTasksCommand, []);

    expect(query).toHaveBeenCalledWith(api.tasks.core.listByProject, {
      projectId: "proj_web_1",
      archiveFilter: undefined,
      status: undefined,
      listId: "SPRINT-1",
      recurring: true,
    });
  });

  it("prints external links in text mode when --include-links is set", async () => {
    query.mockReset();
    query.mockResolvedValueOnce(accessibleProjects).mockResolvedValueOnce([
      {
        _id: "task_1",
        refId: "WEB-1",
        name: "Billing bug",
        status: "To Do",
        priority: "High",
        externalLinks: [
          {
            id: "commit-abcdef1",
            kind: "commit",
            sha: "abcdef1234",
            title: "Fix billing",
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    ]).mockResolvedValueOnce([]); // the List has no sections
    listTasksCommand.setOptionValue("includeLinks", true);
    listTasksCommand.setOptionValue("json", false);
    listTasksCommand.setOptionValue("output", "text");
    Reflect.set(listTasksCommand, "optsWithGlobals", () => ({ project: "WEB" }));

    await Reflect.get(listTasksCommand, "_actionHandler").call(listTasksCommand, []);

    const output = vi.mocked(console.log).mock.calls.flatMap((call) => call).join("\n");
    expect(output).toContain("[commit] abcdef1 Fix billing (commit-abcdef1)");
  });

  it("marks a Recurring task with its rule in text mode", async () => {
    query.mockReset();
    query.mockResolvedValueOnce(accessibleProjects).mockResolvedValueOnce([
      {
        _id: "task_1",
        refId: "WEB-1",
        name: "Daily cleanup",
        status: "To Do",
        priority: "None",
        externalLinks: [],
        recurrence: { rule: { every: 2, unit: "day", weekdays: [1], dayOfMonth: 1, month: 0, time: "06:30" }, timezone: "UTC", paused: true },
      },
    ]).mockResolvedValueOnce([]); // the List has no sections
    listTasksCommand.setOptionValue("json", false);
    listTasksCommand.setOptionValue("output", "text");
    Reflect.set(listTasksCommand, "optsWithGlobals", () => ({ project: "WEB" }));

    await Reflect.get(listTasksCommand, "_actionHandler").call(listTasksCommand, []);

    const output = vi.mocked(console.log).mock.calls.flatMap((call) => call).join("\n");
    expect(output).toContain("Daily cleanup (task_1) [recurring: every 2d at 06:30 UTC, paused]");
  });

  describe("sections", () => {
    const list = { type: "list", id: "list_now", ref: "NOW", name: "Now", isArchived: false };
    const task = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
      _id: id, projectId: "proj_web_1", refId: `WEB-${id}`, name, status: "To Do", priority: "None",
      externalLinks: [], parentId: null, sectionId: null, list, ...extra,
    });
    const tasks = [
      task("1", "Polish copy", { sectionId: "section_launch" }),
      task("2", "Loose end"),
      task("3", "Write notes", { parentId: "1" }),
      task("4", "Plan Q3", { sectionId: "section_later" }),
      task("5", "Gone section", { sectionId: "section_deleted" }),
    ];
    const sections = [
      { _id: "section_launch", name: "Launch", color: "#ef4444", rank: "0|a" },
      { _id: "section_empty", name: "Empty", color: null, rank: "0|b" },
      { _id: "section_later", name: "Later", color: null, rank: "0|c" },
    ];

    beforeEach(() => {
      query.mockReset();
      Reflect.set(listTasksCommand, "optsWithGlobals", () => ({ project: "WEB" }));
    });

    const run = async (output: "text" | "json") => {
      listTasksCommand.setOptionValue(output === "json" ? "json" : "output", output === "json" ? true : "text");
      await Reflect.get(listTasksCommand, "_actionHandler").call(listTasksCommand, []);
      return vi.mocked(console.log).mock.calls.flatMap((call) => call).join("\n");
    };
    const expectInOrder = (output: string, texts: string[]) => {
      const positions = texts.map((text) => output.indexOf(text));
      expect(positions.every((position) => position >= 0)).toBe(true);
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
    };

    it("groups text output under section headings in board order, No section first", async () => {
      query.mockResolvedValueOnce(accessibleProjects).mockResolvedValueOnce(tasks).mockResolvedValueOnce(sections);

      const output = await run("text");

      // One read of the listed List's sections, the default List here.
      expect(query).toHaveBeenNthCalledWith(3, api.tasks.sections.list, { projectId: "proj_web_1" });
      expectInOrder(output, ["No section", "Loose end", "Gone section", "Launch (section_launch)", "Polish copy", "Write notes", "Later (section_later)", "Plan Q3"]);
      expect(output).not.toContain("Empty");
    });

    it("shows No section when the List has only empty sections, and prints flat when it has none", async () => {
      query.mockResolvedValueOnce(accessibleProjects).mockResolvedValueOnce([task("2", "Loose end")]).mockResolvedValueOnce(sections);
      expect(await run("text")).toContain("No section");

      vi.mocked(console.log).mockClear();
      query.mockResolvedValueOnce(accessibleProjects).mockResolvedValueOnce([task("2", "Loose end")]).mockResolvedValueOnce([]);
      const flat = await run("text");
      expect(flat).toContain("Loose end");
      expect(flat).not.toContain("No section");
    });

    it("keeps a subtask under its root's section when --status filters the root out", async () => {
      const root = task("1", "Polish copy", { sectionId: "section_launch", status: "In Progress" });
      const child = task("3", "Write notes", { parentId: "1" });
      const other = task("4", "Plan Q3", { sectionId: "section_later" });
      query
        .mockResolvedValueOnce(accessibleProjects)
        .mockResolvedValueOnce([child, other])
        .mockResolvedValueOnce(sections)
        .mockResolvedValueOnce([root, child, other]);
      listTasksCommand.setOptionValue("status", "To Do");

      const output = await run("text");

      expect(query).toHaveBeenNthCalledWith(4, api.tasks.core.listByProject, { projectId: "proj_web_1", archiveFilter: undefined, status: undefined });
      expectInOrder(output, ["Launch", "Write notes", "Later", "Plan Q3"]);
      expect(output).not.toContain("Polish copy");
      expect(output).not.toContain("No section");
    });

    it("takes ancestry from the unfiltered read when a task was reparented between the two reads", async () => {
      // Filtered read: B under A. Before the unfiltered read, B became a root in Later and A moved under B.
      const filteredChild = task("2", "Bee", { parentId: "1" });
      const nowRoot = task("2", "Bee", { sectionId: "section_later" });
      const nowChild = task("1", "Ay", { parentId: "2", sectionId: null, status: "In Progress" });
      query
        .mockResolvedValueOnce(accessibleProjects)
        .mockResolvedValueOnce([filteredChild])
        .mockResolvedValueOnce(sections)
        .mockResolvedValueOnce([nowChild, nowRoot]);
      listTasksCommand.setOptionValue("status", "To Do");

      const output = await run("text");

      expectInOrder(output, ["Later", "Bee"]);
      expect(output).not.toContain("Ay");
    });

    it("prints flat when a filtered row is gone from the unfiltered read", async () => {
      // B was archived on its own between the reads, and its old parent A moved to Later.
      query
        .mockResolvedValueOnce(accessibleProjects)
        .mockResolvedValueOnce([task("2", "Bee", { parentId: "1" })])
        .mockResolvedValueOnce(sections)
        .mockResolvedValueOnce([task("1", "Ay", { sectionId: "section_later", status: "In Progress" })]);
      listTasksCommand.setOptionValue("status", "To Do");

      const output = await run("text");

      expect(output).toContain("Bee");
      expect(output).not.toContain("Later");
      expect(output).not.toContain("No section");
    });

    it("prints --archived text flat without reading sections", async () => {
      query.mockResolvedValueOnce(accessibleProjects).mockResolvedValueOnce(tasks);
      listTasksCommand.setOptionValue("archived", true);

      const output = await run("text");

      expect(query).toHaveBeenCalledTimes(2);
      expect(output).toContain("Polish copy");
      expect(output).not.toContain("No section");
    });

    it("adds each root task's section to json, reading only Lists with a sectioned root", async () => {
      query.mockResolvedValueOnce(accessibleProjects).mockResolvedValueOnce(tasks).mockResolvedValueOnce(sections);

      const json = JSON.parse(await run("json"));

      expect(query).toHaveBeenNthCalledWith(3, api.tasks.sections.list, { projectId: "proj_web_1", listRef: "list_now" });
      expect(json.map((row: { section: unknown }) => row.section)).toEqual([
        { id: "section_launch", name: "Launch" }, null, null, { id: "section_later", name: "Later" }, null,
      ]);
    });

    it("resolves a section ID only in the task's own List", async () => {
      const other = { type: "list", id: "list_next", ref: "NEXT", name: "Next", isArchived: false };
      const stale = task("1", "Stale", { sectionId: "section_launch" });
      const valid = task("2", "Valid", { sectionId: "section_launch", list: other });
      query
        .mockResolvedValueOnce(accessibleProjects)
        .mockResolvedValueOnce([stale, valid])
        .mockImplementation(async (_ref, args: { listRef?: string }) => (args.listRef === "list_next" ? sections : []));
      listTasksCommand.setOptionValue("archived", true);

      const json = JSON.parse(await run("json"));

      expect(json.map((row: { section: unknown }) => row.section)).toEqual([null, { id: "section_launch", name: "Launch" }]);
    });

    it("lists flat on a backend whose sections query takes no apiKey, and surfaces other errors", async () => {
      query
        .mockResolvedValueOnce(accessibleProjects)
        .mockResolvedValueOnce(tasks)
        .mockRejectedValueOnce(new Error("ArgumentValidationError: Object contains extra field `apiKey` that is not in the validator."));

      const output = await run("text");

      expect(output).toContain("Polish copy");
      expect(output).not.toContain("No section");

      query
        .mockResolvedValueOnce(accessibleProjects)
        .mockResolvedValueOnce(tasks)
        .mockRejectedValueOnce(new Error("ArgumentValidationError: Value does not match validator. Path: .projectId"));
      await expect(run("text")).rejects.toThrow(/projectId/);
    });
  });

  it("rejects scoped List refs before listing tasks", async () => {
    listTasksCommand.setOptionValue("list", "OTHER/SPRINT-1");
    Reflect.set(listTasksCommand, "optsWithGlobals", () => ({ project: "WEB" }));

    await expect(
      Reflect.get(listTasksCommand, "_actionHandler").call(listTasksCommand, [])
    ).rejects.toThrow(/Cross-project List refs/);

    expect(query).toHaveBeenCalledTimes(1);
  });
});
