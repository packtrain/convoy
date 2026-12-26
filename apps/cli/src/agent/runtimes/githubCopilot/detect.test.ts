import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { writeNodeCommand } from "../../../__tests__/test-helpers.js";
import { buildCopilotSubprocessEnv, COPILOT_EXECUTABLE_ENV, detectCopilot } from "./detect.js";

describe("detectCopilot", () => {
  let tmpDir: string;
  const fakeVersion = (output: string) => {
    vi.stubEnv(COPILOT_EXECUTABLE_ENV, writeNodeCommand(tmpDir, "copilot", `process.stdout.write(${JSON.stringify(output)});\n`));
  };

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "copilot-detect-test-"));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("reads the version from GitHub Copilot CLI's banner", async () => {
    fakeVersion("GitHub Copilot CLI 1.0.129.\nRun 'copilot update' to check for updates.\n");
    expect(await detectCopilot()).toEqual({ type: "github-copilot", version: "1.0.129" });
  });

  it("does not advertise another tool installed as `copilot`", async () => {
    fakeVersion("copilot version: v1.34.1\n");
    expect(await detectCopilot()).toBeNull();
  });

  it("drops the Convoy key and Copilot's allow-all switch from the child env", () => {
    vi.stubEnv("CONVOY_API_KEY", "secret");
    vi.stubEnv("COPILOT_ALLOW_ALL", "true");
    // Copilot would read it from the workspace of each run.
    vi.stubEnv("COPILOT_HOME", ".copilot-local");
    const env = buildCopilotSubprocessEnv({ threadId: "thread_1", threadContext: "signed" });
    expect(env).toMatchObject({ CONVOY_THREAD_ID: "thread_1", CONVOY_THREAD_CONTEXT: "signed", COPILOT_HOME: resolve(".copilot-local") });
    expect(env.CONVOY_API_KEY).toBeUndefined();
    expect(env.COPILOT_ALLOW_ALL).toBeUndefined();
  });
});
