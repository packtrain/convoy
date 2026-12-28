import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, normalize } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { runGit } from "./exec.js";
import { discoverRepositories, folderRepoPaths, countUnpushedCommits, getCurrentBranch, getGitRemoteUrl, listBranchRefs, listRepositoryPaths, nativeGitPath, readRepoBranches } from "./repo.js";

// A new helper: no existing test reads Git's printed paths directly.
describe("nativeGitPath", () => {
  it("returns Git's absolute output with native separators and refuses a relative one", () => {
    const printed = process.platform === "win32" ? "C:/dev/demo repo/.git" : "/dev/demo repo/.git";
    expect(nativeGitPath(`${printed}\n`)).toBe(normalize(printed));
    expect(() => nativeGitPath(".git\n")).toThrow("Git printed a relative path: .git");
  });
});

describe("getCurrentBranch (real git)", () => {
  let repo: string;

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), "convoy-repo-test-"));
    await runGit(repo, ["init", "--initial-branch=main"]);
    await runGit(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "--allow-empty", "-m", "init"]);
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("returns the checked-out branch", async () => {
    expect(await getCurrentBranch(repo)).toBe("main");
    // With a tag of that name, Git abbreviates HEAD to heads/main (CR OS-3392 round 1 #7).
    await runGit(repo, ["tag", "main"]);
    expect(await getCurrentBranch(repo)).toBe("main");
  });

  it("returns null for detached HEAD", async () => {
    await runGit(repo, ["checkout", "--detach"]);
    expect(await getCurrentBranch(repo)).toBeNull();
  });

  it("returns null for a non-git directory", async () => {
    const plain = await mkdtemp(join(tmpdir(), "convoy-nongit-test-"));
    try {
      expect(await getCurrentBranch(plain)).toBeNull();
    } finally {
      await rm(plain, { recursive: true, force: true });
    }
  });

  it("returns null for a missing directory", async () => {
    expect(await getCurrentBranch(join(repo, "missing"))).toBeNull();
  });

  it("returns the branch when a tag has its name (CR OS-2689 round 3 #2)", async () => {
    await runGit(repo, ["tag", "main"]);
    expect(await getCurrentBranch(repo)).toBe("main");
  });

  // Beside getCurrentBranch, whose repository it uses (OS-2689 CR round 1 #13, round 2 #1 and #2, round 3 #3).
  it("counts HEAD's commits missing from origin's branch of the same name, whatever the branch tracks", async () => {
    const git = (...args: string[]) => runGit(repo, ["-c", "user.name=t", "-c", "user.email=t@t", ...args]);
    const origin = await mkdtemp(join(tmpdir(), "convoy-origin-test-"));
    onTestFinished(() => rm(origin, { recursive: true, force: true }));
    await runGit(origin, ["init", "--bare"]);
    await git("remote", "add", "origin", origin);
    expect(await countUnpushedCommits(repo, "main")).toBeNull();
    await git("push", "origin", "HEAD:main");
    expect(await countUnpushedCommits(repo, "main")).toBe(0);
    await git("commit", "--allow-empty", "-m", "local");
    // No upstream set, as after a plain `git push origin HEAD`.
    expect(await countUnpushedCommits(repo, "main")).toBe(1);
    // Tracking a base at HEAD, as a worktree started from origin/<base> does, changes nothing.
    await git("push", "origin", "HEAD:base");
    await git("branch", "--set-upstream-to=origin/base");
    expect((await git("rev-parse", "--symbolic-full-name", "@{u}")).stdout.trim()).toBe("refs/remotes/origin/base");
    expect(await countUnpushedCommits(repo, "main")).toBe(1);
    // The push URL is read apart from the fetch URL (CR OS-2689 round 3 #1).
    await git("remote", "set-url", "--push", "origin", "https://github.com/maya/app.git");
    expect(await getGitRemoteUrl(repo)).toBe(origin);
    expect(await getGitRemoteUrl(repo, { push: true })).toBe("https://github.com/maya/app.git");
  });

  // No closer test: listBranchRefs had none; worktree-op-processor.test.ts covers `ahead` on a few refs only.
  it("caps local and origin branches separately, so new local branches never push origin's out (CR OS-2687 round 3 #1)", async () => {
    const git = (...args: string[]) => runGit(repo, ["-c", "user.name=t", "-c", "user.email=t@t", ...args]);
    await git("update-ref", "refs/remotes/origin/release", "HEAD");
    await git("commit", "--allow-empty", "-m", "newer", "--date=2030-01-01T00:00:00Z");
    execFileSync("git", ["update-ref", "--stdin"], { cwd: repo, input: Array.from({ length: 500 }, (_, n) => `create refs/heads/local-${n} HEAD\n`).join("") });
    const refs = await listBranchRefs(repo);
    expect(refs.filter((ref) => !ref.isRemote)).toHaveLength(500);
    expect(refs.find((ref) => ref.name === "origin/release")).toBeDefined();
    // Still newest first across both.
    expect(refs.at(-1)?.name).toBe("origin/release");
  });
});

describe("discoverRepositories", () => {
  let root: string;
  const repoAt = async (relative: string, remote?: string) => {
    const dir = join(root, relative);
    await mkdir(dir, { recursive: true });
    await runGit(dir, ["init", "--initial-branch=main"]);
    await runGit(dir, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "--allow-empty", "-m", "init"]);
    if (remote) await runGit(dir, ["remote", "add", "origin", remote]);
    return dir;
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "convoy-discover-test-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("finds child repos and grandchild repos under plain folders, sorted by path", async () => {
    await repoAt("old-app", "git@github.com:acme/old-app.git");
    await repoAt("new-app");
    await repoAt("packages/api");
    await mkdir(join(root, "docs"));

    const repos = await discoverRepositories(root);

    expect(repos).toEqual([
      { path: join(root, "new-app"), relativePath: "new-app", branch: "main" },
      { path: join(root, "old-app"), relativePath: "old-app", gitRemoteUrl: "git@github.com:acme/old-app.git", branch: "main" },
      { path: join(root, "packages/api"), relativePath: "packages/api", branch: "main" },
    ]);
  });

  it("a repo folder is the only repo; its children are not scanned", async () => {
    await runGit(root, ["init", "--initial-branch=main"]);
    await runGit(root, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "--allow-empty", "-m", "init"]);
    await repoAt("vendor/lib");

    expect(await discoverRepositories(root)).toEqual([{ path: root, relativePath: ".", branch: "main" }]);
  });

  it("skips hidden, node_modules, *-worktrees, .git files and deeper levels", async () => {
    await repoAt(".hidden");
    await repoAt("node_modules/pkg");
    await repoAt("app-worktrees/feat");
    await repoAt("a/b/c");
    await mkdir(join(root, "linked"));
    await writeFile(join(root, "linked", ".git"), "gitdir: /elsewhere\n");
    await mkdir(join(root, "packages", "linked"), { recursive: true });
    await writeFile(join(root, "packages", "linked", ".git"), "gitdir: /elsewhere\n");

    expect(await discoverRepositories(root)).toEqual([]);
  });

  it("caps the list at 128 repos", async () => {
    await Promise.all(Array.from({ length: 130 }, (_, i) => mkdir(join(root, `r${String(i).padStart(3, "0")}`, ".git"), { recursive: true })));

    const repos = await discoverRepositories(root);

    expect(repos).toHaveLength(128);
    expect(repos.at(-1)?.relativePath).toBe("r127");
  });

  it("a missing or unreadable folder throws instead of reporting no repos", async () => {
    await expect(discoverRepositories(join(root, "missing"))).rejects.toThrow(/ENOENT/);
    if (process.platform === "win32") return; // Windows ignores mode bits; unreadable needs a deny rule.
    await repoAt("packages/api");
    await chmod(join(root, "packages"), 0o000);
    try {
      await expect(discoverRepositories(root)).rejects.toThrow(/EACCES/);
    } finally { await chmod(join(root, "packages"), 0o755); }
  });

  it("lists repo paths without describing them, and a repo folder as itself", async () => {
    await repoAt("app");
    expect(await listRepositoryPaths(root)).toEqual([join(root, "app")]);
    expect(await listRepositoryPaths(join(root, "app"))).toEqual([join(root, "app")]);
  });

  it("drops credentials from a URL remote, and keeps an SSH user", async () => {
    const app = await repoAt("app", "https://x-access-token:ghp_secret@github.com/acme/app.git");
    expect((await discoverRepositories(root))[0]?.gitRemoteUrl).toBe("https://github.com/acme/app.git");
    // What a worker and the service send for a configured folder (CR OS-3356 round 2 #1).
    expect(await getGitRemoteUrl(app)).toBe("https://github.com/acme/app.git");
    await runGit(app, ["remote", "set-url", "origin", "ssh://git@github.com/acme/app.git"]);
    expect(await getGitRemoteUrl(app)).toBe("ssh://git@github.com/acme/app.git");
  });

  it("reads a multi-repo folder's branches; a repo folder itself is no multi-repo folder (OS-2523)", async () => {
    await repoAt("old-app");
    const newApp = await repoAt("new-app");
    await runGit(newApp, ["checkout", "-b", "feat/x"]);
    await runGit(join(root, "old-app"), ["checkout", "--detach"]);
    const paths = await folderRepoPaths(root);
    expect(paths).toEqual([newApp, join(root, "old-app")]);
    expect(await readRepoBranches(root, paths ?? [])).toEqual([{ repo: "new-app", branch: "feat/x" }, { repo: "old-app" }]);
    expect(await folderRepoPaths(newApp)).toBeNull();
  });
});
