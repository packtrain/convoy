import { execFile, type ExecFileException } from "node:child_process";
import { existsSync } from "node:fs";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 10 * 1024 * 1024;

export interface GitResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  /** Set when `allowTruncatedOutput` cut stdout at the output cap. */
  truncated?: boolean;
}

export interface RunGitOptions {
  timeoutMs?: number;
  /** Resolve (instead of throwing) when git exits non-zero. */
  allowNonZeroExit?: boolean;
  /** Extra environment variables merged over process.env (e.g. GIT_INDEX_FILE). */
  env?: Record<string, string>;
  /** Resolve with the first 10 MiB of stdout instead of throwing when git prints more; `truncated` says so. */
  allowTruncatedOutput?: boolean;
}

export class GitCommandError extends Error {
  constructor(
    message: string,
    public readonly gitArgs: readonly string[],
    public readonly exitCode: number | null,
    public readonly stderr: string,
    /** Killed at its `timeoutMs`. */
    public readonly timedOut = false
  ) {
    super(message);
    this.name = "GitCommandError";
  }
}

/** Git's `fatal:`/`error:` line, else the first line; progress lines come first. */
function errorLine(text: string): string {
  const lines = text.trim().split("\n").map((line) => line.trim());
  return lines.find((line) => /^(fatal|error):/.test(line)) ?? lines[0] ?? "";
}

/**
 * Single spawn point for git in the CLI. Bounded by a timeout and an output
 * cap; failures surface as GitCommandError with stderr attached.
 */
export async function runGit(cwd: string, args: string[], options: RunGitOptions = {}): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      {
        cwd,
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_BYTES,
        encoding: "utf8",
        ...(options.env ? { env: { ...process.env, ...options.env } } : {}),
      },
      (error: ExecFileException | null, stdout, stderr) => {
        if (!error) {
          resolve({ stdout, stderr, exitCode: 0 });
          return;
        }

        if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" && options.allowTruncatedOutput) {
          resolve({ stdout, stderr, exitCode: 0, truncated: true });
          return;
        }

        // Node reports a missing cwd as `spawn git ENOENT`.
        if (error.code === "ENOENT" && !existsSync(cwd)) {
          reject(new GitCommandError(`Working directory does not exist: ${cwd}`, args, null, ""));
          return;
        }

        const exitCode = typeof error.code === "number" ? error.code : null;
        if (exitCode !== null && options.allowNonZeroExit) {
          resolve({ stdout, stderr, exitCode });
          return;
        }

        const reason = error.killed ? `git ${args[0] ?? ""} timed out` : errorLine(stderr) || error.message;
        reject(new GitCommandError(reason, args, exitCode, stderr, error.killed === true));
      }
    );
  });
}

const GIT_IDENTITY_KEYS = ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"] as const;
type GitIdentity = Partial<Record<(typeof GIT_IDENTITY_KEYS)[number], string>>;

/** Git's author and committer for a team run's commits: the App's bot. Spec: docs/specs/cli-team-environments.md#commits-in-a-space */
export function commitAuthorEnv(author: { name: string; email: string }): GitIdentity {
  return { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email };
}

/** The process's git author and committer variables as they are now. */
export function gitIdentityEnv(env: NodeJS.ProcessEnv = process.env): GitIdentity {
  return Object.fromEntries(GIT_IDENTITY_KEYS.flatMap((key) => (env[key] === undefined ? [] : [[key, env[key]]])));
}

/** Sets exactly these author and committer variables in the process, unsetting the rest. */
export function setGitIdentityEnv(identity: GitIdentity): void {
  for (const key of GIT_IDENTITY_KEYS) {
    if (identity[key] === undefined) delete process.env[key];
    else process.env[key] = identity[key];
  }
}

/**
 * A team Space's git environment: GitHub's HTTPS credentials come only from `helper` (`convoy git-credential`), which
 * clears every helper a config file names for github.com first, so none can store a token. Other hosts keep their own
 * login, and git never prompts. Spec: docs/specs/cli-team-environments.md#git-in-a-space
 */
export function spaceGitEnv(helper: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  // After any entries the worker already has, so they stay.
  const offset = Number.parseInt(env.GIT_CONFIG_COUNT ?? "", 10) || 0;
  const entries = [
    ["credential.https://github.com.helper", ""],
    ["credential.https://github.com.helper", `!'${helper.replace(/'/g, "'\\''")}' git-credential`],
    // The helper names the repository, so git must send the path.
    ["credential.https://github.com.useHttpPath", "true"],
  ];
  return {
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: String(offset + entries.length),
    ...Object.fromEntries(entries.flatMap(([key, value], index) => [[`GIT_CONFIG_KEY_${offset + index}`, key], [`GIT_CONFIG_VALUE_${offset + index}`, value]])),
  };
}
