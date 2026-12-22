import { constants, type BigIntStats } from "node:fs";
import { lstat, mkdir, open, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { JsonRpcError } from "../json-rpc.js";
import { ACP_RESOURCE_NOT_FOUND_CODE } from "./client.js";

/** ACP `fs/*` callbacks, confined to the run's workspace. Spec: docs/specs/cli-acp-runtime.md#host-files-and-terminals. */

/** The largest file `fs/read_text_file` reads, ranged or not. */
export const MAX_READ_FILE_BYTES = 10 * 1024 * 1024;

const errorCode = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;

/** The path with symlinks resolved, when it names a file inside `root`; throws otherwise. */
export async function resolveWorkspacePath(root: string, path: unknown): Promise<string> {
  if (typeof path !== "string" || !isAbsolute(path) || path.includes("\0")) throw new Error(`${JSON.stringify(path)} is not an absolute path.`);
  // `resolve` folds `..` before symlinks are followed, so `link/../f` would name another file than the OS opens.
  if (resolve(path) !== path) throw new Error(`${path} is not a normalized absolute path.`);
  const realRoot = await realpath(root);
  // The deepest ancestor that exists, symlinks resolved, plus the missing rest.
  let existing = resolve(path);
  const missing: string[] = [];
  for (;;) {
    try {
      existing = await realpath(existing);
      break;
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
      // A dangling symlink would send a write wherever it points.
      if (await lstat(existing).then(() => true, () => false)) throw new Error(`${path} is a broken symlink.`);
      const parent = dirname(existing);
      if (parent === existing) throw error;
      missing.unshift(basename(existing));
      existing = parent;
    }
  }
  const resolved = join(existing, ...missing);
  const inside = relative(realRoot, resolved);
  if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new Error(`${path} is outside the workspace ${root}.`);
  return resolved;
}

/** A replacement can have the same resolved path as the original file or directory. */
export function fileIdentity(info: BigIntStats): string {
  return `${info.dev}:${info.ino}:${info.birthtimeNs}`;
}

const openFlags = (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** A FIFO or device would block or never end, so only regular files are read or replaced. */
async function regularFile(path: string, requested: unknown): Promise<BigIntStats | undefined> {
  const info = await lstat(path, { bigint: true }).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  });
  if (info && !info.isFile()) throw new Error(`${String(requested)} is not a regular file.`);
  return info;
}

/** An absent value is undefined; a present one must be a whole number from `min`. */
function lineNumber(params: Record<string, unknown>, key: "line" | "limit", min: number): number | undefined {
  const value = params[key];
  if (value == null) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) throw new Error(`fs/read_text_file ${key} must be a whole number from ${min}.`);
  return value;
}

/** `fs/read_text_file`: the file's text, or `limit` lines from 1-based `line`. */
export async function readWorkspaceFile(root: string, params: Record<string, unknown>): Promise<{ content: string }> {
  const path = await resolveWorkspacePath(root, params.path);
  const expected = await regularFile(path, params.path);
  if (!expected) throw new JsonRpcError(`${String(params.path)} does not exist.`, "fs/read_text_file", ACP_RESOURCE_NOT_FOUND_CODE);
  const file = await open(path, constants.O_RDONLY | openFlags);
  let content: string;
  try {
    const info = await file.stat({ bigint: true });
    if (!info.isFile() || fileIdentity(info) !== fileIdentity(expected)) throw new Error(`${path} changed before it could be read.`);
    if (info.size > MAX_READ_FILE_BYTES) throw new Error(`${path} is ${info.size} bytes; the limit is ${MAX_READ_FILE_BYTES}.`);
    content = await file.readFile("utf8");
  } finally {
    await file.close();
  }
  const line = lineNumber(params, "line", 1);
  const limit = lineNumber(params, "limit", 0);
  if (line === undefined && limit === undefined) return { content };
  const start = Math.max((line ?? 1) - 1, 0);
  return { content: content.split("\n").slice(start, limit === undefined ? undefined : start + limit).join("\n") };
}

/** A validated `fs/write_text_file`, so the approval card names the resolved file. */
export interface WriteRequest {
  requestedPath: string;
  path: string;
  content: string;
  /** Identity for replacement, null for creation, undefined in Act. */
  approvedFile?: string | null;
}

export async function parseWriteRequest(root: string, params: Record<string, unknown>): Promise<WriteRequest> {
  if (typeof params.content !== "string") throw new Error("fs/write_text_file needs string content.");
  const path = await resolveWorkspacePath(root, params.path);
  const info = await regularFile(path, params.path);
  return { requestedPath: String(params.path), path, content: params.content, approvedFile: info ? fileIdentity(info) : null };
}

// ponytail: one queue for every host write in this CLI, since two paths (hard links) can name one file; key by inode if writes need to run in parallel.
let writeQueue: Promise<unknown> = Promise.resolve();

/**
 * Waits its turn, then resolves the path again: a target that moved since the card is refused, and so is a
 * write whose run has ended. Never follows a link at the file itself.
 */
export async function writeWorkspaceFile(root: string, request: WriteRequest, signal: AbortSignal): Promise<Record<string, never>> {
  const write = writeQueue.catch(() => {}).then(async () => {
    if (signal.aborted) throw new Error("The run has ended.");
    const path = await resolveWorkspacePath(root, request.requestedPath);
    if (path !== request.path) throw new Error(`${request.requestedPath} now points to ${path}, not the approved ${request.path}.`);
    const existing = await regularFile(path, request.requestedPath);
    const { approvedFile } = request;
    if (approvedFile !== undefined && Boolean(approvedFile) !== Boolean(existing)) {
      throw new Error(`${request.requestedPath} was ${existing ? "created" : "removed"} while the card was open.`);
    }
    if (signal.aborted) throw new Error("The run has ended.");
    if (!existing) await mkdir(dirname(path), { recursive: true });
    if (signal.aborted) throw new Error("The run has ended.");
    const create = approvedFile === undefined ? constants.O_CREAT : approvedFile === null ? constants.O_CREAT | constants.O_EXCL : 0;
    const file = await open(path, constants.O_WRONLY | create | openFlags);
    try {
      // O_TRUNC would erase a replacement before we could check the open file.
      const info = await file.stat({ bigint: true });
      if (!info.isFile()) throw new Error(`${path} is not a regular file.`);
      if (approvedFile && fileIdentity(info) !== approvedFile) throw new Error(`${request.requestedPath} changed while the card was open.`);
      if (approvedFile !== null) {
        if (signal.aborted && existing) throw new Error("The run has ended.");
        await file.truncate();
      }
      await file.writeFile(request.content);
    } finally {
      await file.close();
    }
  });
  writeQueue = write;
  await write;
  return {};
}
