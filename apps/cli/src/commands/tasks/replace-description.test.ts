import { beforeEach, describe, expect, it, vi } from "vitest";

// New file: artifacts/replace.test.ts covers a different command and mutation.
const { runOneShotCommandMock } = vi.hoisted(() => ({ runOneShotCommandMock: vi.fn() }));

vi.mock("../../lib/one-shot-command.js", () => ({ runOneShotCommand: runOneShotCommandMock }));

vi.mock("../../cli.js", () => ({
  addGlobalOptions: <T extends { option: (...args: string[]) => T }>(cmd: T) =>
    cmd
      .option("--profile <name>", "Profile key (for profile lookup)")
      .option("--url <url>", "Convex backend URL (overrides config)")
      .option("--api-key <key>", "API key (overrides config)")
      .option("--project <id>", "Project ID (overrides config)"),
}));

import { api } from "../../convex/_generated/api.js";
import { replaceDescriptionCommand } from "./replace-description.js";

const TASK_ID = "jd7000000000000000000000000000000";

describe("tasks replace-description command", () => {
  const query = vi.fn();
  const mutation = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    runOneShotCommandMock.mockImplementation(async (_cmd, run) => {
      await run({
        http: { mutation },
        client: { query, mutation: vi.fn(), subscribe: vi.fn(), close: vi.fn(), client: {} as never },
        config: { convexUrl: "https://example.convex.cloud", apiKey: "sk_user_test", projectId: "proj_default" },
      });
    });
    replaceDescriptionCommand.setOptionValue("oldString", "old");
    replaceDescriptionCommand.setOptionValue("newString", "new");
    replaceDescriptionCommand.setOptionValue("replaceAll", true);
    replaceDescriptionCommand.setOptionValue("json", true);
  });

  const run = () => Reflect.get(replaceDescriptionCommand, "_actionHandler").call(replaceDescriptionCommand, [TASK_ID]);

  it("calls replaceInDescription with the thread attribution", async () => {
    vi.stubEnv("CONVOY_THREAD_CONTEXT", "signed.context");
    mutation.mockResolvedValueOnce({ ok: true });

    await run();

    expect(mutation).toHaveBeenCalledWith(api.tasks.core.replaceInDescription, {
      id: TASK_ID,
      oldString: "old",
      newString: "new",
      replaceAll: true,
      attributionToken: "signed.context",
    });
  });

  it("fails with the server's message when nothing matched", async () => {
    mutation.mockResolvedValueOnce({ ok: false, code: "old_string_not_found", message: "oldString was not found in the task description" });

    await expect(run()).rejects.toThrow("oldString was not found in the task description");
  });
});
