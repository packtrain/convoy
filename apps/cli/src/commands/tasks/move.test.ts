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
    ).rejects.toThrow(/Pass --parent, --top-level, --after, --before or --first/);
  });
});
