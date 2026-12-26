import { describe, expect, it, vi } from "vitest";
import { createPrecheckProcessor } from "./precheck-op-processor.js";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("precheck processor (worktree ops do not claim or run Bash)", () => {
  // Windows has no TERM to ignore; process-group.test.ts covers its tree kill.
  it.skipIf(process.platform === "win32")("unlike an ordinary exit, stop waits for a process ignoring TERM", async () => {
    const path = mkdtempSync(join(tmpdir(), "precheck-"));
    const marker = join(path, "pid");
    const mutation = vi.fn().mockResolvedValueOnce({ path, script: `trap '' TERM; echo $$ > pid; exec sleep 30`, env: {} });
    const processor = createPrecheckProcessor({ mutation } as never, "session");
    try {
      processor.enqueue([{ _id: "op" }]);
      await vi.waitFor(() => expect(existsSync(marker)).toBe(true));
      const pid = Number(readFileSync(marker, "utf8"));
      await processor.stop();
      expect(() => process.kill(pid, 0)).toThrow();
    } finally {
      await processor.stop();
      rmSync(path, { recursive: true, force: true });
    }
  }, 15000);
  it("reports a configured timeout instead of the ordinary exit of a slow script", async () => {
    const mutation = vi.fn().mockResolvedValueOnce({ path: process.cwd(), script: "sleep 2", checkTimeoutSeconds: 1, env: {} });
    const processor = createPrecheckProcessor({ mutation } as never, "session");
    processor.enqueue([{ _id: "slow" }]);
    await vi.waitFor(() => expect(mutation).toHaveBeenCalledTimes(2), { timeout: 15_000 });
    expect(mutation.mock.lastCall?.[1]).toEqual({ opId: "slow", sessionId: "session", error: "timeout" });
  });
  it("claims once and reports only the exit code, never output", async () => {
    const mutation = vi.fn().mockResolvedValueOnce({
      path: process.cwd(), script: 'echo private; echo private >&2; test "$CONVOY_TASK_REF" = OS-1 || exit 2; exit 1', env: { CONVOY_TASK_REF: "OS-1" },
    });
    const processor = createPrecheckProcessor({ mutation } as never, "session");
    processor.enqueue([{ _id: "op" }, { _id: "op" }, { _id: "later" }]);
    const drained = processor.drain();
    processor.enqueue([{ _id: "new" }]);
    await drained;
    await vi.waitFor(() => expect(mutation).toHaveBeenCalledTimes(2), { timeout: 3000 });
    expect(mutation.mock.calls.map((call) => call[1])).toEqual([
      { opId: "op", sessionId: "session" }, { opId: "op", sessionId: "session", exitCode: 1 },
    ]);
  });
});
