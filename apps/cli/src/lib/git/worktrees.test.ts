import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile, readFile, realpath, mkdir, cp, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runGit } from "./exec.js";
import { buildDefaultWorktreePath, createWorktree, inspectWorktreeMoveTarget, listWorktrees, parseWorktreeList, removeWorktree, resolveExecutionWorkspace } from "./worktrees.js";
import { dedupeBranchRefs } from "../../agent/app/worktree-op-processor.js";

vi.mock("./exec.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./exec.js")>();
  return { ...actual, runGit: vi.fn(actual.runGit) };
});

describe("execution workspace recovery (real git)", () => {
  let parent: string;
  let checkout: string;
  beforeEach(async () => {
    parent = await mkdtemp(join(tmpdir(), "convoy-workspace-test-"));
    checkout = join(parent, "checkout");
    await runGit(parent, ["init", "-b", "main"]);
    await runGit(parent, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "initial"]);
    await runGit(parent, ["worktree", "add", "-b", "feature", checkout]);
  });
  afterEach(() => rm(parent, { recursive: true, force: true }));

  async function savedWorktree() {
    const spec = { parentPathId: "parent", parentPath: parent, branch: "feature", status: "created" as const };
    const identity = await resolveExecutionWorkspace(checkout, spec);
    return { ...spec, repositoryId: identity.repositoryId, worktreeId: identity.worktreeId };
  }

  it("gives worktree removal minutes, not the default 30s, to delete node_modules", async () => {
    await removeWorktree({ parentPath: parent, worktreePath: checkout });
    const call = vi.mocked(runGit).mock.calls.find(([, args]) => args[1] === "remove");
    expect(call?.[2]?.timeoutMs).toBeGreaterThanOrEqual(10 * 60_000);
    expect((await listWorktrees(parent)).map((wt) => wt.path)).not.toContain(checkout);
  });

  it("accepts a configured repository subdirectory and falls back to it", async () => {
    const subdir = join(parent, "app");
    await mkdir(subdir);
    const spec = { parentPath: subdir };
    const resolved = await resolveExecutionWorkspace(checkout, spec);
    expect(resolved.path).toBe(checkout);
    await runGit(parent, ["worktree", "remove", checkout]);
    expect(await resolveExecutionWorkspace(checkout, { ...spec, ...resolved }))
      .toMatchObject({ path: subdir, branch: "main" });
  });

  it("falls back to the parent when a removed worktree's folder is recreated outside Git", async () => {
    const outside = await mkdtemp(join(tmpdir(), "convoy-leftover-test-"));
    const leftover = join(outside, "feature-2");
    try {
      await runGit(parent, ["worktree", "add", "-b", "feature-2", leftover]);
      const saved = await resolveExecutionWorkspace(leftover, { parentPath: parent });
      await runGit(parent, ["worktree", "remove", leftover]);
      // A dev server still running from the worktree rewrites its cache.
      await mkdir(join(leftover, "apps/docs/.vite/deps"), { recursive: true });
      expect(await resolveExecutionWorkspace(leftover, { parentPath: parent, ...saved }))
        .toMatchObject({ path: parent, branch: "main" });
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("keeps a healthy checkout usable when Git metadata is restored onto new inodes", async () => {
    const saved = await savedWorktree();
    const original = join(parent, ".git");
    const copy = join(parent, "git-copy");
    await cp(original, copy, { recursive: true });
    await rm(original, { recursive: true });
    await rename(copy, original);
    expect(await resolveExecutionWorkspace(checkout, saved))
      .toMatchObject({ path: checkout, repositoryId: saved.repositoryId, worktreeId: saved.worktreeId });
  });

  it("finds a moved worktree by its identity after its branch changes", async () => {
    const saved = await savedWorktree();
    await runGit(checkout, ["switch", "-c", "renamed"]);
    const moved = join(parent, "moved");
    await runGit(parent, ["worktree", "move", checkout, moved]);
    expect(await resolveExecutionWorkspace(checkout, saved)).toMatchObject({ path: await realpath(moved), branch: "renamed", worktreeId: saved.worktreeId });
  });

  it("uses the parent's actual branch without changing its uncommitted files", async () => {
    const saved = await savedWorktree();
    await runGit(parent, ["worktree", "remove", checkout]);
    await runGit(parent, ["switch", "-c", "review"]);
    await writeFile(join(parent, "notes.txt"), "keep this");
    expect(await resolveExecutionWorkspace(checkout, saved)).toMatchObject({ path: parent, branch: "review" });
    expect(await readFile(join(parent, "notes.txt"), "utf8")).toBe("keep this");
  });

  it("rejects a replacement repository at the same parent path", async () => {
    const saved = await savedWorktree();
    await rm(parent, { recursive: true, force: true });
    await runGit(tmpdir(), ["init", "-b", "main", parent]);
    await expect(resolveExecutionWorkspace(checkout, saved)).rejects.toThrow("no longer matches");
  });

  it("rejects another checkout placed at the original path", async () => {
    const saved = await savedWorktree();
    await runGit(parent, ["worktree", "move", checkout, join(parent, "moved")]);
    await runGit(parent, ["worktree", "add", "-b", "other", checkout]);
    await expect(resolveExecutionWorkspace(checkout, saved)).rejects.toThrow("replaced by another checkout");
  });

  // The setup above has no remote; this one fetches from a bare one, as a Space's worktree does.
  it("a worktree from origin fetches with no prompt and the caller's fetch environment (OS-2687)", async () => {
    const remote = join(parent, "remote.git");
    await runGit(parent, ["clone", "--bare", parent, remote]);
    await runGit(parent, ["remote", "add", "origin", remote]);
    const created = await createWorktree({ parentPath: parent, branch: "fresh", baseRef: "main", startFromOrigin: true, fetchEnv: { CONVOY_THREAD_CONTEXT: "ctx" } });
    expect(created.baseRef).toBe("origin/main");
    const fetch = vi.mocked(runGit).mock.calls.find(([, args]) => args[0] === "fetch");
    expect(fetch?.[2]?.env).toEqual({ GIT_TERMINAL_PROMPT: "0", CONVOY_THREAD_CONTEXT: "ctx" });
    await rm(dirname(created.path), { recursive: true, force: true });
  });

  it("lists only worktrees whose directory exists on this machine", async () => {
    await runGit(parent, ["worktree", "add", "-b", "locked", join(parent, "locked")]);
    await runGit(parent, ["worktree", "lock", join(parent, "locked")]);
    await rm(checkout, { recursive: true });
    await rm(join(parent, "locked"), { recursive: true });
    expect((await listWorktrees(parent)).map((wt) => wt.branch)).toEqual(["main"]);
  });

  it("reports git's fatal line, not its progress line, when a leftover folder blocks a new worktree", async () => {
    await runGit(parent, ["branch", "leftover"]);
    const leftover = buildDefaultWorktreePath(parent, "leftover");
    await mkdir(join(leftover, ".vite"), { recursive: true });
    try {
      await expect(createWorktree({ parentPath: parent, branch: "leftover" })).rejects.toThrow(/^fatal: .* already exists$/);
    } finally {
      await rm(dirname(leftover), { recursive: true, force: true });
    }
  });

  it("names the missing directory instead of reporting git as missing", async () => {
    await expect(runGit(join(parent, "missing"), ["status"])).rejects.toThrow(`Working directory does not exist: ${join(parent, "missing")}`);
  });

  it("does not guess a parent for ordinary missing paths", async () => {
    await expect(resolveExecutionWorkspace(join(parent, "missing"))).rejects.toThrow("No verified parent");
  });

  it("rejects missing parents and legacy parents with a changed remote", async () => {
    const saved = await savedWorktree();
    await expect(resolveExecutionWorkspace(checkout, { ...saved, parentPath: join(parent, "missing") })).rejects.toThrow("parent checkout is unavailable");
    await expect(resolveExecutionWorkspace(checkout, { ...saved, repositoryId: undefined, parentGitRemoteUrl: "https://example.com/original.git" })).rejects.toThrow("Git remote no longer matches");
  });

  it("accepts a legacy parent whose remote is the same repo under another URL form", async () => {
    const saved = await savedWorktree();
    await runGit(parent, ["remote", "add", "origin", "git@github-personal:packtrain/convoy.git"]);
    await runGit(parent, ["config", "url.https://github.com/.insteadOf", "git@github-personal:"]);
    await expect(resolveExecutionWorkspace(checkout, { ...saved, repositoryId: undefined, parentGitRemoteUrl: "git@github-personal:packtrain/convoy.git" }))
      .resolves.toMatchObject({ path: checkout });
    await expect(resolveExecutionWorkspace(checkout, { ...saved, repositoryId: undefined, parentGitRemoteUrl: "git@github.com:packtrain/other.git" }))
      .rejects.toThrow("Git remote no longer matches");
  });
});

describe("inspectWorktreeMoveTarget (real git)", () => {
  let repo: string;
  let worktree: string;
  beforeEach(async () => {
    repo = await realpath(await mkdtemp(join(tmpdir(), "convoy-move-test-")));
    worktree = `${repo}-feat`;
    await runGit(repo, ["init", "-b", "main"]);
    await runGit(repo, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "initial"]);
    await runGit(repo, ["worktree", "add", "-b", "feat/x", worktree]);
  });
  afterEach(async () => {
    await rm(worktree, { recursive: true, force: true });
    await rm(repo, { recursive: true, force: true });
  });

  it("returns the worktree root with the identities the next run verifies", async () => {
    await mkdir(join(worktree, "src"));
    const target = await inspectWorktreeMoveTarget(repo, join(worktree, "src"));
    expect(target).toMatchObject({ path: worktree, branch: "feat/x" });
    const nextRun = await resolveExecutionWorkspace(target.path, { parentPath: repo, ...target });
    expect(nextRun).toEqual({ path: worktree, repositoryId: target.repositoryId, worktreeId: target.worktreeId, branch: "feat/x" });
  });

  it("rejects the main checkout, another repository, and a detached HEAD", async () => {
    await expect(inspectWorktreeMoveTarget(worktree, repo)).rejects.toThrow("not a linked worktree of the thread's repository");
    const other = await mkdtemp(join(tmpdir(), "convoy-move-other-"));
    try {
      await runGit(other, ["init", "-b", "main"]);
      await expect(inspectWorktreeMoveTarget(repo, other)).rejects.toThrow("not a linked worktree of the thread's repository");
    } finally {
      await rm(other, { recursive: true, force: true });
    }
    await runGit(worktree, ["checkout", "--detach"]);
    await expect(inspectWorktreeMoveTarget(repo, worktree)).rejects.toThrow("detached HEAD");
  });
});

describe("parseWorktreeList", () => {
  it("parses main checkout, worktrees, and detached heads", () => {
    const porcelain = [
      "worktree /home/dev/repo",
      "HEAD 111",
      "branch refs/heads/main",
      "",
      "worktree /home/dev/repo-worktrees/feat-a",
      "HEAD 222",
      "branch refs/heads/feat/a",
      "",
      "worktree /home/dev/detached",
      "HEAD 333",
      "detached",
      "",
    ].join("\n");

    expect(parseWorktreeList(porcelain)).toEqual([
      { path: "/home/dev/repo", branch: "main", isMain: true },
      { path: "/home/dev/repo-worktrees/feat-a", branch: "feat/a", isMain: false },
      { path: "/home/dev/detached", branch: null, isMain: false },
    ]);
  });

  it("returns empty for empty output", () => {
    expect(parseWorktreeList("")).toEqual([]);
  });
});

describe("buildDefaultWorktreePath", () => {
  it("places worktrees in a sibling folder with slash-safe names", () => {
    expect(buildDefaultWorktreePath("/home/dev/repo", "feat/fix-login")).toBe("/home/dev/repo-worktrees/feat-fix-login");
  });
});

describe("dedupeBranchRefs", () => {
  it("collapses origin refs onto local branches and flags remote-only", () => {
    expect(
      dedupeBranchRefs([
        { name: "main", isCurrent: true, isRemote: false },
        { name: "feat/a", isCurrent: false, isRemote: false },
        { name: "origin/main", isCurrent: false, isRemote: true },
        { name: "origin/feat/b", isCurrent: false, isRemote: true },
      ])
    ).toEqual([
      { name: "main", isCurrent: true, remoteOnly: false, onOrigin: true },
      { name: "feat/a", isCurrent: false, remoteOnly: false },
      { name: "feat/b", isCurrent: false, remoteOnly: true },
    ]);
  });

  // A team Space lists only branches origin has, so a local `release` that tracks nothing must still say so (CR OS-2687 round 2 #5).
  it("marks a local branch origin also has, whatever it tracks", () => {
    expect(
      dedupeBranchRefs([
        { name: "release", isCurrent: false, isRemote: false },
        { name: "scratch", isCurrent: false, isRemote: false },
        { name: "origin/release", isCurrent: false, isRemote: true },
      ])
    ).toEqual([
      { name: "release", isCurrent: false, remoteOnly: false, onOrigin: true },
      { name: "scratch", isCurrent: false, remoteOnly: false },
    ]);
  });
});
