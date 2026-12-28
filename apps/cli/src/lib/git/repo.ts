import { randomUUID } from "node:crypto";
import { link, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, normalize, relative, sep } from "node:path";
import { withoutRemoteCredentials } from "../../commands/worktree-setups/normalize.js";
import { runGit } from "./exec.js";

/** An absolute path Git printed, in native form: Git for Windows prints `C:/a/b`, LF-terminated. Only the `\n` goes. */
export function nativeGitPath(output: string): string {
  const path = normalize(output.replace(/\n$/, ""));
  if (!isAbsolute(path)) throw new Error(`Git printed a relative path: ${path}`);
  return path;
}

/** Persistent local identity survives moves and remounts. Spec: cli-worktrees.md. */
export async function getGitDirectoryIdentity(directory: string): Promise<string> {
  const path = join(directory, "convoy-identity");
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
  }
  const identity = randomUUID();
  const temporary = `${path}.${identity}`;
  try {
    await writeFile(temporary, identity, { flag: "wx" });
    try {
      await link(temporary, path);
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
    }
    return await readFile(path, "utf8");
  } finally {
    await rm(temporary, { force: true });
  }
}

/** The checkout identity differs between linked worktrees and their parent. */
export async function getCheckoutIdentity(cwd: string, timeoutMs?: number): Promise<string> {
  const result = await runGit(cwd, ["rev-parse", "--absolute-git-dir"], { timeoutMs });
  return getGitDirectoryIdentity(nativeGitPath(result.stdout));
}

/**
 * Get the git remote "origin" URL for a directory, or the one `git push` uses with `push`.
 * Returns null if the directory is not a git repo or has no origin remote.
 * Without its token or password: Convoy stores it where teammates can read it.
 */
export async function getGitRemoteUrl(dir: string, { push = false } = {}): Promise<string | null> {
  try {
    const result = await runGit(dir, ["remote", "get-url", ...(push ? ["--push"] : []), "origin"]);
    return withoutRemoteCredentials(result.stdout.trim()) || null;
  } catch {
    return null;
  }
}

/**
 * The repo's default branch name (without the remote prefix): `origin/HEAD`
 * when known, falling back to the currently checked-out branch. Returns null
 * for detached HEAD in a repo with no `origin/HEAD` ref.
 */
export async function getDefaultBranch(dir: string): Promise<string | null> {
  const originHead = await getOriginHeadBranch(dir);
  if (originHead !== null) return originHead;

  const head = await runGit(dir, ["rev-parse", "--abbrev-ref", "HEAD"], {
    allowNonZeroExit: true,
  });
  if (head.exitCode === 0) {
    const name = head.stdout.trim();
    return name.length > 0 && name !== "HEAD" ? name : null;
  }

  return null;
}

/** The branch `origin/HEAD` points at, with no fallback; null when it is unset. */
export async function getOriginHeadBranch(dir: string): Promise<string | null> {
  const originHead = await runGit(dir, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], { allowNonZeroExit: true });
  if (originHead.exitCode !== 0) return null;
  const shortRef = originHead.stdout.trim();
  const separatorIndex = shortRef.indexOf("/");
  return separatorIndex > 0 ? shortRef.slice(separatorIndex + 1) : shortRef;
}

/**
 * The currently checked-out branch (short name). Returns null for detached
 * HEAD, non-Git directories, and any git failure — callers treat "no branch"
 * as absent display metadata, never an error.
 */
export async function getCurrentBranch(dir: string): Promise<string | null> {
  try {
    // Not `rev-parse --abbrev-ref`: a same-named tag makes it print `heads/<name>`.
    const result = await runGit(dir, ["symbolic-ref", "-q", "HEAD"], { allowNonZeroExit: true });
    const ref = result.stdout.trim();
    return result.exitCode === 0 && ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : null;
  } catch {
    return null;
  }
}

/** How many of HEAD's commits `origin/<branch>` lacks, by the last fetch or push; null when Git has no such ref. */
export async function countUnpushedCommits(dir: string, branch: string): Promise<number | null> {
  const ahead = await runGit(dir, ["rev-list", "--count", `refs/remotes/origin/${branch}..HEAD`], { allowNonZeroExit: true });
  return ahead.exitCode === 0 ? Number(ahead.stdout.trim()) : null;
}

/** Whether a local branch with this exact name exists. */
export async function branchExists(dir: string, branch: string): Promise<boolean> {
  const result = await runGit(dir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { allowNonZeroExit: true });
  return result.exitCode === 0;
}

/** Whether the working tree has uncommitted changes (staged, unstaged, or untracked). */
export async function isWorkingTreeDirty(dir: string): Promise<boolean> {
  const result = await runGit(dir, ["status", "--porcelain"]);
  return result.stdout.trim().length > 0;
}

export interface BranchRef {
  /** Short refname, e.g. "main" or "origin/feat/x". */
  name: string;
  isCurrent: boolean;
  isRemote: boolean;
  /** Commits not on `origin/<name>`, for a local branch tracking it. */
  ahead?: number;
}

const MAX_BRANCH_REFS = 500;

/**
 * Local branches plus `origin/*` remote branches, most recently committed
 * first, each capped at {@link MAX_BRANCH_REFS} on its own so local branches never
 * crowd origin's out. `origin/HEAD` is excluded.
 */
export async function listBranchRefs(dir: string): Promise<BranchRef[]> {
  const scans = await Promise.all(["refs/heads", "refs/remotes/origin"].map((prefix) => runGit(dir, [
    "for-each-ref",
    "--format=%(committerdate:unix)%09%(HEAD)%09%(refname:short)%09%(upstream:short)%09%(upstream:track,nobracket)",
    "--sort=-committerdate",
    `--count=${MAX_BRANCH_REFS}`,
    prefix,
  ])));

  const refs: Array<BranchRef & { committedAt: number }> = [];
  for (const line of scans.map((scan) => scan.stdout).join("\n").split("\n")) {
    if (!line.trim()) {
      continue;
    }
    const [committedAt, headMarker, name, upstream, track] = line.split("\t");
    if (!name || name === "origin/HEAD" || name === "origin") {
      continue;
    }
    const ahead = upstream === `origin/${name}` ? Number(/ahead (\d+)/.exec(track ?? "")?.[1] ?? 0) : undefined;
    refs.push({
      committedAt: Number(committedAt),
      name,
      isCurrent: headMarker === "*",
      isRemote: name.startsWith("origin/"),
      ...(ahead !== undefined ? { ahead } : {}),
    });
  }
  // Stable, so a local branch stays ahead of its origin copy at the same commit.
  return refs.sort((a, b) => b.committedAt - a.committedAt).map(({ committedAt: _, ...ref }) => ref);
}

export interface DiscoveredRepo {
  path: string;
  /** "." when the folder is the repo itself; `/`-separated. */
  relativePath: string;
  gitRemoteUrl?: string;
  branch?: string;
}

const MAX_DISCOVERED_REPOS = 128;
const DISCOVERY_CONCURRENCY = 8;

/**
 * The git repos in a project folder, with remote and branch. Throws when the
 * folder or a folder below it can't be read. Spec: docs/specs/cli-multi-repo-projects.md#discovery
 */
export async function discoverRepositories(folder: string): Promise<DiscoveredRepo[]> {
  return describeRepositories(folder, await listRepositoryPaths(folder));
}

/** Remote and branch for repo paths `listRepositoryPaths` found (two git calls each). */
export function describeRepositories(folder: string, paths: string[]): Promise<DiscoveredRepo[]> {
  return mapLimited(paths, (repo) => describeRepo(folder, repo));
}

/** Repo paths only, from `stat`/`readdir` (no git): the folder itself if it is one, else its children and grandchildren. */
export async function listRepositoryPaths(folder: string): Promise<string[]> {
  await stat(folder);
  if ((await gitEntryKind(folder)) !== null) return [folder];
  const children = await childFolders(folder);
  const childKinds = await mapLimited(children, gitEntryKind);
  const plain = children.filter((_, i) => childKinds[i] === null);
  const grandchildren = (await mapLimited(plain, childFolders)).flat();
  const grandchildKinds = await mapLimited(grandchildren, gitEntryKind);
  // ponytail: two levels only, as t3code; deeper layouts register a subfolder instead.
  return [
    ...children.filter((_, i) => childKinds[i] === "directory"),
    ...grandchildren.filter((_, i) => grandchildKinds[i] === "directory"),
  ].sort().slice(0, MAX_DISCOVERED_REPOS);
}

/** A multi-repo folder's repo paths; null when `cwd` is a repo itself or holds none (git's own lookup applies). */
export async function folderRepoPaths(cwd: string): Promise<string[] | null> {
  // Child repos win over a checkout the folder sits inside: that one's tree doesn't see their files.
  const paths = await listRepositoryPaths(cwd).catch(() => []);
  return paths.length === 0 || paths[0] === cwd ? null : paths;
}

/**
 * A repo or worktree thread's checkouts in its project folder: its own plus the folder's repos, minus the
 * main checkout its worktree shares refs with (one ref name per run can't serve both). Spec: cli-thread-run-diffs.md#multi-repo-folders
 */
export async function folderCheckoutPaths(folder: string, cwd: string): Promise<string[] | null> {
  const repos = await folderRepoPaths(folder);
  if (!repos) return null;
  const main = await sharedMainCheckout(cwd);
  const mainRelative = main ? repoRelativePath(await realpath(folder), main) : undefined;
  return [...repos.filter((path) => path !== cwd && repoRelativePath(folder, path) !== mainRelative), cwd].sort();
}

/** The main checkout of a linked worktree; undefined for a main checkout or a non-repo. */
async function sharedMainCheckout(cwd: string): Promise<string | undefined> {
  const result = await runGit(cwd, ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"], { allowNonZeroExit: true });
  const [gitDir, commonDir] = result.stdout.trim().split("\n");
  return result.exitCode === 0 && commonDir && gitDir !== commonDir && basename(commonDir) === ".git" ? dirname(nativeGitPath(commonDir)) : undefined;
}

/** Each repo's checked-out branch, by relative path; absent for detached HEAD. */
export function readRepoBranches(folder: string, paths: string[]): Promise<{ repo: string; branch?: string }[]> {
  return mapLimited(paths, async (path) => {
    const branch = await getCurrentBranch(path);
    return { repo: repoRelativePath(folder, path), ...(branch ? { branch } : {}) };
  });
}

/** `/`-separated path of a repo inside the folder; "." for the folder itself. */
export function repoRelativePath(folder: string, repo: string): string {
  return relative(folder, repo).split(sep).join("/") || ".";
}

async function describeRepo(folder: string, repo: string): Promise<DiscoveredRepo> {
  const [gitRemoteUrl, branch] = await Promise.all([getGitRemoteUrl(repo), getCurrentBranch(repo)]);
  return { path: repo, relativePath: repoRelativePath(folder, repo), ...(gitRemoteUrl ? { gitRemoteUrl } : {}), ...(branch ? { branch } : {}) };
}

/** A `.git` directory is a repo; a `.git` file is a linked worktree or submodule. Other stat errors throw. */
/** Whether the folder itself has a `.git`. */
export async function isRepositoryRoot(folder: string): Promise<boolean> {
  return (await gitEntryKind(folder)) !== null;
}

/** Whether `child` is a real folder at its place in `folder`: no link leads out of it. */
export async function isRealChild(folder: string, child: string): Promise<boolean> {
  try {
    return (await realpath(child)) === join(await realpath(folder), relative(folder, child));
  } catch { return false; }
}

async function gitEntryKind(folder: string): Promise<"directory" | "file" | null> {
  try {
    return (await stat(join(folder, ".git"))).isDirectory() ? "directory" : "file";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function childFolders(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules" && !entry.name.endsWith("-worktrees"))
    .map((entry) => join(folder, entry.name));
}

/** `fn` over `items`, at most `limit` at a time, results in input order. */
export async function mapLimited<T, R>(items: T[], fn: (item: T) => Promise<R>, limit = DISCOVERY_CONCURRENCY): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  }));
  return results;
}
