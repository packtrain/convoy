import { beforeEach, describe, expect, it, vi } from "vitest";

const { runOneShotCommandMock, readFileSyncMock } = vi.hoisted(() => ({
  runOneShotCommandMock: vi.fn(),
  readFileSyncMock: vi.fn(),
}));

vi.mock("node:fs", () => ({
  readFileSync: readFileSyncMock,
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
import { createTaskArtifactCommand } from "./create.js";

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

describe("tasks artifacts create command", () => {
  const query = vi.fn();
  const mutation = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => undefined);

    mutation.mockResolvedValueOnce("artifact_1");
    query.mockResolvedValueOnce({
      _id: "artifact_1",
      _creationTime: 1,
      taskId: "task_1",
      name: "Plan",
      fileName: "plan.md",
      content: "# Plan",
      source: "user",
      createdBy: "user_1",
      updatedBy: "user_1",
      createdAt: 1,
      updatedAt: 2,
    });
    readFileSyncMock.mockReturnValue("# File plan");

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
          projectId: "proj_default",
        },
      });
    });

    createTaskArtifactCommand.setOptionValue("name", undefined);
    createTaskArtifactCommand.setOptionValue("content", undefined);
    createTaskArtifactCommand.setOptionValue("contentFile", undefined);
    createTaskArtifactCommand.setOptionValue("contentType", undefined);
    createTaskArtifactCommand.setOptionValue("runId", undefined);
    createTaskArtifactCommand.setOptionValue("preview", undefined);
    createTaskArtifactCommand.setOptionValue("task", undefined);
    createTaskArtifactCommand.setOptionValue("folder", undefined);
    createTaskArtifactCommand.setOptionValue("private", undefined);
    createTaskArtifactCommand.setOptionValue("team", undefined);
    createTaskArtifactCommand.setOptionValue("json", false);
    createTaskArtifactCommand.setOptionValue("output", "text");
  });

  it("creates an artifact with inline content and refetches it", async () => {
    // Inside a thread run (docs/specs/agent-attribution.md).
    vi.stubEnv("CONVOY_THREAD_CONTEXT", "signed.context");
    createTaskArtifactCommand.setOptionValue("name", "Plan");
    createTaskArtifactCommand.setOptionValue("content", "# Plan");
    createTaskArtifactCommand.setOptionValue("runId", "run_1");
    createTaskArtifactCommand.setOptionValue("json", true);

    await Reflect.get(createTaskArtifactCommand, "_actionHandler").call(
      createTaskArtifactCommand,
      ["task_1"]
    );

    expect(mutation).toHaveBeenCalledWith(api.artifacts.artifacts.createTaskArtifact, {
      taskId: "task_1",
      name: "Plan",
      content: "# Plan",
      runId: "run_1",
      attributionToken: "signed.context",
    });
    expect(query).toHaveBeenCalledWith(api.artifacts.artifacts.getTaskArtifact, {
      artifactId: "artifact_1",
    });
  });

  it("resolves a bare task ref before creating the artifact", async () => {
    Reflect.set(createTaskArtifactCommand, "optsWithGlobals", () => ({ project: "WEB" }));
    query.mockReset();
    query
      .mockResolvedValueOnce(accessibleProjects)
      .mockResolvedValueOnce({ results: [{ ref: "WEB-12", task: { _id: "task_12" } }] })
      .mockResolvedValueOnce({ _id: "artifact_1", name: "Plan" });
    createTaskArtifactCommand.setOptionValue("name", "Plan");
    createTaskArtifactCommand.setOptionValue("content", "# Plan");
    createTaskArtifactCommand.setOptionValue("json", true);

    await Reflect.get(createTaskArtifactCommand, "_actionHandler").call(
      createTaskArtifactCommand,
      ["WEB-12"]
    );

    expect(query.mock.calls[1]?.[1]).toEqual({ refs: ["WEB-12"], projectId: "proj_web_1" });
    expect(mutation.mock.calls[0]?.[1]).toEqual({
      taskId: "task_12",
      name: "Plan",
      content: "# Plan",
    });
    Reflect.deleteProperty(createTaskArtifactCommand, "optsWithGlobals");
  });

  // docs/specs/project-artifacts.md#cli: a bare --project parses as true.
  it("with --project and no task, creates a project artifact with its preview", async () => {
    const run = async (project: string | true) => {
      Reflect.set(createTaskArtifactCommand, "optsWithGlobals", () => ({ project }));
      query.mockReset();
      query.mockResolvedValueOnce(accessibleProjects).mockResolvedValueOnce({ _id: "artifact_1", name: "Report" });
      mutation.mockReset().mockResolvedValueOnce("artifact_1");
      await Reflect.get(createTaskArtifactCommand, "_actionHandler").call(createTaskArtifactCommand, [undefined]);
      return mutation.mock.calls[0]?.[1];
    };
    createTaskArtifactCommand.setOptionValue("name", "Report");
    createTaskArtifactCommand.setOptionValue("content", "<p>hi</p>");
    createTaskArtifactCommand.setOptionValue("contentType", "html");
    createTaskArtifactCommand.setOptionValue("preview", "Weekly numbers");
    createTaskArtifactCommand.setOptionValue("json", true);

    const expected = { name: "Report", content: "<p>hi</p>", contentType: "html", preview: "Weekly numbers" };
    expect(await run(true)).toEqual({ projectId: "proj_default", ...expected });
    expect(await run("WEB")).toEqual({ projectId: "proj_web_1", ...expected });
    Reflect.deleteProperty(createTaskArtifactCommand, "optsWithGlobals");
  });

  // docs/specs/project-artifacts.md#agent-defaults
  it("with neither a task nor --project, sends no target; --private or --team implies the configured project", async () => {
    vi.stubEnv("CONVOY_THREAD_CONTEXT", "signed.context");
    createTaskArtifactCommand.setOptionValue("name", "Notes");
    createTaskArtifactCommand.setOptionValue("json", true);
    const run = async (flag?: "private" | "team") => {
      query.mockReset();
      // Projects for --private/--team, and a stand-in for the reload.
      query.mockResolvedValue(accessibleProjects);
      mutation.mockReset().mockResolvedValueOnce("artifact_1");
      if (flag) createTaskArtifactCommand.setOptionValue(flag, true);
      try {
        await Reflect.get(createTaskArtifactCommand, "_actionHandler").call(createTaskArtifactCommand, [undefined]);
      } finally {
        if (flag) createTaskArtifactCommand.setOptionValue(flag, undefined);
      }
      return mutation.mock.calls[0]?.[1];
    };

    expect(await run()).toEqual({ name: "Notes", attributionToken: "signed.context" });
    expect(await run("private")).toEqual({ projectId: "proj_default", name: "Notes", visibility: "private", attributionToken: "signed.context" });
    expect(await run("team")).toEqual({ projectId: "proj_default", name: "Notes", visibility: "team", attributionToken: "signed.context" });
    vi.unstubAllEnvs();
  });

  it("--folder alone names the project, and says so; it takes no task", async () => {
    createTaskArtifactCommand.setOptionValue("name", "Notes");
    createTaskArtifactCommand.setOptionValue("folder", "folder_1");
    query.mockReset().mockResolvedValue({ _id: "artifact_1", name: "Notes", visibility: "private", folderId: "folder_1" });
    const run = (taskId?: string) => Reflect.get(createTaskArtifactCommand, "_actionHandler").call(createTaskArtifactCommand, [taskId]);
    await expect(run("task_1")).rejects.toThrow("--folder is for project artifacts");
    expect(mutation).not.toHaveBeenCalled();

    const log = vi.spyOn(console, "log");
    createTaskArtifactCommand.setOptionValue("private", true);
    await run();
    expect(mutation.mock.calls[0]?.[1]).toEqual({ name: "Notes", folderId: "folder_1", visibility: "private" });
    expect(log.mock.calls.map(([line]) => String(line))).toContain("  Private project artifact in folder folder_1: only you and your agents see it");
  });

  it("says where a targetless create went, and outside a thread asks for a target before calling the server", async () => {
    createTaskArtifactCommand.setOptionValue("name", "Notes");
    const run = () => Reflect.get(createTaskArtifactCommand, "_actionHandler").call(createTaskArtifactCommand, [undefined]);
    await expect(run()).rejects.toThrow("Pass a task (<taskId> or --task <ref>) or --project");
    expect(mutation).not.toHaveBeenCalled();

    vi.stubEnv("CONVOY_THREAD_CONTEXT", "signed.context");
    query.mockReset().mockResolvedValueOnce({ _id: "artifact_1", name: "Notes", visibility: "private", projectId: "proj_default" });
    const log = vi.spyOn(console, "log");
    await run();
    expect(log.mock.calls.map(([line]) => String(line))).toContain("  Private project artifact: only you and your agents see it");
    vi.unstubAllEnvs();
  });

  it("takes the task once, and never an empty one", async () => {
    createTaskArtifactCommand.setOptionValue("name", "Plan");
    createTaskArtifactCommand.setOptionValue("json", true);
    const run = (taskId?: string) => Reflect.get(createTaskArtifactCommand, "_actionHandler").call(createTaskArtifactCommand, [taskId]);

    // An empty "$TASK" with --project must not fall through to the project.
    Reflect.set(createTaskArtifactCommand, "optsWithGlobals", () => ({ project: "WEB" }));
    await expect(run("")).rejects.toThrow("The task is empty");
    Reflect.deleteProperty(createTaskArtifactCommand, "optsWithGlobals");
    createTaskArtifactCommand.setOptionValue("task", "task_2");
    await expect(run("task_1")).rejects.toThrow("Pass the task once");
    expect(mutation).not.toHaveBeenCalled();
  });

  it("passes --content-type html through to the mutation", async () => {
    createTaskArtifactCommand.setOptionValue("name", "Preview");
    createTaskArtifactCommand.setOptionValue("content", "<p>hi</p>");
    createTaskArtifactCommand.setOptionValue("contentType", "html");
    createTaskArtifactCommand.setOptionValue("json", true);

    await Reflect.get(createTaskArtifactCommand, "_actionHandler").call(
      createTaskArtifactCommand,
      ["task_1"]
    );

    expect(mutation).toHaveBeenCalledWith(api.artifacts.artifacts.createTaskArtifact, {
      taskId: "task_1",
      name: "Preview",
      content: "<p>hi</p>",
      contentType: "html",
    });
  });

  it("rejects unknown --content-type values", async () => {
    createTaskArtifactCommand.setOptionValue("name", "Preview");
    createTaskArtifactCommand.setOptionValue("contentType", "pdf");
    createTaskArtifactCommand.setOptionValue("json", true);

    await expect(
      Reflect.get(createTaskArtifactCommand, "_actionHandler").call(
        createTaskArtifactCommand,
        ["task_1"]
      )
    ).rejects.toThrow("--content-type must be one of: markdown, html");
    expect(mutation).not.toHaveBeenCalled();
  });

  it("loads content from a file when --content-file is used", async () => {
    createTaskArtifactCommand.setOptionValue("name", "Plan");
    createTaskArtifactCommand.setOptionValue("content", undefined);
    createTaskArtifactCommand.setOptionValue("contentFile", "/tmp/plan.md");
    createTaskArtifactCommand.setOptionValue("json", true);

    await Reflect.get(createTaskArtifactCommand, "_actionHandler").call(
      createTaskArtifactCommand,
      ["task_1"]
    );

    expect(readFileSyncMock).toHaveBeenCalledWith("/tmp/plan.md", "utf-8");
    expect(mutation).toHaveBeenCalledWith(
      api.artifacts.artifacts.createTaskArtifact,
      expect.objectContaining({
        content: "# File plan",
      })
    );
  });
});
