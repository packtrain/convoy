import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile, readFile, realpath, mkdir, cp, rename, symlink } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { runGit } from "./exec.js";
import { buildDefaultWorktreePath, createWorktree, inspectWorktreeMoveTarget, listWorktrees, parseWorktreeList, removeWorktree, resolveExecutionWorkspace } from "./worktrees.js";
import { dedupeBranchRefs } from "../../agent/app/worktree-op-processor.js";
import { captureRunBaseline, captureRunChanges } from "./checkpoint.js";
import { resolveWorkspacePath } from "../../commands/setup/prompts.js";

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

// Closest: "execution workspace recovery (real git)", whose parent is spelled as on disk; these need an alias.
describe("createWorktree and removeWorktree through an aliased parent (real git)", () => {
  let root: string;
  let real: string;
  let repo: string;
  /** Another spelling of a path: on Windows lower-cased, drive letter too, with forward slashes. */
  const alias = (path: string) => process.platform === "win32" ? path.toLowerCase().replaceAll("\\", "/") : path;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "convoy-alias-test-"));
    real = join(root, "real ü 日");
    await mkdir(real);
    // Git prints the resolved path. Windows 26H2 won't traverse a standard user's junction ("untrusted mount point").
    const linked = process.platform === "win32" ? join(real, "demo Repo") : join(root, "link", "demo Repo");
    if (process.platform !== "win32") await symlink(real, join(root, "link"));
    await runGit(root, ["init", "-b", "main", linked]);
    await runGit(linked, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "initial"]);
    repo = alias(linked);
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  const listed = async (branch: string) => (await listWorktrees(repo)).find((wt) => wt.branch === branch)?.path;

  it("creates <repo>-worktrees/<branch> at the path discovery lists, then reuses it", async () => {
    const created = await createWorktree({ parentPath: repo, branch: "feat/x" });
    expect(created).toEqual({ path: await listed("feat/x"), reused: false, baseRef: "main" });
    expect(created.path).toBe(normalize(created.path));
    expect(created.path).toBe(realpathSync.native(join(real, "demo Repo-worktrees", "feat-x")));
    expect(await createWorktree({ parentPath: repo, branch: "feat/x" })).toEqual({ path: created.path, reused: true });
  });

  it("fetches origin's branch when baseRef already names it as origin/<branch>", async () => {
    await runGit(root, ["init", "--bare", "-b", "main", join(root, "origin.git")]);
    await runGit(repo, ["remote", "add", "origin", join(root, "origin.git")]);
    await runGit(repo, ["push", "-q", "origin", "main"]);
    const created = await createWorktree({ parentPath: repo, branch: "feat/o", baseRef: "origin/main", startFromOrigin: true });
    expect(created.baseRef).toBe("origin/main");
  });

  it("attaches an existing branch at the path discovery lists", async () => {
    await runGit(repo, ["branch", "feat/y"]);
    expect(await createWorktree({ parentPath: repo, branch: "feat/y" })).toEqual({ path: await listed("feat/y"), reused: false });
  });

  it("reports a new worktree's path without listing again, so a failed listing can't fail a finished creation", async () => {
    const actual = vi.mocked(runGit).getMockImplementation()!;
    let lists = 0;
    vi.mocked(runGit).mockImplementation(async (cwd, args, options) => {
      if (args[0] === "worktree" && args[1] === "list" && ++lists > 1) throw new Error("listing failed");
      return actual(cwd, args, options);
    });
    try {
      const created = await createWorktree({ parentPath: repo, branch: "feat/x" });
      vi.mocked(runGit).mockImplementation(actual);
      expect(created.path).toBe(await listed("feat/x"));
    } finally {
      vi.mocked(runGit).mockImplementation(actual);
    }
  });

  it("finishes a removal Git already did when Windows left the folder open", async () => {
    const created = await createWorktree({ parentPath: repo, branch: "feat/x" });
    // Windows deletes the files and unregisters the worktree, but keeps a folder another process has open.
    await runGit(repo, ["worktree", "remove", created.path]);
    await mkdir(created.path);
    await removeWorktree({ parentPath: repo, worktreePath: created.path });
    expect((await listWorktrees(repo)).map((wt) => wt.branch)).toEqual(["main"]);
  });

  it("keeps a worktree run's repo label when its multi-repo folder was registered under another spelling", async () => {
    // Closest: checkpoint.test.ts "checkpoints a worktree thread's worktree…", whose folder has one spelling.
    const folder = resolveWorkspacePath(dirname(repo));
    const created = await createWorktree({ parentPath: join(folder, "demo Repo"), branch: "feat/x" });
    // The server links a repo when its path is the folder plus the run's label (relativePathInside).
    expect(created.path).toBe(join(folder, "demo Repo-worktrees", "feat-x"));
    const baseline = await captureRunBaseline(created.path, "thread1", "run1", { folder });
    await writeFile(join(created.path, "edited.txt"), "run\n");
    expect((await captureRunChanges(created.path, baseline!, "thread1", "run1"))?.repos).toEqual([{ path: "demo Repo-worktrees/feat-x" }]);
  });

  it("keeps Git's error for a locked worktree whose folder is gone", async () => {
    // Closest: "finishes a removal Git already did…", whose folder is just as empty but no longer registered.
    const created = await createWorktree({ parentPath: repo, branch: "feat/x" });
    await runGit(repo, ["worktree", "lock", created.path]);
    await rename(created.path, `${created.path}-offline`);
    await expect(removeWorktree({ parentPath: repo, worktreePath: created.path })).rejects.toThrow("locked");
    if (process.platform === "win32") return; // symlinks need Developer Mode on Windows
    // A link to an empty folder at the registered name is not what Windows leaves behind.
    await mkdir(join(root, "empty"));
    await symlink(join(root, "empty"), created.path);
    await expect(removeWorktree({ parentPath: repo, worktreePath: created.path })).rejects.toThrow("locked");
  });

  it("tells apart worktree folders whose names differ by a trailing carriage return", async (context) => {
    // Closest: parseWorktreeList's trailing-space case, which can't show what real Git prints for this name.
    context.skip(process.platform === "win32", "Windows file names can't hold a carriage return");
    await runGit(repo, ["worktree", "add", "-b", "wrong", join(root, "wt")]);
    await runGit(repo, ["worktree", "add", "-b", "intended", join(root, "wt\r")]);
    expect(await listed("intended")).toBe(join(realpathSync.native(root), "wt\r"));
    expect(await listed("wrong")).toBe(join(realpathSync.native(root), "wt"));
  });

  it("refuses a branch whose folder is another branch's worktree", async () => {
    const created = await createWorktree({ parentPath: repo, branch: "feat/x" });
    await expect(createWorktree({ parentPath: repo, branch: "feat-x" })).rejects.toThrow("already exists on another branch");
    expect(await listed("feat/x")).toBe(created.path);
  });

  it("removes a worktree named in another spelling, never the main checkout or another repository's worktree", async () => {
    const created = await createWorktree({ parentPath: repo, branch: "feat/x" });
    const other = join(root, "other");
    await runGit(root, ["init", "-b", "main", other]);
    await runGit(other, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "initial"]);
    const otherWorktree = join(root, "other-feat");
    await runGit(other, ["worktree", "add", "-b", "feat/x", otherWorktree]);

    await expect(removeWorktree({ parentPath: repo, worktreePath: repo })).rejects.toThrow("is a main working tree");
    await expect(removeWorktree({ parentPath: repo, worktreePath: otherWorktree })).rejects.toThrow("is not a working tree");
    await removeWorktree({ parentPath: repo, worktreePath: alias(created.path) });
    expect((await listWorktrees(repo)).map((wt) => wt.branch)).toEqual(["main"]);
    expect((await listWorktrees(other)).map((wt) => wt.branch)).toEqual(["main", "feat/x"]);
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
  // Git for Windows prints `C:/…`; a folder name may end in a space.
  const dev = process.platform === "win32" ? "C:/home/dev" : "/home/dev";
  it("parses main checkout, worktrees, and detached heads into native paths", () => {
    const porcelain = [
      `worktree ${dev}/repo`,
      "HEAD 111",
      "branch refs/heads/main",
      "",
      `worktree ${dev}/repo-worktrees/feat-a `,
      "HEAD 222",
      "branch refs/heads/feat/a",
      "",
      `worktree ${dev}/detached`,
      "HEAD 333",
      "detached",
      "",
    ].join("\n");

    expect(parseWorktreeList(porcelain)).toEqual([
      { path: normalize(`${dev}/repo`), branch: "main", isMain: true },
      { path: normalize(`${dev}/repo-worktrees/feat-a `), branch: "feat/a", isMain: false },
      { path: normalize(`${dev}/detached`), branch: null, isMain: false },
    ]);
  });

  it("returns empty for empty output", () => {
    expect(parseWorktreeList("")).toEqual([]);
  });
});

describe("buildDefaultWorktreePath", () => {
  it("places worktrees in a sibling folder with slash-safe names", () => {
    expect(buildDefaultWorktreePath("/home/dev/repo", "feat/fix-login")).toBe(join("/home/dev/repo-worktrees/feat-fix-login"));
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
      { name: "main", isCurrent: true, remoteOnly: false },
      { name: "feat/a", isCurrent: false, remoteOnly: false },
      { name: "feat/b", isCurrent: false, remoteOnly: true },
    ]);
  });
});
