import { beforeEach, describe, expect, it, vi } from "vitest";

const { runOneShotCommandMock } = vi.hoisted(() => ({
  runOneShotCommandMock: vi.fn(),
}));

vi.mock("../../../lib/one-shot-command.js", () => ({
  runOneShotCommand: runOneShotCommandMock,
}));

vi.mock("../../../cli.js", () => ({
  addGlobalOptions: <T extends { option: (...args: string[]) => T }>(cmd: T) =>
    cmd
      .option("--profile <name>", "Profile key (for profile lookup)")
      .option("--url <url>", "Convex backend URL (overrides config)")
      .option("--api-key <key>", "API key (overrides config)")
      .option("--project <id>", "Project ID (overrides config)"),
}));

import { api } from "../../../convex/_generated/api.js";
import { listTaskArtifactsCommand } from "./list.js";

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

describe("tasks artifacts list command", () => {
  const query = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => undefined);

    query.mockResolvedValueOnce([
      {
        _id: "artifact_1",
        _creationTime: 1,
        taskId: "task_1",
        name: "Plan",
        fileName: "plan.md",
        source: "user",
        createdBy: "user_1",
        updatedBy: "user_1",
        createdAt: 1,
        updatedAt: 2,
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

  it("lists task artifacts by task id", async () => {
    listTaskArtifactsCommand.setOptionValue("json", true);

    await Reflect.get(listTaskArtifactsCommand, "_actionHandler").call(
      listTaskArtifactsCommand,
      ["task_1"]
    );

    expect(query).toHaveBeenCalledWith(api.artifacts.artifacts.listTaskArtifactsByTask, {
      taskId: "task_1",
    });
  });

  it("without a task lists the project's artifacts, every page", async () => {
    query.mockReset();
    query
      .mockResolvedValueOnce(accessibleProjects)
      .mockResolvedValueOnce({ page: [{ _id: "a1" }], isDone: false, continueCursor: "c1" })
      .mockResolvedValueOnce({ page: [{ _id: "a2" }], isDone: true, continueCursor: "c2" });
    listTaskArtifactsCommand.setOptionValue("json", true);
    const log = vi.spyOn(console, "log");

    await Reflect.get(listTaskArtifactsCommand, "_actionHandler").call(listTaskArtifactsCommand, [undefined]);

    expect(query.mock.calls.slice(1).map((call) => call[1])).toEqual([
      { projectId: "proj_default", paginationOpts: { numItems: 100, cursor: null } },
      { projectId: "proj_default", paginationOpts: { numItems: 100, cursor: "c1" } },
    ]);
    expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toEqual([{ _id: "a1" }, { _id: "a2" }]);
  });

  it("--private and --team pick the project list's owner filter, and need no task", async () => {
    const run = async (flag: "private" | "team", taskId?: string) => {
      query.mockReset();
      query.mockResolvedValueOnce(accessibleProjects).mockResolvedValueOnce({ page: [], isDone: true, continueCursor: "" });
      listTaskArtifactsCommand.setOptionValue(flag, true);
      try {
        await Reflect.get(listTaskArtifactsCommand, "_actionHandler").call(listTaskArtifactsCommand, [taskId]);
      } finally {
        listTaskArtifactsCommand.setOptionValue(flag, undefined);
      }
      return query.mock.calls[1]?.[1];
    };
    listTaskArtifactsCommand.setOptionValue("json", true);

    expect(await run("private")).toEqual({ projectId: "proj_default", owner: "private", paginationOpts: { numItems: 100, cursor: null } });
    expect(await run("team")).toEqual({ projectId: "proj_default", owner: "team", paginationOpts: { numItems: 100, cursor: null } });
    await expect(run("private", "task_1")).rejects.toThrow("--private and --team filter project artifacts");
  });

  it("--folder lists one folder, and needs no task", async () => {
    let path: unknown = [{ _id: "folder_1", name: "Reports" }];
    const run = (taskId?: string) => {
      query.mockReset();
      query.mockResolvedValueOnce(accessibleProjects).mockResolvedValueOnce(path).mockResolvedValueOnce({ page: [], isDone: true, continueCursor: "" });
      return Reflect.get(listTaskArtifactsCommand, "_actionHandler").call(listTaskArtifactsCommand, [taskId]);
    };
    listTaskArtifactsCommand.setOptionValue("json", true);
    listTaskArtifactsCommand.setOptionValue("folder", "folder_1");
    try {
      await run();
      expect(query.mock.calls[2]?.[1]).toEqual({ projectId: "proj_default", folderId: "folder_1", paginationOpts: { numItems: 100, cursor: null } });
      await expect(run("task_1")).rejects.toThrow("--folder filters project artifacts");
      // A deleted folder is a mistake to report, not "(none)".
      path = null;
      await expect(run()).rejects.toThrow("Folder not found");
    } finally {
      listTaskArtifactsCommand.setOptionValue("folder", undefined);
    }
  });

  it("resolves a bare task ref before listing", async () => {
    Reflect.set(listTaskArtifactsCommand, "optsWithGlobals", () => ({ project: "WEB" }));
    query.mockReset();
    query
      .mockResolvedValueOnce(accessibleProjects)
      .mockResolvedValueOnce({ results: [{ ref: "WEB-12", task: { _id: "task_12" } }] })
      .mockResolvedValueOnce([]);
    listTaskArtifactsCommand.setOptionValue("json", true);

    await Reflect.get(listTaskArtifactsCommand, "_actionHandler").call(
      listTaskArtifactsCommand,
      ["WEB-12"]
    );

    expect(query.mock.calls[2]?.[1]).toEqual({ taskId: "task_12" });
    Reflect.deleteProperty(listTaskArtifactsCommand, "optsWithGlobals");
  });
});
