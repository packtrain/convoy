import { spawn, type ChildProcess } from "node:child_process";
import { stat } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import { isRecord } from "../../sdk/adapters/adapter-interface.js";
import { signalProcessTree } from "../../sdk/runtime/process-group.js";
import { fileIdentity, resolveWorkspacePath } from "./files.js";

/** ACP `terminal/*` callbacks: commands in the workspace, bounded output, killed with the run. Spec: docs/specs/cli-acp-runtime.md#host-files-and-terminals. */

/** Output kept per terminal when the agent sets no `outputByteLimit`, and the most it may set. */
export const MAX_TERMINAL_OUTPUT_BYTES = 1024 * 1024;
/** Terminals running or not yet released at once. */
export const MAX_OPEN_TERMINALS = 32;
/** Output a released terminal keeps for the transcript, which shows 8,000 characters. */
const RELEASED_OUTPUT_BYTES = 32 * 1024;
/** After a process exits, how long one it left may hold the output pipes. */
export const STDIO_DRAIN_MS = 2_000;
/** How long `kill` and `release` wait for a killed command to close. */
const CLOSE_DEADLINE_MS = 2 * STDIO_DRAIN_MS;

export interface TerminalExitStatus {
  exitCode: number | null;
  signal: string | null;
}

/** A validated `terminal/create`, so the approval card and the spawn read the same values. */
export interface TerminalRequest {
  command: string;
  args: string[];
  /** The resolved directory, and the path the agent sent for it. */
  cwd: string;
  requestedCwd: string;
  cwdIdentity: string;
  env: Record<string, string>;
  outputByteLimit: number;
}

/** Node refuses a NUL in any spawn string. */
const isSpawnString = (value: unknown): value is string => typeof value === "string" && !value.includes("\0");
const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every(isSpawnString);

/** Throws on a malformed request or a `cwd` outside the workspace. */
export async function parseTerminalRequest(root: string, params: Record<string, unknown>): Promise<TerminalRequest> {
  if (!isSpawnString(params.command) || !params.command) throw new Error("terminal/create needs a command.");
  if (params.args != null && !isStringArray(params.args)) throw new Error("terminal/create args must be strings without NUL characters.");
  const env: Record<string, string> = {};
  if (params.env != null) {
    if (!Array.isArray(params.env)) throw new Error("terminal/create env must be a list.");
    for (const entry of params.env) {
      if (!isRecord(entry) || !isSpawnString(entry.name) || !entry.name || entry.name.includes("=") || !isSpawnString(entry.value)) {
        throw new Error("terminal/create env entries need a name and a string value.");
      }
      env[entry.name] = entry.value;
    }
  }
  const limit = params.outputByteLimit;
  if (limit != null && !(typeof limit === "number" && Number.isSafeInteger(limit) && limit >= 0)) throw new Error("terminal/create outputByteLimit must be a whole number of bytes.");
  // The workspace itself is resolved too, so the card and the spawn name the same directory.
  const cwd = await resolveWorkspacePath(root, params.cwd ?? root);
  // Checked before any card, so the user is never asked about a command that can't start here.
  const directory = await stat(cwd, { bigint: true }).catch(() => undefined);
  if (!directory?.isDirectory()) throw new Error(`${String(params.cwd ?? root)} is not a directory.`);
  return {
    command: params.command,
    args: params.args ?? [],
    cwd,
    cwdIdentity: fileIdentity(directory),
    requestedCwd: String(params.cwd ?? root),
    env,
    outputByteLimit: Math.min(limit ?? MAX_TERMINAL_OUTPUT_BYTES, MAX_TERMINAL_OUTPUT_BYTES),
  };
}

export async function checkTerminalDirectory(root: string, request: TerminalRequest): Promise<void> {
  const cwd = await resolveWorkspacePath(root, request.requestedCwd);
  if (cwd !== request.cwd || fileIdentity(await stat(cwd, { bigint: true })) !== request.cwdIdentity) {
    throw new Error(`${request.requestedCwd} changed while the card was open.`);
  }
}

/** The argv as a shell would read it, so the card shows each argument's bounds. */
export const quoteArgv = (argv: string[]) => argv.map((arg) => (/^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`)).join(" ");

/** The newest `limit` bytes of a command's output, as whole decoded chunks, so an append costs only its own size. */
interface OutputTail {
  chunks: Array<{ text: string; bytes: number }>;
  bytes: number;
  limit: number;
  truncated: boolean;
}

function trimTail(tail: OutputTail): void {
  while (tail.bytes > tail.limit && tail.chunks.length > 0) {
    tail.truncated = true;
    const first = tail.chunks[0]!;
    const excess = tail.bytes - tail.limit;
    if (first.bytes <= excess) {
      tail.chunks.shift();
      tail.bytes -= first.bytes;
      continue;
    }
    const text = keepTail(first.text, first.bytes - excess);
    const bytes = Buffer.byteLength(text);
    tail.bytes -= first.bytes - bytes;
    tail.chunks[0] = { text, bytes };
  }
}

function appendTail(tail: OutputTail, text: string): void {
  if (!text) return;
  const bytes = Buffer.byteLength(text);
  tail.chunks.push({ text, bytes });
  tail.bytes += bytes;
  trimTail(tail);
}

const tailText = (tail: OutputTail) => tail.chunks.map((chunk) => chunk.text).join("");

interface TerminalSnapshot {
  /** The argv it runs, as the approval card shows it. */
  command: string;
  output: string;
  truncated: boolean;
  exitStatus?: TerminalExitStatus;
}

interface Terminal {
  command: string;
  child: ChildProcess;
  output: OutputTail;
  released: boolean;
  exitStatus?: TerminalExitStatus;
  exited: Promise<TerminalExitStatus>;
}

const hasExited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

/** The last `limit` bytes, starting on a whole character. */
function keepTail(text: string, limit: number): string {
  const bytes = Buffer.from(text);
  if (bytes.length <= limit) return text;
  let start = bytes.length - limit;
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++;
  return bytes.subarray(start).toString("utf8");
}

export type AcpTerminals = ReturnType<typeof createAcpTerminals>;

export function createAcpTerminals(options: { env: NodeJS.ProcessEnv }) {
  const terminals = new Map<string, Terminal>();
  let nextId = 1;
  // Set at Stop and at the run's end: no command starts after it.
  let closed = false;

  const get = (params: Record<string, unknown>) => {
    const terminal = typeof params.terminalId === "string" ? terminals.get(params.terminalId) : undefined;
    if (!terminal || terminal.released) throw new Error(`Unknown terminal ${JSON.stringify(params.terminalId)}.`);
    return terminal;
  };
  // A command's group is swept once when it exits, so a later kill can't reach a reused group id.
  const kill = (terminal: Terminal) => (hasExited(terminal.child) ? Promise.resolve() : signalProcessTree(terminal.child, "SIGKILL"));
  const snapshot = (terminal: Terminal): TerminalSnapshot => ({
    command: terminal.command,
    output: tailText(terminal.output),
    truncated: terminal.output.truncated,
    ...(terminal.exitStatus ? { exitStatus: terminal.exitStatus } : {}),
  });
  // One deadline for the kill and the close: a failed kill or a pipe a descendant holds can't hold the answer longer.
  const killAndClose = async (terminal: Terminal) => {
    const closed = kill(terminal).then(() => terminal.exited);
    const timedOut = await Promise.race([closed.then(() => false), new Promise<boolean>((resolve) => setTimeout(() => resolve(true), CLOSE_DEADLINE_MS).unref())]);
    if (timedOut) throw new Error(`The command did not close within ${CLOSE_DEADLINE_MS / 1000} seconds of its kill.`);
  };
  const openCount = () => [...terminals.values()].filter((terminal) => !terminal.released).length;
  const assertCanCreate = () => {
    if (closed) throw new Error("The run has ended.");
    if (openCount() >= MAX_OPEN_TERMINALS) throw new Error(`At most ${MAX_OPEN_TERMINALS} terminals may be open at once; release one first.`);
  };

  return {
    /** Throws when the run's terminals are closed or full; `create` checks again, as a card may come between. */
    assertCanCreate,

    async create(request: TerminalRequest): Promise<{ terminalId: string }> {
      assertCanCreate();
      // Its own process group, so a kill reaches what the command starts.
      const child = spawn(request.command, request.args, {
        cwd: request.cwd,
        env: { ...options.env, ...request.env },
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
      const terminal: Terminal = {
        command: quoteArgv([request.command, ...request.args]),
        child,
        output: { chunks: [], bytes: 0, limit: request.outputByteLimit, truncated: false },
        released: false,
        exited: Promise.resolve({ exitCode: null, signal: null }),
      };
      // Registered before any await, so a Stop or the run's end meanwhile kills it.
      const terminalId = `term-${nextId++}`;
      terminals.set(terminalId, terminal);
      for (const stream of [child.stdout, child.stderr]) {
        const decoder = new StringDecoder("utf8");
        // Per pipe, so a character split across reads, or by the other pipe, stays whole.
        stream?.on("data", (data: Buffer) => appendTail(terminal.output, decoder.write(data)));
        stream?.on("end", () => appendTail(terminal.output, decoder.end()));
      }
      child.once("exit", () => {
        if (process.platform !== "win32") void signalProcessTree(child, "SIGKILL");
        setTimeout(() => {
          child.stdout?.destroy();
          child.stderr?.destroy();
        }, STDIO_DRAIN_MS).unref();
      });
      terminal.exited = new Promise((resolve) =>
        child.once("close", (exitCode, signal) => {
          terminal.exitStatus = { exitCode, signal };
          resolve(terminal.exitStatus);
        })
      );
      try {
        await new Promise<void>((resolve, reject) => {
          child.once("spawn", resolve);
          child.once("error", reject);
        });
      } catch (error) {
        terminal.released = true;
        throw error;
      }
      if (closed) {
        await kill(terminal);
        throw new Error("The run has ended.");
      }
      return { terminalId };
    },

    output(params: Record<string, unknown>) {
      const { output, truncated, exitStatus } = snapshot(get(params));
      return { output, truncated, ...(exitStatus ? { exitStatus } : {}) };
    },

    waitForExit: (params: Record<string, unknown>) => get(params).exited,

    /** Kills the command and answers once it has closed, so a row finalized next has its exit; the terminal stays readable. */
    async kill(params: Record<string, unknown>): Promise<Record<string, never>> {
      await killAndClose(get(params));
      return {};
    },

    /** Kills the command and answers once it has closed, so a row finalized next shows its exit; the tail of its output stays. */
    async release(params: Record<string, unknown>): Promise<Record<string, never>> {
      const terminal = get(params);
      terminal.released = true;
      terminal.output.limit = Math.min(terminal.output.limit, RELEASED_OUTPUT_BYTES);
      trimTail(terminal.output);
      await killAndClose(terminal);
      return {};
    },

    /** What a tool call that embeds the terminal shows, released or not. */
    snapshot(terminalId: string): TerminalSnapshot | undefined {
      const terminal = terminals.get(terminalId);
      return terminal && snapshot(terminal);
    },

    /** At Stop and when the run ends: kills every running command's group, and no other starts. */
    killAll(): void {
      closed = true;
      for (const terminal of terminals.values()) void kill(terminal);
    },
  };
}
