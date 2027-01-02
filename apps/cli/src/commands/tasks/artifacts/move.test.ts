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
import { moveTaskArtifactCommand } from "./move.js";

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

describe("tasks artifacts move command", () => {
  const query = vi.fn();
  const mutation = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => undefined);

    mutation.mockResolvedValueOnce(null);
    // One Commander instance serves every case, so target options must not leak between them.
    moveTaskArtifactCommand.setOptionValue("toTask", undefined);
    moveTaskArtifactCommand.setOptionValue("toProject", undefined);
    moveTaskArtifactCommand.setOptionValue("toFolder", undefined);
    moveTaskArtifactCommand.setOptionValue("toRoot", undefined);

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
  });

  it("moves an artifact to the target task", async () => {
    // Inside a thread run (docs/specs/agent-attribution.md).
    vi.stubEnv("CONVOY_THREAD_CONTEXT", "signed.context");
    moveTaskArtifactCommand.setOptionValue("json", true);
    moveTaskArtifactCommand.setOptionValue("toTask", "task_2");

    await Reflect.get(moveTaskArtifactCommand, "_actionHandler").call(
      moveTaskArtifactCommand,
      [["artifact_1"]]
    );

    expect(mutation).toHaveBeenCalledWith(api.artifacts.artifacts.moveTaskArtifact, {
      artifactId: "artifact_1",
      taskId: "task_2",
      attributionToken: "signed.context",
    });
  });

  it("resolves a --to-task ref before moving", async () => {
    Reflect.set(moveTaskArtifactCommand, "optsWithGlobals", () => ({ project: "WEB" }));
    query
      .mockResolvedValueOnce(accessibleProjects)
      .mockResolvedValueOnce({ results: [{ ref: "WEB-12", task: { _id: "task_12" } }] });
    moveTaskArtifactCommand.setOptionValue("json", true);
    moveTaskArtifactCommand.setOptionValue("toTask", "WEB-12");

    await Reflect.get(moveTaskArtifactCommand, "_actionHandler").call(
      moveTaskArtifactCommand,
      [["artifact_1"]]
    );

    expect(mutation).toHaveBeenCalledWith(api.artifacts.artifacts.moveTaskArtifact, {
      artifactId: "artifact_1",
      taskId: "task_12",
    });
    Reflect.deleteProperty(moveTaskArtifactCommand, "optsWithGlobals");
  });

  // docs/specs/project-artifacts.md#cli. The cases above pass --to-task, which this one must not.
  it("with --to-project, --to-folder or --to-root moves it in the project, and needs exactly one target", async () => {
    const run = (options: { toTask?: string; toProject?: boolean; toFolder?: string; toRoot?: boolean; json?: boolean }) => {
      moveTaskArtifactCommand.setOptionValue("json", options.json ?? true);
      moveTaskArtifactCommand.setOptionValue("toTask", options.toTask);
      moveTaskArtifactCommand.setOptionValue("toProject", options.toProject);
      moveTaskArtifactCommand.setOptionValue("toFolder", options.toFolder);
      moveTaskArtifactCommand.setOptionValue("toRoot", options.toRoot);
      return Reflect.get(moveTaskArtifactCommand, "_actionHandler").call(moveTaskArtifactCommand, [["artifact_1"]]);
    };

    for (const wrong of [{}, { toTask: "task_2", toProject: true }, { toFolder: "folder_1", toRoot: true }]) {
      await expect(run(wrong)).rejects.toThrow("Pass exactly one of --to-task");
    }
    expect(mutation).not.toHaveBeenCalled();

    await run({ toProject: true });
    expect(query).not.toHaveBeenCalled();
    expect(mutation).toHaveBeenCalledWith(api.artifacts.artifacts.moveTaskArtifact, { artifactId: "artifact_1", taskId: null });
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"taskId": null'));

    // A project artifact stays as it is, private included, so the text claims no visibility.
    vi.mocked(console.log).mockClear();
    mutation.mockResolvedValueOnce(null);
    await run({ toProject: true, json: false });
    const printed = vi.mocked(console.log).mock.calls.flat().join("\n");
    expect(printed).toContain("Location: project");
    expect(printed).not.toContain("Team");

    for (const [options, folderId] of [[{ toFolder: "folder_1" }, "folder_1"], [{ toRoot: true }, null]] as const) {
      await run(options);
      expect(mutation).toHaveBeenLastCalledWith(api.artifacts.artifacts.moveTaskArtifact, { artifactId: "artifact_1", taskId: null, folderId });
    }
  });

  // The case above is the closest; it moves one artifact, which keeps its own call and output.
  it("moves several in one call, lists what stayed and exits 1 for it", async () => {
    const run = (ids: string[], json: boolean) => {
      moveTaskArtifactCommand.setOptionValue("json", json);
      moveTaskArtifactCommand.setOptionValue("toFolder", "folder_1");
      return Reflect.get(moveTaskArtifactCommand, "_actionHandler").call(moveTaskArtifactCommand, [ids]);
    };
    const moved = [{ kind: "artifact", id: "artifact_1", from: { taskId: null, folderId: null, visibility: "team" }, unpinned: false }];
    const failed = [{ kind: "artifact", id: "artifact_2", error: "Only the artifact's owner can move it into a private folder" }];
    try {
      mutation.mockReset().mockResolvedValueOnce({ moved, failed: [] });
      await run(["artifact_1", "artifact_2"], true);
      expect(mutation.mock.lastCall).toEqual([
        api.artifacts.batch.move,
        { items: [{ kind: "artifact", id: "artifact_1" }, { kind: "artifact", id: "artifact_2" }], taskId: null, folderId: "folder_1" },
      ]);
      expect(process.exitCode).toBeUndefined();

      mutation.mockResolvedValueOnce({ moved, failed });
      await run(["artifact_1", "artifact_2"], false);
      const printed = vi.mocked(console.log).mock.calls.flat().join("\n");
      expect(printed).toContain("Moved 1 of 2");
      expect(printed).toContain("artifact_2: Only the artifact's owner");
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = undefined;
    }
  });
});
