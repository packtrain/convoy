import { copyFile, lstat, mkdir, mkdtemp, readdir, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { canonicalPath } from "../paths.js";
import { GitCommandError, runGit } from "./exec.js";
import { CAPTURE_TIMEOUT_MS, IDENT_ARGS } from "./checkpoint.js";
import { branchExists, getCheckoutIdentity, getGitDirectoryIdentity, getCurrentBranch, getDefaultBranch, getGitRemoteUrl, isRealChild, isWorkingTreeDirty, nativeGitPath } from "./repo.js";
import { toRepoKey } from "../../commands/worktree-setups/normalize.js";

export interface ExecutionWorktree {
  parentPath?: string;
  parentGitRemoteUrl?: string;
  repositoryId?: string;
  worktreeId?: string;
}

export async function workingDirectoryExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return false;
    throw error;
  }
}

/** Whether both folders are checkouts of one repository on this disk. Reads only: either may be someone else's. */
export async function shareRepository(a: string, b: string): Promise<boolean> {
  const [first, second] = await Promise.all([a, b].map(async (path) => {
    const common = await runGit(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"], { allowNonZeroExit: true });
    return common.exitCode === 0 ? realpath(nativeGitPath(common.stdout)) : undefined;
  }));
  return first !== undefined && first === second;
}

/**
 * Whether a checkout Convoy listed is still the project's: a repository in one of its `folders` is a real folder there,
 * and a worktree shares its parent's repository. Spec: docs/specs/cli-user-environments.md#a-moved-folder
 */
export async function isProjectCheckout(folders: readonly string[], path: string, parentPath?: string): Promise<boolean> {
  const repo = parentPath ?? path;
  const folder = folders.includes(repo) ? undefined : folders.find((item) => !relative(item, repo).startsWith("..") && !isAbsolute(relative(item, repo)));
  if (folder !== undefined && !(await isRealChild(folder, repo))) return false;
  if (parentPath === undefined) return true;
  return isWorktreeOf(path, parentPath);
}

/** A link in the worktree's place, or on the way there, leads to another checkout: maybe the parent itself. */
async function isWorktreeOf(path: string, parentPath: string): Promise<boolean> {
  const isLink = await lstat(path).then((entry) => entry.isSymbolicLink(), () => true);
  if (isLink || !(await shareRepository(path, parentPath))) return false;
  const [root, parentRoot] = await Promise.all([path, parentPath].map(async (folder) => {
    const top = await runGit(folder, ["rev-parse", "--show-toplevel"], { allowNonZeroExit: true });
    return top.exitCode === 0 ? realpath(nativeGitPath(top.stdout)) : undefined;
  }));
  return root === await realpath(path) && root !== parentRoot;
}

async function repositoryIdentity(path: string): Promise<string> {
  const common = await runGit(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return getGitDirectoryIdentity(nativeGitPath(common.stdout));
}

/** Host aliases and `insteadOf` rewrites change the URL, not the repo. Spec: cli-worktrees.md#repo-key. */
function sameRepoRemote(current: string | null, recorded: string): boolean {
  const key = toRepoKey(recorded);
  return current === recorded || (key !== null && toRepoKey(current ?? undefined) === key);
}

/** Resolve deleted/moved worktrees without changing working files or branches. Spec: cli-worktrees.md. */
export async function resolveExecutionWorkspace(path: string, worktree?: ExecutionWorktree): Promise<{
  path: string;
  repositoryId?: string;
  worktreeId?: string;
  branch: string | null;
}> {
  const exists = await workingDirectoryExists(path);
  if (!worktree) {
    if (!exists) throw new Error(`Working directory no longer exists: ${path}. No verified parent checkout is available.`);
    return { path, branch: null };
  }
  const parent = worktree.parentPath;
  if (!parent || !(await workingDirectoryExists(parent))) {
    throw new Error(`Cannot recover working directory ${path}: the original parent checkout is unavailable.`);
  }
  const inside = await runGit(parent, ["rev-parse", "--is-inside-work-tree"]);
  if (inside.stdout.trim() !== "true") throw new Error("The original parent path is no longer a repository checkout.");
  const repositoryId = await repositoryIdentity(parent);
  if (worktree.repositoryId && repositoryId !== worktree.repositoryId) {
    throw new Error("The parent checkout no longer matches this thread's repository.");
  }
  if (!worktree.repositoryId && worktree.parentGitRemoteUrl && !sameRepoRemote(await getGitRemoteUrl(parent), worktree.parentGitRemoteUrl)) {
    throw new Error("The parent checkout's Git remote no longer matches this thread's repository.");
  }
  // A removed worktree's folder can be recreated by a process still running in it; treat it as gone.
  const isCheckout = exists && (await runGit(path, ["rev-parse", "--is-inside-work-tree"], { allowNonZeroExit: true })).exitCode === 0;
  if (isCheckout) {
    if (await repositoryIdentity(path) !== repositoryId) throw new Error("The working directory belongs to a different repository.");
    const worktreeId = await getCheckoutIdentity(path);
    if (worktree.worktreeId && worktreeId !== worktree.worktreeId) throw new Error("The original worktree was replaced by another checkout.");
    return { path, repositoryId, worktreeId, branch: await getCurrentBranch(path) };
  }
  // A move preserves Git's administrative directory, even if its branch changed.
  const candidates = await listWorktrees(parent);
  if (worktree.worktreeId) {
    for (const candidate of candidates) {
      if (candidate.isMain || !(await workingDirectoryExists(candidate.path))) continue;
      if (await getCheckoutIdentity(candidate.path) === worktree.worktreeId && await repositoryIdentity(candidate.path) === repositoryId) {
        return { path: candidate.path, repositoryId, worktreeId: worktree.worktreeId, branch: candidate.branch };
      }
    }
  }
  return { path: parent, repositoryId, branch: await getCurrentBranch(parent) };
}

/** Identify `target` as a linked worktree of `current`'s repository. Spec: cli-worktrees.md#agent-driven-worktree-move. */
export async function inspectWorktreeMoveTarget(current: string, target: string): Promise<{
  path: string;
  repositoryId: string;
  worktreeId: string;
  branch: string;
}> {
  if (!(await workingDirectoryExists(current))) throw new Error(`The thread's checkout ${current} is not on this machine.`);
  if (!(await workingDirectoryExists(target))) throw new Error(`Not a directory: ${target}`);
  const notWorktree = new Error(`${target} is not a linked worktree of the thread's repository.`);
  if ((await runGit(target, ["rev-parse", "--is-inside-work-tree"], { allowNonZeroExit: true })).exitCode !== 0) throw notWorktree;
  const worktreeId = await getCheckoutIdentity(target);
  // Git's own listing gives the path discovery will report, and proves the repository matches.
  for (const candidate of await listWorktrees(current)) {
    if (candidate.isMain || await getCheckoutIdentity(candidate.path) !== worktreeId) continue;
    if (!candidate.branch) throw new Error(`${candidate.path} has a detached HEAD. Check out a branch there first.`);
    return { path: candidate.path, repositoryId: await repositoryIdentity(candidate.path), worktreeId, branch: candidate.branch };
  }
  throw notWorktree;
}

export interface WorktreeInfo {
  path: string;
  /** Checked-out branch (short name), or null when detached/bare. */
  branch: string | null;
  /** The main working tree (the repo checkout itself, always listed first). */
  isMain: boolean;
  /** Set when `git worktree lock` protects it. */
  locked?: true;
}

/** Parse `git worktree list --porcelain` output; paths come back native. */
export function parseWorktreeList(porcelain: string): WorktreeInfo[] {
  const worktrees: WorktreeInfo[] = [];
  let current: { path?: string; branch: string | null; locked?: true } = { branch: null };

  const flush = () => {
    if (current.path !== undefined) {
      worktrees.push({
        path: current.path,
        branch: current.branch,
        isMain: worktrees.length === 0,
        ...(current.locked && { locked: true as const }),
      });
    }
    current = { branch: null };
  };

  // Git prints LF on Windows too; a `\r` belongs to the path.
  for (const line of porcelain.split("\n")) {
    if (line.trim().length === 0) {
      flush();
      continue;
    }
    if (line.startsWith("worktree ")) {
      current.path = nativeGitPath(line.slice("worktree ".length));
    } else if (line === "locked" || line.startsWith("locked ")) {
      current.locked = true;
    } else if (line.startsWith("branch ")) {
      const ref = line.slice("branch ".length);
      current.branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
    }
  }
  flush();

  return worktrees;
}

/** Every worktree Git has registered for the repo at `parentPath`, the main checkout first, folders gone or not. */
async function registeredWorktrees(parentPath: string): Promise<WorktreeInfo[]> {
  return parseWorktreeList((await runGit(parentPath, ["worktree", "list", "--porcelain"])).stdout);
}

/** Worktrees of the repo at `parentPath` (including the main checkout) whose directory exists on this machine. */
export async function listWorktrees(parentPath: string): Promise<WorktreeInfo[]> {
  const worktrees = await registeredWorktrees(parentPath);
  const present = await Promise.all(worktrees.map((wt) => workingDirectoryExists(wt.path)));
  return worktrees.filter((_, index) => present[index]);
}

/**
 * Default on-disk location for Convoy-created worktrees: a sibling folder
 * `<repo>-worktrees/<branch>` next to the parent repo (v2 config will make
 * this overridable).
 */
export function buildDefaultWorktreePath(parentPath: string, branch: string): string {
  const container = `${basename(parentPath)}-worktrees`;
  const dirName = branch.replace(/\//g, "-");
  return join(dirname(parentPath), container, dirName);
}

export interface CreateWorktreeInput {
  parentPath: string;
  branch: string;
  baseRef?: string;
  startFromOrigin?: boolean;
  /** Extra environment for the fetch: a Space's run context, which its credential helper sends (OS-2687). */
  fetchEnv?: Record<string, string>;
  /** A team Space, whose GitHub login is Convoy's own. */
  team?: boolean;
}

export interface CreateWorktreeResult {
  path: string;
  /** True when an existing worktree for this branch was reused. */
  reused: boolean;
  /** The ref the new branch was based on (absent when reused/attached). */
  baseRef?: string;
}

const FETCH_TIMEOUT_MS = 120_000;
const NO_ACCESS = /could not read (?:Username|Password)|Authentication failed|authentication failures|Permission denied \(|returned error: 40[13]\b|repository .*not found|don't have permission to view it/i;
// All but the first are the resolver's own words, which an SSH proxy prints alone.
const UNKNOWN_HOST = /could(?: not|n't) resolve (?:host|proxy)|name or service not known|nodename nor servname|failure in name resolution|no address associated with hostname/i;
const UNREACHABLE = /ssh: connect to host|failed to connect|couldn't connect|connection (?:time(?:d )?out|refused)|operation timed out|network is unreachable|no route to host/i;
const DROPPED = /connection (?:to \S+ )?(?:was )?(?:reset|closed|aborted)|empty reply from server|transfer closed|unexpected disconnect|broken pipe|not closed cleanly|SSL_ERROR_SYSCALL|unexpected eof while reading|non-properly terminated|error in the pull function|closed abruptly/i;
// curl 28 is its timeout. No pattern here matches text a URL can hold, such as a repository named "timeout".
const TIMED_OUT = /timed out|connection time-?out|curl 28\b/i;
const SERVER_ERROR = /returned error: 5\d\d\b/i;
// These also end in a dropped connection, but a second try would meet the same answer.
const ANSWERED = [NO_ACCESS, TIMED_OUT, SERVER_ERROR, UNKNOWN_HOST, /connection refused|network is unreachable|no route to host/i];

/** The remote was there and the connection broke, so a second try may work. Spec: docs/specs/cli-worktrees.md#why-the-fetch-failed */
function isDroppedConnection(error: unknown): boolean {
  return error instanceof GitCommandError && !error.timedOut && DROPPED.test(error.stderr) && !ANSWERED.some((cause) => cause.test(error.stderr));
}

/**
 * The failed fetch as title, advice and git's own words, one per line: the failure card's format. An unknown cause
 * stays as it is. Spec: docs/specs/cli-worktrees.md#why-the-fetch-failed
 */
function explainFetchError(error: GitCommandError, githubApp: boolean): GitCommandError {
  const explain = (title: string, advice: string, line?: string) =>
    new GitCommandError([title, advice, ...(line ? [line] : []), error.message].join("\n"), error.gitArgs, error.exitCode, error.stderr, error.timedOut);
  if (error.timedOut) return explain("Fetching the base branch timed out", `Git ran past its ${FETCH_TIMEOUT_MS / 60_000}-minute limit. Retry.`);
  const lines = error.stderr.split("\n").map((line) => line.trim());
  // Over SSH every cause ends in this same `fatal:` line; the one that tells them apart is above it.
  const above = (line: string) => error.message === "fatal: Could not read from remote repository." ? line : undefined;
  const refused = lines.find((line) => NO_ACCESS.test(line));
  if (refused) {
    return explain("Git has no access to the remote", githubApp
      ? "Check this repository's GitHub connection in the project's Integrations settings, then Retry."
      : "Sign in to Git on this thread's machine with an account that can read this repository, then Retry.", above(refused));
  }
  const unreachable = SERVER_ERROR.test(error.stderr) ? undefined : lines.find((line) => [UNKNOWN_HOST, UNREACHABLE, TIMED_OUT, DROPPED].some((cause) => cause.test(line)));
  return unreachable ? explain("Git couldn't reach the remote", "Check the network connection on this thread's machine, then Retry.", above(unreachable)) : error;
}

/**
* Create (or idempotently reuse) a worktree for `branch`.
*
* - A worktree already on `branch` is reused as-is (retry path).
* - An existing local branch without one gets a worktree attached (`baseRef` ignored).
* - Otherwise a new branch is created from `baseRef` (default: the repo's default branch,
*   falling back to HEAD), optionally after fetching so the base is `origin/<baseRef>`.
*
* The v2 seam: custom create commands will replace this body based on local CLI config.
*/
export async function createWorktree(input: CreateWorktreeInput): Promise<CreateWorktreeResult> {
  const { parentPath, branch } = input;

  const registered = await registeredWorktrees(parentPath);
  const present = await Promise.all(registered.map((wt) => workingDirectoryExists(wt.path)));
  const existing = registered.filter((_, index) => present[index]);
  const match = existing.find((wt) => !wt.isMain && wt.branch === branch);
  if (match) {
    // Moved by hand, Git still lists its old place, which may be anyone's by now, or another branch's.
    if (!(await isWorktreeOf(match.path, parentPath)) || await getCurrentBranch(match.path) !== branch) {
      throw new GitCommandError(`The folder of branch ${branch} is no worktree of this repository any more: ${match.path}`, ["worktree", "add"], null, "");
    }
    return { path: match.path, reused: true };
  }

  const targetPath = buildDefaultWorktreePath(parentPath, branch);
  // Git lists resolved links and on-disk case, as realpath does: the server keys entries by that string.
  const occupied = await realpath(targetPath).catch(() => undefined);
  if (occupied && existing.some((wt) => wt.path === occupied)) {
    throw new GitCommandError(`Worktree directory already exists on another branch: ${targetPath}`, ["worktree", "add"], null, "");
  }
  await mkdir(dirname(targetPath), { recursive: true });
  // A registration of this very path whose folder is gone (an interrupted removal) blocks `worktree add`; `-f`
  // overrides only that one, unless it is locked. Other missing registrations stay git's to repair.
  const stale = registered.find((worktree, index) => !present[index] && worktree.path === targetPath && !worktree.locked);
  const force = stale ? ["-f"] : [];

  if (await branchExists(parentPath, branch)) {
    await runGit(parentPath, ["worktree", "add", ...force, targetPath, branch]);
    return { path: await realpath(targetPath), reused: false };
  }

  let baseRef = input.baseRef ?? (await getDefaultBranch(parentPath)) ?? "HEAD";
  if (input.startFromOrigin && baseRef !== "HEAD") {
    // No one answers a prompt on a worker: a missing login fails the fetch, and so the thread start.
    // Agents often send `origin/main`; the fetch needs the remote's branch name.
    baseRef = baseRef.replace(/^origin\//, "");
    const tracking = `refs/remotes/origin/${baseRef}`;
    const [known, repository] = await Promise.all([revParse(parentPath, tracking), getCheckoutIdentity(parentPath).catch(() => undefined)]);
    // A submodule git can't reach would fail the fetch after the base branch arrived.
    const fetchBase = () => runGit(parentPath, ["fetch", "--no-recurse-submodules", "origin", baseRef], {
      timeoutMs: FETCH_TIMEOUT_MS,
      // LC_ALL: git translates its errors, and both the checks below and the web's failure card read them.
      env: { GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", ...input.fetchEnv },
    });
    try {
      await fetchBase().catch((error: unknown) => {
        if (!isDroppedConnection(error)) throw error;
        return fetchBase();
      });
    } catch (error) {
      if (!(error instanceof GitCommandError)) throw error;
      // Deleted on the remote: forget origin's branch, so the composer stops offering it. Spec: cli-worktrees.md#a-deleted-base-branch
      if (error.stderr.includes(`couldn't find remote ref ${baseRef}`)) {
        // Another repository may have taken the folder's place during the fetch, or another fetch brought the branch back.
        if (known && repository && await getCheckoutIdentity(parentPath).catch(() => undefined) === repository) {
          await runGit(parentPath, ["update-ref", "--no-deref", "-d", tracking, known]).catch(() => undefined);
        }
        throw error;
      }
      const githubApp = input.team === true && /\bgithub\.com\b/i.test((await getGitRemoteUrl(parentPath)) ?? "");
      throw explainFetchError(error, githubApp);
    }
    baseRef = `origin/${baseRef}`;
  } else if (!(await revParse(parentPath, `${baseRef}^{commit}`)) && (await revParse(parentPath, `refs/remotes/origin/${baseRef}^{commit}`))) {
    // The composer also lists branches that are only on origin; git doesn't look there for a bare name.
    baseRef = `origin/${baseRef}`;
  }

  await runGit(parentPath, ["worktree", "add", ...force, targetPath, "-b", branch, baseRef]);
  return { path: await realpath(targetPath), reused: false, baseRef };
}

/**
 * Remove a worktree. Refuses when the worktree has uncommitted changes —
 * surfacing the error instead of forcing is deliberate (destructive op).
 */
export async function removeWorktree(input: { parentPath: string; worktreePath: string; force?: boolean }): Promise<void> {
  const dirty = !input.force && await isWorkingTreeDirty(input.worktreePath).catch(() => false);
  if (dirty) {
    throw new GitCommandError("Worktree has uncommitted changes", ["worktree", "remove"], null, "");
  }

  // Deleting an installed node_modules can take minutes; a kill mid-delete leaves a half-removed tree.
  try {
    await runGit(input.parentPath, ["worktree", "remove", ...(input.force ? ["--force"] : []), input.worktreePath], { timeoutMs: 10 * 60_000 });
  } catch (error) {
    // Windows keeps a folder another process has open after Git deleted its files and unregistered it. Spec: cli-windows.md#worktrees.
    const requested = resolve(input.worktreePath);
    const spellings = new Set([requested, canonicalPath(requested)].map(samePathKey));
    const listed = (await registeredWorktrees(input.parentPath)).some((wt) => spellings.has(samePathKey(wt.path)));
    if (listed || !(await isEmptyOrMissing(requested))) throw error;
  }
}

// Windows paths ignore case; Git and canonicalPath agree on everything else.
const samePathKey = (path: string) => process.platform === "win32" ? path.toLowerCase() : path;

/** True for an empty real folder or nothing; a link is never Git's leftover. */
async function isEmptyOrMissing(path: string): Promise<boolean> {
  try {
    if (!(await lstat(path)).isDirectory()) return false;
    return (await readdir(path)).length === 0;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return true;
    throw error;
  }
}

/** Where cleanup keeps a removed worktree's uncommitted changes, until its branch's worktree comes back. Shared by all worktrees. */
export function savedChangesRef(branch: string): string {
  return `refs/convoy/cleanup/${branch}`;
}

async function revParse(cwd: string, ref: string): Promise<string | null> {
  const result = await runGit(cwd, ["rev-parse", "--verify", "--quiet", ref], { allowNonZeroExit: true });
  return result.exitCode === 0 ? result.stdout.trim() : null;
}

/** A changed file's size; null when it can't be read (a name that isn't UTF-8 arrives mangled). */
async function fileSize(path: string, deleted: boolean): Promise<number | null> {
  try {
    return (await lstat(path)).size;
  } catch (error) {
    return deleted && error instanceof Error && "code" in error && error.code === "ENOENT" ? 0 : null;
  }
}

/** The working tree as a tree object: the real index, so staged and force-added files count, plus every change on disk. */
async function snapshotTree(path: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "convoy-cleanup-index-"));
  const env = { GIT_INDEX_FILE: join(dir, "index") };
  try {
    const real = (await runGit(path, ["rev-parse", "--path-format=absolute", "--git-path", "index"])).stdout.trim();
    await copyFile(real, env.GIT_INDEX_FILE).catch(() => runGit(path, ["read-tree", "HEAD"], { env }));
    await runGit(path, ["add", "-A", "--", ":/"], { env, timeoutMs: CAPTURE_TIMEOUT_MS });
    return (await runGit(path, ["write-tree"], { env })).stdout.trim();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** What cleanup saved: the commit at `savedChangesRef` (null when clean) and the checkout's tree at that moment. */
export type WorktreeSave = { saved: string | null; tree: string };
export type SaveWorktreeResult = WorktreeSave | { tooLargeBytes: number } | { kept: string };

const HIDDEN = "git is told to hide changes to some of its files";

/** `assume-unchanged`, `skip-worktree` or sparse checkout: status doesn't show edits to these files. */
async function hidesChanges(path: string): Promise<boolean> {
  const flags = await runGit(path, ["ls-files", "-v", "-z"], { timeoutMs: CAPTURE_TIMEOUT_MS });
  return flags.stdout.split("\0").some((entry) => /^[a-z]|^S /.test(entry));
}

/**
 * Removal would take a submodule's commits: its repository is in the worktree's own git folder (kept there after
 * deinit too), or, for a gitlink committed over a clone, in the checkout. An unreadable folder counts as one.
 */
async function holdsSubmoduleRepositories(path: string): Promise<boolean> {
  const modules = nativeGitPath((await runGit(path, ["rev-parse", "--path-format=absolute", "--git-path", "modules"])).stdout);
  const entries = await readdir(modules).catch((error: NodeJS.ErrnoException) => (error.code === "ENOENT" ? [] : null));
  if (entries === null || entries.length > 0) return true;
  const staged = await runGit(path, ["ls-files", "--stage", "-z"], { timeoutMs: CAPTURE_TIMEOUT_MS });
  const gitlinks = staged.stdout.split("\0").filter((entry) => entry.startsWith("160000 ")).map((entry) => entry.slice(entry.indexOf("\t") + 1));
  for (const gitlink of gitlinks) if ((await lstat(join(path, gitlink, ".git")).catch(() => null)) !== null) return true;
  return false;
}

/**
 * Whether the snapshot can hold this checkout whole, and its changed files' size, measured before anything is
 * staged. `kept` says why it can't.
 */
async function inspectCheckout(path: string, parentPath: string, branch: string): Promise<{ kept: string } | { bytes: number; clean: boolean }> {
  // Git's own list proves the folder is this parent's linked worktree, not a clone that took its place.
  const listed = (await listWorktrees(parentPath)).find((worktree) => !worktree.isMain && worktree.path === path);
  if (!listed) return { kept: "the folder is not a worktree of the planned repository" };
  if (listed.locked) return { kept: "the worktree is locked" };
  if (listed.branch !== branch) return { kept: "its checkout is no longer on the thread's branch" };
  if (await hidesChanges(path)) return { kept: HIDDEN };
  if (await holdsSubmoduleRepositories(path)) return { kept: "it holds a submodule's repository" };
  const status = await runGit(path, ["status", "--porcelain=v2", "-z", "--untracked-files=all", "--ignore-submodules=none"], { timeoutMs: CAPTURE_TIMEOUT_MS });
  const entries = status.stdout.split("\0");
  let bytes = 0;
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!;
    let size: number | null = 0;
    if (entry.startsWith("u ")) return { kept: "it has unmerged files" };
    if (entry.startsWith("? ")) {
      // With --untracked-files=all only a nested repository is listed as a folder.
      if (entry.endsWith("/")) return { kept: "a nested repository has changes" };
      size = await fileSize(join(path, entry.slice(2)), false);
    } else if (entry.startsWith("1 ") || entry.startsWith("2 ")) {
      const fields = entry.split(" ");
      const xy = fields[1]!;
      if (fields[2] !== "N...") return { kept: "a nested repository has changes" };
      // Staged, then changed again on disk: the staged version would be lost.
      if (xy[0] !== "." && xy[1] !== ".") return { kept: "it has staged changes that differ from its files" };
      size = await fileSize(join(path, fields.slice(entry.startsWith("1 ") ? 8 : 9).join(" ")), xy.includes("D"));
      if (entry.startsWith("2 ")) index++;
    }
    if (size === null) return { kept: "the size of some changed files can't be read" };
    bytes += size;
  }
  return { bytes, clean: status.stdout === "" };
}

/**
 * Cleanup, before removing a worktree: its uncommitted changes, untracked files included, become a commit at
 * `savedChangesRef`; the branch and its commits stay. `kept` says why the worktree must stay. Spec: cli-worktrees.md#automatic-cleanup.
 */
export async function saveWorktreeChanges(path: string, input: { parentPath: string; branch: string; maxBytes: number }): Promise<SaveWorktreeResult> {
  const inspected = await inspectCheckout(path, input.parentPath, input.branch);
  if ("kept" in inspected) return inspected;
  if (inspected.bytes > input.maxBytes) return { tooLargeBytes: inspected.bytes };
  const ref = savedChangesRef(input.branch);
  const previous = await revParse(path, `${ref}^{commit}`);
  if (previous) {
    // A save whose removal never happened is reused while the files still match it.
    const tree = await snapshotTree(path);
    const matches = tree === (await revParse(path, `${previous}^{tree}`)) && (await revParse(path, `${previous}^`)) === (await revParse(path, "HEAD"));
    return matches ? { saved: previous, tree } : { kept: "changes saved earlier were never restored" };
  }
  const tree = await snapshotTree(path);
  if (tree === (await revParse(path, "HEAD^{tree}"))) return { saved: null, tree };
  // Files written since the inspection were never measured or checked.
  if (inspected.clean) return { kept: "it changed during cleanup" };
  const message = `convoy cleanup: uncommitted changes of ${input.branch}`;
  const commit = (await runGit(path, [...IDENT_ARGS, "commit-tree", tree, "-p", "HEAD", "-m", message])).stdout.trim();
  // An empty old value: never overwrite a save that is still waiting.
  await runGit(path, ["update-ref", ref, commit, ""]);
  return { saved: commit, tree };
}

/** Right before removal: still savable whole, nothing changed since the save, and no other run restored it. */
export async function worktreeMatchesSave(path: string, input: { parentPath: string; branch: string }, save: WorktreeSave): Promise<boolean> {
  if ("kept" in (await inspectCheckout(path, input.parentPath, input.branch))) return false;
  if ((await revParse(path, `${savedChangesRef(input.branch)}^{commit}`)) !== save.saved) return false;
  return (await snapshotTree(path)) === save.tree;
}

/** Drop a save the worktree no longer needs: only this exact commit, never a newer one. */
export async function dropSavedChanges(parentPath: string, branch: string, commit: string): Promise<void> {
  await runGit(parentPath, ["update-ref", "-d", savedChangesRef(branch), commit], { allowNonZeroExit: true });
}

export type RestoreWorktreeResult = "restored" | "none" | { kept: string };

/**
 * A branch's worktree is back: put the changes saved at `savedChangesRef` in it, uncommitted. Only into a checkout
 * that is clean at the commit they were saved on; otherwise the ref stays and `kept` says why.
 */
export async function restoreSavedChanges(path: string, branch: string): Promise<RestoreWorktreeResult> {
  const ref = savedChangesRef(branch);
  const saved = await revParse(path, `${ref}^{commit}`);
  if (!saved) return "none";
  // Edits git hides wouldn't show as "other changes", and restoring would overwrite them.
  if (await hidesChanges(path)) return { kept: HIDDEN };
  const savedTree = await revParse(path, `${saved}^{tree}`);
  const current = await snapshotTree(path);
  if (current !== savedTree) {
    if ((await revParse(path, "HEAD")) !== (await revParse(path, `${saved}^`))) return { kept: "the branch moved since they were saved" };
    if (current !== (await revParse(path, "HEAD^{tree}"))) return { kept: "the worktree already had other changes" };
    await runGit(path, ["restore", "--no-recurse-submodules", `--source=${saved}`, "--worktree", "--", ":/"], { timeoutMs: CAPTURE_TIMEOUT_MS });
    // A file that was staged when saved but is ignored now goes back in the index, or the next cleanup would drop it.
    const added = (await runGit(path, ["diff", "--name-only", "-z", "--diff-filter=A", "HEAD", saved])).stdout.split("\0").filter(Boolean);
    const ignored = added.length > 0
      ? (await runGit(path, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", ...added])).stdout.split("\0").filter(Boolean)
      : [];
    if (ignored.length > 0) await runGit(path, ["add", "-f", "--intent-to-add", "--", ...ignored]);
  }
  // Drop the ref only once the checkout provably holds what was saved.
  if ((await snapshotTree(path)) !== savedTree) return { kept: "they couldn't be restored exactly" };
  await runGit(path, ["update-ref", "-d", ref, saved]);
  return "restored";
}
