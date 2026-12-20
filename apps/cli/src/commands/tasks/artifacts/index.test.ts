import { describe, expect, it, vi } from "vitest";
import type { Command } from "commander";

const { runOneShotCommandMock } = vi.hoisted(() => ({ runOneShotCommandMock: vi.fn() }));
vi.mock("../../../cli.js", () => ({ addGlobalOptions: <T>(cmd: T) => cmd }));
vi.mock("../../../lib/one-shot-command.js", () => ({ runOneShotCommand: runOneShotCommandMock }));

import { taskArtifactsAliasCommand } from "./index.js";

// No command test covers the group wiring; `convoy tasks artifacts` stays for scripts (docs/specs/project-artifacts.md#cli).
describe("tasks artifacts alias", () => {
  it("parses the forwarded arguments as `convoy artifacts` would", async () => {
    await taskArtifactsAliasCommand.parseAsync(["create", "--task", "OS-1", "--name", "Plan", "--content-type", "html"], { from: "user" });

    const [cmd] = runOneShotCommandMock.mock.calls[0] as [Command];
    expect(cmd.name()).toBe("create");
    expect(cmd.opts()).toMatchObject({ task: "OS-1", name: "Plan", contentType: "html" });
  });

  it("gives `--version` to restore, not to commander's own version flag", async () => {
    runOneShotCommandMock.mockClear();
    await taskArtifactsAliasCommand.parseAsync(["restore", "artifact_1", "--version", "v1"], { from: "user" });

    const [cmd] = runOneShotCommandMock.mock.calls[0] as [Command];
    expect(cmd.name()).toBe("restore");
    expect(cmd.opts()).toMatchObject({ version: "v1" });
  });
});
