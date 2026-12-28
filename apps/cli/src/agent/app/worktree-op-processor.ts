import chalk from "chalk";
import { worktreesBeingRemoved } from "./worktree-setup.js";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";
import type { ConvoyClient } from "../../lib/config/convex-client.js";
import { getContentType } from "../../lib/content-type.js";
import { uploadToStorage } from "../../lib/storage-upload.js";
import {
  describeRepositories,
  diffBetweenRefs,
  diffWorkingTree,
  findBranchFork,
  getDefaultBranch,
  isRepositoryRoot,
  listBranchRefs,
  listCommits,
  listWorktrees,
  mapLimited,
  readCommitPatch,
  readHeadCommit,
  readFileAtRef,
  readWorkingFile,
  readWorkingFileBytes,
  removeWorktree,
  revertToCheckpoint,
  revertWorkingFile,
  revertWorkingTree,
  searchWorkspaceFiles,
  isProjectCheckout,
  listRepositoryPaths,
  repoRelativePath,
  type BranchRef,
} from "../../lib/git/index.js";

export type PendingWorktreeOp = FunctionReturnType<typeof api.cli.worktreeOps.listPending>[number];

/** Ref item shape stored in a rescan op's resultJson (`{ refs: [...] }`). */
export interface WorktreeOpRef {
  name: string;
  isCurrent: boolean;
  remoteOnly: boolean;
  /** Local commits not on `origin/<name>` (OS-2992). */
  ahead?: number;
  /** The branch a new worktree without a base starts from. */
  isDefault?: boolean;
  /** A local branch `origin/<name>` also exists for; a team Space lists only those and remote-only ones. */
  onOrigin?: true;
}

/** `isFolder`: the caller knows these are the project's own folders, so one without a `.git` is no repository, and has no worktrees. */
export type ScanOptions = { isFolder?: boolean };

export interface WorktreeOpProcessor {
  /** Fulfill newly observed pending ops (deduped per op id). */
  enqueue(ops: PendingWorktreeOp[]): void;
  /** Take no new op and wait for the running ones, and for branches being sent again. */
  drain(): Promise<void>;
  /** Scan the given repo paths and sync their worktrees to the profile; false when a path failed to scan. */
  scanAndSync(parentPaths: string[], options?: ScanOptions): Promise<boolean>;
  /** Answers the path's last rescan again with its current branches; an older server refuses. */
  resendBranches(path: string): Promise<void>;
  /** A configured folder's repos by relative path ([] for a single-repo folder); syncs them in the background, or first with `published`, which throws when that fails. Throws when the folder can't be scanned. */
  syncRepos(folder: string, options?: { published?: boolean }): Promise<string[]>;
}

/**
 * Collapse `origin/x` remote refs onto local `x` refs: local branches keep
 * their name, remote-only branches surface once with `remoteOnly: true`.
 */
export function dedupeBranchRefs(refs: BranchRef[], defaultBranch?: string | null): WorktreeOpRef[] {
  const localNames = new Set(refs.filter((ref) => !ref.isRemote).map((ref) => ref.name));
  const originNames = new Set(refs.filter((ref) => ref.isRemote).map((ref) => ref.name.slice("origin/".length)));
  const seen = new Set<string>();
  const deduped: WorktreeOpRef[] = [];

  for (const ref of refs) {
    const name = ref.isRemote ? ref.name.slice("origin/".length) : ref.name;
    if (seen.has(name) || (ref.isRemote && localNames.has(name))) {
      continue;
    }
    seen.add(name);
    deduped.push({
      name,
      isCurrent: ref.isCurrent,
      remoteOnly: ref.isRemote,
      ...(ref.ahead !== undefined ? { ahead: ref.ahead } : {}),
      ...(name === defaultBranch ? { isDefault: true } : {}),
      ...(!ref.isRemote && originNames.has(name) ? { onOrigin: true as const } : {}),
    });
  }

  return deduped;
}

type Outcome = { resultJson?: string; error?: string; storageId?: Id<"_storage"> };
/** Outcomes Convoy doesn't have yet, by op id. Kept across sessions: an op may come back in the next one. */
const unreported = new Map<string, Outcome>();
const changesFiles = (kind: string) => kind === "remove" || kind.startsWith("revert");

/**
 * Fulfills web-enqueued worktree ops (rescan refs, remove worktree) and keeps
 * the profile's worktree path entries in sync with disk.
 */
export function createWorktreeOpProcessor(client: ConvoyClient, sessionId: string, profileId: string, folders: readonly string[] = [], onReportFailed: () => void = () => {}, folderProblem?: () => string | undefined): WorktreeOpProcessor {
  const typedSessionId = sessionId as Id<"cliSessions">;
  const typedProfileId = profileId as Id<"cliProfiles">;
  const inFlightOps = new Map<string, Promise<void>>();
  const resends = new Set<Promise<void>>();
  let draining = false;

  async function scanAndSync(parentPaths: string[], options?: ScanOptions): Promise<boolean> {
    // Another folder in the project's place has other worktrees.
    if (folderProblem?.()) return false;
    const scans = await Promise.all(
      parentPaths.map(async (parentPath) => {
        try {
          return { parentPath, worktrees: await listWorktrees(parentPath) };
        } catch {
          if (options?.isFolder && !(await isRepositoryRoot(parentPath).catch(() => true))) return { parentPath, worktrees: [] };
          // Not a git repo, or a transient git failure — exclude the path
          // from the scan entirely so its synced entries are never pruned
          // on bad data.
          return null;
        }
      })
    );

    const successful = scans.filter((scan): scan is NonNullable<(typeof scans)[number]> => scan !== null);
    if (successful.length === 0) {
      return parentPaths.length === 0;
    }

    await client.mutation(api.cli.worktrees.sync, {
      profileId: typedProfileId,
      sessionId: typedSessionId,
      scannedParentPaths: successful.map((scan) => scan.parentPath),
      worktrees: await mapLimited(
        successful.flatMap((scan) =>
          scan.worktrees
            // A worktree cleanup is removing stays off the profile, even when this scan started before it.
            .filter((wt) => !wt.isMain && wt.branch !== null && !worktreesBeingRemoved.has(wt.path))
            .map((wt) => ({ parentPath: scan.parentPath, wt }))
        ),
        async ({ parentPath, wt }) => ({
          parentPath,
          path: wt.path,
          branch: wt.branch as string,
          lastCommit: await readHeadCommit(wt.path).catch(() => undefined),
        })
      ),
    });
    return successful.length === parentPaths.length;
  }

  // Per folder: the list last sent and the list whose worktrees were last fully scanned, each with its own
  // chain, so publishes never overlap and scans land in order.
  const sentRepos = new Map<string, string>();
  const scannedRepos = new Map<string, string>();
  // Bumped per publish: a list sent again after a change is a new generation, though its content matches.
  const sentGeneration = new Map<string, number>();
  const publishes = new Map<string, Promise<void>>();
  const scans = new Map<string, Promise<void>>();
  async function publishRepos(folder: string, paths: string[]): Promise<void> {
    const repos = (await describeRepositories(folder, paths)).map(({ path, relativePath, gitRemoteUrl, branch }) => ({ path, relativePath, gitRemoteUrl, branch }));
    const key = JSON.stringify(repos);
    if (sentRepos.get(folder) !== key) {
      await client.mutation(api.cli.profiles.syncRepos, { profileId: typedProfileId, sessionId: typedSessionId, path: folder, repos });
      sentRepos.set(folder, key);
      sentGeneration.set(folder, (sentGeneration.get(folder) ?? 0) + 1);
      // The server drops a removed repo's worktrees, so a list seen before is scanned again.
      scannedRepos.delete(folder);
    }
    // Repos are worktree parents (cli-multi-repo-projects.md#picking-a-repo): a new list gets their worktrees
    // listed, off the publish chain so a run waiting on the list doesn't wait on it; a failed scan retries.
    if (paths.length === 0 || scannedRepos.get(folder) === key) return;
    const generation = sentGeneration.get(folder);
    const scan = (scans.get(folder) ?? Promise.resolve()).then(async () => {
      if (scannedRepos.get(folder) === key || sentGeneration.get(folder) !== generation) return;
      // A scan that finished after a newer publish marks nothing.
      if (await scanAndSync(paths) && sentGeneration.get(folder) === generation) scannedRepos.set(folder, key);
    }).catch((error: unknown) => {
      console.error(chalk.yellow(`[Repos] Worktree scan failed for ${folder}: ${error instanceof Error ? error.message : String(error)}`));
    });
    scans.set(folder, scan);
  }
  /** Spec: docs/specs/cli-multi-repo-projects.md#when-it-runs. The local scan answers; git and the server run behind it. */
  async function syncRepos(folder: string, options?: { published?: boolean }): Promise<string[]> {
    const found = await listRepositoryPaths(folder);
    const paths = found.length === 1 && found[0] === folder ? [] : found;
    const next = (publishes.get(folder) ?? Promise.resolve()).then(() => publishRepos(folder, paths));
    publishes.set(folder, next.catch((error: unknown) => {
      console.error(chalk.yellow(`[Repos] Sync failed for ${folder}: ${error instanceof Error ? error.message : String(error)}`));
    }));
    if (options?.published) await next;
    return paths.map((path) => repoRelativePath(folder, path));
  }

  async function completeOp(opId: PendingWorktreeOp["_id"], outcome: Outcome): Promise<void> {
    unreported.set(opId, outcome);
    await client.mutation(api.cli.worktreeOps.complete, {
      opId,
      sessionId: typedSessionId,
      ...outcome,
    });
    unreported.delete(opId);
  }

  // Per path, the web's last rescan: a composer that is still open keeps reading its answer.
  const lastRescans = new Map<string, { op: PendingWorktreeOp; answered: Promise<void> }>();
  function answerRescan(op: PendingWorktreeOp): Promise<void> {
    const answered = handleRescan(op);
    lastRescans.set(op.path, { op, answered });
    return answered;
  }
  function resendBranches(path: string): Promise<void> {
    const resend = sendBranchesAgain(path).finally(() => resends.delete(resend));
    resends.add(resend);
    return resend;
  }
  async function sendBranchesAgain(path: string): Promise<void> {
    // An answer still on its way may hold the old list, so the new one goes after it.
    await lastRescans.get(path)?.answered.catch(() => undefined);
    const last = lastRescans.get(path);
    // Unlike in `handleOp`, nothing checked this folder since the rescan, and nothing asks for a refused answer again.
    if (!last || folderProblem?.() || !(await isProjectCheckout(folders, last.op.path, last.op.parentPath))) return;
    await answerRescan(last.op).finally(() => unreported.delete(last.op._id));
  }

  async function handleRescan(op: PendingWorktreeOp): Promise<void> {
    const [branchRefs, defaultBranch] = await Promise.all([listBranchRefs(op.path), getDefaultBranch(op.path)]);
    const refs = dedupeBranchRefs(branchRefs, defaultBranch);
    await scanAndSync([op.path]);
    await completeOp(op._id, { resultJson: JSON.stringify({ refs }) });
  }

  async function handleRemove(op: PendingWorktreeOp): Promise<void> {
    if (!op.parentPath) {
      await completeOp(op._id, { error: "Missing parent repository path" });
      return;
    }
    await removeWorktree({ parentPath: op.parentPath, worktreePath: op.path });
    await scanAndSync([op.parentPath]);
    await completeOp(op._id, {});
  }

  // File ops (OS-1143): read a file / one-file patch from checkpoint refs.
  // Checkpoint refs are shared across worktrees of the same repo, so running
  // git in the op's path entry works regardless of where the run executed.
  // Without postRef the file is read from disk (OS-2041).
  async function handleReadFile(op: PendingWorktreeOp): Promise<void> {
    if (!op.filePath) {
      await completeOp(op._id, { error: "Missing file path" });
      return;
    }
    const result = op.postRef
      ? await readFileAtRef(op.path, op.postRef, op.filePath)
      : await readWorkingFile(op.path, op.filePath);
    await completeOp(op._id, { resultJson: JSON.stringify(result) });
  }

  // Download (OS-2050): the bytes go to file storage, the op carries the id.
  async function handleDownloadFile(op: PendingWorktreeOp): Promise<void> {
    if (!op.filePath) {
      await completeOp(op._id, { error: "Missing file path" });
      return;
    }
    const bytes = await readWorkingFileBytes(op.path, op.filePath);
    const uploadUrl = await client.mutation(api.cli.worktreeOps.generateUploadUrl, { opId: op._id, sessionId: typedSessionId });
    const storageId = await uploadToStorage(uploadUrl, bytes, getContentType(op.filePath));
    await completeOp(op._id, { storageId });
  }

  // No filePath → whole-run diff (the sidebar viewer renders all files).
  async function handleDiffFile(op: PendingWorktreeOp): Promise<void> {
    if (!op.preRef || !op.postRef) {
      await completeOp(op._id, { error: "Missing checkpoint refs" });
      return;
    }
    const result = await diffBetweenRefs(op.path, op.preRef, op.postRef, op.filePath);
    await completeOp(op._id, { resultJson: JSON.stringify(result) });
  }

  // Composer @-file mentions (OS-1144): search the workspace file index.
  async function handleSearchFiles(op: PendingWorktreeOp): Promise<void> {
    if (op.query === undefined) {
      await completeOp(op._id, { error: "Missing search query" });
      return;
    }
    const files = await searchWorkspaceFiles(op.path, op.query);
    await completeOp(op._id, { resultJson: JSON.stringify({ files }) });
  }

  // Worktree changes view (OS-2036): the uncommitted working tree as one patch; "vs main" diffs from the fork point (OS-2596).
  async function handleWorktreeChanges(op: PendingWorktreeOp): Promise<void> {
    const fork = op.scope === "branch" ? await findBranchFork(op.path) : undefined;
    if (op.scope === "branch" && !fork) {
      await completeOp(op._id, { error: "No default branch to compare with" });
      return;
    }
    const result = await diffWorkingTree(op.path, fork?.hash);
    await completeOp(op._id, { resultJson: JSON.stringify(result) });
  }

  // Commit history (OS-2534): one page of `git log`, and one commit's patch in postRef.
  async function handleGitLog(op: PendingWorktreeOp): Promise<void> {
    const page = await listCommits(op.path, op.cursor, { scope: op.scope });
    await completeOp(op._id, { resultJson: JSON.stringify(page) });
  }

  async function handleCommitPatch(op: PendingWorktreeOp): Promise<void> {
    if (!op.postRef) {
      await completeOp(op._id, { error: "Missing commit hash" });
      return;
    }
    const result = await readCommitPatch(op.path, op.postRef);
    await completeOp(op._id, { resultJson: JSON.stringify(result) });
  }

  // Worktree changes view (OS-2043): discard one file's uncommitted changes.
  async function handleRevertWorkingFile(op: PendingWorktreeOp): Promise<void> {
    if (!op.filePath) {
      await completeOp(op._id, { error: "Missing file path" });
      return;
    }
    await revertWorkingFile(op.path, op.filePath);
    await completeOp(op._id, {});
  }

  // Revert all (OS-2234): only the files the user saw when confirming.
  async function handleRevertWorkingTree(op: PendingWorktreeOp): Promise<void> {
    if (!op.filePaths?.length) {
      await completeOp(op._id, { error: "Missing file paths" });
      return;
    }
    await revertWorkingTree(op.path, op.filePaths);
    await completeOp(op._id, {});
  }

  async function handleRevertRun(op: PendingWorktreeOp): Promise<void> {
    if (!op.preRef) {
      await completeOp(op._id, { error: "Missing checkpoint ref" });
      return;
    }
    // revertFile restores one file (OS-1156); revertRun the whole run.
    if (op.kind === "revertFile" && !op.filePath) {
      await completeOp(op._id, { error: "Missing file path" });
      return;
    }
    await revertToCheckpoint(op.path, op.preRef, op.kind === "revertFile" ? op.filePath : undefined, {
      allowLegacy: op.allowLegacyCheckpoint === true,
    });
    await completeOp(op._id, {});
  }

  async function handleOp(op: PendingWorktreeOp): Promise<void> {
    try {
      const outcome = unreported.get(op._id);
      if (outcome) return await completeOp(op._id, outcome);
      // A repository that became a link, or a worktree beside a folder that was replaced, may be anyone's by now. `git worktree remove` checks the worktree itself.
      if (!(await (op.kind === "remove" ? isProjectCheckout(folders, op.parentPath ?? op.path) : isProjectCheckout(folders, op.path, op.parentPath)))) {
        await completeOp(op._id, { error: "This checkout doesn't belong to the project's repository any more, so nothing was read or changed." });
      } else if (op.kind === "rescan") {
        await answerRescan(op);
      } else if (op.kind === "readFile") {
        await handleReadFile(op);
      } else if (op.kind === "diffFile") {
        await handleDiffFile(op);
      } else if (op.kind === "revertRun" || op.kind === "revertFile") {
        await handleRevertRun(op);
      } else if (op.kind === "searchFiles") {
        await handleSearchFiles(op);
      } else if (op.kind === "worktreeChanges") {
        await handleWorktreeChanges(op);
      } else if (op.kind === "revertWorkingFile") {
        await handleRevertWorkingFile(op);
      } else if (op.kind === "revertWorkingTree") {
        await handleRevertWorkingTree(op);
      } else if (op.kind === "downloadFile") {
        await handleDownloadFile(op);
      } else if (op.kind === "gitLog") {
        await handleGitLog(op);
      } else if (op.kind === "commitPatch") {
        await handleCommitPatch(op);
      } else if (op.kind === "remove") {
        await handleRemove(op);
      } else {
        // A kind added after this CLI shipped: fail it with the fix, never
        // fall through to another handler.
        const kind: string = op.kind;
        await completeOp(op._id, { error: `Unsupported operation "${kind}" — update @useconvoy/cli` });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(chalk.red(`[Worktree] ${op.kind} failed for ${op.path}: ${message}`));
      // Files it changed stay changed, so only the report is tried again: a repeat would discard newer edits. The rest runs again.
      if (!changesFiles(op.kind) || !unreported.has(op._id)) await completeOp(op._id, { error: message }).catch(() => {});
      if (!unreported.has(op._id)) return;
      if (!changesFiles(op.kind)) unreported.delete(op._id);
      onReportFailed();
    }
  }

  return {
    enqueue(ops: PendingWorktreeOp[]): void {
      // Left pending: the next worker takes them.
      if (draining) return;
      // Gone from the list: reported after all, or expired.
      for (const opId of unreported.keys()) if (!inFlightOps.has(opId) && !ops.some((op) => op._id === opId)) unreported.delete(opId);
      for (const op of ops) {
        const opId = op._id as string;
        if (inFlightOps.has(opId)) {
          continue;
        }
        // Release the id once the op settles: a completed op leaves
        // listPending (real dedup), while one whose completion failed comes
        // back with the next list (`onReportFailed`).
        inFlightOps.set(opId, handleOp(op).finally(() => {
          inFlightOps.delete(opId);
        }));
      }
    },
    async drain(): Promise<void> {
      draining = true;
      await Promise.allSettled([...inFlightOps.values(), ...resends]);
    },
    scanAndSync,
    syncRepos,
    resendBranches,
  };
}
