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

import { getTaskCommand } from "./get.js";
import { formatNextSlot } from "./formatters.js";

describe("tasks get command", () => {
  const query = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    getTaskCommand.setOptionValue("comments", undefined);

    query
      .mockResolvedValueOnce({
        _id: "task_1",
        refId: "WEB-1",
        name: "Billing bug",
        status: "In Progress",
        priority: "High",
        description: "## Plan\n\n- [x] Ship",
        assignee: { type: "user", userId: "user_9", name: "Alex", avatarUrl: null },
        delegatedToAgent: null,
        dueDate: null,
        tags: ["bug"],
        externalLinks: [
          {
            id: "github-pr-acme-app-12",
            kind: "pull_request",
            url: "https://github.com/acme/app/pull/12",
            title: "Add links",
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        // Denormalized on the task, so `tasks get` already receives it (OS-636).
        agentThreadWork: [
          {
            threadId: "thread_mine",
            threadTitle: "Fix the billing race",
            userId: "user_9",
            userName: "Alex",
            cliType: "claude-code",
            status: "streaming",
            source: "manual_attachment",
            createdAt: 10,
            updatedAt: 30,
          },
          {
            threadId: "thread_theirs",
            threadTitle: "Investigate invoices",
            userId: "user_4",
            userName: "Sam",
            cliType: "codex",
            status: "completed",
            source: "assignment_automation",
            agentName: "Billing agent",
            createdAt: 5,
            updatedAt: 20,
          },
        ],
      })
      .mockResolvedValueOnce([
        {
          _id: "artifact_1",
          _creationTime: 1,
          taskId: "task_1",
          name: "Plan",
          fileName: "plan.md",
          source: "user",
          runId: "run_1",
          createdBy: "user_1",
          updatedBy: "user_1",
          createdAt: 1,
          updatedAt: 2,
        },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          _id: "task_2",
          refId: "WEB-2",
          name: "Subtask",
          status: "To Do",
        },
      ]);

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
          projectId: "proj_default",
        },
      });
    });
  });

  /**
   * The threads are already on the task payload, so this is the whole feature: no
   * extra query, and it shows every user's runs — not just the caller's (OS-636).
   */
  it("resolves task refs before fetching the rich task", async () => {
    query.mockReset();
    query.mockResolvedValueOnce([])
      .mockResolvedValueOnce({ results: [{ task: { _id: "task_1" } }] })
      .mockResolvedValueOnce(null);
    await Reflect.get(getTaskCommand, "_actionHandler").call(getTaskCommand, ["WEB-1"]).catch(() => {});
    expect(query.mock.calls[0]?.[1]).toEqual({});
    expect(query.mock.calls[1]?.[1]).toEqual({ refs: ["WEB-1"], projectId: "proj_default" });
    expect(query.mock.calls[2]?.[1]).toEqual({ id: "task_1", descriptionFormat: "markdown" });
  });

  // Same setup as the test above; it differs only in a backend that predates `descriptionFormat` (OS-2850).
  it("asks an older backend again without the Markdown description format", async () => {
    query.mockReset();
    query.mockResolvedValueOnce([])
      .mockResolvedValueOnce({ results: [{ task: { _id: "task_1" } }] })
      .mockRejectedValueOnce(new Error("[Request ID: 1] Server Error\nArgumentValidationError: Object contains extra field `descriptionFormat`"))
      .mockResolvedValueOnce(null);
    await Reflect.get(getTaskCommand, "_actionHandler").call(getTaskCommand, ["WEB-1"]).catch(() => {});
    expect(query.mock.calls[3]?.[1]).toEqual({ id: "task_1" });
  });

  it("prints agent thread work with a count and one row per run", async () => {
    getTaskCommand.setOptionValue("json", false);
    getTaskCommand.setOptionValue("output", "text");

    await Reflect.get(getTaskCommand, "_actionHandler").call(getTaskCommand, ["task_1"]);

    const output = vi.mocked(console.log).mock.calls.flatMap((call) => call).join("\n");
    expect(output).toContain("  Runs: 2");
    expect(output).toContain("Runs:");
    // Thread id included: it is what `get_thread` / `threads send` take next.
    expect(output).toContain("[streaming] Fix the billing race (thread_mine) claude-code Alex");
    // A teammate's run, and its bound agent name.
    expect(output).toContain("[completed] Investigate invoices (thread_theirs) codex Sam via Billing agent");
    // Newest activity first, like every other thread surface.
    expect(output.indexOf("thread_mine")).toBeLessThan(output.indexOf("thread_theirs"));
  });

  it("prints a Recurring task's rule, next slot and last run, and returns the Recurrence in json", async () => {
    const rule = { every: 1, unit: "week", weekdays: [1, 4], dayOfMonth: 1, month: 0, time: "09:00" };
    query.mockReset();
    query
      .mockResolvedValueOnce({
        _id: "task_1", refId: "WEB-1", name: "Weekly review", status: "To Do", priority: "None",
        assignee: null, delegatedToAgent: null, dueDate: null, tags: [], externalLinks: [],
        recurrence: { rule, timezone: "Europe/Berlin", paused: false },
      })
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce({ _id: "rec_1", taskId: "task_1", rule, timezone: "Europe/Berlin", paused: false, firstSlotAt: 1, nextFireAt: Date.parse("2026-12-07T08:00:00Z"), updatedAt: 1,
        actingUser: { name: "Alice", isMember: false }, skippedSinceSpawn: 2,
        targetList: { ref: "SPRINT", name: "Sprint", gone: true },
        checkScript: "exit 1", skipReason: "No work",
        recentRuns: [{ requestId: "request_1", outcome: "precheck", precheck: "skipped", message: "No work", slotAt: 1 }],
        startThread: true,
        thread: { prompt: { displayContent: "" }, profileId: "profile_1", pathId: "path_1", profileName: "laptop", path: "/code", available: true },
        lastRun: { outcome: "skipped", reason: "unavailable", slotAt: Date.parse("2026-12-03T08:00:00Z") } });
    getTaskCommand.setOptionValue("json", false);
    getTaskCommand.setOptionValue("output", "text");

    await Reflect.get(getTaskCommand, "_actionHandler").call(getTaskCommand, ["task_1"]);

    const output = vi.mocked(console.log).mock.calls.flatMap((call) => call).join("\n");
    expect(query.mock.calls[4]?.[1]).toEqual({ taskId: "task_1" });
    expect(output).toContain("  Repeat: every 1w on mon,thu at 09:00 Europe/Berlin");
    expect(output).toContain("  Create in: Sprint (SPRINT), archived: occurrences go to the default List");
    expect(output).toContain("  Next: 2026-12-07T08:00:00.000Z");
    expect(output).toContain("  Last run: skipped, Alice is no longer in this project, slot 2026-12-03T08:00:00.000Z (2 skipped since the last occurrence)");
    expect(output).toContain("  Runs on: laptop · /code, as Alice");
    expect(output).toContain('Reason when skipped: "No work"');
    expect(output).toContain("request_1: precheck skipped: No work");
    expect(formatNextSlot({ paused: true, pauseReason: null, nextFireAt: null })).toBe("paused");
    expect(formatNextSlot({ paused: true, pauseReason: "inactive", nextFireAt: null })).toBe("paused after 60 days without a visit");
  });

  describe("section", () => {
    const mockSectionedTask = () =>
      query
        .mockResolvedValueOnce({
          _id: "task_1", projectId: "proj_default", refId: "WEB-1", name: "Ship it", status: "To Do", priority: "None",
          assignee: null, delegatedToAgent: null, dueDate: null, tags: [], externalLinks: [],
          parentId: null, sectionId: "section_launch", list: { type: "list", id: "list_now", ref: "NOW", name: "Now", isArchived: false },
        })
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);
    const printed = () => vi.mocked(console.log).mock.calls.flatMap((call) => call).join("\n");

    beforeEach(() => query.mockReset());

    it("names a root task's section in text and json", async () => {
      mockSectionedTask().mockResolvedValueOnce([{ _id: "section_launch", name: "Launch", color: null, rank: "0|a" }]);
      getTaskCommand.setOptionValue("json", false);
      getTaskCommand.setOptionValue("output", "text");
      await Reflect.get(getTaskCommand, "_actionHandler").call(getTaskCommand, ["task_1"]);
      expect(query.mock.calls[4]?.[1]).toEqual({ projectId: "proj_default", listRef: "list_now" });
      expect(printed()).toContain("  Section: Launch (section_launch)");

      vi.mocked(console.log).mockClear();
      mockSectionedTask().mockResolvedValueOnce([{ _id: "section_launch", name: "Launch", color: null, rank: "0|a" }]);
      getTaskCommand.setOptionValue("json", true);
      await Reflect.get(getTaskCommand, "_actionHandler").call(getTaskCommand, ["task_1"]);
      expect(JSON.parse(printed()).section).toEqual({ id: "section_launch", name: "Launch" });
    });

    it("leaves the section out, rather than claiming No section, when the backend can't name it", async () => {
      mockSectionedTask().mockRejectedValueOnce(new Error("ArgumentValidationError: Object contains extra field `apiKey` that is not in the validator."));
      getTaskCommand.setOptionValue("json", false);
      getTaskCommand.setOptionValue("output", "text");

      await Reflect.get(getTaskCommand, "_actionHandler").call(getTaskCommand, ["task_1"]);

      expect(printed()).toContain("Ship it");
      expect(printed()).not.toContain("Section:");
    });
  });

  it("appends artifact summaries after the summary block in text mode", async () => {
    getTaskCommand.setOptionValue("json", false);
    getTaskCommand.setOptionValue("output", "text");

    await Reflect.get(getTaskCommand, "_actionHandler").call(getTaskCommand, ["task_1"]);

    const output = vi.mocked(console.log).mock.calls.flatMap((call) => call).join("\n");
    expect(output).toContain("  Section: No section");
    expect(output).toContain("  Links: 1");
    expect(output).toContain("Links:");
    expect(output).toContain(
      "[pull_request] Add links (github-pr-acme-app-12) https://github.com/acme/app/pull/12"
    );
    expect(output).toContain("Artifacts:");
    expect(output).toContain("Plan (artifact_1) [plan.md] runId=run_1");
    expect(output).not.toContain("Comments:");
    expect(output.indexOf("Subtasks:")).toBeLessThan(output.lastIndexOf("\nArtifacts:"));
    // The Markdown description, indented under its heading, before the sections (OS-2850).
    expect(output).toContain("\nDescription:\n  ## Plan\n\n  - [x] Ship");
    expect(output.indexOf("Description:")).toBeLessThan(output.indexOf("\nSubtasks:"));
    expect(
      query.mock.calls.some(
        ([, args]) =>
          typeof args === "object" &&
          args !== null &&
          Reflect.get(args, "paginationOpts") !== undefined
      )
    ).toBe(false);
  });

  it("keeps json output as artifact summaries without comments or content by default", async () => {
    getTaskCommand.setOptionValue("json", true);

    await Reflect.get(getTaskCommand, "_actionHandler").call(getTaskCommand, ["task_1"]);

    const output = vi.mocked(console.log).mock.calls.flatMap((call) => call).join("\n");
    expect(output).toContain("\"artifacts\"");
    expect(output).toContain("\"fileName\": \"plan.md\"");
    expect(output).not.toContain("\"comments\"");
    expect(output).not.toContain("\"commentsHasMore\"");
    expect(output).not.toContain("\"content\"");
  });

  it("includes latest comments when requested", async () => {
    getTaskCommand.setOptionValue("json", false);
    getTaskCommand.setOptionValue("output", "text");
    getTaskCommand.setOptionValue("comments", "3");
    query.mockReset();
    query
      .mockResolvedValueOnce({
        _id: "task_1",
        refId: "WEB-1",
        name: "Billing bug",
        status: "In Progress",
        priority: "High",
        assignee: { type: "user", userId: "user_9", name: "Alex", avatarUrl: null },
        delegatedToAgent: null,
        dueDate: null,
        tags: [],
        externalLinks: [],
      })
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          _id: "task_2",
          refId: "WEB-2",
          name: "Subtask",
          status: "To Do",
        },
      ])
      .mockResolvedValueOnce({
        page: [
          {
            _id: "comment_1",
            _creationTime: 1,
            taskId: "task_1",
            authorId: "user_1",
            content: "First fix note\nSecond line",
            createdAt: 1700000000000,
            updatedAt: 1700000000000,
            isEdited: false,
            authorName: "Alex",
            authorAvatarUrl: null,
            attachments: [],
            canEdit: true,
            canDelete: true,
          },
          {
            _id: "comment_2",
            _creationTime: 2,
            taskId: "task_1",
            authorId: "user_1",
            content: "Agent note",
            createdAt: 1700000000001,
            updatedAt: 1700000000001,
            isEdited: false,
            authorName: "Alex",
            authorAvatarUrl: null,
            attribution: { kind: "thread", projectId: "p", threadId: "t", messageId: "m", cliType: "codex", model: "gpt-5.5" },
            attachments: [],
            canEdit: true,
            canDelete: true,
          },
          {
            _id: "comment_3",
            _creationTime: 3,
            taskId: "task_1",
            authorId: "user_1",
            content: "Desktop note",
            createdAt: 1700000000002,
            updatedAt: 1700000000002,
            isEdited: false,
            authorName: "Alex",
            authorAvatarUrl: null,
            attribution: { kind: "mcpClient", clientName: "Claude Desktop" },
            attachments: [],
            canEdit: true,
            canDelete: true,
          },
        ],
        isDone: false,
        continueCursor: "next",
      });

    await Reflect.get(getTaskCommand, "_actionHandler").call(getTaskCommand, ["task_1"]);

    const output = vi.mocked(console.log).mock.calls.flatMap((call) => call).join("\n");
    expect(query.mock.calls).toContainEqual([
      expect.anything(),
      {
        taskId: "task_1",
        paginationOpts: {
          numItems: 3,
          cursor: null,
        },
      },
    ]);
    expect(output).toContain("  Comments: 3+");
    expect(output).toContain("Comments (showing latest 3; more available):");
    // docs/specs/agent-attribution.md#display
    expect(output).toMatch(/^ {2}- gpt-5.5 for Alex at .*: Agent note$/m);
    expect(output).toMatch(/^ {2}- Claude Desktop for Alex at .*: Desktop note$/m);
    expect(output).toContain("Alex");
    expect(output).toContain("First fix note Second line");
    expect(output).not.toContain("First fix note\nSecond line");
  });

  it("rejects invalid comments limits", async () => {
    getTaskCommand.setOptionValue("comments", "51");

    await expect(
      Reflect.get(getTaskCommand, "_actionHandler").call(getTaskCommand, ["task_1"])
    ).rejects.toThrow('Invalid comments limit "51". Use an integer from 1 to 50.');
  });
});
