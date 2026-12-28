import { describe, expect, it, vi } from "vitest";
import { createPrecheckProcessor } from "./precheck-op-processor.js";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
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
  // Closest is the one below, which drains instead: here the folder goes away between two checks (OS-3358).
  it("asks before each claim whether the project can still run", async () => {
    const mutation = vi.fn().mockImplementation(async (_call, args: object) => "exitCode" in args || "error" in args ? null : { path: process.cwd(), script: "exit 0", env: {} });
    const canRun = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValue(false);
    const processor = createPrecheckProcessor({ mutation } as never, "session", canRun);
    processor.enqueue([{ _id: "first" }, { _id: "second" }]);
    await vi.waitFor(() => expect(canRun).toHaveBeenCalledTimes(3), { timeout: 5000 });
    expect(mutation.mock.calls.map((call) => call[1])).toEqual([{ opId: "first", sessionId: "session" }, { opId: "first", sessionId: "session", exitCode: 0 }]);
  });
  // Closest is the one above, whose folder goes away between two claims and not during one (CR round 2 #5).
  it("runs no script when the folder went away while it was claimed", async () => {
    const mutation = vi.fn().mockResolvedValue({ path: process.cwd(), script: "exit 7", env: {} });
    const canRun = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    createPrecheckProcessor({ mutation } as never, "session", canRun).enqueue([{ _id: "op" }]);
    await vi.waitFor(() => expect(mutation).toHaveBeenCalledTimes(2), { timeout: 5000 });
    expect(mutation.mock.lastCall?.[1]).toEqual({ opId: "op", sessionId: "session", error: "stopped" });
  });
  // Closest is the one above, whose whole project folder went away (CR OS-3359 #12).
  it("runs no script in a checkout that stopped being the project's", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "precheck-")));
    const [folder, stranger] = ["folder", "stranger"].map((name) => join(root, name));
    try {
      for (const path of [folder, stranger]) { mkdirSync(path); execFileSync("git", ["init", "-q", path]); }
      symlinkSync(stranger, join(folder, "api"), "junction");
      symlinkSync(folder, join(root, "worktree"), "junction");
      // The way there leads through a link: to the main checkout, or to a plain folder in it. And a parent that is gone (CR OS-3359 round 3 #2, #4).
      symlinkSync(root, join(root, "beside"), "junction");
      mkdirSync(join(folder, "sub"));
      execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"]);
      execFileSync("git", ["-C", folder, "worktree", "add", "-q", join(root, "linked")]);
      const script = "touch ran";
      const claims = [{ path: stranger, parentPath: folder }, { path: join(root, "gone"), parentPath: folder }, { path: join(root, "worktree"), parentPath: folder }, { path: join(folder, "api") },
        { path: join(root, "beside/folder"), parentPath: folder }, { path: join(folder, "sub"), parentPath: folder }, { path: folder, parentPath: join(root, "gone") }, { path: join(root, "linked"), parentPath: folder }, { path: folder }];
      const mutation = vi.fn().mockImplementation(async (_call, args: object) => "exitCode" in args || "error" in args ? null : { ...claims.shift(), script, env: {} });
      const processor = createPrecheckProcessor({ mutation } as never, "session", undefined, [folder]);
      const refused = ["stranger", "gone", "linked-worktree", "link", "linked-ancestor", "subfolder", "no-parent"];
      processor.enqueue([...refused, "worktree", "folder"].map((_id) => ({ _id })));
      await vi.waitFor(() => expect(mutation).toHaveBeenCalledTimes(18), { timeout: 10_000 });
      expect(mutation.mock.calls.map(([, args]) => args).filter((_, index) => index % 2)).toEqual([
        ...refused.map((opId) => ({ opId, sessionId: "session", error: "moved" })), ...["worktree", "folder"].map((opId) => ({ opId, sessionId: "session", exitCode: 0 })),
      ]);
      expect([existsSync(join(stranger, "ran")), existsSync(join(folder, "ran"))]).toEqual([false, true]);
    } finally { rmSync(root, { recursive: true, force: true, maxRetries: 20 }); }
  }, 15_000);
  // Closest is the one below, whose claim is answered; a failed report must not run the script again (CR OS-3359 round 4 #6).
  it("says when a claim failed, not when a report did", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const failed = new Error("Function execution timed out"), onClaimFailed = vi.fn();
    const mutation = vi.fn().mockRejectedValueOnce(failed).mockResolvedValueOnce({ path: process.cwd(), script: "exit 0", env: {} }).mockRejectedValueOnce(failed);
    createPrecheckProcessor({ mutation } as never, "session", undefined, [], onClaimFailed).enqueue([{ _id: "unclaimed" }, { _id: "unreported" }]);
    await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(2), { timeout: 5000 });
    expect([mutation.mock.calls.length, onClaimFailed.mock.calls.length]).toEqual([3, 1]);
    error.mockRestore();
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
