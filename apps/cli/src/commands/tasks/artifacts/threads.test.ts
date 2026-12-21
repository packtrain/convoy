import { beforeEach, describe, expect, it, vi } from "vitest";

const { runOneShotCommandMock } = vi.hoisted(() => ({ runOneShotCommandMock: vi.fn() }));
vi.mock("../../../lib/one-shot-command.js", () => ({ runOneShotCommand: runOneShotCommandMock }));
vi.mock("../../../cli.js", () => ({ addGlobalOptions: <T>(cmd: T) => cmd }));

import { api } from "../../../convex/_generated/api.js";
import { artifactThreadsCommand } from "./threads.js";

// versions.test.ts is the closest, but it covers the commands of its own file.
describe("artifacts threads command", () => {
  const query = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    runOneShotCommandMock.mockImplementation(async (_cmd, run) => {
      await run({ client: { query } });
    });
  });

  it("lists the artifact's threads with the owner name on a teammate's", async () => {
    query.mockResolvedValue([
      { _id: "thread_2", status: "completed", title: "Review the plan", ownerName: "Ann" },
      { _id: "thread_1", status: "streaming", title: "Draft it" },
    ]);
    artifactThreadsCommand.setOptionValue("json", false);

    await Reflect.get(artifactThreadsCommand, "_actionHandler").call(artifactThreadsCommand, ["artifact_1"]);

    expect(query).toHaveBeenCalledWith(api.cli.threads.lists.listByAttachedArtifact, { artifactId: "artifact_1" });
    const lines = vi.mocked(console.log).mock.calls.map(([line]) => String(line));
    expect(lines.find((line) => line.includes("thread_2"))).toMatch(/completed\s+Ann {2}Review the plan/);
    expect(lines.find((line) => line.includes("thread_1"))).toMatch(/streaming\s+Draft it/);
  });

  it("says so when there are none", async () => {
    query.mockResolvedValue([]);
    artifactThreadsCommand.setOptionValue("json", false);

    await Reflect.get(artifactThreadsCommand, "_actionHandler").call(artifactThreadsCommand, ["artifact_1"]);

    expect(String(vi.mocked(console.log).mock.calls[0][0])).toContain("No threads about this artifact");
  });
});
