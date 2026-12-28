import { spawn, type ChildProcess } from "node:child_process";
import { realpath, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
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
import { redactSecrets } from "../../../lib/config/convex-client.js";
import { convoyMcpHeaders, type ConvoyMcpServer } from "../../../lib/constants.js";
import { makePrivateTempDir, removeStaleTempDirs } from "../../../lib/paths.js";
import { getDebugLevel } from "../debug.js";
import { recordConvoyInstructions, withFirstMessageAgentInstructions } from "../agent-instructions.js";
import { JsonRpcError } from "../json-rpc.js";

/** JSON-RPC's code for a method the client doesn't offer. */
const METHOD_NOT_FOUND_CODE = -32601;
/** How much of a write's content its approval card shows. */
const CARD_CONTENT_CHARS = 2_000;
/** Characters of terminal output one tool row carries, split between its terminals; under the 100,000-character chunk budget. */
const TERMINAL_TEXT_BUDGET = 60_000;
const MAX_TOOL_UPDATE_CHARS = 100_000;
/** Starts a terminal's text in a row when its earlier output was cut. */
export const EARLIER_OUTPUT_OMITTED = "[earlier output omitted]\n";
import {
  ACP_AUTH_REQUIRED_CODE,
  ACP_PERMISSION_CANCELLED,
  ACP_RESOURCE_NOT_FOUND_CODE,
  createAcpClient,
  isAcpContentBlock,
  parseAcpConfigOptions,
  type AcpConfigOption,
  type AcpHttpMcpServer,
} from "./client.js";
import { parseWriteRequest, readWorkspaceFile, writeWorkspaceFile } from "./files.js";
import { createAcpInteractions, type AlwaysAllowScope } from "./interactions.js";
import { acpEffortLevels, acpErrorReason, acpModelName, currentAcpEffort, currentAcpModel, isAcpRefusal, setAcpEffort, setAcpModel } from "./models.js";
import { boundToolUpdate, commandListData } from "./streaming.js";
import { checkTerminalDirectory, createAcpTerminals, parseTerminalRequest, quoteArgv, STDIO_DRAIN_MS } from "./terminal.js";

/** One ACP agent process per run; a follow-up loads the thread's session. Spec: docs/specs/cli-acp-runtime.md. */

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
  alwaysAllowScope?: AlwaysAllowScope;
  /** Takes the Convoy server in a launch file instead of the session, so it wins over the agent's own `convoy` entries (spec: #project-mcp). */
  mcpConfigFile?: { content(server: { url: string; headers: Record<string, string> }): string; args(file: string): string[] };
  /** The model and effort to set on the session it opened; `defaultModel` when the thread is on Default. */
  modelSelection?(
    options: RunnerExecutionOptions,
    configOptions: AcpConfigOption[]
  ): Promise<{ model?: string; effort?: string; defaultModel: boolean }>;
}

const MCP_DIR_PREFIX = "convoy-acp-mcp-";
const MCP_DIR_PATTERN = /^convoy-acp-mcp-(\d+)-[A-Za-z0-9]{6}$/;
const MCP_FILE = "mcp.json";
/** Characters of a stderr line held while its newline is awaited; past this it counts as a line. */
const STDERR_PARTIAL_CHARS = 8_192;

/** Removes launch-file folders a CLI process that's gone left behind. */
function sweepStaleMcpDirs(): void {
  void removeStaleTempDirs((name) => {
    const pid = Number(MCP_DIR_PATTERN.exec(name)?.[1]);
    if (!pid) return false;
    try {
      process.kill(pid, 0);
      return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ESRCH";
    }
  }, [MCP_FILE]).catch(() => {});
}

/** No ACP traffic for this long mid-run fails the run. */
const IDLE_TIMEOUT_MS = 600_000;
const IDLE_CHECK_INTERVAL_MS = 30_000;
const ABORT_FORCE_KILL_MS = 5_000;
const STDERR_TAIL_LINES = 12;
/** How long setup waits for the rest of a line the agent began writing. */
const LINE_END_TIMEOUT_MS = 2_000;

/** Updates nothing reads. */
const UNFORWARDED_UPDATES = new Set(["session_info_update", "current_mode_update", "config_option_update"]);

const TERMINAL_TOOL_STATUSES = new Set(["completed", "failed"]);

export const continuationUnsupportedMessage = (label: string) =>
  `${label} on this machine can't reopen a saved session, so this thread can't continue here. Start a new thread to continue.`;

export const sessionLostMessage = (label: string) =>
  `${label} no longer has this thread's session, so it can't continue the conversation. Start a new thread to continue.`;

const sentence = (reason: string) => (/[.!?]$/.test(reason) ? reason : `${reason}.`);

export const modelRefusedMessage = (label: string, model: string, defaultModel: boolean, reason: string) =>
  `${label} can't run ${defaultModel ? "its default model" : "the model"} "${model}": ${sentence(reason)} Pick another model in the composer, then send the message again.`;

export const effortRefusedMessage = (label: string, effort: string, model: string, reason: string, pick: "level" | "model" = "level") =>
  `${label} can't use the reasoning effort "${effort}" on "${model}": ${sentence(reason)} Pick another ${pick} in the composer, then send the message again.`;

export const imagesUnsupportedMessage = (label: string) =>
  `${label} on this machine doesn't accept images, so it would not see the ones attached to this message. Update ${label}, or send the message without images.`;

export const mcpTransportUnsupportedMessage = (label: string) =>
  `${label} on this machine can't connect to an MCP server over HTTP, so it can't reach this project's Convoy tools. Update ${label}.`;

export const commandNeedsSessionMessage = (label: string) =>
  `${label} runs slash commands only after the thread's first reply. Send an ordinary message first, then the command.`;

export function createAcpRunner(agent: AcpAgent, factoryOptions: { partialStreaming?: boolean; convoyMcp?: ConvoyMcpServer }): CliRuntimeRunner {
  const { label } = agent;
  const { convoyMcp } = factoryOptions;
  if (convoyMcp && agent.mcpConfigFile) sweepStaleMcpDirs();
  const partialStreaming = factoryOptions.partialStreaming ?? false;
  let aborted = false;
  let activeChild: ChildProcess | null = null;
  /** The active child's pipes are open: it runs, or a command it left holds them. */
  let activeOpen = false;
  let exited: Promise<void> = Promise.resolve();
  let cancelActive: (() => void) | null = null;
  let abandonInteractions: (() => void) | null = null;
  let forceKillTimer: NodeJS.Timeout | null = null;
  /** Rejects a setup step that waits on more than the agent, such as Copilot's model inventory. */
  let wakeOnAbort: (() => void) | null = null;
  let killTerminals: (() => void) | null = null;
  let takeUnsent: (() => ContentChunk[]) | null = null;

  /** The run's MCP bearer; no failure or debug line shows it. */
  let secrets: string[] = [];
  const debugLog = (kind: string, payload: string) => {
    if (getDebugLevel() >= 1) console.log(`[${label}:${kind}] ${redactSecrets(payload, secrets).slice(0, 400)}`);
  };

  const abort = (): void => {
    aborted = true;
    wakeOnAbort?.();
    // Before session/cancel, so the prompt's end cannot withdraw them first.
    abandonInteractions?.();
    killTerminals?.();
    cancelActive?.();
    const child = activeChild;
    if (!child || !activeOpen || forceKillTimer) return;
    forceKillTimer = setTimeout(() => void signalProcessTree(child, "SIGKILL"), ABORT_FORCE_KILL_MS);
    forceKillTimer.unref();
  };

  return {
    async *execute(workingDirectory: string, prompt: string, options: RunnerExecutionOptions): AsyncGenerator<ContentChunk, RunnerExecutionResult, unknown> {
      aborted = false;
      takeUnsent = null;
      // The project's Convoy server, under the name `convoy init` writes (spec: #project-mcp).
      const mcpHeaders = convoyMcp && convoyMcpHeaders(convoyMcp, options.threadContext);
      const mcpServers: AcpHttpMcpServer[] =
        convoyMcp && mcpHeaders && !agent.mcpConfigFile
          ? [{ type: "http", name: "convoy", url: convoyMcp.url, headers: Object.entries(mcpHeaders).map(([name, value]) => ({ name, value })) }]
          : [];
      secrets = mcpHeaders ? [mcpHeaders.Authorization.replace(/^Bearer /, "")] : [];
      // A command must be the whole prompt, so a fresh session would never get the first-message instructions.
      if (options.rawRuntimeCommand && !options.continuationId) throw new RunnerExecutionError(commandNeedsSessionMessage(label));
      let executable: ResolvedExecutable;
      try {
        executable = await agent.resolveExecutable();
      } catch (error) {
        throw new RunnerExecutionError(`${label} is not installed on this machine: ${error instanceof Error ? error.message : String(error)}`, {
          launchFailed: true,
          continuationId: options.continuationId,
        });
      }
      if (aborted) throw new RunnerExecutionError(`${label} run aborted`, { continuationId: options.continuationId });
      const launchArgs = [...agent.args];
      let mcpDir: string | undefined;
      if (convoyMcp && mcpHeaders && agent.mcpConfigFile) {
        try {
          mcpDir = await makePrivateTempDir(`${MCP_DIR_PREFIX}${process.pid}-`);
          // A TMPDIR in the checkout would put the key where the agent's tools and `git add` reach it.
          // A workspace that's gone fails at spawn instead, as a launch failure the processor recovers from.
          const workspace = await realpath(workingDirectory).catch(() => undefined);
          const fromWorkspace = workspace === undefined ? ".." : relative(workspace, mcpDir);
          if (fromWorkspace !== ".." && !fromWorkspace.startsWith(`..${sep}`) && !isAbsolute(fromWorkspace)) {
            throw new Error(`the temp folder ${mcpDir} is inside the workspace; set ${process.platform === "win32" ? "TEMP and TMP" : "TMPDIR"} to a folder outside it`);
          }
          const file = join(mcpDir, MCP_FILE);
          // "wx": a planted file or link fails the write instead of receiving the key.
          await writeFile(file, agent.mcpConfigFile.content({ url: convoyMcp.url, headers: mcpHeaders }), { mode: 0o600, flag: "wx" });
          launchArgs.push(...agent.mcpConfigFile.args(file));
          if (aborted) throw new Error("aborted");
        } catch (error) {
          if (mcpDir) await rm(mcpDir, { recursive: true, force: true });
          if (aborted) throw new RunnerExecutionError(`${label} run aborted`, { continuationId: options.continuationId });
          throw new RunnerExecutionError(
            `Convoy can't keep ${label}'s MCP config private: ${error instanceof Error ? error.message : String(error)}. It holds a key, so the run did not start.`,
            { continuationId: options.continuationId }
          );
        }
      }
      let child: ChildProcess;
      try {
        child = spawn(executable.command, [...executable.args, ...launchArgs], {
          cwd: workingDirectory,
          env: agent.env(options),
          stdio: ["pipe", "pipe", "pipe"],
          detached: process.platform !== "win32",
        });
      } catch (error) {
        // Thrown before the run's finally exists (E2BIG, say), so the file goes here.
        if (mcpDir) await rm(mcpDir, { recursive: true, force: true });
        throw new RunnerExecutionError(`${label} could not start (${executable.command}): ${error instanceof Error ? error.message : String(error)}`, {
          launchFailed: true,
          continuationId: options.continuationId,
        });
      }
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
      // Whole lines only, redacted before any cut, so a key split across reads can't slip through.
      let stderrPartial = "";
      const omittedLine = `[a stderr line over ${STDERR_PARTIAL_CHARS} characters was left out]`;
      const addStderrLine = (raw: string) => {
        const line = raw.length > STDERR_PARTIAL_CHARS ? omittedLine : redactSecrets(raw.trim(), secrets);
        if (!line) return;
        debugLog("stderr", line);
        stderrTail.push(line.slice(0, 512));
        if (stderrTail.length > STDERR_TAIL_LINES) stderrTail.shift();
      };
      // A line past the limit is dropped through its newline, so no cut can split a key.
      let stderrOverlong = false;
      const flushStderr = () => {
        if (!stderrOverlong) addStderrLine(stderrPartial);
        stderrPartial = "";
        stderrOverlong = false;
      };
      child.stderr?.setEncoding("utf8").on("data", (data: string) => {
        const lines = (stderrPartial + data).split("\n");
        stderrPartial = lines.pop() ?? "";
        for (const line of lines) {
          if (stderrOverlong) stderrOverlong = false;
          else addStderrLine(line);
        }
        if (stderrPartial.length > STDERR_PARTIAL_CHARS) {
          if (!stderrOverlong) addStderrLine(omittedLine);
          stderrOverlong = true;
          stderrPartial = "";
        }
      });
      child.stdin?.on("error", () => {});

      const chunks: ContentChunk[] = [];
      let done = false;
      let wake: (() => void) | null = null;
      // Uploads redact the key too, but only whole: a chunk cut later (a split text block) could keep a piece.
      const push = (chunk: ContentChunk) => {
        chunks.push(secrets.length > 0 ? { ...chunk, data: redactSecrets(chunk.data, secrets) } : chunk);
        wake?.();
      };

      let sessionId = options.continuationId;
      // The session the run reports. A new one only once the agent works on its first prompt, so a setup that fails starts fresh next time.
      let reportedSessionId = options.continuationId;
      let sessionChunk: ContentChunk | null = null;
      const publishSession = () => {
        if (!sessionChunk) return;
        reportedSessionId = sessionId;
        if (sessionId) recordConvoyInstructions(sessionId, options, convoyMcp !== undefined);
        push(sessionChunk);
        sessionChunk = null;
      };
      // Updates reach the transcript only once the prompt is out, so a load's replayed history is dropped.
      let prompting = false;
      // The approval option's value in the latest config snapshot since the last config request; null when none came.
      let notifiedApproval: string | undefined | null = null;
      const approval = agent.approvalOption;
      // The agent's command list, forwarded once per change, also when it came during setup.
      let commands: string | null = null;
      let sentCommands: string | null = null;
      const forwardCommands = () => {
        if (commands === null || commands === sentCommands) return;
        sentCommands = commands;
        push({ type: "session/update", data: commands });
      };
      let segment: { type: "convoy/acp_text" | "convoy/acp_reasoning"; text: string } | null = null;
      const closeSegment = () => {
        if (segment && segment.text.length > 0) push({ type: segment.type, data: JSON.stringify({ sessionId, text: segment.text }) });
        segment = null;
      };
      // Tool patches merged by id: one input row, then one final row (spec: #tool-calls).
      const tools = new Map<string, { params: Record<string, unknown>; update: Record<string, unknown> }>();
      const finishedTools = new Set<string>();
      const terminals = createAcpTerminals({ env: agent.env(options) });
      killTerminals = terminals.killAll;
      // A terminal the agent embeds lives only here, so the row carries its output as text, and its exit in `_meta`.
      // The terminals share one budget, so the row stays under the chunk limit however many it embeds.
      const withTerminalText = (content: unknown, total: number) => {
        if (!Array.isArray(content)) return content;
        const count = content.filter((entry) => isRecord(entry) && entry.type === "terminal").length;
        const budget = Math.floor(total / Math.max(count, 1));
        return content.map((entry) => {
          const terminal = isRecord(entry) && entry.type === "terminal" && typeof entry.terminalId === "string" ? terminals.snapshot(entry.terminalId) : undefined;
          if (!terminal) return entry;
          const { output: raw, command: ran, ...status } = terminal;
          // Redacted before the budget cuts them; a long command takes at most half.
          const [output, whole] = [redactSecrets(raw, secrets), redactSecrets(ran, secrets)];
          const command = whole.length > budget / 2 ? `${whole.slice(0, budget / 2)}…` : whole;
          const room = Math.max(0, budget - command.length);
          const cut = status.truncated || output.length > room;
          const text = `${cut ? EARLIER_OUTPUT_OMITTED : ""}${output.slice(Math.max(0, output.length - room))}`;
          return { type: "content", content: { type: "text", text }, _meta: { "convoy/terminal": { command, ...status } } };
        });
      };
      const pushUpdate = (params: Record<string, unknown>, update: Record<string, unknown>) => {
        const serialize = (budget: number) => {
          const row = update.content === undefined ? update : { ...update, content: withTerminalText(update.content, budget) };
          return JSON.stringify({ ...params, update: boundToolUpdate(redactSecrets(row, secrets)) });
        };
        let data = serialize(TERMINAL_TEXT_BUDGET);
        // JSON escaping and the rest of the row count toward storage too. Keep the exits on every retry.
        if (data.length > MAX_TOOL_UPDATE_CHARS && Array.isArray(update.content) && update.content.some((entry) => isRecord(entry) && entry.type === "terminal")) {
          for (const budget of [30_000, 10_000, 2_000, 0]) {
            data = serialize(budget);
            if (data.length <= MAX_TOOL_UPDATE_CHARS) break;
          }
        }
        push({ type: "session/update", data });
      };
      // The turn is over: close the text segment and fail each open tool with its output so far.
      const settle = () => {
        closeSegment();
        for (const [id, { params, update }] of tools) {
          const rawOutput = { ...(isRecord(update.rawOutput) ? update.rawOutput : {}), message: `${label} ended the turn before this finished.` };
          pushUpdate(params, { ...update, sessionUpdate: "tool_call_update", status: "failed", rawOutput });
          finishedTools.add(id);
        }
        tools.clear();
      };
      takeUnsent = () => {
        settle();
        return chunks.splice(0);
      };
      // Every way a run ends keeps the text and tool output streamed so far.
      const finish = () => {
        prompting = false;
        settle();
        done = true;
        wake?.();
      };

      let lastActivityAt = Date.now();
      let idleTimedOut = false;
      let failure: string | null = null;
      const bridgeAbort = new AbortController();
      abandonInteractions = () => bridgeAbort.abort();
      const askUser = options.cliMode === "default";
      const interactions = createAcpInteractions({
        bridge: options.interactionBridge,
        signal: bridgeAbort.signal,
        askUser,
        label,
        alwaysAllowScope: agent.alwaysAllowScope,
      });

      let waitsOpen = 0;
      // Writes this run started; the run ends only once each has finished or been refused.
      const writes = new Set<Promise<unknown>>();
      // Each request is parsed once, before any card, so the card shows what runs and no card asks about a refused request.
      const hostRequest = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
        const allow = async (action: Parameters<typeof interactions.authorizeHostAction>[0]) => {
          if (!(await interactions.authorizeHostAction(action))) throw new Error(`The user did not approve ${action.summary}.`);
        };
        switch (method) {
          case "fs/read_text_file":
            return readWorkspaceFile(workingDirectory, params);
          case "fs/write_text_file": {
            const request = await parseWriteRequest(workingDirectory, params);
            const clipped = request.content.length > CARD_CONTENT_CHARS;
            await allow({
              kind: "edit",
              summary: `writing ${request.path}`,
              // The card's copy is redacted before it's cut; the write keeps the content as sent.
              input: { file_path: request.path, content: redactSecrets(request.content, secrets).slice(0, CARD_CONTENT_CHARS) },
              description: `${request.approvedFile ? "Replaces this file's content." : "Creates this file."}${clipped ? ` Shows the first ${CARD_CONTENT_CHARS} of ${request.content.length} characters.` : ""}`,
            });
            const writing = writeWorkspaceFile(workingDirectory, askUser ? request : { ...request, approvedFile: undefined }, bridgeAbort.signal);
            writes.add(writing);
            void writing.finally(() => writes.delete(writing)).catch(() => {});
            return writing;
          }
          case "terminal/create": {
            const request = await parseTerminalRequest(workingDirectory, params);
            terminals.assertCanCreate();
            const command = quoteArgv([request.command, ...request.args]);
            const envNames = Object.keys(request.env);
            await allow({
              kind: "execute",
              summary: `running ${command}`,
              input: { command, cwd: request.cwd, ...(envNames.length > 0 ? { env: envNames } : {}) },
              description: `Runs in ${request.cwd}.${envNames.length > 0 ? ` Sets ${envNames.join(", ")} (values hidden).` : ""}`,
            });
            // The card may have stayed open a while: the directory must still be the one it showed.
            await checkTerminalDirectory(workingDirectory, request);
            return terminals.create(request);
          }
          case "terminal/output":
            return terminals.output(params);
          case "terminal/wait_for_exit":
            return terminals.waitForExit(params);
          case "terminal/kill":
            return terminals.kill(params);
          case "terminal/release":
            return terminals.release(params);
          default:
            throw new JsonRpcError(`Unsupported ACP request "${method}"`, method, METHOD_NOT_FOUND_CODE);
        }
      };

      // Whether stdout's last read ended inside a line, which the line reader holds until its newline.
      let partialLine = false;
      let onLineEnd: (() => void) | null = null;
      const lineEnd = () =>
        partialLine
          ? new Promise<void>((resolve, reject) => {
              const timer = setTimeout(() => reject(new Error(`${label} left a message unfinished during setup.`)), LINE_END_TIMEOUT_MS);
              onLineEnd = () => {
                clearTimeout(timer);
                resolve();
              };
            }).finally(() => (onLineEnd = null))
          : Promise.resolve();

      const acp = createAcpClient(
        { stdin: child.stdin!, stdout: child.stdout! },
        {
          onSessionUpdate(params) {
            lastActivityAt = Date.now();
            const update = isRecord(params.update) ? params.update : {};
            const kind = typeof update.sessionUpdate === "string" ? update.sessionUpdate : "";
            // A delta is logged by size only: pieces redacted one at a time could still spell a key together.
            const delta = (kind === "agent_message_chunk" || kind === "agent_thought_chunk") && isRecord(update.content) ? String(update.content.text ?? "") : undefined;
            if (getDebugLevel() >= 1) debugLog("update", delta === undefined ? JSON.stringify(params) : `${kind} (${delta.length} characters)`);
            // Each snapshot is complete: an option it leaves out is gone.
            if (kind === "config_option_update" && approval) {
              notifiedApproval = parseAcpConfigOptions(update.configOptions).find((option) => option.id === approval.id)?.currentValue;
            }
            // Current state, not history, so one read during setup or a load's replay counts too.
            if (kind === "available_commands_update") {
              commands = commandListData(params);
              if (prompting) forwardCommands();
              return;
            }
            // Nothing after the prompt's answer: it would land after the prompt result.
            if (!prompting || UNFORWARDED_UPDATES.has(kind)) return;
            // The context meter; it does not close a text segment.
            if (kind === "usage_update") return push({ type: "session/update", data: JSON.stringify(params) });
            // Only the turn's own output shows the agent got the prompt; session metadata doesn't.
            publishSession();
            // The plan shows beside the transcript, so it doesn't close a text segment either.
            if (kind === "plan") return push({ type: "session/update", data: JSON.stringify(params) });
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
            const id = typeof update.toolCallId === "string" ? update.toolCallId : undefined;
            // A row is final once sent: later events for it would add a second row.
            if (id && finishedTools.has(id)) return;
            closeSegment();
            if ((kind !== "tool_call" && kind !== "tool_call_update") || !id) return pushUpdate(params, update);
            const merged = { ...tools.get(id)?.update, ...update };
            // The input row goes first even when the first event is already final.
            if (!tools.has(id)) pushUpdate(params, { ...merged, sessionUpdate: "tool_call" });
            if (TERMINAL_TOOL_STATUSES.has(String(merged.status))) {
              tools.delete(id);
              finishedTools.add(id);
              pushUpdate(params, { ...merged, sessionUpdate: "tool_call_update" });
            } else {
              tools.set(id, { params, update: merged });
            }
          },
          // Whether the prompt was out when the request was read; one read before it belongs to no prompt.
          onPermissionRead: () => prompting,
          // The prompt's answer closes the turn, also for the lines read with it.
          onPromptAnswerRead: () => {
            prompting = false;
          },
          onRequestPermission(request, readDuringPrompt) {
            lastActivityAt = Date.now();
            return readDuringPrompt === true && request.sessionId === sessionId ? interactions.onRequestPermission(request) : Promise.resolve(ACP_PERMISSION_CANCELLED);
          },
          async onHostRequest(method, params) {
            lastActivityAt = Date.now();
            // Judged as the line is read, so a request after the prompt's answer belongs to no prompt.
            if (!prompting || params.sessionId !== sessionId) throw new Error(`${method} is answered only during this session's prompt.`);
            const waiting = method === "terminal/wait_for_exit";
            if (waiting) waitsOpen++;
            try {
              return await hostRequest(method, params);
            } finally {
              if (waiting) waitsOpen--;
              lastActivityAt = Date.now();
            }
          },
        },
        label
      );

      // After the client's line reader, so a line this read completes is already handled.
      child.stdout?.on("data", (data: Buffer) => {
        partialLine = data.length > 0 && data[data.length - 1] !== 0x0a;
        if (!partialLine) onLineEnd?.();
      });

      // The first outcome wins: an exit after the prompt answered leaves the turn answered.
      let answered = false;
      const exitedEarly = (code: number | null, signal: NodeJS.Signals | null) => {
        acp.close(`${label} exited`);
        flushStderr();
        if (!answered) {
          failure ??= `${label} exited before the turn completed (${code !== null ? `exit code ${code}` : `signal ${signal ?? "unknown"}`}).${
            stderrTail.length > 0 ? ` Stderr: ${stderrTail.join(" | ")}` : ""
          }`;
        }
        finish();
      };
      child.on("error", (error) => {
        if (!answered) failure = `${label} could not start (${executable.command}): ${error.message}`;
        acp.close(error.message);
        // With a PID this is a failed signal, and the process lives on.
        if (child.pid === undefined) markClosed();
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
        // A run parked on a card, or waiting for a command it asked Convoy to run, is not idle (OS-1463).
        if (interactions.pendingCount() > 0 || waitsOpen > 0) lastActivityAt = Date.now();
        if (Date.now() - lastActivityAt > IDLE_TIMEOUT_MS && !idleTimedOut) {
          idleTimedOut = true;
          abort();
        }
      }, IDLE_CHECK_INTERVAL_MS);
      idleWatchdog.unref();

      const fail = (message: string) =>
        new RunnerExecutionError(redactSecrets(message, secrets), { continuationId: reportedSessionId, launchFailed: child.pid === undefined });
      const stoppedError = () =>
        fail(idleTimedOut ? `${label} produced no output for ${IDLE_TIMEOUT_MS / 60_000} minutes and was terminated.` : `${label} run aborted`);
      // Stop can land during any setup request; nothing after it may reach the agent.
      const stopIfAborted = () => {
        if (aborted) throw stoppedError();
      };

      try {
        const initialized = await acp.initialize({ fs: { readTextFile: true, writeTextFile: true }, terminal: true });
        stopIfAborted();
        if (initialized.protocolVersion !== 1) {
          throw fail(`${label} speaks ACP protocol version ${initialized.protocolVersion ?? "unknown"}; Convoy needs version 1. Update ${label}.`);
        }
        // Image and label blocks from prepareAcpRunExecution go before the prompt text.
        const attachedBlocks = (options.bootstrapInput ?? []).filter(isAcpContentBlock);
        const promptCapabilities = isRecord(initialized.agentCapabilities?.promptCapabilities) ? initialized.agentCapabilities.promptCapabilities : {};
        if (attachedBlocks.some((block) => block.type === "image") && promptCapabilities.image !== true) throw fail(imagesUnsupportedMessage(label));
        const mcpCapabilities = isRecord(initialized.agentCapabilities?.mcpCapabilities) ? initialized.agentCapabilities.mcpCapabilities : {};
        if (mcpHeaders && mcpCapabilities.http !== true) throw fail(mcpTransportUnsupportedMessage(label));
        let configOptions: AcpConfigOption[];
        try {
          if (sessionId) {
            // Never a fresh session in place of a lost one.
            if (initialized.agentCapabilities?.loadSession !== true) throw fail(continuationUnsupportedMessage(label));
            ({ configOptions } = await acp.loadSession({ sessionId, cwd: workingDirectory, mcpServers }));
          } else {
            ({ sessionId, configOptions } = await acp.newSession({ cwd: workingDirectory, mcpServers }));
          }
        } catch (error) {
          if (error instanceof JsonRpcError && error.code === ACP_AUTH_REQUIRED_CODE) throw fail(agent.signInMessage);
          if (error instanceof JsonRpcError && error.code === ACP_RESOURCE_NOT_FOUND_CODE && options.continuationId) throw fail(sessionLostMessage(label));
          throw error;
        }
        stopIfAborted();
        const openedSession = sessionId;
        // A loaded session keeps its last model and level, so every run sets the thread's own.
        if (agent.modelSelection) {
          const pending = agent.modelSelection(options, configOptions);
          const selection = await new Promise<Awaited<typeof pending>>((resolve, reject) => {
            wakeOnAbort = () => reject(stoppedError());
            pending.then(resolve, reject);
          }).finally(() => (wakeOnAbort = null));
          stopIfAborted();
          const { model, effort } = selection;
          const confirmModel = () => {
            const reported = currentAcpModel(configOptions);
            if (model && reported !== undefined && reported !== model) throw fail(`${label} reported the model "${reported}" after Convoy selected "${model}".`);
          };
          if (model) {
            try {
              configOptions = await setAcpModel(acp, openedSession, configOptions, model);
            } catch (error) {
              stopIfAborted();
              if (isAcpRefusal(error)) throw fail(modelRefusedMessage(label, acpModelName(configOptions, model), selection.defaultModel, acpErrorReason(error)));
              throw error;
            }
            stopIfAborted();
            confirmModel();
          }
          const levels = acpEffortLevels(configOptions);
          const modelName = model ? acpModelName(configOptions, model) : "the session's model";
          // A level the thread chose must run; one inferred for Default is skipped when the model lacks it.
          if (effort && !levels.includes(effort) && effort === options.resolvedCliEffort) {
            const reason = levels.length > 0 ? `it offers ${levels.join(", ")}.` : "it offers no levels.";
            throw fail(effortRefusedMessage(label, effort, modelName, reason, levels.length > 0 ? "level" : "model"));
          }
          if (effort && levels.includes(effort)) {
            try {
              configOptions = await setAcpEffort(acp, openedSession, configOptions, effort);
            } catch (error) {
              stopIfAborted();
              if (isAcpRefusal(error)) throw fail(effortRefusedMessage(label, effort, modelName, acpErrorReason(error)));
              throw error;
            }
            stopIfAborted();
            confirmModel();
            const reported = currentAcpEffort(configOptions);
            if (reported !== undefined && reported !== effort) throw fail(`${label} reported the reasoning effort "${reported}" after Convoy selected "${effort}".`);
          }
        }
        // Ask to approve only works while the agent asks: prompt only once the reply and any newer snapshot confirm it will.
        const ask = approval && options.cliMode === "default" ? approval : undefined;
        let current = ask && configOptions.find((option) => option.id === ask.id)?.currentValue;
        const confirmed = () => ask !== undefined && current === ask.value && (notifiedApproval === null || notifiedApproval === ask.value);
        if (ask && current !== undefined && !confirmed()) {
          notifiedApproval = null;
          const updated = await acp.setConfigOption(openedSession, ask.id, ask.value);
          stopIfAborted();
          current = updated.find((option) => option.id === ask.id)?.currentValue;
        }
        // A line read in part may be a newer snapshot or a request from before the prompt: finish it first.
        await lineEnd();
        stopIfAborted();
        // Nothing awaits between this check and the prompt's write.
        if (ask && !confirmed()) throw fail(ask.unconfirmedMessage);
        sessionChunk = { type: "convoy/acp_session", data: JSON.stringify({ sessionId: openedSession, agentVersion: initialized.agentInfo?.version ?? null }) };
        cancelActive = () => acp.cancel(openedSession);
        interactions.startPrompt();
        prompting = true;
        forwardCommands();
        acp.prompt(openedSession, [...attachedBlocks, { type: "text", text: withFirstMessageAgentInstructions(prompt, options, convoyMcp !== undefined) }]).then(
          (result) => {
            answered = true;
            interactions.endPrompt();
            publishSession();
            settle();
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
        return { continuationId: openedSession };
      } catch (error) {
        if (error instanceof RunnerExecutionError) throw error;
        stopIfAborted();
        throw fail(failure ?? (error instanceof Error ? error.message : String(error)));
      } finally {
        clearInterval(idleWatchdog);
        bridgeAbort.abort();
        abandonInteractions = null;
        await Promise.allSettled(writes);
        terminals.killAll();
        killTerminals = null;
        if (forceKillTimer) clearTimeout(forceKillTimer);
        forceKillTimer = null;
        cancelActive = null;
        acp.close("run finished");
        if (!closed) void signalProcessTree(child, "SIGKILL");
        if (activeChild === child) activeChild = null;
        // Read at launch; best effort, the next runner's sweep takes what's left.
        if (mcpDir) await rm(mcpDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
      }
    },

    abort,

    takeUnsent: () => takeUnsent?.() ?? [],

    async shutdown(): Promise<void> {
      abort();
      await exited;
    },
  };
}
