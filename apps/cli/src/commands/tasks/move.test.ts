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

import { getFunctionName } from "convex/server";
import { api } from "../../convex/_generated/api.js";
import { moveTaskCommand } from "./move.js";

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
  {
    _id: "proj_ops_1",
    name: "Ops",
    alias: "OPS",
    organizationId: "org_acme",
    organizationName: "Acme",
    organizationSlug: "acme",
    role: { name: "org-owner", permissions: ["*"] },
  },
];

describe("tasks move command", () => {
  const query = vi.fn();
  const mutation = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    moveTaskCommand.setOptionValue("json", false);
    moveTaskCommand.setOptionValue("output", "text");
    moveTaskCommand.setOptionValue("parent", undefined);
    moveTaskCommand.setOptionValue("topLevel", false);
    moveTaskCommand.setOptionValue("after", undefined);
    moveTaskCommand.setOptionValue("before", undefined);
    moveTaskCommand.setOptionValue("first", false);
    moveTaskCommand.setOptionValue("section", undefined);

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

    Reflect.set(moveTaskCommand, "optsWithGlobals", () => ({ project: "WEB" }));
  });

  it("resolves bare refs and moves under a new parent", async () => {
    query
      .mockResolvedValueOnce(accessibleProjects)
      .mockResolvedValueOnce({
        results: [
          { ref: "WEB-1", task: { _id: "task_1" } },
          { ref: "WEB-2", task: { _id: "task_2" } },
        ],
      });
    mutation.mockResolvedValueOnce({ taskIds: ["task_1"], parentId: "task_2" });

    moveTaskCommand.setOptionValue("parent", "WEB-2");
    moveTaskCommand.setOptionValue("json", true);

    await Reflect.get(moveTaskCommand, "_actionHandler").call(moveTaskCommand, [["WEB-1"]]);

    expect(query).toHaveBeenNthCalledWith(1, api.projects.core.listAccessible, {});
    expect(query).toHaveBeenNthCalledWith(2, api.tasks.core.getByRefs, {
      refs: ["WEB-1", "WEB-2"],
      projectId: "proj_web_1",
    });
    expect(query).toHaveBeenCalledTimes(2);
    expect(mutation).toHaveBeenCalledWith(api.tasks.core.move.toPosition, {
      taskIds: ["task_1"],
      parentId: "task_2",
    });

    const output = vi
      .mocked(console.log)
      .mock.calls.flatMap((call) => call)
      .join("\n");
    expect(output).toContain('"taskIds": [');
    expect(output).toContain('"parentId": "task_2"');
  });

  it("supports top-level moves", async () => {
    // Inside a thread run (docs/specs/agent-attribution.md).
    vi.stubEnv("CONVOY_THREAD_CONTEXT", "signed.context");
    query.mockResolvedValueOnce(accessibleProjects).mockResolvedValueOnce({
      results: [{ ref: "WEB-1", task: { _id: "task_1" } }],
    });
    mutation.mockResolvedValueOnce({ taskIds: ["task_1"], parentId: null });

    moveTaskCommand.setOptionValue("topLevel", true);

    await Reflect.get(moveTaskCommand, "_actionHandler").call(moveTaskCommand, [["WEB-1"]]);

    expect(mutation).toHaveBeenCalledWith(api.tasks.core.move.toPosition, {
      taskIds: ["task_1"],
      parentId: null,
      attributionToken: "signed.context",
    });
  });

  it("resolves scoped refs without requiring project context", async () => {
    query
      .mockResolvedValueOnce(accessibleProjects)
      .mockResolvedValueOnce({
        results: [{ ref: "WEB-1", task: { _id: "task_1" } }],
      })
      .mockResolvedValueOnce({
        results: [{ ref: "OPS-2", task: { _id: "task_2" } }],
      });
    mutation.mockResolvedValueOnce({ taskIds: ["task_1"], parentId: "task_2" });

    moveTaskCommand.setOptionValue("parent", "acme/OPS-2");

    await Reflect.get(moveTaskCommand, "_actionHandler").call(moveTaskCommand, [["acme/WEB-1"]]);

    expect(query).toHaveBeenNthCalledWith(1, api.projects.core.listAccessible, {});
    expect(query).toHaveBeenNthCalledWith(2, api.tasks.core.getByRefs, {
      refs: ["WEB-1"],
      projectId: "proj_web_1",
    });
    expect(query).toHaveBeenNthCalledWith(3, api.tasks.core.getByRefs, {
      refs: ["OPS-2"],
      projectId: "proj_ops_1",
    });
    expect(mutation).toHaveBeenCalledWith(api.tasks.core.move.toPosition, {
      taskIds: ["task_1"],
      parentId: "task_2",
    });
  });

  it("places 25 tasks after an anchor with one mutation and batched ref lookups", async () => {
    query.mockResolvedValueOnce(accessibleProjects).mockImplementation(async (_fn, args: { refs: string[] }) => ({
      results: args.refs.map((ref) => ({ ref, task: { _id: `task_${ref}` } })),
    }));
    mutation.mockResolvedValueOnce({ taskIds: [], parentId: null });
    const refs = Array.from({ length: 25 }, (_, index) => `WEB-${25 - index}`);

    moveTaskCommand.setOptionValue("after", "WEB-99");

    await Reflect.get(moveTaskCommand, "_actionHandler").call(moveTaskCommand, [refs]);

    expect(query).toHaveBeenCalledTimes(3);
    expect(query).toHaveBeenNthCalledWith(2, api.tasks.core.getByRefs, { refs, projectId: "proj_web_1" });
    expect(query).toHaveBeenNthCalledWith(3, api.tasks.core.getByRefs, { refs: ["WEB-99"], projectId: "proj_web_1" });
    expect(mutation).toHaveBeenCalledTimes(1);
    expect(mutation).toHaveBeenCalledWith(api.tasks.core.move.toPosition, {
      taskIds: refs.map((ref) => `task_${ref}`),
      afterTaskId: "task_WEB-99",
    });
  });

  it("maps --first to afterTaskId null and --before to beforeTaskId", async () => {
    mutation.mockResolvedValue({ taskIds: ["task_1"], parentId: null });

    moveTaskCommand.setOptionValue("first", true);
    moveTaskCommand.setOptionValue("topLevel", true);
    await Reflect.get(moveTaskCommand, "_actionHandler").call(moveTaskCommand, [["task_1"]]);
    expect(mutation).toHaveBeenLastCalledWith(api.tasks.core.move.toPosition, {
      taskIds: ["task_1"],
      parentId: null,
      afterTaskId: null,
    });

    moveTaskCommand.setOptionValue("first", false);
    moveTaskCommand.setOptionValue("topLevel", false);
    moveTaskCommand.setOptionValue("before", "task_9");
    await Reflect.get(moveTaskCommand, "_actionHandler").call(moveTaskCommand, [["task_1"]]);
    expect(mutation).toHaveBeenLastCalledWith(api.tasks.core.move.toPosition, {
      taskIds: ["task_1"],
      beforeTaskId: "task_9",
    });
  });

  it("rejects an anchor with a group option, and two positions", async () => {
    moveTaskCommand.setOptionValue("after", "WEB-2");
    moveTaskCommand.setOptionValue("parent", "WEB-3");
    await expect(Reflect.get(moveTaskCommand, "_actionHandler").call(moveTaskCommand, [["WEB-1"]])).rejects.toThrow(
      /--after and --before take the anchor task's parent/
    );

    moveTaskCommand.setOptionValue("parent", undefined);
    moveTaskCommand.setOptionValue("first", true);
    await expect(Reflect.get(moveTaskCommand, "_actionHandler").call(moveTaskCommand, [["WEB-1"]])).rejects.toThrow(
      /only one of --after, --before or --first/
    );
    expect(mutation).not.toHaveBeenCalled();
  });

  it("requires only one of --parent or --top-level", async () => {
    moveTaskCommand.setOptionValue("parent", "WEB-2");
    moveTaskCommand.setOptionValue("topLevel", true);

    await expect(
      Reflect.get(moveTaskCommand, "_actionHandler").call(moveTaskCommand, [["WEB-1"]]),
    ).rejects.toThrow(/only one of --parent or --top-level/i);
  });

  it("requires a group or a position", async () => {
    await expect(
      Reflect.get(moveTaskCommand, "_actionHandler").call(moveTaskCommand, [["WEB-1"]]),
    ).rejects.toThrow(/Pass --parent, --top-level, --after, --before, --first or --section/);
  });

  // Sections (docs/specs/task-sections.md#cli-and-mcp).
  const sectionsQuery = () =>
    query.mockImplementation(async (ref, args: Record<string, unknown>) => {
      const fn = getFunctionName(ref);
      if (fn === "projects/core:listAccessible") return accessibleProjects;
      if (fn === "tasks/core:getByRefs") {
        return { results: (args.refs as string[]).map((ref) => ({ ref, task: { _id: `task_${ref}` } })) };
      }
      if (fn === "tasks/core:getById") return { _id: args.id, projectId: "proj_web_1", list: { type: "list", id: "list_now", ref: "NOW" } };
      if (fn === "tasks/sections:list") {
        return [
          { _id: "sec_launch", name: "Launch", color: null, rank: "0|a" },
          { _id: "sec_dup_1", name: "Dup", color: null, rank: "0|b" },
          { _id: "sec_dup_2", name: "dup", color: null, rank: "0|c" },
        ];
      }
      throw new Error(`unexpected query ${fn}`);
    });

  it("--section finds a name in the tasks' List and moves there, --first to its top", async () => {
    sectionsQuery();
    mutation.mockResolvedValue({ taskIds: ["task_WEB-1", "task_WEB-2"], parentId: null });

    moveTaskCommand.setOptionValue("section", " launch ");
    await Reflect.get(moveTaskCommand, "_actionHandler").call(moveTaskCommand, [["WEB-1", "WEB-2"]]);

    expect(query).toHaveBeenCalledWith(api.tasks.core.getById, { id: "task_WEB-1" });
    expect(query).toHaveBeenCalledWith(api.tasks.sections.list, { projectId: "proj_web_1", listRef: "list_now" });
    expect(mutation).toHaveBeenLastCalledWith(api.tasks.core.move.toPosition, { taskIds: ["task_WEB-1", "task_WEB-2"], sectionId: "sec_launch" });
    expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain("Section: Launch");

    moveTaskCommand.setOptionValue("first", true);
    moveTaskCommand.setOptionValue("section", "sec_dup_2");
    await Reflect.get(moveTaskCommand, "_actionHandler").call(moveTaskCommand, [["WEB-1"]]);
    expect(mutation).toHaveBeenLastCalledWith(api.tasks.core.move.toPosition, { taskIds: ["task_WEB-1"], sectionId: "sec_dup_2", afterTaskId: null });
  });

  it("--section matches names the same under every locale", async () => {
    query.mockImplementation(async (ref, args: Record<string, unknown>) => {
      const fn = getFunctionName(ref);
      if (fn === "tasks/core:getById") return { _id: args.id, projectId: "proj_web_1", list: { type: "list", id: "list_now", ref: "NOW" } };
      return [
        { _id: "sec_a", name: "iğdir", color: null, rank: "0|a" },
        { _id: "sec_b", name: "ığdır", color: null, rank: "0|b" },
      ];
    });
    mutation.mockResolvedValue({ taskIds: ["task_1"], parentId: null });
    const toLocaleLowerCase = String.prototype.toLocaleLowerCase;
    // A Turkish machine: the default locale lowercases "I" to dotless "ı".
    const spy = vi.spyOn(String.prototype, "toLocaleLowerCase").mockImplementation(function (this: string) {
      return toLocaleLowerCase.call(this, "tr-TR");
    });

    moveTaskCommand.setOptionValue("section", "IĞDIR");
    try {
      await Reflect.get(moveTaskCommand, "_actionHandler").call(moveTaskCommand, [["task_1"]]);
    } finally {
      spy.mockRestore();
    }

    expect(mutation.mock.calls[0]?.[1]).toEqual({ taskIds: ["task_1"], sectionId: "sec_a" });
  });

  it("--section none moves to No section without reading sections", async () => {
    mutation.mockResolvedValueOnce({ taskIds: ["task_1"], parentId: null });
    moveTaskCommand.setOptionValue("section", "None");

    await Reflect.get(moveTaskCommand, "_actionHandler").call(moveTaskCommand, [["task_1"]]);

    expect(query).not.toHaveBeenCalled();
    expect(mutation).toHaveBeenCalledWith(api.tasks.core.move.toPosition, { taskIds: ["task_1"], sectionId: null });
    expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain("Section: No section");
  });

  it("--section rejects a shared name, an unknown name, and a parent or anchor", async () => {
    sectionsQuery();
    moveTaskCommand.setOptionValue("section", "DUP");
    await expect(Reflect.get(moveTaskCommand, "_actionHandler").call(moveTaskCommand, [["WEB-1"]])).rejects.toThrow(
      /matches 2 sections: sec_dup_1, sec_dup_2/
    );
    moveTaskCommand.setOptionValue("section", "Later");
    await expect(Reflect.get(moveTaskCommand, "_actionHandler").call(moveTaskCommand, [["WEB-1"]])).rejects.toThrow(
      /Section "Later" is not in this List\. Run 'convoy sections list --list list_now'/
    );

    for (const [option, value] of [["after", "WEB-2"], ["before", "WEB-2"], ["parent", "WEB-2"], ["topLevel", true]] as const) {
      moveTaskCommand.setOptionValue(option, value);
      await expect(Reflect.get(moveTaskCommand, "_actionHandler").call(moveTaskCommand, [["WEB-1"]])).rejects.toThrow(
        /--section takes only --first/
      );
      moveTaskCommand.setOptionValue(option, option === "topLevel" ? false : undefined);
    }
    expect(mutation).not.toHaveBeenCalled();
  });
});
