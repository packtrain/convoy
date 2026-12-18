import { beforeEach, describe, expect, it, vi } from "vitest";

const { runOneShotCommandMock } = vi.hoisted(() => ({ runOneShotCommandMock: vi.fn() }));
vi.mock("../../../lib/one-shot-command.js", () => ({ runOneShotCommand: runOneShotCommandMock }));
vi.mock("../../../cli.js", () => ({ addGlobalOptions: <T>(cmd: T) => cmd }));

import { api } from "../../../convex/_generated/api.js";
import { artifactVersionsCommand, restoreArtifactCommand } from "./versions.js";

// pin.test.ts is the closest, but it covers other commands of their own file.
describe("artifacts versions and restore commands", () => {
  const query = vi.fn();
  const mutation = vi.fn();
  const version = (id: string) => ({ _id: id, artifactId: "artifact_1", name: "Plan", createdBy: "user_1", reason: "edit", createdAt: 1, authorName: "Ann", authorAvatarUrl: null });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    mutation.mockResolvedValue(null);
    runOneShotCommandMock.mockImplementation(async (_cmd, run) => {
      await run({ client: { query }, http: { mutation }, config: { convexUrl: "https://example.convex.cloud", apiKey: "sk_user_test" } });
    });
  });

  it("versions reads every page, newest first", async () => {
    query
      .mockResolvedValueOnce({ page: [version("v3"), version("v2")], isDone: false, continueCursor: "c1" })
      .mockResolvedValueOnce({ page: [version("v1")], isDone: true, continueCursor: "" });
    artifactVersionsCommand.setOptionValue("json", true);

    await Reflect.get(artifactVersionsCommand, "_actionHandler").call(artifactVersionsCommand, ["artifact_1"]);

    expect(query).toHaveBeenNthCalledWith(1, api.artifacts.artifacts.listArtifactVersions, { artifactId: "artifact_1", paginationOpts: { numItems: 100, cursor: null } });
    expect(query).toHaveBeenNthCalledWith(2, api.artifacts.artifacts.listArtifactVersions, { artifactId: "artifact_1", paginationOpts: { numItems: 100, cursor: "c1" } });
    const printed = JSON.parse(String(vi.mocked(console.log).mock.calls[0][0])) as Array<{ _id: string }>;
    expect(printed.map((row) => row._id)).toEqual(["v3", "v2", "v1"]);
  });

  it("versions fails when nothing is readable", async () => {
    query.mockResolvedValueOnce({ page: [], isDone: true, continueCursor: "" });
    await expect(Reflect.get(artifactVersionsCommand, "_actionHandler").call(artifactVersionsCommand, ["artifact_1"])).rejects.toThrow("Artifact not found");
  });

  it.each([true, false])("restore sends the version and says whether it changed anything (%s)", async (restored) => {
    mutation.mockResolvedValue(restored);
    restoreArtifactCommand.setOptionValue("version", "v1");
    restoreArtifactCommand.setOptionValue("json", false);

    await Reflect.get(restoreArtifactCommand, "_actionHandler").call(restoreArtifactCommand, ["artifact_1"]);

    expect(mutation).toHaveBeenCalledWith(api.artifacts.artifacts.restoreArtifactVersion, { artifactId: "artifact_1", versionId: "v1" });
    expect(String(vi.mocked(console.log).mock.calls[0][0])).toContain(restored ? "Version restored" : "Content already matches");

    restoreArtifactCommand.setOptionValue("json", true);
    await Reflect.get(restoreArtifactCommand, "_actionHandler").call(restoreArtifactCommand, ["artifact_1"]);
    expect(JSON.parse(String(vi.mocked(console.log).mock.lastCall![0]))).toEqual({ artifactId: "artifact_1", versionId: "v1", restored });
  });
});
