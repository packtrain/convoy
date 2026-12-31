import { spawn, type ChildProcess } from "node:child_process";
import { rm } from "node:fs/promises";
import { isRecord } from "../../sdk/adapters/adapter-interface.js";
import { signalProcessTree } from "../../sdk/runtime/process-group.js";
import {
  RunnerExecutionError,
  type CliRuntimeRunner,
  type ContentChunk,
  type PreparedRuntimeExecution,
  type RunnerExecutionOptions,
  type RunnerExecutionResult,
} from "../contracts.js";
import { getDebugLevel } from "../debug.js";
import { agentInstructionsBlock, convoyInstructions, forgetConvoyInstructions, hasConvoyInstructions, recordConvoyInstructions, withFirstMessageAgentInstructions } from "../agent-instructions.js";
import {
  ACP_AUTH_REQUIRED_CODE,
  createAcpClient,
  isAcpContentBlock,
  type AcpClient,
  type AcpConfigOption,
  type AcpContentBlock,
} from "../acp/client.js";
import { JsonRpcError } from "../json-rpc.js";
import { applyModelSelection } from "../acp/models.js";
import { STDIO_DRAIN_MS } from "../acp/terminal.js";
import type { AntigravityAuth } from "../../../lib/config/credentials/validators.js";
import type { ConvoyMcpServer } from "../../../lib/constants.js";
import {
  ANTIGRAVITY_SIGN_IN_MESSAGE, GEMINI_API_KEY_METHOD, buildAntigravitySubprocessEnv, createRunGeminiDir, resolveAntigravityExecutablePath,
} from "./detect.js";
import { createAntigravityInteractions } from "./interactions.js";
import { compactToolUpdate } from "./streaming.js";
import { ANTIGRAVITY_USAGE_MANAGED_KEY_MESSAGE, startAntigravityUsage } from "./usage/index.js";
import { unavailableUsage } from "./usage/parsers.js";
import type { AntigravityUsageReport } from "./usage/validators.js";

/** One `agy acp` process per run. Spec: docs/specs/cli-antigravity-runtime.md. */

/** No ACP traffic for this long mid-run fails the run. */
const IDLE_TIMEOUT_MS = 600_000;
const IDLE_CHECK_INTERVAL_MS = 30_000;
const ABORT_FORCE_KILL_MS = 5_000;
/** agy sends a step's `usage_update` and its next `tool_call` together, so a late reply settles after this. */
const USAGE_SETTLE_MS = 500;
const STDERR_TAIL_LINES = 12;

export const ANTIGRAVITY_KEY_REFUSED_MESSAGE =
  "Antigravity refused the assigned Gemini API key. Rotate it, or unassign it and restore native login.";
export const ANTIGRAVITY_DISABLED_MESSAGE = "Antigravity is disabled for this project. Assign a key or explicitly restore native login.";

/** Updates nothing reads yet (title, modes, models). */
const UNFORWARDED_UPDATES = new Set(["session_info_update", "current_mode_update", "config_option_update"]);

/** Forwarded for the command list and the context meter, without closing a text segment. */
const METADATA_UPDATES = new Set(["available_commands_update", "usage_update"]);

/** agy reports no compaction of its own; see the spec's Slash commands section. */
const ANTIGRAVITY_COMPACTION_CHUNK = "convoy/antigravity_compaction";

function debugLog(kind: string, payload: string): void {
  if (getDebugLevel() >= 1) console.log(`[Antigravity:${kind}] ${payload.slice(0, 400)}`);
}

/** Numeric usage fields summed across the run's prompt responses. */
function addUsage(total: Record<string, number>, usage: unknown): void {
  if (!isRecord(usage)) return;
  for (const [key, value] of Object.entries(usage)) {
    if (typeof value === "number" && Number.isFinite(value)) total[key] = (total[key] ?? 0) + value;
  }
}

function systemAppend(options: RunnerExecutionOptions, convoyMcp: boolean): string {
  return [agentInstructionsBlock(options, "raw"), convoyInstructions(options, convoyMcp), options.workspaceNotice]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join("\n\n");
}

const isAuthRequired = (error: unknown) => error instanceof JsonRpcError && error.code === ACP_AUTH_REQUIRED_CODE;

/**
 * Opens or resumes the run's session. A managed key authenticates first and never falls back
 * to a browser; signed out without one, it tries `oauth-personal` once.
 */
async function openSession(
  acp: AcpClient,
  workingDirectory: string,
  options: RunnerExecutionOptions,
  meta: Record<string, unknown> | undefined,
  managedKey: boolean
): Promise<{ sessionId: string; configOptions: AcpConfigOption[] }> {
  const open = async () => {
    if (!options.continuationId) return acp.newSession({ cwd: workingDirectory, _meta: meta });
    const { configOptions } = await acp.resumeSession({ sessionId: options.continuationId, cwd: workingDirectory, _meta: meta });
    return { sessionId: options.continuationId, configOptions };
  };
  const refused = () => new RunnerExecutionError(ANTIGRAVITY_KEY_REFUSED_MESSAGE, { continuationId: options.continuationId });
  if (managedKey) {
    await acp.authenticate(GEMINI_API_KEY_METHOD).catch((error: unknown) => { throw error instanceof JsonRpcError ? refused() : error; });
    return open().catch((error: unknown) => { throw isAuthRequired(error) ? refused() : error; });
  }
  try {
    return await open();
  } catch (error) {
    if (!isAuthRequired(error)) throw error;
  }
  try {
    await acp.authenticate("oauth-personal");
    return await open();
  } catch {
    throw new RunnerExecutionError(ANTIGRAVITY_SIGN_IN_MESSAGE, { continuationId: options.continuationId });
  }
}

export function createAntigravityRunner(factoryOptions: {
  partialStreaming?: boolean;
  antigravityAuth?: AntigravityAuth;
  /** Written into a private per-run `--gemini-dir`, so the key stays off argv and env. */
  convoyMcp?: ConvoyMcpServer;
}): CliRuntimeRunner {
  const partialStreaming = factoryOptions.partialStreaming ?? false;
  const auth = factoryOptions.antigravityAuth;
  let aborted = false;
  let activeChild: ChildProcess | null = null;
  let exited: Promise<void> = Promise.resolve();
  let cancelActive: (() => void) | null = null;
  let abandonInteractions: (() => void) | null = null;
  let forceKillTimer: NodeJS.Timeout | null = null;
  let activeSteer: ((blocks: AcpContentBlock[]) => boolean) | null = null;
  let takeUnsent: (() => ContentChunk[]) | null = null;

  const abort = (): void => {
    aborted = true;
    // Before session/cancel, so the prompt's end cannot withdraw them first.
    abandonInteractions?.();
    cancelActive?.();
    const child = activeChild;
    if (!child || child.exitCode !== null || child.signalCode !== null || forceKillTimer) return;
    forceKillTimer = setTimeout(() => void signalProcessTree(child, "SIGKILL"), ABORT_FORCE_KILL_MS);
    forceKillTimer.unref();
  };

  /** `/usage`: opens no session. A failed read is still a report, since a failed first run would be redelivered. */
  async function readAccountUsage(workingDirectory: string, options: RunnerExecutionOptions): Promise<AntigravityUsageReport> {
    if (auth?.mode === "managed") return unavailableUsage(ANTIGRAVITY_USAGE_MANAGED_KEY_MESSAGE);
    try {
      const executable = await resolveAntigravityExecutablePath();
      const usage = startAntigravityUsage(executable, workingDirectory, buildAntigravitySubprocessEnv(options.threadId, auth, options.threadContext));
      exited = usage.report.then(() => {});
      cancelActive = usage.stop;
      // An abort during the executable lookup had no process to stop.
      if (aborted) usage.stop();
      return await usage.report;
    } catch (error) {
      // Only the lookup and launch throw, with Convoy's or Node's own message.
      return unavailableUsage(error instanceof Error ? error.message : String(error));
    } finally {
      cancelActive = null;
    }
  }

  return {
    async *execute(
      workingDirectory: string,
      prompt: string,
      options: RunnerExecutionOptions
    ): AsyncGenerator<ContentChunk, RunnerExecutionResult, unknown> {
      takeUnsent = null;
      aborted = false;
      if (auth?.mode === "disabled") throw new RunnerExecutionError(ANTIGRAVITY_DISABLED_MESSAGE, { continuationId: options.continuationId });
      if (options.rawRuntimeCommand === true && /^\/usage(\s|$)/.test(prompt)) {
        const report = await readAccountUsage(workingDirectory, options);
        if (aborted) throw new RunnerExecutionError("Antigravity run aborted", { continuationId: options.continuationId });
        yield { type: "convoy.account_usage", data: JSON.stringify(report) };
        return { continuationId: options.continuationId };
      }
      const executable = await resolveAntigravityExecutablePath();
      // Ask to approve is agy's own `default` session mode; Act is the spawn flag.
      const args = options.cliMode === "default" ? ["acp"] : ["acp", "--dangerously-skip-permissions"];
      const convoyMcp = factoryOptions.convoyMcp;
      const geminiDir = convoyMcp
        ? await createRunGeminiDir(convoyMcp, options.threadContext).catch((error: unknown) => {
            console.warn(`[Antigravity] no per-run config (${error instanceof Error ? error.message : String(error)}); MCP writes show as "MCP client"`);
            return undefined;
          })
        : undefined;
      if (geminiDir) args.push("--gemini-dir", geminiDir);
      const child = spawn(executable.command, [...executable.args, ...args], {
        cwd: workingDirectory,
        env: buildAntigravitySubprocessEnv(options.threadId, auth, options.threadContext),
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
      activeChild = child;
      exited = new Promise((resolve) => {
        child.once("exit", () => resolve());
        // With a PID this is a failed signal, and the process lives on.
        child.on("error", () => { if (child.pid === undefined) resolve(); });
      });
      // After exit: agy may outlive the run by the abort grace period.
      if (geminiDir) void exited.then(() => rm(geminiDir, { recursive: true, force: true })).catch(() => {});

      const stderrTail: string[] = [];
      child.stderr?.setEncoding("utf8").on("data", (data: string) => {
        for (const line of data.split("\n").map((entry) => entry.trim()).filter(Boolean)) {
          debugLog("stderr", line);
          stderrTail.push(line.slice(0, 512));
          if (stderrTail.length > STDERR_TAIL_LINES) stderrTail.shift();
        }
      });
      child.stdin?.on("error", () => {});

      const chunks: ContentChunk[] = [];
      let done = false;
      let wake: (() => void) | null = null;
      const push = (chunk: ContentChunk) => {
        chunks.push(chunk);
        wake?.();
      };
      const finish = () => {
        done = true;
        wake?.();
      };

      let sessionId = options.continuationId;
      const compacting = options.rawRuntimeCommand === true && /^\/compact(\s|$)/.test(prompt);
      let compactionOpen = false;
      let segment: { type: "convoy/acp_text" | "convoy/acp_reasoning"; text: string } | null = null;
      const closeSegment = () => {
        if (segment && segment.text.length > 0) push({ type: segment.type, data: JSON.stringify({ sessionId, text: segment.text }) });
        segment = null;
      };
      takeUnsent = () => {
        closeSegment();
        return chunks.splice(0);
      };
      // The run ends when the last prompt has answered and no non-daemon command is still running.
      let prompted = false;
      let openPrompts = 0;
      const runningCommands = new Map<string, string>();
      // Daemons may never finish, so they never hold the run; later partial updates omit rawInput.
      const daemons = new Set<string>();
      const usage: Record<string, number> = {};
      const settle = () => {
        // An open card means agy is waiting for the user, and its reply goes on after the answer.
        if (!prompted || openPrompts > 0 || runningCommands.size > 0 || interactions.pendingCount() > 0) return;
        closeSegment();
        finish();
      };
      let settleTimer: NodeJS.Timeout | null = null;
      let lastActivityAt = Date.now();
      let idleTimedOut = false;
      let failure: string | null = null;
      const bridgeAbort = new AbortController();
      abandonInteractions = () => bridgeAbort.abort();
      const interactions = createAntigravityInteractions({ bridge: options.interactionBridge, signal: bridgeAbort.signal });

      const acp = createAcpClient(
        { stdin: child.stdin!, stdout: child.stdout! },
        {
          onSessionUpdate(params) {
            lastActivityAt = Date.now();
            debugLog("update", JSON.stringify(params));
            const update = isRecord(params.update) ? params.update : {};
            const kind = typeof update.sessionUpdate === "string" ? update.sessionUpdate : "";
            // Only a usage_update with nothing after it for USAGE_SETTLE_MS ends a late reply.
            if (kind !== "usage_update" && settleTimer) clearTimeout(settleTimer);
            if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
              const type = kind === "agent_message_chunk" ? "convoy/acp_text" : "convoy/acp_reasoning";
              const content = isRecord(update.content) ? update.content : {};
              if (segment?.type !== type) {
                closeSegment();
                segment = { type, text: "" };
              }
              segment.text += typeof content.text === "string" ? content.text : "";
              if (partialStreaming) push({ type: "session/update", data: JSON.stringify(params) });
              return;
            }
            if (UNFORWARDED_UPDATES.has(kind)) return;
            if (METADATA_UPDATES.has(kind)) {
              // The compaction call's usage is the old context plus the summary, not what is left.
              if (!(compacting && kind === "usage_update")) push({ type: "session/update", data: JSON.stringify(params) });
              // usage_update closes each reply, including one agy sends after a backgrounded command.
              if (kind === "usage_update") {
                if (settleTimer) clearTimeout(settleTimer);
                settleTimer = setTimeout(settle, USAGE_SETTLE_MS);
              }
              return;
            }
            closeSegment();
            const isTool = kind === "tool_call" || kind === "tool_call_update";
            push({ type: "session/update", data: JSON.stringify({ ...params, update: isTool ? compactToolUpdate(update) : update }) });
            if (!isTool || typeof update.toolCallId !== "string") return;
            const id = update.toolCallId;
            if (isRecord(update.rawInput) && update.rawInput.IsDaemon === true) daemons.add(id);
            if (update.status === "completed" || update.status === "failed" || daemons.has(id)) {
              runningCommands.delete(id);
              // Stopped: agy kills the commands on cancel, and no reply follows.
              if (aborted) settle();
            } else if (update.kind === "execute") {
              runningCommands.set(id, typeof update.title === "string" ? update.title : (runningCommands.get(id) ?? id));
            }
          },
          onRequestPermission(request) {
            lastActivityAt = Date.now();
            if (settleTimer) clearTimeout(settleTimer);
            return interactions.onRequestPermission(request);
          },
        },
        "Antigravity"
      );

      child.on("error", (error) => {
        failure = error.message;
        acp.close(error.message);
        finish();
      });
      // `close` waits for every holder of the pipes; a command in its own session can hold them forever.
      child.once("exit", () => setTimeout(() => { for (const pipe of child.stdio) pipe?.destroy(); }, STDIO_DRAIN_MS).unref());
      child.once("close", (code, signal) => {
        acp.close("agy exited");
        failure ??= `agy acp exited before the turn completed (${code !== null ? `exit code ${code}` : `signal ${signal ?? "unknown"}`}).${
          stderrTail.length > 0 ? ` Stderr: ${stderrTail.join(" | ")}` : ""
        }`;
        finish();
      });

      const idleWatchdog = setInterval(() => {
        // A run parked on a card is waiting for the user, not idle (OS-1463).
        if (interactions.pendingCount() > 0) lastActivityAt = Date.now();
        if (Date.now() - lastActivityAt > IDLE_TIMEOUT_MS && !idleTimedOut) {
          idleTimedOut = true;
          // Cancel, not a bare kill: a backgrounded command runs in its own session and survives the group kill.
          abort();
        }
      }, IDLE_CHECK_INTERVAL_MS);
      idleWatchdog.unref();

      const fail = (message: string) =>
        new RunnerExecutionError(message, { continuationId: sessionId, launchFailed: child.pid === undefined });

      try {
        const initialized = await acp.initialize({ fs: { readTextFile: false, writeTextFile: false }, terminal: false });
        const append = systemAppend(options, geminiDir !== undefined);
        const meta = isRecord(initialized.agentCapabilities?._meta) ? initialized.agentCapabilities._meta : {};
        const canAppend = isRecord(meta.antigravity) && isRecord(meta.antigravity.systemPrompt) && meta.antigravity.systemPrompt.append === true;
        const opened = await openSession(acp, workingDirectory, options, canAppend ? { antigravity: { systemPrompt: { append } } } : undefined, auth?.mode === "managed");
        sessionId = opened.sessionId;
        yield {
          type: "convoy/acp_session",
          data: JSON.stringify({ sessionId, agentVersion: initialized.agentInfo?.version ?? null }),
        };
        // Set on every run: session/resume comes back on the account default.
        const selected = await applyModelSelection(acp, sessionId, opened.configOptions, { model: options.resolvedCliModel, effort: options.resolvedCliEffort });
        const effectiveModel = selected.find((option) => option.category === "model")?.currentValue || undefined;

        if (aborted) throw fail("Antigravity run aborted");
        const openedSession = sessionId;
        cancelActive = () => acp.cancel(openedSession);
        interactions.startPrompt();
        const images = (options.bootstrapInput ?? []).filter(isAcpContentBlock);
        const compaction = (phase: "started" | "completed" | "failed"): ContentChunk => {
          compactionOpen = phase === "started";
          return { type: ANTIGRAVITY_COMPACTION_CHUNK, data: JSON.stringify({ sessionId, phase }) };
        };
        if (compacting) push(compaction("started"));
        const sendPrompt = (blocks: AcpContentBlock[]) => {
          prompted = true;
          openPrompts += 1;
          acp.prompt(openedSession, blocks).then(
            (result) => {
              if (!canAppend) recordConvoyInstructions(openedSession, options, geminiDir !== undefined);
              addUsage(usage, result.usage);
              // A steered prompt answers the one before it with end_turn; the turn goes on.
              if (--openPrompts > 0) return;
              interactions.endPrompt();
              closeSegment();
              if (compacting) {
                const compacted = result.stopReason === "end_turn";
                if (compacted) forgetConvoyInstructions(options.threadId);
                push(compaction(compacted ? "completed" : "failed"));
              }
              const summed = Object.keys(usage).length > 0 ? { usage } : {};
              const model = effectiveModel ? { model: effectiveModel } : {};
              push({ type: "convoy/acp_prompt_result", data: JSON.stringify({ sessionId, ...result, ...summed, ...model }) });
              failure = null;
              if (aborted) finish();
              else settle();
            },
            (error: unknown) => {
              openPrompts -= 1;
              // A failed prompt fails the run: abandon open requests, don't withdraw them.
              bridgeAbort.abort();
              interactions.endPrompt();
              closeSegment();
              failure ??= error instanceof Error ? error.message : String(error);
              finish();
            }
          );
        };
        // A session can open without taking the instructions (model refused, raw command), so the record decides, not the resume.
        const instructed = hasConvoyInstructions(openedSession, options, geminiDir !== undefined);
        const text = canAppend
          ? prompt
          : withFirstMessageAgentInstructions(prompt, instructed ? options : { ...options, continuationId: undefined }, geminiDir !== undefined);
        sendPrompt([...images, { type: "text", text }]);
        // Steering is another session/prompt; with none open the message waits for the next run.
        activeSteer = (blocks) => {
          if (done || aborted || openPrompts === 0) return false;
          sendPrompt(blocks);
          return true;
        };

        for (;;) {
          const chunk = chunks.shift();
          if (chunk) {
            yield chunk;
            continue;
          }
          if (done) break;
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = null;
        }

        // A prompt that never answered still resolves the pending "Compacting…" row.
        if (compactionOpen) yield compaction("failed");
        if (idleTimedOut) {
          const still = [...runningCommands.values()].map((title) => `\`${title}\``).join(", ");
          throw fail(
            `Antigravity produced no output for ${IDLE_TIMEOUT_MS / 60_000} minutes and was terminated.${still ? ` Still running: ${still}.` : ""}`
          );
        }
        if (aborted) throw fail("Antigravity run aborted");
        if (failure !== null) throw fail(failure);
        return { continuationId: sessionId };
      } catch (error) {
        if (error instanceof RunnerExecutionError) throw error;
        if (aborted) throw fail("Antigravity run aborted");
        throw fail(failure ?? (error instanceof Error ? error.message : String(error)));
      } finally {
        activeSteer = null;
        clearInterval(idleWatchdog);
        if (settleTimer) clearTimeout(settleTimer);
        bridgeAbort.abort();
        abandonInteractions = null;
        if (forceKillTimer) clearTimeout(forceKillTimer);
        forceKillTimer = null;
        cancelActive = null;
        acp.close("run finished");
        if (child.exitCode === null && child.signalCode === null) {
          // agy reports a stopped command failed before it reaps it, and the group kill can't reach it.
          if (aborted) setTimeout(() => void signalProcessTree(child, "SIGKILL"), ABORT_FORCE_KILL_MS).unref();
          else void signalProcessTree(child, "SIGKILL");
        }
        if (activeChild === child) activeChild = null;
      }
    },

    steer(injection: PreparedRuntimeExecution): boolean {
      const images = (injection.bootstrapInput ?? []).filter(isAcpContentBlock);
      return activeSteer?.([...images, { type: "text", text: injection.prompt }]) ?? false;
    },

    abort,

    takeUnsent: () => takeUnsent?.() ?? [],

    async shutdown(): Promise<void> {
      abort();
      await exited;
    },
  };
}
