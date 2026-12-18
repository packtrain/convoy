import { beforeEach, describe, expect, it, vi } from "vitest";

const { runOneShotCommandMock } = vi.hoisted(() => ({ runOneShotCommandMock: vi.fn() }));
vi.mock("../../../lib/one-shot-command.js", () => ({ runOneShotCommand: runOneShotCommandMock }));
vi.mock("../../../cli.js", () => ({ addGlobalOptions: <T>(cmd: T) => cmd }));

import { api } from "../../../convex/_generated/api.js";
import { pinArtifactCommand, unpinArtifactCommand } from "./pin.js";

// No artifact command test pins; delete.test.ts is the closest and covers another mutation.
describe("artifacts pin and unpin commands", () => {
  const mutation = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    mutation.mockResolvedValue(null);
    runOneShotCommandMock.mockImplementation(async (_cmd, run) => {
      await run({ client: { mutation }, config: { convexUrl: "https://example.convex.cloud", apiKey: "sk_user_test" } });
    });
  });

  it.each([
    [pinArtifactCommand, api.artifacts.artifacts.pinArtifact, true],
    [unpinArtifactCommand, api.artifacts.artifacts.unpinArtifact, false],
  ] as const)("%# calls its mutation with the artifact", async (command, fn, pinned) => {
    command.setOptionValue("json", true);
    const log = vi.mocked(console.log);

    await Reflect.get(command, "_actionHandler").call(command, ["artifact_1"]);

    expect(mutation).toHaveBeenCalledWith(fn, { artifactId: "artifact_1" });
    expect(JSON.parse(String(log.mock.calls[0][0]))).toEqual({ artifactId: "artifact_1", pinned });
  });
});
