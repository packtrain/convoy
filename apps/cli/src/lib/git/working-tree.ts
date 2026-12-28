import { readFile, realpath, rm, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { runGit } from "./exec.js";
import {
  CAPTURE_TIMEOUT_MS,
  DIFF_ARGS,
  MAX_FILE_OP_BLOB_BYTES,
  capFileOpText,
  escapes,
  insidePath,
  literalGit,
  requireInPlace,
  requireOwnCheckout,
  revertPath,
  treeEntry,
  withWorkingTreeIndex,
  type FileAtRef,
  type FileDiff,
} from "./checkpoint.js";
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_MB } from "../storage-upload.js";

/**
 * Resolved, existing regular file for a read; also refuses symlinks whose
 * target lands outside the checkout (git tracks symlinks, so a branch can add
 * one). Both sides go through `realpath`: the checkout root may itself be a link.
 */
async function readableInside(cwd: string, filePath: string, verb: string): Promise<{ abs: string; size: number }> {
  const abs = join(cwd, insidePath(cwd, filePath, verb));
  const info = await stat(abs).catch(() => null);
  if (!info?.isFile()) {
    throw new Error("File not found in the working tree");
  }
  const [root, target] = await Promise.all([realpath(cwd), realpath(abs)]);
  if (escapes(relative(root, target))) {
    throw new Error(`Refusing to ${verb} a path outside the checkout: ${filePath}`);
  }
  return { abs: target, size: info.size };
}

/**
 * Current on-disk content of one file (OS-2041), with the same binary and
 * size guards as `readFileAtRef`. Never cached by the web: the tree is mutable.
 */
export async function readWorkingFile(cwd: string, filePath: string): Promise<FileAtRef> {
  const { abs, size } = await readableInside(cwd, filePath, "read");
  if (size > MAX_FILE_OP_BLOB_BYTES) {
    throw new Error(`File is too large to view (${Math.round(size / 1024 / 1024)} MB)`);
  }
  const content = await readFile(abs, "utf8");
  if (content.includes("\0")) {
    throw new Error("Binary file");
  }
  const capped = capFileOpText(content);
  return { content: capped.text, truncated: capped.truncated };
}

/** Download cap (OS-2050): the shared upload limit. */
export const MAX_DOWNLOAD_BYTES = MAX_UPLOAD_BYTES;

/** Raw on-disk bytes of one file for a download (OS-2050): no binary check, capped. */
export async function readWorkingFileBytes(cwd: string, filePath: string): Promise<Buffer> {
  const { abs, size } = await readableInside(cwd, filePath, "download");
  if (size > MAX_DOWNLOAD_BYTES) {
    throw new Error(`File is too large to download (${Math.round(size / 1024 / 1024)} MB, limit ${MAX_UPLOAD_MB} MB)`);
  }
  return readFile(abs);
}

/**
 * Uncommitted changes of a checkout as one unified patch against HEAD, or
 * against the commit `base` (OS-2596), untracked files included (OS-2036,
 * docs/specs/cli-worktrees.md → Worktree changes). Same byte cap and `truncated` flag as `diffBetweenRefs`.
 */
export async function diffWorkingTree(cwd: string, base?: string): Promise<FileDiff> {
  const patch = await withWorkingTreeIndex(cwd, async (env) => {
    // --cached compares the temp index with HEAD (or the empty tree on an
    // unborn branch), so untracked files show as additions.
    return runGit(cwd, [...DIFF_ARGS, "--cached", ...(base ? [base] : [])], {
      env,
      timeoutMs: CAPTURE_TIMEOUT_MS,
      allowTruncatedOutput: true,
    });
  });
  const capped = capFileOpText(patch.stdout);
  return { patch: capped.text, truncated: capped.truncated || patch.truncated === true };
}

interface Revert { filePath: string; rel: string; inHead: boolean; submodule: boolean }

/** Reads only: whether HEAD has each file, once it is sure that Git can say so. */
async function planReverts(cwd: string, filePaths: readonly string[]): Promise<Revert[]> {
  const files = filePaths.map((filePath) => ({ filePath, rel: revertPath(cwd, filePath) }));
  // Throws outside a repository too, where every file would look new and be deleted.
  await requireOwnCheckout(cwd);
  const head = await runGit(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"], { allowNonZeroExit: true });
  // Without a HEAD this must be a branch before its first commit; for a broken one Git throws here.
  if (head.exitCode !== 0) await literalGit(cwd, "symbolic-ref", "--quiet", "HEAD");
  const reverts: Revert[] = [];
  for (const file of files) {
    const type = head.exitCode === 0 ? await treeEntry(cwd, "HEAD", file.rel) : undefined;
    reverts.push({ ...file, inHead: type === "blob" || type === "commit", submodule: type === "commit" });
  }
  return reverts;
}

/** Git would clear whatever is in the file's place, so anything there that isn't this file stops it first. */
async function applyRevert(cwd: string, { filePath, rel, inHead, submodule }: Revert): Promise<void> {
  await requireInPlace(cwd, { filePath, rel, submodule, index: inHead, deletes: !inHead });
  if (inHead) {
    // With `submodule.recurse`, Git would also reset a submodule's own files.
    await literalGit(cwd, "restore", "--no-recurse-submodules", "--source", "HEAD", "--worktree", "--staged", "--", rel);
    return;
  }
  // First a staged index entry for the new file, if any: when Git can't drop it, the file stays too. Only this entry, not a folder's.
  await literalGit(cwd, "update-index", "--force-remove", "--", rel);
  await rm(join(cwd, rel), { force: true });
}

/**
 * Discard one file's uncommitted changes (OS-2043): a file in HEAD is restored
 * from it, worktree and index; an untracked one is deleted. Not undoable.
 */
export async function revertWorkingFile(cwd: string, filePath: string): Promise<void> {
  for (const revert of await planReverts(cwd, [filePath])) await applyRevert(cwd, revert);
}

/**
 * Discard the uncommitted changes of exactly `filePaths` (OS-2234). Every path is checked before any is touched. New
 * files go first: one may be where a deleted file was, or its folder.
 */
export async function revertWorkingTree(cwd: string, filePaths: readonly string[]): Promise<void> {
  const reverts = await planReverts(cwd, filePaths);
  for (const revert of [...reverts.filter((item) => !item.inHead), ...reverts.filter((item) => item.inHead)]) {
    try {
      await applyRevert(cwd, revert);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Stopped at ${revert.filePath}: ${message}`);
    }
  }
}
