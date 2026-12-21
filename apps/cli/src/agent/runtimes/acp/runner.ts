import { spawn, type ChildProcess } from "node:child_process";
import { isRecord } from "../../sdk/adapters/adapter-interface.js";
import { signalProcessTree } from "../../sdk/runtime/process-group.js";
import type { ResolvedExecutable } from "../../sdk/types.js";
import {
  RunnerExecutionError,
  type CliRuntimeRunner,
  type ContentChunk,
  type RunnerExecutionOptions,
  type RunnerExecutionResult,
} from "../contracts.js";
import { getDebugLevel } from "../debug.js";
import { withFirstMessageAgentInstructions } from "../agent-instructions.js";
import { JsonRpcError } from "../json-rpc.js";
import { ACP_AUTH_REQUIRED_CODE, createAcpClient, type AcpConfigOption } from "./client.js";
import { createAcpInteractions } from "./interactions.js";
import { boundToolStrings } from "./streaming.js";

/** One ACP agent process per run. Spec: docs/specs/cli-acp-runtime.md. */

/** What the shared runner needs to know about one ACP agent. */
export interface AcpAgent {
  label: string;
  resolveExecutable(): Promise<ResolvedExecutable>;
  /** argv after the executable's own, e.g. `["--acp"]`. */
  args: string[];
  env(options: RunnerExecutionOptions): NodeJS.ProcessEnv;
  signInMessage: string;
  /** A session config option that must hold `value` for the agent to ask, set in Ask to approve (Copilot's `allow_all`). */
  approvalOption?: { id: string; value: string; unconfirmedMessage: string };
}

/** No ACP traffic for this long mid-run fails the run. */
const IDLE_TIMEOUT_MS = 600_000;
const IDLE_CHECK_INTERVAL_MS = 30_000;
const ABORT_FORCE_KILL_MS = 5_000;
const STDERR_TAIL_LINES = 12;
/** After the agent exits, how long a command that inherited its pipes may hold them. */
const STDIO_DRAIN_MS = 2_000;

/** Updates nothing reads yet; slice 4 (OS-3216) forwards the command list. */
const UNFORWARDED_UPDATES = new Set(["session_info_update", "current_mode_update", "config_option_update", "available_commands_update"]);

const TERMINAL_TOOL_STATUSES = new Set(["completed", "failed"]);

export const continuationUnsupportedMessage = (label: string) =>
  `Convoy can't reopen a ${label} session yet, so this thread can't take a follow-up. Start a new thread.`;

export function createAcpRunner(agent: AcpAgent, factoryOptions: { partialStreaming?: boolean }): CliRuntimeRunner {
  const { label } = agent;
  const partialStreaming = factoryOptions.partialStreaming ?? false;
  let aborted = false;
  let activeChild: ChildProcess | null = null;
  /** The active child's pipes are open: it runs, or a command it left holds them. */
  let activeOpen = false;
  let exited: Promise<void> = Promise.resolve();
  let cancelActive: (() => void) | null = null;
  let abandonInteractions: (() => void) | null = null;
  let forceKillTimer: NodeJS.Timeout | null = null;

  const debugLog = (kind: string, payload: string) => {
    if (getDebugLevel() >= 1) console.log(`[${label}:${kind}] ${payload.slice(0, 400)}`);
  };

  const abort = (): void => {
    aborted = true;
    // Before session/cancel, so the prompt's end cannot withdraw them first.
    abandonInteractions?.();
    cancelActive?.();
    const child = activeChild;
    if (!child || !activeOpen || forceKillTimer) return;
    forceKillTimer = setTimeout(() => void signalProcessTree(child, "SIGKILL"), ABORT_FORCE_KILL_MS);
    forceKillTimer.unref();
  };

  return {
    async *execute(workingDirectory: string, prompt: string, options: RunnerExecutionOptions): AsyncGenerator<ContentChunk, RunnerExecutionResult, unknown> {
      aborted = false;
      // Never a fresh session in place of a lost one (OS-3214 adds session/load).
      if (options.continuationId) throw new RunnerExecutionError(continuationUnsupportedMessage(label), { continuationId: options.continuationId });
      let executable: ResolvedExecutable;
      try {
        executable = await agent.resolveExecutable();
      } catch (error) {
        throw new RunnerExecutionError(`${label} is not installed on this machine: ${error instanceof Error ? error.message : String(error)}`, { launchFailed: true });
      }
      if (aborted) throw new RunnerExecutionError(`${label} run aborted`);
      const child = spawn(executable.command, [...executable.args, ...agent.args], {
        cwd: workingDirectory,
        env: agent.env(options),
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
      activeChild = child;
      activeOpen = true;
      let closed = false;
      let markClosed = () => {};
      exited = new Promise((resolve) => {
        markClosed = () => {
          closed = true;
          if (activeChild === child) activeOpen = false;
          resolve();
        };
      });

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

      let sessionId: string | undefined;
      let segment: { type: "convoy/acp_text" | "convoy/acp_reasoning"; text: string } | null = null;
      const closeSegment = () => {
        if (segment && segment.text.length > 0) push({ type: segment.type, data: JSON.stringify({ sessionId, text: segment.text }) });
        segment = null;
      };
      // Every way a run ends keeps the text streamed so far.
      const finish = () => {
        closeSegment();
        done = true;
        wake?.();
      };
      // Tool patches merged by id: one input row, then one final row (spec: #tool-calls).
      const tools = new Map<string, Record<string, unknown>>();
      const pushUpdate = (params: Record<string, unknown>, update: Record<string, unknown>) =>
        push({ type: "session/update", data: JSON.stringify({ ...params, update: boundToolStrings(update) }) });

      let lastActivityAt = Date.now();
      let idleTimedOut = false;
      let failure: string | null = null;
      const bridgeAbort = new AbortController();
      abandonInteractions = () => bridgeAbort.abort();
      const interactions = createAcpInteractions({
        bridge: options.interactionBridge,
        signal: bridgeAbort.signal,
        askUser: options.cliMode === "default",
        label,
      });

      const acp = createAcpClient(
        { stdin: child.stdin!, stdout: child.stdout! },
        {
          onSessionUpdate(params) {
            lastActivityAt = Date.now();
            debugLog("update", JSON.stringify(params));
            const update = isRecord(params.update) ? params.update : {};
            const kind = typeof update.sessionUpdate === "string" ? update.sessionUpdate : "";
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
            // The context meter; it does not close a text segment.
            if (kind === "usage_update") return push({ type: "session/update", data: JSON.stringify(params) });
            closeSegment();
            const id = typeof update.toolCallId === "string" ? update.toolCallId : undefined;
            if ((kind !== "tool_call" && kind !== "tool_call_update") || !id) return pushUpdate(params, update);
            const merged = { ...tools.get(id), ...update };
            // The input row goes first even when the first event is already final.
            if (!tools.has(id)) pushUpdate(params, { ...merged, sessionUpdate: "tool_call" });
            if (TERMINAL_TOOL_STATUSES.has(String(merged.status))) {
              tools.delete(id);
              pushUpdate(params, { ...merged, sessionUpdate: "tool_call_update" });
            } else {
              tools.set(id, merged);
            }
          },
          onRequestPermission(request) {
            lastActivityAt = Date.now();
            return interactions.onRequestPermission(request);
          },
        },
        label
      );

      // The first outcome wins: an exit after the prompt answered leaves the turn answered.
      let answered = false;
      const exitedEarly = (code: number | null, signal: NodeJS.Signals | null) => {
        acp.close(`${label} exited`);
        if (!answered) {
          failure ??= `${label} exited before the turn completed (${code !== null ? `exit code ${code}` : `signal ${signal ?? "unknown"}`}).${
            stderrTail.length > 0 ? ` Stderr: ${stderrTail.join(" | ")}` : ""
          }`;
        }
        finish();
      };
      child.once("error", (error) => {
        if (!answered) failure = `${label} could not start (${executable.command}): ${error.message}`;
        acp.close(error.message);
        markClosed();
        finish();
      });
      child.once("close", (code, signal) => {
        markClosed();
        exitedEarly(code, signal);
      });
      child.once("exit", (code, signal) => {
        // On POSIX the group goes when the agent does, pipes closed or not.
        if (process.platform !== "win32") void signalProcessTree(child, "SIGKILL");
        // `close` waits for every holder of the pipes; a command in its own session can hold them forever.
        setTimeout(() => {
          if (closed) return;
          void signalProcessTree(child, "SIGKILL");
          child.stdin?.destroy();
          child.stdout?.destroy();
          child.stderr?.destroy();
          markClosed();
          exitedEarly(code, signal);
        }, STDIO_DRAIN_MS).unref();
      });

      const idleWatchdog = setInterval(() => {
        // A run parked on a card is waiting for the user, not idle (OS-1463).
        if (interactions.pendingCount() > 0) lastActivityAt = Date.now();
        if (Date.now() - lastActivityAt > IDLE_TIMEOUT_MS && !idleTimedOut) {
          idleTimedOut = true;
          abort();
        }
      }, IDLE_CHECK_INTERVAL_MS);
      idleWatchdog.unref();

      const fail = (message: string) => new RunnerExecutionError(message, { continuationId: sessionId, launchFailed: child.pid === undefined });
      const stoppedError = () =>
        fail(idleTimedOut ? `${label} produced no output for ${IDLE_TIMEOUT_MS / 60_000} minutes and was terminated.` : `${label} run aborted`);
      // Stop can land during any setup request; nothing after it may reach the agent.
      const stopIfAborted = () => {
        if (aborted) throw stoppedError();
      };

      try {
        const initialized = await acp.initialize({ fs: { readTextFile: false, writeTextFile: false }, terminal: false });
        stopIfAborted();
        if (initialized.protocolVersion !== 1) {
          throw fail(`${label} speaks ACP protocol version ${initialized.protocolVersion ?? "unknown"}; Convoy needs version 1. Update ${label}.`);
        }
        let configOptions: AcpConfigOption[];
        try {
          ({ sessionId, configOptions } = await acp.newSession({ cwd: workingDirectory }));
        } catch (error) {
          if (error instanceof JsonRpcError && error.code === ACP_AUTH_REQUIRED_CODE) throw fail(agent.signInMessage);
          throw error;
        }
        yield { type: "convoy/acp_session", data: JSON.stringify({ sessionId, agentVersion: initialized.agentInfo?.version ?? null }) };
        stopIfAborted();
        // Ask to approve only works while the agent asks: prompt only once the agent confirms it will.
        const approval = agent.approvalOption;
        if (approval && options.cliMode === "default") {
          let current = configOptions.find((option) => option.id === approval.id)?.currentValue;
          if (current !== undefined && current !== approval.value) {
            const updated = await acp.setConfigOption(sessionId, approval.id, approval.value);
            stopIfAborted();
            current = updated.find((option) => option.id === approval.id)?.currentValue;
          }
          if (current !== approval.value) throw fail(approval.unconfirmedMessage);
        }

        const openedSession = sessionId;
        cancelActive = () => acp.cancel(openedSession);
        interactions.startPrompt();
        acp.prompt(openedSession, [{ type: "text", text: withFirstMessageAgentInstructions(prompt, options) }]).then(
          (result) => {
            answered = true;
            interactions.endPrompt();
            closeSegment();
            push({ type: "convoy/acp_prompt_result", data: JSON.stringify({ sessionId, ...result }) });
            failure = null;
            finish();
          },
          (error: unknown) => {
            // A failed prompt fails the run: abandon open requests, don't withdraw them.
            bridgeAbort.abort();
            interactions.endPrompt();
            failure ??= error instanceof Error ? error.message : String(error);
            finish();
          }
        );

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

        stopIfAborted();
        if (failure !== null) throw fail(failure);
        return { continuationId: sessionId };
      } catch (error) {
        if (error instanceof RunnerExecutionError) throw error;
        stopIfAborted();
        throw fail(failure ?? (error instanceof Error ? error.message : String(error)));
      } finally {
        clearInterval(idleWatchdog);
        bridgeAbort.abort();
        abandonInteractions = null;
        if (forceKillTimer) clearTimeout(forceKillTimer);
        forceKillTimer = null;
        cancelActive = null;
        acp.close("run finished");
        if (!closed) void signalProcessTree(child, "SIGKILL");
        if (activeChild === child) activeChild = null;
      }
    },

    abort,

    async shutdown(): Promise<void> {
      abort();
      await exited;
    },
  };
}
