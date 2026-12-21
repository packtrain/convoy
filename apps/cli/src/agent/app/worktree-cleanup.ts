import { stat, statfs } from "node:fs/promises";
import chalk from "chalk";
import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";
import type { ConvoyClient } from "../../lib/config/convex-client.js";
import { dropSavedChanges, removeWorktree, savedChangesRef, saveWorktreeChanges, worktreeMatchesSave, type RestoreWorktreeResult } from "../../lib/git/index.js";
import { withBranchQueue, worktreesBeingRemoved } from "./worktree-setup.js";

/** Spec: docs/specs/cli-worktrees.md#automatic-cleanup */
type CleanupReason = "done" | "idle" | "disk" | "cap";
/** A `planCleanup` row. Typed here: the CLI build sees `api` as untyped. */
interface Candidate {
  pathId: string;
  path: string;
  parentPath: string;
  branch: string;
  threadIds: string[];
  reason: CleanupReason;
}
type Restore = { reason: CleanupReason; idleDays?: number };

const CHECK_INTERVAL_MS = 5 * 60_000;
const FIRST_CHECK_MS = 2 * 60_000;
const PLAN_INTERVAL_MS = 60 * 60_000;
const PRESSURE_PLAN_INTERVAL_MS = 15 * 60_000;
/** Mirrors the backend: under this free share a sweep starts removing idle worktrees… */
const DISK_PRESSURE_PERCENT = 15;
/** …and stops once free space is back over this. */
const DISK_RELIEVED_PERCENT = 25;
/** The most uncommitted changes cleanup saves; mirrors `WORKTREE_SAVED_CHANGES_MAX_BYTES`. */
export const MAX_SAVED_CHANGES_BYTES = 5 * 1024 * 1024;

export interface WorktreeCleanupDeps {
  client: ConvoyClient;
  sessionId: string;
  /** Runs `fn` while none of the threads can start; null, without running it, when one is running or queued. */
  runExclusive: <T>(threadIds: string[], fn: () => Promise<T>) => Promise<T | null>;
  /** Rescans the parents so removed worktrees leave the profile. */
  syncWorktrees: (parentPaths: string[]) => Promise<unknown>;
  freePercent?: (path: string) => Promise<number>;
  /** The filesystem a path is on; disk pressure is judged per filesystem. */
  filesystemOf?: (path: string) => Promise<number>;
}

export async function diskFreePercent(path: string): Promise<number> {
  const stats = await statfs(path);
  return stats.blocks > 0 ? (stats.bavail / stats.blocks) * 100 : 100;
}

const IGNORED_NOTE = "Ignored files, such as .env, weren't kept.";

/** The line a recreated thread shows; no `restore` means another thread's cleanup saved the changes. */
export function restoreNoticeMessage(restore: Restore | undefined, outcome: RestoreWorktreeResult, branch: string): string {
  const why = restore && {
    done: "a day after this thread was marked done",
    idle: `after ${restore.idleDays ?? 7} idle ${restore.idleDays === 1 ? "day" : "days"}`,
    disk: "because the disk was almost full",
    cap: "because the project had too many worktrees",
  }[restore.reason];
  const removed = why ? `Worktree removed ${why}. ` : "";
  if (outcome === "restored") {
    return removed ? `${removed}Changes saved and restored. ${IGNORED_NOTE}` : "Restored the changes cleanup saved when it removed this branch's worktree.";
  }
  if (outcome === "none") return `${removed}${IGNORED_NOTE}`;
  const ref = savedChangesRef(branch);
  return `${removed}${removed ? "Its saved changes" : "Changes cleanup saved for this branch"} weren't restored: ${outcome.kept}. `
    + `They are kept in ${ref}; \`git cherry-pick --no-commit ${ref}\` applies them on top of yours.`;
}

/** One sweep: ask which worktrees to remove, save each one's changes, then remove it. Returns the paths removed. */
export async function sweepWorktrees(deps: WorktreeCleanupDeps, roots: string | string[]): Promise<string[]> {
  const sessionId = deps.sessionId as Id<"cliSessions">;
  const freePercent = deps.freePercent ?? diskFreePercent;
  const filesystemOf = deps.filesystemOf ?? (async (path: string) => (await stat(path)).dev);
  const plan: { enabled: boolean; worktrees: Candidate[] } = await deps.client.mutation(api.cli.worktrees.planCleanup, {
    sessionId, freePercent: await lowestFreePercent([roots].flat(), freePercent),
  });
  if (!plan.enabled) return [];
  // Per filesystem, as the sweep started: under 15% it is pressured until it is back over 25%, then it stays relieved.
  const pressured = new Map<number, boolean>();
  for (const worktree of plan.worktrees.filter((candidate) => candidate.reason === "disk")) {
    const filesystem = await filesystemOf(worktree.path).catch(() => null);
    if (filesystem !== null && !pressured.has(filesystem)) {
      pressured.set(filesystem, await freePercent(worktree.path).then((free) => free < DISK_PRESSURE_PERCENT, () => false));
    }
  }
  const removed: string[] = [];
  const parents = new Set<string>();
  const checked: string[] = [];
  const oversized: { path: string; bytes: number }[] = [];
  try {
    for (const worktree of plan.worktrees) {
      try {
        let stillNeeded = async () => true;
        if (worktree.reason === "disk") {
          // Disk candidates come last, oldest first.
          const filesystem = await filesystemOf(worktree.path);
          stillNeeded = async () => {
            if (pressured.get(filesystem) && (await freePercent(worktree.path)) > DISK_RELIEVED_PERCENT) pressured.set(filesystem, false);
            return pressured.get(filesystem) === true;
          };
          if (!(await stillNeeded())) continue;
        }
        const outcome = await deps.runExclusive(worktree.threadIds, () =>
          withBranchQueue(worktree.parentPath, worktree.branch, () => removeOne(deps, worktree, stillNeeded)));
        if (outcome !== null) checked.push(worktree.path);
        if (outcome === "removed" || outcome === "accepted") parents.add(worktree.parentPath);
        if (outcome === "removed") removed.push(worktree.path);
        else if (typeof outcome === "number") oversized.push({ path: worktree.path, bytes: outcome });
      } catch (error) {
        console.warn(chalk.yellow(`[Cleanup] ${worktree.path}: ${error instanceof Error ? error.message : String(error)}`));
      }
    }
    // Only what this sweep measured: flags on worktrees it didn't reach stay.
    await deps.client.mutation(api.cli.worktrees.reportOversizedWorktrees, { sessionId, checked, worktrees: oversized });
  } finally {
    // Removal or acceptance changed the profile's paths; the scan puts the truth back.
    if (parents.size > 0) await deps.syncWorktrees([...parents]);
  }
  return removed;
}

/** The lowest free share among the roots that can be measured; an unmounted one doesn't stop cleanup. */
async function lowestFreePercent(roots: string[], freePercent: (path: string) => Promise<number>): Promise<number> {
  const measured = (await Promise.allSettled(roots.map((root) => freePercent(root))))
    .flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
  return measured.length > 0 ? Math.min(...measured) : 100;
}

/**
 * "removed"; "accepted" when the backend took it but the folder stays (it changed, or git refused); the changes'
 * size when over the cap; else "kept".
 */
async function removeOne(deps: WorktreeCleanupDeps, worktree: Candidate, stillNeeded: () => Promise<boolean>): Promise<"removed" | "accepted" | "kept" | number> {
  const save = await saveWorktreeChanges(worktree.path, { parentPath: worktree.parentPath, branch: worktree.branch, maxBytes: MAX_SAVED_CHANGES_BYTES });
  if ("tooLargeBytes" in save) return save.tooLargeBytes;
  if ("kept" in save) {
    console.log(chalk.dim(`[Cleanup] kept ${worktree.path}: ${save.kept}`));
    return "kept";
  }
  const drop = () => (save.saved ? dropSavedChanges(worktree.parentPath, worktree.branch, save.saved) : Promise.resolve());
  // From here until the folder is gone or kept, the worker's own scans leave it off the profile.
  worktreesBeingRemoved.add(worktree.path);
  try {
    let accepted = false;
    try {
      accepted = (await stillNeeded()) && await deps.client.mutation(api.cli.worktrees.removeForCleanup, {
        sessionId: deps.sessionId as Id<"cliSessions">, pathId: worktree.pathId, reason: worktree.reason,
      });
    } finally {
      // A worktree that stays keeps its changes in place; a leftover save would block every later sweep.
      if (!accepted) await drop();
    }
    if (!accepted) return "kept";
    // Someone wrote to it, or another run restored the save from it, while the backend answered.
    const unchanged = await worktreeMatchesSave(worktree.path, worktree, save).catch(() => false);
    if (!unchanged) {
      console.log(chalk.dim(`[Cleanup] kept ${worktree.path}: it changed after its changes were saved`));
      await drop();
      return "accepted";
    }
    try {
      await removeWorktree({ parentPath: worktree.parentPath, worktreePath: worktree.path, force: true });
    } catch (error) {
      // Never delete by hand: git refusing means it isn't sure the folder is this worktree. The next run reuses it.
      console.warn(chalk.yellow(`[Cleanup] git didn't remove ${worktree.path}: ${error instanceof Error ? error.message : String(error)}`));
      return "accepted";
    }
    console.log(chalk.dim(`[Cleanup] removed ${worktree.path} (${worktree.reason}${save.saved ? ", changes saved" : ""})`));
    return "removed";
  } finally {
    worktreesBeingRemoved.delete(worktree.path);
  }
}

/** Checks the disk every 5 minutes; sweeps hourly, or every 15 minutes while free space is under 15%. Returns the stop. */
export function startWorktreeCleanup(deps: WorktreeCleanupDeps, roots: string[]): () => void {
  const freePercent = deps.freePercent ?? diskFreePercent;
  let lastSweepAt = 0;
  let running = false;
  const stop = () => {
    clearTimeout(first);
    clearInterval(interval);
  };
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const pressured = (await lowestFreePercent(roots, freePercent)) < DISK_PRESSURE_PERCENT;
      if (Date.now() - lastSweepAt >= (pressured ? PRESSURE_PLAN_INTERVAL_MS : PLAN_INTERVAL_MS)) {
        lastSweepAt = Date.now();
        await sweepWorktrees(deps, roots);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(chalk.yellow(`[Cleanup] ${message}`));
      // A self-hosted backend older than this CLI has no cleanup.
      if (message.includes("Could not find public function")) stop();
    } finally {
      running = false;
    }
  };
  const first = setTimeout(() => void tick(), FIRST_CHECK_MS);
  const interval = setInterval(() => void tick(), CHECK_INTERVAL_MS);
  first.unref?.();
  interval.unref?.();
  return stop;
}
