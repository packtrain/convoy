import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getFunctionName } from "convex/server";
import { runGit } from "../../lib/git/exec.js";
import { createWorktree, savedChangesRef } from "../../lib/git/worktrees.js";
import type { ConvoyClient } from "../../lib/config/convex-client.js";
import { restoreNoticeMessage, startWorktreeCleanup, sweepWorktrees, type WorktreeCleanupDeps } from "./worktree-cleanup.js";
import { worktreesBeingRemoved } from "./worktree-setup.js";

// Spec: docs/specs/cli-worktrees.md#automatic-cleanup
describe("worktree cleanup sweep (real git)", () => {
  let root: string;
  let repo: string;
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "convoy-sweep-test-")));
    repo = join(root, "repo");
    await mkdir(repo);
    await runGit(repo, ["init", "-q", "-b", "main"]);
    await runGit(repo, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "--allow-empty", "-m", "initial"]);
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  async function worktree(branch: string, reason: "idle" | "disk" = "idle") {
    const created = await createWorktree({ parentPath: repo, branch, baseRef: "main" });
    return { pathId: branch, path: created.path, parentPath: repo, branch, threadIds: [`t-${branch}`], reason };
  }
  const savedRef = async (branch: string) =>
    (await runGit(repo, ["rev-parse", "--verify", "--quiet", savedChangesRef(branch)], { allowNonZeroExit: true })).exitCode === 0;
  const branchExists = async (branch: string) => (await runGit(repo, ["branch", "--list", branch])).stdout.trim() !== "";

  type Options = {
    accept?: boolean; exclusive?: boolean; failReport?: boolean;
    free?: (path: string) => number | Promise<number>; filesystem?: (path: string) => number; onAccept?: () => Promise<unknown>;
  };
  function deps(worktrees: Awaited<ReturnType<typeof worktree>>[], options: Options = {}) {
    const calls: { name: string; args: Record<string, unknown> }[] = [];
    const client = {
      mutation: vi.fn(async (fn: never, args: Record<string, unknown>) => {
        const name = getFunctionName(fn);
        calls.push({ name, args });
        if (name === "cli/worktrees:planCleanup") return { enabled: true, worktrees };
        if (name === "cli/worktrees:removeForCleanup") {
          await options.onAccept?.();
          return options.accept ?? true;
        }
        if (name === "cli/worktrees:reportOversizedWorktrees" && options.failReport) throw new Error("offline");
        return null;
      }),
    } as unknown as ConvoyClient;
    const syncWorktrees = vi.fn(async () => true);
    const value: WorktreeCleanupDeps = {
      client,
      sessionId: "session_1",
      runExclusive: async (_ids, fn) => (options.exclusive === false ? null : fn()),
      syncWorktrees,
      freePercent: async (path) => (await options.free?.(path)) ?? 50,
      filesystemOf: async (path) => options.filesystem?.(path) ?? 1,
    };
    return { value, calls, syncWorktrees };
  }

  it("saves a worktree's changes in git, removes the worktree but keeps its branch, and rescans the parent", async () => {
    const idle = await worktree("feat/idle");
    await writeFile(join(idle.path, "notes.txt"), "draft\n");
    const { value, calls, syncWorktrees } = deps([idle]);

    expect(await sweepWorktrees(value, repo)).toEqual([idle.path]);
    expect(calls.find((call) => call.name === "cli/worktrees:removeForCleanup")?.args).toEqual({ sessionId: "session_1", pathId: "feat/idle", reason: "idle" });
    expect(calls.find((call) => call.name === "cli/worktrees:reportOversizedWorktrees")?.args).toMatchObject({ checked: [idle.path], worktrees: [] });
    expect(existsSync(idle.path)).toBe(false);
    expect(await branchExists("feat/idle")).toBe(true);
    expect(await savedRef("feat/idle")).toBe(true);
    expect(syncWorktrees).toHaveBeenCalledWith([repo]);
  });

  it("keeps the worktree when a run holds the thread, the backend refuses, or its changes are too large, and drops a refused save", async () => {
    const held = await worktree("feat/held");
    await writeFile(join(held.path, "notes.txt"), "draft\n");
    expect(await sweepWorktrees(deps([held], { exclusive: false }).value, repo)).toEqual([]);
    expect(await sweepWorktrees(deps([held], { accept: false }).value, repo)).toEqual([]);
    expect(existsSync(held.path)).toBe(true);
    // Saved changes for a worktree that stays would block every later sweep.
    expect(await savedRef("feat/held")).toBe(false);

    await writeFile(join(held.path, "big.bin"), Buffer.alloc(6 * 1024 * 1024, 7));
    const { value, calls } = deps([held]);
    expect(await sweepWorktrees(value, repo)).toEqual([]);
    expect(calls.find((call) => call.name === "cli/worktrees:reportOversizedWorktrees")?.args.worktrees)
      .toEqual([{ path: held.path, bytes: 6 * 1024 * 1024 + 6 }]);
    expect(calls.some((call) => call.name === "cli/worktrees:removeForCleanup")).toBe(false);
  });

  it("leaves the folder alone when git refuses to remove it, and rescans even when reporting fails", async () => {
    const stuck = await worktree("feat/stuck");
    const { value, syncWorktrees } = deps([stuck], {
      failReport: true,
      // Locked after the backend accepted: `git worktree remove --force` refuses a locked worktree.
      onAccept: () => runGit(repo, ["worktree", "lock", stuck.path]),
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(sweepWorktrees(value, repo)).rejects.toThrow("offline");
    expect(existsSync(stuck.path)).toBe(true);
    expect(syncWorktrees).toHaveBeenCalledWith([repo]);
  });

  it("keeps a worktree that changed after its changes were saved, or whose save another run restored", async () => {
    const late = await worktree("feat/late");
    await writeFile(join(late.path, "notes.txt"), "draft\n");
    let hiddenFromScans = false;
    const { value, syncWorktrees } = deps([late], { onAccept: async () => {
      hiddenFromScans = worktreesBeingRemoved.has(late.path);
      await writeFile(join(late.path, "later.txt"), "written meanwhile\n");
    } });
    expect(await sweepWorktrees(value, repo)).toEqual([]);
    expect(existsSync(join(late.path, "later.txt"))).toBe(true);
    expect(hiddenFromScans).toBe(true);
    expect(worktreesBeingRemoved.has(late.path)).toBe(false);
    // The files stay in the folder, so the save goes: the next run finds them there.
    expect(await savedRef("feat/late")).toBe(false);
    expect(syncWorktrees).toHaveBeenCalledWith([repo]);

    const taken = await worktree("feat/taken");
    await writeFile(join(taken.path, "notes.txt"), "draft\n");
    const restoredMeanwhile = deps([taken], { onAccept: () => runGit(repo, ["update-ref", "-d", savedChangesRef("feat/taken")]) });
    expect(await sweepWorktrees(restoredMeanwhile.value, repo)).toEqual([]);
    expect(existsSync(join(taken.path, "notes.txt"))).toBe(true);
  });

  it("under disk pressure removes the oldest worktrees only until their filesystem is back over 25%, one filesystem at a time", async () => {
    const first = await worktree("feat/first", "disk");
    const second = await worktree("feat/second", "disk");
    const elsewhere = await worktree("feat/elsewhere", "disk");
    // `elsewhere` sits on a filesystem at 20%: never under 15%, so pressure on the other one doesn't touch it.
    const { value } = deps([elsewhere, first, second], {
      filesystem: (path) => (path === elsewhere.path ? 2 : 1),
      free: (path) => (path === elsewhere.path ? 20 : existsSync(first.path) ? 10 : 30),
    });
    expect(await sweepWorktrees(value, repo)).toEqual([first.path]);
    expect(existsSync(second.path)).toBe(true);
    expect(existsSync(elsewhere.path)).toBe(true);
  });

  it("judges disk pressure as the sweep started: an earlier removal that brings the disk to 20% doesn't stop it", async () => {
    const idle = await worktree("feat/idle");
    const old = await worktree("feat/old", "disk");
    const { value } = deps([idle, old], { free: () => (existsSync(idle.path) ? 10 : existsSync(old.path) ? 20 : 30) });
    expect(await sweepWorktrees(value, repo)).toEqual([idle.path, old.path]);
  });

  it("plans with the roots it can measure when one is missing", async () => {
    const { value, calls } = deps([], { free: (path) => (path === "/gone" ? Promise.reject(new Error("ENOENT")) : 40) });
    await sweepWorktrees(value, ["/gone", repo]);
    expect(calls[0]).toMatchObject({ name: "cli/worktrees:planCleanup", args: { freePercent: 40 } });
  });

  it("says why the worktree went and whether its changes came back", () => {
    expect(restoreNoticeMessage({ reason: "idle", idleDays: 7 }, "restored", "feat/x"))
      .toBe("Worktree removed after 7 idle days. Changes saved and restored. Ignored files, such as .env, weren't kept.");
    expect(restoreNoticeMessage({ reason: "idle", idleDays: 1 }, "none", "feat/x")).toBe("Worktree removed after 1 idle day. Ignored files, such as .env, weren't kept.");
    expect(restoreNoticeMessage({ reason: "done" }, "none", "feat/x"))
      .toBe("Worktree removed a day after this thread was marked done. Ignored files, such as .env, weren't kept.");
    expect(restoreNoticeMessage({ reason: "cap" }, { kept: "the branch moved since they were saved" }, "feat/x")).toBe(
      "Worktree removed because the project had too many worktrees. Its saved changes weren't restored: the branch moved since they were saved. "
      + "They are kept in refs/convoy/cleanup/feat/x; `git cherry-pick --no-commit refs/convoy/cleanup/feat/x` applies them on top of yours.",
    );
    expect(restoreNoticeMessage(undefined, "restored", "feat/x")).toBe("Restored the changes cleanup saved when it removed this branch's worktree.");
  });
});

describe("worktree cleanup timer", () => {
  afterEach(() => vi.useRealTimers());

  it("plans 2 minutes after start, then hourly, every 15 minutes under disk pressure, and stops on a backend without cleanup", async () => {
    vi.useFakeTimers();
    let free = 50;
    let missing = false;
    const plans = vi.fn(async () => {
      if (missing) throw new Error("Could not find public function for 'cli/worktrees:planCleanup'");
      return { enabled: false, worktrees: [] };
    });
    const client = { mutation: plans } as unknown as ConvoyClient;
    const stop = startWorktreeCleanup({ client, sessionId: "s", runExclusive: async () => null, syncWorktrees: async () => true, freePercent: async () => free }, ["/"]);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(plans).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(55 * 60_000);
    expect(plans).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(plans).toHaveBeenCalledTimes(2);
    free = 10;
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(plans).toHaveBeenCalledTimes(3);

    missing = true;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(plans).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(plans).toHaveBeenCalledTimes(4);
    stop();
  });
});
