import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { ChildProcess, execFileSync } from "node:child_process";
import { constants, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { mkdir, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { scrubOversizedChunk } from "../../app/chunk-scrub.js";
import { RunnerExecutionError, type ContentChunk, type InteractionBridge, type RunnerExecutionOptions } from "../contracts.js";
import { convoyInstructions } from "../agent-instructions.js";
import { COPILOT_EXECUTABLE_ENV } from "../githubCopilot/detect.js";
import { ALLOW_ALL_STUCK_MESSAGE, COPILOT_SIGN_IN_MESSAGE, githubCopilotRuntime } from "../githubCopilot/runtime.js";
import { isRunning, writeNodeCommand } from "../../../__tests__/test-helpers.js";
import { copilotModelDefaults, detectCopilot, INVENTORY_CACHE_MS, loadCopilotModels, resetCopilotInventoryCache, resolveCopilotExecutablePath } from "../githubCopilot/detect.js";
import { DEFAULT_UNKNOWN_MESSAGE, isCopilotModel } from "../githubCopilot/models.js";
import { continuationUnsupportedMessage, createAcpRunner, EARLIER_OUTPUT_OMITTED, mcpTransportUnsupportedMessage, modelRefusedMessage, sessionLostMessage } from "./runner.js";
import { parseWriteRequest, readWorkspaceFile, writeWorkspaceFile } from "./files.js";
import { createAcpTerminals, MAX_OPEN_TERMINALS, parseTerminalRequest, quoteArgv } from "./terminal.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, mkdir: vi.fn(fs.mkdir), open: vi.fn(fs.open) };
});

const spawned = ChildProcess.prototype as unknown as { spawn: (options: object) => number };

// Replays Copilot CLI 1.0.129 ACP shapes recorded for OS-3213 (docs/specs/cli-acp-runtime.md#github-copilot).
const FAKE_COPILOT = String.raw`
const fs = require("node:fs");
const readline = require("node:readline");
const behavior = process.env.FAKE_BEHAVIOR ?? "happy";
const record = (entry) => fs.appendFileSync(process.env.FAKE_RECORD, JSON.stringify(entry) + "\n");
if (process.argv.includes("--version")) {
  const answer = () => { process.stdout.write("GitHub Copilot CLI 1.0.129.\n"); process.exit(0); };
  if (process.env.FAKE_HOLD !== "--version") answer();
  else { record({ version: "held" }); setInterval(() => fs.existsSync(process.env.FAKE_RECORD + ".release") && answer(), 20); }
} else {
// The config Convoy passed with --additional-mcp-config, read as Copilot reads it at launch.
const mcpFlag = process.argv.indexOf("--additional-mcp-config");
const mcpConfigPath = mcpFlag > 0 && process.argv[mcpFlag + 1].startsWith("@") ? process.argv[mcpFlag + 1].slice(1) : null;
const mcpConfigText = mcpConfigPath && fs.readFileSync(mcpConfigPath, "utf8");
const bearer = () => JSON.parse(mcpConfigText).mcpServers.convoy.headers.Authorization;
record({ mcpMode: mcpConfigPath && fs.statSync(mcpConfigPath).mode & 0o777, pid: process.pid, argv: process.argv.slice(2), env: { thread: process.env.CONVOY_THREAD_ID ?? null, key: process.env.CONVOY_API_KEY ?? null, allowAll: process.env.COPILOT_ALLOW_ALL ?? null },
  keyInEnv: Object.values(process.env).some((value) => value?.includes("sk_live_key")), mcpConfig: mcpConfigText && JSON.parse(mcpConfigText) });
// Writes wait while a split line is open, as Copilot writes whole lines.
let queued = null;
const write = (text) => (queued ? queued.push(text) : process.stdout.write(text));
const send = (msg) => write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
const update = (u) => send({ method: "session/update", params: { sessionId: "sess-1", update: u } });
// Several messages in one stdout write, as Copilot batches them.
// FAKE_SPLIT names a method whose reply write holds back its last newline for 50 ms.
const sendAll = (msgs, method) => {
  const text = msgs.map((msg) => JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n").join("");
  if (!method || process.env.FAKE_SPLIT !== method) return write(text);
  process.stdout.write(text.slice(0, -1));
  queued = [];
  setTimeout(() => {
    process.stdout.write("\n" + queued.join(""));
    queued = null;
  }, 50);
};
const allowAllOption = (value) => ({ type: "select", id: "allow_all", category: "permissions", currentValue: value, options: [{ value: "off", name: "Manual" }, { value: "on", name: "Allow All" }] });
const modeOption = { type: "select", id: "mode", currentValue: "agent", options: [{ value: "agent", name: "Agent" }] };
// The full snapshot Copilot sends after a session opens, in the same write as the reply (verified on 1.0.129).
// FAKE_NOTIFY: "on" or "dropped" (no allow_all) makes it disagree with the reply.
const configUpdate = (value) => ({ method: "session/update", params: { sessionId: "sess-1", update: { sessionUpdate: "config_option_update",
  configOptions: process.env.FAKE_NOTIFY === "dropped" ? [modeOption] : [modeOption, allowAllOption(process.env.FAKE_NOTIFY ?? value)] } } });
// FAKE_MODELS: Copilot's model and reasoning_effort options, effort only for gpt-5.4 (verified on 1.0.129 with a BYOK provider).
// FAKE_LOADED: "<model>:<effort>" a loaded session kept from its last run.
const CATALOG = { auto: [], "gpt-5.4": ["low", "medium", "high", "xhigh"] };
let [model, effort] = (process.env.FAKE_LOADED ?? "auto:").split(":");
// "listed-refused": a listed model Copilot won't select, like auto under an env-var provider.
const listed = () => [...Object.keys(CATALOG), ...(behavior === "listed-refused" ? ["gone"] : [])];
const modelName = (value) => (value === "gone" ? "Gone (Preview)" : value);
const modelOptions = () => !process.env.FAKE_MODELS ? [] : [
  { type: "select", id: "model", category: "model", currentValue: model, options: listed().map((value) => ({ value, name: modelName(value) })) },
  ...(CATALOG[model]?.length ? [{ type: "select", id: "reasoning_effort", category: "thought_level", currentValue: effort, options: CATALOG[model].map((value) => ({ value, name: value })) }] : []),
];
const shell = { toolCallId: "call_1", title: "printf hi > a.txt && cat a.txt", kind: "execute" };
const output = "hi\n<shellId: 0 completed with exit code 0>";
let prompt = null;
let permissionOpen = false;
// FAKE_HOST: steps a "host" prompt runs in order, as Convoy's fixture for callbacks Copilot 1.0.129 never sends:
// a request, answered before the next step (withAnswer: in one write with the prompt's answer); { batch } of
// requests in one write, all answered before the next step; { update }; { wait } ms; or a request with
// until, resent every 20 ms until its result's output includes that text. Then the turn ends.
let hostSteps = [];
let hostId = 0;
let batchLeft = 0;
let polling = null;
const nextHostStep = (reply) => {
  if (polling && !String(reply?.result?.output ?? "").includes(polling.until)) {
    hostSteps.unshift(polling);
    polling = null;
    return setTimeout(nextHostStep, 20);
  }
  polling = null;
  const step = hostSteps.shift();
  if (!step) return send({ id: prompt, result: { stopReason: "end_turn" } });
  if (step.update) return update(step.update), nextHostStep();
  if (step.wait) return setTimeout(nextHostStep, step.wait);
  if (step.batch) {
    batchLeft = step.batch.length;
    return sendAll(step.batch.map((entry) => ({ id: "host-" + hostId++, method: entry.method, params: { sessionId: "sess-1", ...entry.params } })));
  }
  const request = { id: "host-" + hostId++, method: step.method, params: { sessionId: "sess-1", ...step.params } };
  if (step.withAnswer) return (hostSteps = [{ wait: 1e9 }]), sendAll([request, { id: prompt, result: { stopReason: "end_turn" } }]);
  // Polls are left out of the replies tests read.
  if (step.until) return (polling = step), send({ ...request, id: "poll-" + hostId });
  send({ id: "host-" + hostId++, method: step.method, params: { sessionId: "sess-1", ...step.params } });
};
let cancelRequested = false;
// FAKE_HOLD names a request answered only once the test writes FAKE_RECORD + ".release".
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  record({ in: msg });
  if (!msg.method || msg.method !== process.env.FAKE_HOLD) return handle(msg);
  const poll = setInterval(() => fs.existsSync(process.env.FAKE_RECORD + ".release") && (clearInterval(poll), handle(msg)), 20);
});
function handle(msg) {
  if (typeof msg.id === "string" && msg.id.startsWith("poll-")) return nextHostStep(msg);
  if (typeof msg.id === "string" && msg.id.startsWith("host-")) return batchLeft > 0 && --batchLeft > 0 ? undefined : nextHostStep(msg);
  if (msg.id === "perm-1" && msg.result) {
    permissionOpen = false;
    // Copilot answers a cancel once its open request is settled.
    if (msg.result.outcome.outcome === "cancelled") return cancelRequested && send({ id: prompt, result: { stopReason: "cancelled" } });
    if (msg.result.outcome.optionId === "reject_once") {
      update({ sessionUpdate: "tool_call_update", toolCallId: "call_1", status: "failed", rawOutput: { message: "The user rejected this tool call.", code: "rejected" } });
      return send({ id: prompt, result: { stopReason: "end_turn" } });
    }
    update({ sessionUpdate: "tool_call_update", toolCallId: "call_1", content: [{ type: "content", content: { type: "text", text: "hi" } }] });
    update({ sessionUpdate: "tool_call_update", toolCallId: "call_1", status: "completed", content: [{ type: "content", content: { type: "text", text: output } }], rawOutput: { content: output, detailedContent: output } });
    update({ sessionUpdate: "usage_update", used: 16750, size: 922000 });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Created " }, messageId: "m-1" });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "a.txt." }, messageId: "m-1" });
    return send({ id: prompt, result: { stopReason: "end_turn", usage: { inputTokens: 33371, outputTokens: 73 } } });
  }
  if (msg.method === "initialize") {
    const agentCapabilities = { loadSession: behavior !== "no-load", promptCapabilities: { image: behavior !== "no-image", audio: false, embeddedContext: true },
      mcpCapabilities: { http: behavior !== "no-http-mcp", sse: true } };
    return send({ id: msg.id, result: { protocolVersion: behavior === "protocol-2" ? 2 : 1, agentCapabilities, agentInfo: { name: "Copilot", version: "1.0.129" } } });
  }
  // Copilot replays the saved history before it answers a load (verified on 1.0.129).
  if (msg.method === "session/load") {
    if (behavior === "load-missing") return send({ id: msg.id, error: { code: -32002, message: "Resource not found: Session " + msg.params.sessionId + " not found" } });
    if (behavior === "signed-out") return send({ id: msg.id, error: { code: -32000, message: "Authentication required" } });
    update({ sessionUpdate: "session_info_update", title: "Create a file" });
    update({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "Create a.txt" } });
    update({ sessionUpdate: "tool_call", ...shell, status: "completed", rawInput: { command: shell.title } });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Replayed reply." } });
    const value = process.env.FAKE_ALLOW_ALL ?? "off";
    // A request that lands with the load's answer, before or after it, belongs to no prompt.
    const early = behavior.startsWith("load-permission") ? [{ id: "perm-early", method: "session/request_permission", params: { sessionId: "sess-1", toolCall: { ...shell, status: "pending" },
      options: [{ optionId: "allow_once", kind: "allow_once", name: "Allow once" }] } }] : [];
    const reply = [{ id: msg.id, result: { configOptions: [modeOption, allowAllOption(value), ...modelOptions()] } }, configUpdate(value)];
    return sendAll(behavior === "load-permission-after" ? [...reply, ...early] : [...early, ...reply], "session/load");
  }
  if (msg.method === "session/new") {
    if (behavior === "signed-out") return send({ id: msg.id, error: { code: -32000, message: "Authentication required" } });
    // FAKE_ALLOW_ALL: a value, "absent" (no option), "unset" (no currentValue) or "boolean".
    const setting = process.env.FAKE_ALLOW_ALL ?? "off";
    const currentValue = setting === "unset" ? undefined : setting === "boolean" ? true : setting;
    // Copilot makes the session's folder before it fails (reviewer on 1.0.129).
    if (behavior === "new-missing" && process.env.COPILOT_HOME) {
      const folder = process.env.COPILOT_HOME + "/session-state/made-by-probe";
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(folder + "/workspace.yaml", "id: made-by-probe\ncwd: " + msg.params.cwd + "\n");
    }
    if (behavior === "new-missing") return send({ id: msg.id, error: { code: -32002, message: "Resource not found: model" } });
    // An error that quotes the MCP entry it was given, headers included.
    if (behavior === "mcp-echo") return send({ id: msg.id, error: { code: -32603, message: "MCP server failed: " + (mcpConfigText ?? JSON.stringify(msg.params.mcpServers)) } });
    // The bearer on stderr in two writes, cut mid-key, then gone.
    // A whole line past the limit in one write, then a short line.
    if (behavior === "stderr-long-whole") {
      process.stderr.write("y".repeat(8193) + bearer() + " rejected\nshort line\n");
      return setTimeout(() => process.exit(3), 20);
    }
    // "stderr-long": the same, past the held line's limit.
    if (behavior === "stderr-key" || behavior === "stderr-long") {
      process.stderr.write((behavior === "stderr-long" ? "y".repeat(8193) : "auth ") + bearer().slice(0, 12));
      return setTimeout(() => (process.stderr.write(bearer().slice(12) + " rejected\n"), setTimeout(() => process.exit(3), 20)), 20);
    }
    const allowAll = allowAllOption(currentValue);
    // A descendant in its own session that inherited Copilot's pipes.
    if (behavior.startsWith("inventory-holder")) record({ orphan: require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "inherit", detached: true }).pid });
    // "late-models": a BYOK model list comes in a snapshot after a provider's catalog failed (verified on 1.0.129).
    const late = behavior === "late-models";
    sendAll([{ id: msg.id, result: { sessionId: "sess-1", configOptions: setting === "absent" ? [] : [allowAll, ...(late ? [] : modelOptions())] } }, ...(setting === "absent" ? [] : [configUpdate(currentValue)])]);
    if (late) setTimeout(() => update({ sessionUpdate: "config_option_update", configOptions: [allowAll, ...modelOptions()] }), 50);
    // FAKE_BEHAVIOR "huge-commands": a workspace with many skills, past the chunk budget.
    // "huger-commands": so many that names alone are past it too.
    const many = Array.from({ length: behavior === "huger-commands" ? 5000 : 200 }, (_, index) => ({ name: "project-specific-skill-" + index, description: "d".repeat(600), input: { hint: "args" } }));
    return update({ sessionUpdate: "available_commands_update", availableCommands: behavior.startsWith("huge") ? many : [{ name: "compact" }] });
  }
  if (msg.method === "session/set_config_option" && msg.params.configId === "model") {
    // "exit-on-select": Copilot dies mid-inventory; "inventory-holder-exit" too, with a descendant holding its pipes.
    if (behavior === "exit-on-select" || behavior === "inventory-holder-exit") process.exit(4);
    if (!CATALOG[msg.params.value]) return send({ id: msg.id, error: { code: -32602, message: "Invalid modelId '" + msg.params.value + "': not one of this session's models." } });
    // "select-reports-other": Copilot accepts gpt-5.4 but still reports the model it had.
    if (behavior === "select-reports-other" && msg.params.value === "gpt-5.4") return send({ id: msg.id, result: { configOptions: [allowAllOption("off"), ...modelOptions()] } });
    if (msg.params.value !== model) [model, effort] = [msg.params.value, "medium"];
    return send({ id: msg.id, result: { configOptions: [allowAllOption("off"), ...modelOptions()] } });
  }
  if (msg.method === "session/set_config_option" && msg.params.configId === "reasoning_effort") {
    // "effort-contradicts": Copilot accepts the level but reports another.
    effort = behavior === "effort-contradicts" ? "low" : msg.params.value;
    // "effort-switches-model": the level's reply reports another model.
    if (behavior === "effort-switches-model") model = "auto";
    return send({ id: msg.id, result: { configOptions: [allowAllOption("off"), ...modelOptions()] } });
  }
  if (msg.method === "session/set_config_option") {
    const value = behavior === "allow-all-stuck" ? "on" : msg.params.value;
    return sendAll([{ id: msg.id, result: { configOptions: [allowAllOption(value)] } }, configUpdate(value)], "session/set_config_option");
  }
  if (msg.method === "session/cancel") {
    if (behavior === "stream") update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Info: Operation cancelled by user" } });
    cancelRequested = true;
    return permissionOpen || send({ id: prompt, result: { stopReason: "cancelled" } });
  }
  if (msg.method === "session/prompt") {
    prompt = msg.id;
    update({ sessionUpdate: "session_info_update", title: "Create a file" });
    // Session metadata only, then gone.
    if (behavior === "exit-on-prompt") {
      update({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact" }] });
      update({ sessionUpdate: "config_option_update", configOptions: [allowAllOption("off")] });
      process.exit(3);
    }
    if (behavior === "crash") {
      // A command still running when Copilot dies, with its output so far.
      update({ sessionUpdate: "tool_call", ...shell, status: "pending", rawInput: { command: shell.title } });
      update({ sessionUpdate: "tool_call_update", toolCallId: "call_1", content: [{ type: "content", content: { type: "text", text: "hi" } }] });
      process.stderr.write("fatal: boom\n");
      process.exit(3);
    }
    // The prompt answers with a command open; its completion and more text come 20 ms later, or in the answer's write.
    if (behavior.startsWith("answer-open-tool")) {
      update({ sessionUpdate: "tool_call", ...shell, status: "pending", rawInput: { command: shell.title } });
      update({ sessionUpdate: "tool_call_update", toolCallId: "call_1", content: [{ type: "content", content: { type: "text", text: "hi" } }] });
      const late = [
        { method: "session/update", params: { sessionId: "sess-1", update: { sessionUpdate: "tool_call_update", toolCallId: "call_1", status: "completed", content: [{ type: "content", content: { type: "text", text: output } }] } } },
        { method: "session/update", params: { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "late" } } } },
      ];
      const answer = { id: prompt, result: { stopReason: "end_turn" } };
      if (behavior === "answer-open-tool-same-read") return sendAll([answer, ...late]);
      send(answer);
      return setTimeout(() => sendAll(late), 20);
    }
    // A command and a reply, both still open.
    if (behavior === "open-turn") {
      update({ sessionUpdate: "tool_call", ...shell, status: "pending", rawInput: { command: shell.title } });
      update({ sessionUpdate: "tool_call_update", toolCallId: "call_1", content: [{ type: "content", content: { type: "text", text: "hi" } }] });
      return update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Half a reply" } });
    }
    if (behavior === "answer-exit") {
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } });
      send({ id: prompt, result: { stopReason: "end_turn" } });
      return setImmediate(() => process.exit(0));
    }
    // The answer and a late request in one write.
    if (behavior === "late-permission") {
      const request = { id: "perm-1", method: "session/request_permission", params: { sessionId: "sess-1", toolCall: { ...shell, status: "pending" },
        options: [{ optionId: "allow_once", kind: "allow_once", name: "Allow once" }, { optionId: "reject_once", kind: "reject_once", name: "Deny" }] } };
      return process.stdout.write([{ id: prompt, result: { stopReason: "end_turn" } }, request].map((entry) => JSON.stringify({ jsonrpc: "2.0", ...entry }) + "\n").join(""));
    }
    if (behavior === "terminal-first") {
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Ran " } });
      update({ sessionUpdate: "tool_call", ...shell, status: "completed", content: [{ type: "content", content: { type: "text", text: output } }] });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "it" } });
      // A late patch and a repeated final event for the finished call, mid-reply.
      update({ sessionUpdate: "tool_call_update", toolCallId: "call_1", content: [{ type: "content", content: { type: "text", text: "late" } }] });
      update({ sessionUpdate: "tool_call_update", toolCallId: "call_1", status: "completed", content: [{ type: "content", content: { type: "text", text: output } }] });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: " twice." } });
      return send({ id: prompt, result: { stopReason: "end_turn" } });
    }
    // A command that inherits Copilot's pipes outlives it.
    if (behavior === "orphan-pipe") {
      const orphan = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "inherit" });
      record({ orphan: orphan.pid });
      return setTimeout(() => process.exit(3), 50);
    }
    // A command in Copilot's group that closed its pipes.
    if (behavior === "group-child") {
      const child = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
      record({ orphan: child.pid });
      return setTimeout(() => process.exit(3), 50);
    }
    // A command in its own session that inherited Copilot's pipes.
    if (behavior === "session-holder") {
      const holder = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "inherit", detached: true });
      record({ orphan: holder.pid });
      return setTimeout(() => process.exit(3), 50);
    }
    // Copilot repeats its unchanged command list mid-turn (verified on 1.0.129); a plan update lands mid-reply.
    if (behavior === "plan-and-commands") {
      update({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact" }] });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Step " } });
      update({ sessionUpdate: "plan", entries: [{ content: "Fix add()", priority: "high", status: "in_progress" }] });
      update({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact" }, { name: "hello-ws" }] });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "one." } });
      return send({ id: prompt, result: { stopReason: "end_turn" } });
    }
    // A failed tool whose message ends in the bearer, cut by the string bound; then a reply that repeats it in three deltas.
    if (behavior === "echo-key") {
      update({ sessionUpdate: "tool_call", toolCallId: "call_9", title: "convoy-get_task", kind: "read", status: "pending" });
      update({ sessionUpdate: "tool_call_update", toolCallId: "call_9", status: "failed", rawOutput: { message: "x".repeat(7988) + bearer() } });
      const text = bearer();
      for (const piece of [text.slice(0, 11), text.slice(11, 16), text.slice(16)]) update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: piece } });
      return send({ id: prompt, result: { stopReason: "end_turn" } });
    }
    if (behavior === "host") {
      hostSteps = JSON.parse(process.env.FAKE_HOST);
      return nextHostStep();
    }
    if (behavior === "stream") {
      update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Planning." } });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Rivers carve" } });
      return record({ streamed: true });
    }
    update({ sessionUpdate: "tool_call", ...shell, status: "pending", rawInput: { command: "printf hi > a.txt && cat a.txt" } });
    permissionOpen = true;
    send({ id: "perm-1", method: "session/request_permission", params: { sessionId: "sess-1", toolCall: { ...shell, status: "pending", rawInput: { command: "printf hi > a.txt && cat a.txt", commands: ["printf"] } },
      options: [{ optionId: "allow_once", kind: "allow_once", name: "Allow once" }, { optionId: "allow_always", kind: "allow_always", name: "Always allow" }, { optionId: "reject_once", kind: "reject_once", name: "Deny" }] } });
  }
}
}
`;

async function collect(gen: AsyncGenerator<ContentChunk, unknown, unknown>, onChunk?: (chunk: ContentChunk) => unknown) {
  const chunks: ContentChunk[] = [];
  let step = await gen.next();
  while (!step.done) {
    chunks.push(step.value);
    await onChunk?.(step.value);
    step = await gen.next();
  }
  return { chunks, result: step.value };
}

type Recorded = {
  version?: string;
  pid?: number;
  streamed?: boolean;
  orphan?: number;
  argv?: string[];
  env?: Record<string, string | null>;
  keyInEnv?: boolean;
  mcpMode?: number | null;
  mcpConfig?: { mcpServers: { convoy: { headers: Record<string, string> } } } | null;
  in?: { id?: unknown; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { code: number; message: string } };
};
const parse = (chunk: ContentChunk) => JSON.parse(chunk.data) as Record<string, unknown>;
const toolUpdates = (chunks: ContentChunk[]) =>
  chunks.flatMap((chunk) => {
    const update = chunk.type === "session/update" ? (parse(chunk).update as Record<string, unknown>) : undefined;
    return update && String(update.sessionUpdate).startsWith("tool_call") ? [update] : [];
  });
const options = (extra: Partial<RunnerExecutionOptions> = {}): RunnerExecutionOptions => ({ threadId: "thread_1", cliType: "github-copilot", ...extra });

/** A bridge that picks option `decisionIndex` on every card, or never answers when it is undefined. */
function bridgeAnswering(decisionIndex?: number) {
  const payloads: Array<Record<string, unknown>> = [];
  const bridge: InteractionBridge = {
    request: (input, signal) => {
      payloads.push(JSON.parse(input.payloadJson) as Record<string, unknown>);
      return decisionIndex !== undefined
        ? Promise.resolve(JSON.stringify({ decisionIndex }))
        : new Promise<string>((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
    },
    cancel: vi.fn(),
  };
  return { bridge, payloads };
}

describe("createAcpRunner (fake Copilot)", () => {
  let tmpDir: string;
  let recordFile: string;
  const recorded = () => readFileSync(recordFile, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Recorded);
  const permissionReply = () => recorded().find((entry) => entry.in?.id === "perm-1")?.in?.result;
  const run = (extra?: Partial<RunnerExecutionOptions>, onChunk?: (chunk: ContentChunk, runner: ReturnType<typeof githubCopilotRuntime.createRunner>) => unknown) => {
    const runner = githubCopilotRuntime.createRunner({});
    return collect(runner.execute(tmpDir, "Create a.txt", options(extra)), onChunk && ((chunk) => onChunk(chunk, runner)));
  };

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "copilot-runner-test-"));
    recordFile = join(tmpDir, "record.jsonl");
    vi.stubEnv(COPILOT_EXECUTABLE_ENV, writeNodeCommand(tmpDir, "copilot", FAKE_COPILOT));
    vi.stubEnv("FAKE_RECORD", recordFile);
    vi.stubEnv("CONVOY_API_KEY", "secret");
    vi.stubEnv("COPILOT_ALLOW_ALL", "true");
    vi.stubEnv("COPILOT_HOME", join(tmpDir, "copilot-home"));
    resetCopilotInventoryCache();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    // Windows keeps Copilot's working folder until the tree kill at run end finishes, about 2 s.
    await rm(tmpDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  it("streams an Act turn: one row per tool, the closed text segment and the prompt result", async () => {
    const { chunks, result } = await run({ agentPrompt: "Be terse." });

    expect(result).toEqual({ continuationId: "sess-1" });
    expect(chunks.map((chunk) => chunk.type)).toEqual(["session/update", "convoy/acp_session", "session/update", "session/update", "session/update", "convoy/acp_text", "convoy/acp_prompt_result"]);
    // The command list Copilot sent during setup goes out with the prompt.
    expect(parse(chunks.shift()!).update).toEqual({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact" }] });
    expect(parse(chunks[0]!)).toEqual({ sessionId: "sess-1", agentVersion: "1.0.129" });
    expect(parse(chunks[1]!).update).toMatchObject({ sessionUpdate: "tool_call", toolCallId: "call_1", status: "pending" });
    // The status-less partial update is folded into the final one.
    expect(parse(chunks[2]!).update).toMatchObject({ sessionUpdate: "tool_call_update", status: "completed", title: "printf hi > a.txt && cat a.txt", rawOutput: { content: "hi\n<shellId: 0 completed with exit code 0>" } });
    expect(parse(chunks[3]!).update).toEqual({ sessionUpdate: "usage_update", used: 16750, size: 922000 });
    expect(parse(chunks[4]!)).toEqual({ sessionId: "sess-1", text: "Created a.txt." });
    expect(parse(chunks[5]!)).toMatchObject({ stopReason: "end_turn", usage: { inputTokens: 33371 } });

    // Act takes the one-time option.
    expect(permissionReply()).toEqual({ outcome: { outcome: "selected", optionId: "allow_once" } });
    const [launch] = recorded();
    expect(launch!.argv).toEqual(["--acp", "--allow-all-mcp-server-instructions"]);
    expect(launch!.env).toEqual({ thread: "thread_1", key: null, allowAll: null });
    const promptText = (recorded().find((entry) => entry.in?.method === "session/prompt")!.in!.params!.prompt as Array<{ text: string }>)[0]!.text;
    expect(promptText).toContain("Be terse.");
    expect(promptText).toContain(convoyInstructions({ threadId: "thread_1" }, false));
    expect(promptText.endsWith("Create a.txt")).toBe(true);
  });

  // Closest test is the Act turn above; its exact chunk list is shared with the follow-up test, so this one has its own behavior.
  it("forwards the command list once per change, setup's included, and a plan without splitting the reply", async () => {
    vi.stubEnv("FAKE_BEHAVIOR", "plan-and-commands");
    const { chunks } = await run();
    expect(chunks.map((chunk) => chunk.type)).toEqual(["session/update", "convoy/acp_session", "session/update", "session/update", "convoy/acp_text", "convoy/acp_prompt_result"]);
    const updates = chunks.filter((chunk) => chunk.type === "session/update").map((chunk) => parse(chunk).update);
    expect(updates).toEqual([
      { sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact" }] },
      { sessionUpdate: "plan", entries: [{ content: "Fix add()", priority: "high", status: "in_progress" }] },
      { sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact" }, { name: "hello-ws" }] },
    ]);
    expect(parse(chunks[4]!)).toEqual({ sessionId: "sess-1", text: "Step one." });
  });

  it("a command list past the chunk budget goes out with names only, so it stays readable", async () => {
    vi.stubEnv("FAKE_BEHAVIOR", "huge-commands");
    const { chunks } = await run();
    const update = parse(chunks[0]!).update as { availableCommands: unknown[] };
    expect(chunks[0]!.data.length).toBeLessThan(100_000);
    expect(update.availableCommands).toHaveLength(200);
    expect(update.availableCommands[0]).toEqual({ name: "project-specific-skill-0" });
  });

  it("a list whose names alone are past the budget keeps the first names that fit", async () => {
    vi.stubEnv("FAKE_BEHAVIOR", "huger-commands");
    const { chunks } = await run();
    const update = parse(chunks[0]!).update as { availableCommands: Array<{ name: string }> };
    expect(chunks[0]!.data.length).toBeLessThanOrEqual(100_000);
    expect(update.availableCommands.length).toBeGreaterThan(2000);
    expect(update.availableCommands.length).toBeLessThan(5000);
    update.availableCommands.forEach((command, index) => expect(command).toEqual({ name: "project-specific-skill-" + index }));
  });

  it("in Ask to approve, a denied card answers Copilot's reject option and the row says why", async () => {
    // A saved allow-all setting is turned off for the session, so Copilot still asks.
    vi.stubEnv("FAKE_ALLOW_ALL", "on");
    const { bridge, payloads } = bridgeAnswering(2);
    const { chunks } = await run({ cliMode: "default", interactionBridge: bridge });
    expect(payloads).toMatchObject([{ title: "Copilot wants to run a command", availableDecisions: [{ label: "Allow once", primary: true }, { label: "Always allow" }, { label: "Deny" }],
      // What Copilot's standing rule covers, verified on 1.0.129 (spec: #permissions).
      description: "Always allow covers every printf command in this thread." }]);
    expect(permissionReply()).toEqual({ outcome: { outcome: "selected", optionId: "reject_once" } });
    expect(toolUpdates(chunks)[1]).toMatchObject({ status: "failed", rawOutput: { message: "The user rejected this tool call." } });
    expect(recorded().filter((entry) => entry.in?.method === "session/set_config_option").map((entry) => entry.in!.params)).toEqual([
      { sessionId: "sess-1", configId: "allow_all", value: "off" },
    ]);
  });

  it("a stop while a card is open abandons the card, cancels the request and ends as aborted", async () => {
    const { bridge, payloads } = bridgeAnswering();
    const runner = githubCopilotRuntime.createRunner({});
    const execution = collect(runner.execute(tmpDir, "Create a.txt", options({ cliMode: "default", interactionBridge: bridge })));
    await vi.waitFor(() => expect(payloads).toHaveLength(1));
    runner.abort();
    const error = await execution.then(() => null, (caught: unknown) => caught);
    expect(error).toBeInstanceOf(RunnerExecutionError);
    expect((error as RunnerExecutionError).message).toBe("Copilot run aborted");
    expect((error as RunnerExecutionError).continuationId).toBe("sess-1");
    expect(bridge.cancel).toHaveBeenCalledWith(expect.any(String), { abandoned: true, reason: "run ended" });
    expect(permissionReply()).toEqual({ outcome: { outcome: "cancelled" } });
    expect(recorded().some((entry) => entry.in?.method === "session/cancel")).toBe(true);
  });

  it("a stop mid-reply keeps the text streamed so far", async () => {
    vi.stubEnv("FAKE_BEHAVIOR", "stream");
    const chunks: ContentChunk[] = [];
    const error = await run({}, (chunk, runner) => {
      chunks.push(chunk);
      // Stop once Copilot has written the text, which precedes the cancel's reply on its stdout.
      if (chunk.type === "convoy/acp_session") void vi.waitFor(() => expect(recorded().some((entry) => entry.streamed)).toBe(true)).then(() => runner.abort());
    }).then(() => null, (caught: unknown) => caught);
    expect((error as RunnerExecutionError).message).toBe("Copilot run aborted");
    const segments = chunks.filter((chunk) => chunk.type.startsWith("convoy/acp_")).map((chunk) => [chunk.type, parse(chunk).text ?? parse(chunk).stopReason]);
    expect(segments).toEqual([
      ["convoy/acp_session", undefined],
      ["convoy/acp_reasoning", "Planning."],
      ["convoy/acp_text", "Rivers carveInfo: Operation cancelled by user"],
      ["convoy/acp_prompt_result", "cancelled"],
    ]);
  });

  // Closest is "a stop mid-reply…", but there the run is read to its end; the processor stops reading at Stop.
  it("hands over the open text and the open tool's output after Stop, without being read again (OS-3224)", async () => {
    vi.stubEnv("FAKE_BEHAVIOR", "open-turn");
    const runner = githubCopilotRuntime.createRunner({ partialStreaming: true });
    const execution = runner.execute(tmpDir, "Create a.txt", options());
    for (;;) {
      const { value, done } = await execution.next();
      if (done) throw new Error("the turn ended");
      if (value.type === "session/update" && (parse(value).update as { sessionUpdate?: string }).sessionUpdate === "agent_message_chunk") break;
    }
    const held = runner.takeUnsent?.() ?? [];
    runner.abort();
    await execution.return({}).catch(() => undefined);
    expect(held.map((chunk) => parse(chunk).text ?? parse(chunk).update)).toEqual([
      "Half a reply",
      expect.objectContaining({ sessionUpdate: "tool_call_update", toolCallId: "call_1", status: "failed", content: [{ type: "content", content: { type: "text", text: "hi" } }] }),
    ]);
  }, 10_000);

  it("an exit after the answer keeps the turn answered, even while chunks are still draining", async () => {
    vi.stubEnv("FAKE_BEHAVIOR", "answer-exit");
    // The processor can pause between chunks, e.g. to renew its claim: hold the reply until Copilot is gone.
    const slow = await collect(githubCopilotRuntime.createRunner({}).execute(tmpDir, "Create a.txt", options()), async (chunk) => {
      if (chunk.type !== "convoy/acp_text") return;
      const pid = recorded().find((entry) => entry.pid)!.pid!;
      await vi.waitFor(() => expect(isRunning(pid)).toBe(false));
    });
    expect(slow.result).toEqual({ continuationId: "sess-1" });
    expect(slow.chunks.at(-1)!.type).toBe("convoy/acp_prompt_result");
  });

  // The closest tests stop an agent that obeys (CR OS-3392 round 2 #3).
  it.skipIf(process.platform === "win32")("shutdown waits until the process is gone, also when it could not be signaled", async () => {
    vi.stubEnv("FAKE_BEHAVIOR", "open-turn");
    const original = spawned.spawn, children: ChildProcess[] = [];
    vi.spyOn(spawned, "spawn").mockImplementation(function (this: ChildProcess, options) { children.push(this); return original.call(this, options); });
    const runner = githubCopilotRuntime.createRunner({ partialStreaming: true });
    const execution = runner.execute(tmpDir, "Create a.txt", options());
    while (!((await execution.next()).value as ContentChunk).data.includes("agent_message_chunk")) { /* until it works */ }
    vi.mocked(spawned.spawn).mockRestore();
    const child = children.at(-1)!, kill = vi.spyOn(process, "kill").mockReturnValue(true);
    let gone = false, stopped: Promise<void>;
    try {
      for (let n = 0; n < 2; n++) child.emit("error", new Error("kill EPERM"));
      const ended = execution.return({} as never).catch(() => undefined);
      stopped = runner.shutdown().then(() => { gone = true; });
      await new Promise((resolve) => setImmediate(resolve));
      expect(gone).toBe(false);
      void ended;
    } finally { kill.mockRestore(); process.kill(child.pid!, "SIGKILL"); }
    await stopped;
  }, 15_000);

  it("a stop before Copilot starts launches nothing", async () => {
    let release = () => {};
    const resolving = new Promise<void>((resolve) => (release = resolve));
    const runner = createAcpRunner(
      { label: "Copilot", args: ["--acp"], env: () => ({ ...process.env }), signInMessage: COPILOT_SIGN_IN_MESSAGE, resolveExecutable: () => resolving.then(resolveCopilotExecutablePath) },
      {}
    );
    const execution = collect(runner.execute(tmpDir, "Create a.txt", options()));
    runner.abort();
    release();
    await expect(execution).rejects.toThrow("Copilot run aborted");
    expect(existsSync(recordFile)).toBe(false);
  });

  it.each(["initialize", "session/new", "session/set_config_option"])("a stop while Copilot answers %s sends no prompt", async (method) => {
    vi.stubEnv("FAKE_HOLD", method);
    vi.stubEnv("FAKE_ALLOW_ALL", "on");
    const runner = githubCopilotRuntime.createRunner({});
    const execution = collect(runner.execute(tmpDir, "Create a.txt", options({ cliMode: "default", interactionBridge: bridgeAnswering().bridge })));
    await vi.waitFor(() => expect(recorded().some((entry) => entry.in?.method === method)).toBe(true));
    runner.abort();
    writeFileSync(recordFile + ".release", "");
    await expect(execution).rejects.toThrow("Copilot run aborted");
    expect(recorded().some((entry) => entry.in?.method === "session/prompt")).toBe(false);
  });

  it("a setup request that outlives the idle limit fails as a timeout, not as a stop", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "Date"] });
    try {
      vi.stubEnv("FAKE_HOLD", "initialize");
      const execution = run();
      await vi.waitFor(() => expect(existsSync(recordFile) && recorded().some((entry) => entry.in?.method === "initialize")).toBe(true));
      vi.advanceTimersByTime(11 * 60_000);
      await expect(execution).rejects.toThrow("Copilot produced no output for 10 minutes and was terminated.");
    } finally {
      vi.useRealTimers();
    }
  }, 15_000);

  it("in Ask to approve, prompts only once Copilot confirms Manual permissions", async () => {
    vi.stubEnv("FAKE_BEHAVIOR", "allow-all-stuck");
    vi.stubEnv("FAKE_ALLOW_ALL", "on");
    await expect(run({ cliMode: "default", interactionBridge: bridgeAnswering().bridge })).rejects.toThrow(ALLOW_ALL_STUCK_MESSAGE);
    vi.stubEnv("FAKE_BEHAVIOR", "happy");
    for (const setting of ["absent", "unset", "boolean"]) {
      vi.stubEnv("FAKE_ALLOW_ALL", setting);
      await expect(run({ cliMode: "default", interactionBridge: bridgeAnswering().bridge })).rejects.toThrow(ALLOW_ALL_STUCK_MESSAGE);
    }
    expect(recorded().some((entry) => entry.in?.method === "session/prompt")).toBe(false);
    // Act needs no confirmation.
    await expect(run()).resolves.toMatchObject({ result: { continuationId: "sess-1" } });
  });

  // Act's side of this race is in client.test.ts: Copilot is killed before it could record a reply.
  it("in Ask to approve, a request in the same write as the prompt's answer shows no card", async () => {
    vi.stubEnv("FAKE_BEHAVIOR", "late-permission");
    const { bridge, payloads } = bridgeAnswering(0);
    await run({ cliMode: "default", interactionBridge: bridge });
    expect(payloads).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("kills a command left in Copilot's group when Copilot exits, even after the pipes closed", async () => {
    vi.stubEnv("FAKE_BEHAVIOR", "group-child");
    await expect(run()).rejects.toThrow("Copilot exited before the turn completed (exit code 3).");
    const child = recorded().find((entry) => entry.orphan)!.orphan!;
    await vi.waitFor(() => expect(isRunning(child)).toBe(false));
  });

  it.skipIf(process.platform === "win32")("releases its pipes when a command in its own session still holds them", async () => {
    vi.stubEnv("FAKE_BEHAVIOR", "session-holder");
    const pipes = () => process.getActiveResourcesInfo().filter((name) => name === "PipeWrap").length;
    const before = pipes();
    const runner = githubCopilotRuntime.createRunner({});
    await expect(collect(runner.execute(tmpDir, "Create a.txt", options()))).rejects.toThrow("Copilot exited before the turn completed (exit code 3).");
    await runner.shutdown();
    const holder = recorded().find((entry) => entry.orphan)!.orphan!;
    try {
      expect(isRunning(holder)).toBe(true);
      await vi.waitFor(() => expect(pipes()).toBeLessThanOrEqual(before));
    } finally {
      process.kill(holder, "SIGKILL");
    }
  }, 20_000);

  it("sends an input row before the result when a tool's first event is already final, and drops later events for it", async () => {
    vi.stubEnv("FAKE_BEHAVIOR", "terminal-first");
    const { chunks } = await run();
    const updates = toolUpdates(chunks);
    expect(updates.map((update) => [update.sessionUpdate, update.status])).toEqual([["tool_call", "completed"], ["tool_call_update", "completed"]]);
    // A dropped event doesn't split the reply.
    expect(chunks.filter((chunk) => chunk.type === "convoy/acp_text").map((chunk) => parse(chunk).text)).toEqual(["Ran ", "it twice."]);
  });

  it.each(["answer-open-tool", "answer-open-tool-same-read"])("when the prompt answers with a command open, settles it before the prompt result and drops what comes after (%s)", async (behavior) => {
    vi.stubEnv("FAKE_BEHAVIOR", behavior);
    // The consumer is slow, so the late completion is read while the run drains.
    const { chunks } = await run({}, () => new Promise((resolve) => setTimeout(resolve, 30)));
    const updates = toolUpdates(chunks);
    expect(updates.map((update) => [update.sessionUpdate, update.status])).toEqual([["tool_call", "pending"], ["tool_call_update", "failed"]]);
    expect(updates[1]).toMatchObject({ rawOutput: { message: "Copilot ended the turn before this finished." }, content: [{ type: "content", content: { type: "text", text: "hi" } }] });
    expect(chunks.at(-1)!.type).toBe("convoy/acp_prompt_result");
    expect(chunks.some((chunk) => chunk.type === "convoy/acp_text")).toBe(false);
  });

  it.skipIf(process.platform === "win32")("ends the run and kills the group when Copilot exits while a command still holds its pipes", async () => {
    vi.stubEnv("FAKE_BEHAVIOR", "orphan-pipe");
    const started = Date.now();
    await expect(run()).rejects.toThrow("Copilot exited before the turn completed (exit code 3).");
    expect(Date.now() - started).toBeLessThan(10_000);
    const orphan = recorded().find((entry) => entry.orphan)!.orphan!;
    await vi.waitFor(() => expect(isRunning(orphan)).toBe(false));
  }, 20_000);

  it("fails with the sign-in message when Copilot is signed out", async () => {
    vi.stubEnv("FAKE_BEHAVIOR", "signed-out");
    await expect(run()).rejects.toThrow(COPILOT_SIGN_IN_MESSAGE);
    // Retry sits beside the message.
    expect(COPILOT_SIGN_IN_MESSAGE).toMatch(/, then retry\.$/);
  });

  it("fails on an ACP protocol version other than 1", async () => {
    vi.stubEnv("FAKE_BEHAVIOR", "protocol-2");
    await expect(run()).rejects.toThrow("Copilot speaks ACP protocol version 2; Convoy needs version 1. Update Copilot.");
  });

  it("reports the exit and stderr when Copilot dies mid-turn, and settles the open command with its output so far", async () => {
    vi.stubEnv("FAKE_BEHAVIOR", "crash");
    const chunks: ContentChunk[] = [];
    await expect(run({}, (chunk) => chunks.push(chunk))).rejects.toThrow("Copilot exited before the turn completed (exit code 3). Stderr: fatal: boom");
    const updates = toolUpdates(chunks);
    expect(updates.map((update) => [update.sessionUpdate, update.status])).toEqual([["tool_call", "pending"], ["tool_call_update", "failed"]]);
    expect(updates[1]).toMatchObject({ toolCallId: "call_1", title: "printf hi > a.txt && cat a.txt", rawOutput: { message: "Copilot ended the turn before this finished." }, content: [{ type: "content", content: { type: "text", text: "hi" } }] });
  });

  it("fails a launch when the executable is missing", async () => {
    vi.stubEnv(COPILOT_EXECUTABLE_ENV, join(tmpDir, "missing"));
    vi.stubEnv("PATH", tmpDir + "/empty");
    const error = await run().then(() => null, (caught: unknown) => caught);
    expect((error as RunnerExecutionError).message).toMatch(/^Copilot is not installed on this machine/);
    expect((error as RunnerExecutionError).launchFailed).toBe(true);
  });

  // Closest is the Act turn above, which asserts the prompt's one text block; images add blocks before it.
  describe("images", () => {
    const attach = (name: string, contentType: string) => {
      const localPath = join(tmpDir, name);
      writeFileSync(localPath, `${name}-bytes`);
      return { storageId: name, fileName: name, contentType, localPath, inlineImage: githubCopilotRuntime.isInlineImageAttachment(contentType) };
    };
    const prepare = (...attachments: ReturnType<typeof attach>[]) =>
      githubCopilotRuntime.prepareRunExecution({ messages: [{ id: "m1", createdAt: 1, contentText: "What is in it?", attachments }] });
    const promptBlocks = () => recorded().find((entry) => entry.in?.method === "session/prompt")?.in?.params?.prompt as Array<Record<string, string>> | undefined;

    it("inlines the four types Copilot reads and keeps BMP and SVG, which it drops unread, as paths", () => {
      for (const type of ["image/png", "image/JPEG", "image/gif", "image/webp"]) expect(githubCopilotRuntime.isInlineImageAttachment(type)).toBe(true);
      for (const type of ["image/bmp", "image/svg+xml", "application/pdf"]) expect(githubCopilotRuntime.isInlineImageAttachment(type)).toBe(false);
    });

    it("sends each image as a labeled image block before the prompt text, and other files as paths", async () => {
      const image = attach("red.png", "image/png");
      const notes = attach("notes.bmp", "image/bmp");
      const prepared = await prepare(image, notes);
      await collect(githubCopilotRuntime.createRunner({}).execute(tmpDir, prepared.prompt, options({ bootstrapInput: prepared.bootstrapInput })));
      const blocks = promptBlocks()!;
      expect(blocks.slice(0, 2)).toEqual([
        { type: "text", text: 'user-message-1 attachment: "red.png" (image/png)' },
        { type: "image", mimeType: "image/png", data: Buffer.from("red.png-bytes").toString("base64") },
      ]);
      expect(blocks).toHaveLength(3);
      expect(blocks[2]!.text).toContain("What is in it?");
      expect(blocks[2]!.text).toContain(`- notes.bmp (image/bmp): ${notes.localPath}`);
      expect(blocks[2]!.text).not.toContain(image.localPath);
    });

    it("fails before opening a session when the agent doesn't take images, instead of dropping them", async () => {
      vi.stubEnv("FAKE_BEHAVIOR", "no-image");
      const prepared = await prepare(attach("red.png", "image/png"));
      // The server matches this text to keep the refused images out of the next run (COPILOT_IMAGES_UNSUPPORTED_REASON).
      await expect(run({ bootstrapInput: prepared.bootstrapInput })).rejects.toThrow(
        "Copilot on this machine doesn't accept images, so it would not see the ones attached to this message. Update Copilot, or send the message without images."
      );
      expect(recorded().some((entry) => entry.in?.method === "session/new" || entry.in?.method === "session/prompt")).toBe(false);
      // Without images the same agent runs.
      await run();
      expect(promptBlocks()).toHaveLength(1);
    });
  });

  // Closest are the Ask to approve tests above; none sets a model, and the fake's catalog is opt-in (FAKE_MODELS).
  describe("models and reasoning effort", () => {
    const configSets = () => recorded().flatMap((entry) => (entry.in?.method === "session/set_config_option" ? [entry.in.params] : []));
    const methods = () => recorded().flatMap((entry) => (entry.in?.method ? [entry.in.method] : []));
    const inventory = async () => loadCopilotModels(await resolveCopilotExecutablePath(), "1.0.129");

    beforeEach(() => {
      vi.stubEnv("FAKE_MODELS", "1");
    });
    const failure = (promise: Promise<unknown>) => promise.then(() => null, (caught: unknown) => caught as RunnerExecutionError);

    it("sets the thread's model, then its effort, before the Ask check and the prompt", async () => {
      await run({ resolvedCliModel: "gpt-5.4", resolvedCliEffort: "high", cliMode: "default", interactionBridge: bridgeAnswering(0).bridge });
      expect(configSets()).toEqual([
        { sessionId: "sess-1", configId: "model", value: "gpt-5.4" },
        { sessionId: "sess-1", configId: "reasoning_effort", value: "high" },
      ]);
      expect(methods().lastIndexOf("session/set_config_option")).toBeLessThan(methods().indexOf("session/prompt"));
    });

    it("inventories each model's levels once per cache window and deletes the probe's session folder", async () => {
      const sessionFolder = join(tmpDir, "copilot-home", "session-state", "sess-1");
      mkdirSync(sessionFolder, { recursive: true });
      expect(await inventory()).toEqual([
        { slug: "auto", name: "auto" },
        { slug: "gpt-5.4", name: "gpt-5.4", variants: ["low", "medium", "high", "xhigh"] },
      ]);
      expect(existsSync(sessionFolder)).toBe(false);
      await inventory();
      expect(recorded().filter((entry) => entry.argv).length).toBe(1);
      expect(await copilotModelDefaults()).toEqual({ model: "auto", efforts: { "gpt-5.4": "medium" } });
      expect(recorded().filter((entry) => entry.argv).length).toBe(1);
      // Past the window, the next read spawns Copilot again.
      const now = Date.now();
      vi.spyOn(Date, "now").mockReturnValue(now + INVENTORY_CACHE_MS);
      expect(await detectCopilot()).toEqual({ type: "github-copilot", version: "1.0.129", models: expect.arrayContaining([{ slug: "auto", name: "auto" }]) });
      vi.restoreAllMocks();
      expect(recorded().filter((entry) => entry.argv).length).toBe(2);
    });

    it("leaves out a model Copilot refuses to select, but fails when Copilot dies mid-inventory", async () => {
      vi.stubEnv("FAKE_BEHAVIOR", "listed-refused");
      expect((await inventory())?.map((model) => model.slug)).toEqual(["auto", "gpt-5.4"]);
      // The current model too, like auto under an env-var provider; Default still names it, so its run says why.
      resetCopilotInventoryCache();
      vi.stubEnv("FAKE_LOADED", "gone:");
      expect((await inventory())?.map((model) => model.slug)).toEqual(["auto", "gpt-5.4"]);
      expect((await copilotModelDefaults())?.model).toBe("gone");
      resetCopilotInventoryCache();
      vi.stubEnv("FAKE_BEHAVIOR", "exit-on-select");
      expect(await inventory()).toBeUndefined();
    });

    it("a failed session/new still removes the folder Copilot made for it, reading only folders made during the probe", async () => {
      vi.stubEnv("FAKE_BEHAVIOR", "new-missing");
      const root = join(tmpDir, "copilot-home", "session-state");
      const mine = join(root, "made-by-probe");
      const other = join(root, "someone-else");
      mkdirSync(other, { recursive: true });
      // A read of this would block: the scan must skip the history that was there before.
      if (process.platform !== "win32") execFileSync("mkfifo", [join(other, "workspace.yaml")]);
      else writeFileSync(join(other, "workspace.yaml"), "cwd: /somewhere/else\n");
      const pending = inventory();
      expect(await pending).toBeUndefined();
      expect(existsSync(mine)).toBe(false);
      expect(existsSync(other)).toBe(true);
    });

    /** Ends the descendant the fake left behind, unless Windows' tree kill already did. */
    const endHolder = () => {
      const holder = recorded().find((entry) => entry.orphan)?.orphan;
      try { if (holder) process.kill(holder, "SIGKILL"); } catch (error) { if (process.platform !== "win32" || (error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
    };

    it("a descendant holding Copilot's pipes doesn't stall the inventory", async () => {
      vi.stubEnv("FAKE_BEHAVIOR", "inventory-holder");
      const started = Date.now();
      try {
        expect(await inventory()).toHaveLength(2);
        expect(Date.now() - started).toBeLessThan(5_000);
      } finally {
        endHolder();
      }
    });

    it("an exit while a selection is pending, with a descendant holding the pipes, fails the inventory soon after", async () => {
      vi.stubEnv("FAKE_BEHAVIOR", "inventory-holder-exit");
      const started = Date.now();
      try {
        expect(await inventory()).toBeUndefined();
        expect(Date.now() - started).toBeLessThan(4_000);
      } finally {
        endHolder();
      }
    });

    it("waits for a model list Copilot sends after the session opens", async () => {
      vi.stubEnv("FAKE_BEHAVIOR", "late-models");
      expect((await inventory())?.map((model) => model.slug)).toEqual(["auto", "gpt-5.4"]);
    });

    it("a failed inventory is not cached and leaves the catalog unknown", async () => {
      vi.stubEnv("FAKE_BEHAVIOR", "signed-out");
      expect(await inventory()).toBeUndefined();
      vi.stubEnv("FAKE_BEHAVIOR", "happy");
      expect(await inventory()).toHaveLength(2);
    });

    // A loaded session keeps its last model and effort (verified on 1.0.129).
    it("Default on a loaded session goes back to the inventory's model", async () => {
      await inventory();
      writeFileSync(recordFile, "");
      vi.stubEnv("FAKE_LOADED", "gpt-5.4:high");
      await run({ continuationId: "sess-1" });
      expect(configSets()).toEqual([{ sessionId: "sess-1", configId: "model", value: "auto" }]);
    });

    // A BYOK default Copilot reports but doesn't route to until it is selected (reviewer on 1.0.129).
    it("Default on a new session selects the model Copilot reports", async () => {
      vi.stubEnv("FAKE_LOADED", "gpt-5.4:medium");
      await run();
      expect(configSets()).toEqual([{ sessionId: "sess-1", configId: "model", value: "gpt-5.4" }]);
    });

    it("Default on a follow-up fails when Copilot's default was never read", async () => {
      vi.stubEnv("FAKE_BEHAVIOR", "new-missing");
      const error = await failure(run({ continuationId: "sess-1" }));
      expect(error!.message).toBe(DEFAULT_UNKNOWN_MESSAGE);
      expect(error!.continuationId).toBe("sess-1");
      expect(methods()).not.toContain("session/prompt");
    });

    it("a Stop while the model is being set sends no effort and no prompt", async () => {
      vi.stubEnv("FAKE_HOLD", "session/set_config_option");
      const runner = githubCopilotRuntime.createRunner({});
      const execution = failure(collect(runner.execute(tmpDir, "Create a.txt", options({ resolvedCliModel: "gpt-5.4", resolvedCliEffort: "high" }))));
      await vi.waitFor(() => expect(configSets()).toHaveLength(1));
      runner.abort();
      writeFileSync(recordFile + ".release", "");
      expect((await execution)!.message).toBe("Copilot run aborted");
      expect(configSets()).toEqual([{ sessionId: "sess-1", configId: "model", value: "gpt-5.4" }]);
      expect(methods()).not.toContain("session/prompt");
    });

    it("a Stop while Copilot's default is being read stops the run without waiting for the read", async () => {
      vi.stubEnv("FAKE_HOLD", "--version");
      const runner = githubCopilotRuntime.createRunner({});
      const execution = failure(collect(runner.execute(tmpDir, "Create a.txt", options({ continuationId: "sess-1" }))));
      await vi.waitFor(() => expect(recorded().some((entry) => entry.version === "held")).toBe(true));
      runner.abort();
      expect((await execution)!.message).toBe("Copilot run aborted");
      expect(methods()).not.toContain("session/prompt");
      // The shared read goes on and fills the cache.
      writeFileSync(recordFile + ".release", "");
      expect((await copilotModelDefaults())?.model).toBe("auto");
    });

    it.each([
      ["a loaded session at another level", { continuationId: "sess-1", resolvedCliModel: "gpt-5.4", resolvedCliEffort: "max" }, "max", "gpt-5.4", "it offers low, medium, high, xhigh. Pick another level"],
      ["a model with no levels", { resolvedCliModel: "auto", resolvedCliEffort: "high" }, "high", "auto", "it offers no levels. Pick another model"],
    ])("a level the live model doesn't offer fails before the prompt: %s", async (_label, extra, effort, model, reason) => {
      await inventory();
      writeFileSync(recordFile, "");
      vi.stubEnv("FAKE_LOADED", "gpt-5.4:high");
      const error = await failure(run(extra));
      expect(error!.message).toBe(`Copilot can't use the reasoning effort "${effort}" on "${model}": ${reason} in the composer, then send the message again.`);
      expect(methods()).not.toContain("session/prompt");
    });

    it("a model Copilot reports other than the one selected is left out of the inventory", async () => {
      vi.stubEnv("FAKE_BEHAVIOR", "select-reports-other");
      expect((await inventory())?.map((model) => model.slug)).toEqual(["auto"]);
    });

    it("an effort reply that reports another model fails before the prompt", async () => {
      vi.stubEnv("FAKE_BEHAVIOR", "effort-switches-model");
      const error = await failure(run({ resolvedCliModel: "gpt-5.4", resolvedCliEffort: "high" }));
      expect(error!.message).toBe('Copilot reported the model "auto" after Convoy selected "gpt-5.4".');
      expect(methods()).not.toContain("session/prompt");
    });

    // MCP and `convoy threads send` trim the id, so an id with a space at either end would pick another model.
    it("accepts a BYOK id with inner spaces but none at either end", () => {
      expect(isCopilotModel("My Ollama/llama3")).toBe(true);
      expect(isCopilotModel("Fake/trailing ")).toBe(false);
      expect(isCopilotModel(" lead")).toBe(false);
    });

    it("a level Copilot reports other than the one set fails before the prompt", async () => {
      vi.stubEnv("FAKE_BEHAVIOR", "effort-contradicts");
      const error = await failure(run({ resolvedCliModel: "gpt-5.4", resolvedCliEffort: "high" }));
      expect(error!.message).toBe('Copilot reported the reasoning effort "low" after Convoy selected "high".');
      expect(methods()).not.toContain("session/prompt");
    });

    it("Default effort on a loaded session goes back to the model's own level", async () => {
      await inventory();
      writeFileSync(recordFile, "");
      vi.stubEnv("FAKE_LOADED", "gpt-5.4:high");
      await run({ continuationId: "sess-1", resolvedCliModel: "gpt-5.4" });
      expect(configSets()).toEqual([
        { sessionId: "sess-1", configId: "model", value: "gpt-5.4" },
        { sessionId: "sess-1", configId: "reasoning_effort", value: "medium" },
      ]);
    });

    it.each([
      ["a first run reports no session", undefined],
      ["a follow-up keeps its session", "sess-1"],
    ])("a model Copilot refuses fails before the prompt, naming it: %s", async (_label, continuationId) => {
      const error = await failure(run({ resolvedCliModel: "gpt-retired", resolvedCliEffort: "high", ...(continuationId ? { continuationId } : {}) }));
      expect(error!.message).toBe(
        "Copilot can't run the model \"gpt-retired\": Invalid modelId 'gpt-retired': not one of this session's models. Pick another model in the composer, then send the message again."
      );
      expect(error!.continuationId).toBe(continuationId);
      expect(methods()).not.toContain("session/prompt");
    });

    // The case above has a model Copilot no longer lists, so no name to show.
    it("names a refused model as the picker does", async () => {
      vi.stubEnv("FAKE_BEHAVIOR", "listed-refused");
      expect((await failure(run({ resolvedCliModel: "gone" })))!.message).toMatch(/^Copilot can't run the model "Gone \(Preview\)": /);
    });

    // Copilot 1.0.129's auto refusal ends without a period.
    it("ends Copilot's reason with a period before the hint", () => {
      expect(modelRefusedMessage("Copilot", "auto", true, "choose a concrete model")).toBe(
        'Copilot can\'t run its default model "auto": choose a concrete model. Pick another model in the composer, then send the message again.'
      );
    });
  });

  describe("follow-ups", () => {
    // A follow-up on Default selects the inventory's model, so each test starts with one read.
    beforeEach(async () => {
      vi.stubEnv("FAKE_MODELS", "1");
      await loadCopilotModels(await resolveCopilotExecutablePath(), "1.0.129");
      writeFileSync(recordFile, "");
    });
    const promptTexts = () =>
      recorded().flatMap((entry) => (entry.in?.method === "session/prompt" ? [(entry.in.params!.prompt as Array<{ text: string }>)[0]!.text] : []));
    const failure = (promise: Promise<unknown>) => promise.then(() => null, (caught: unknown) => caught as RunnerExecutionError);

    it("loads the saved session and drops its replayed history", async () => {
      const upgraded = { threadId: "thread_upgraded", continuationId: "sess-1", agentPrompt: "Be terse." };
      const { chunks, result } = await run(upgraded);
      expect(result).toEqual({ continuationId: "sess-1" });
      const load = recorded().find((entry) => entry.in?.method === "session/load")!.in!.params;
      expect(load).toEqual({ sessionId: "sess-1", cwd: tmpDir, mcpServers: [] });
      expect(recorded().some((entry) => entry.in?.method === "session/new")).toBe(false);
      expect(chunks.map((chunk) => chunk.data).join("")).not.toMatch(/Replayed reply|user_message_chunk/);
      // This turn's rows only: one tool's input and result, then its reply.
      expect(chunks.map((chunk) => chunk.type)).toEqual(["convoy/acp_session", "session/update", "session/update", "session/update", "convoy/acp_text", "convoy/acp_prompt_result"]);
      // A session from before the guide gets it once, without the persona it already holds (OS-3292).
      await run(upgraded);
      expect(promptTexts()).toEqual([`${convoyInstructions({ threadId: "thread_upgraded" }, false)}\n\nCreate a.txt`, "Create a.txt"]);
    });

    it.each([
      ["load-permission", ""],
      ["load-permission-after", ""],
      ["load-permission-after", "session/load"],
    ])("answers cancelled to a permission request read with the load's answer (%s, split %s), in Act too", async (behavior, split) => {
      vi.stubEnv("FAKE_BEHAVIOR", behavior);
      vi.stubEnv("FAKE_SPLIT", split);
      await run({ continuationId: "sess-1" });
      expect(recorded().find((entry) => entry.in?.id === "perm-early")?.in?.result).toEqual({ outcome: { outcome: "cancelled" } });
      expect(permissionReply()).toEqual({ outcome: { outcome: "selected", optionId: "allow_once" } });
    });

    it("in Ask to approve, confirms Manual on a loaded session before the prompt", async () => {
      const { bridge, payloads } = bridgeAnswering(0);
      await run({ continuationId: "sess-1", cliMode: "default", interactionBridge: bridge });
      expect(payloads).toHaveLength(1);
      vi.stubEnv("FAKE_ALLOW_ALL", "on");
      await run({ continuationId: "sess-1", cliMode: "default", interactionBridge: bridge });
      expect(recorded().filter((entry) => entry.in?.method === "session/set_config_option" && entry.in.params?.configId === "allow_all")).toHaveLength(1);
    });

    // The reply and a newer snapshot arrive in one write; the snapshot is read first.
    it.each([
      ["a new session", "on", undefined],
      ["a new session", "dropped", undefined],
      ["a loaded session", "on", "sess-1"],
      ["a loaded session", "dropped", "sess-1"],
    ])("in Ask to approve, %s whose latest snapshot has allow_all %s does not prompt", async (_label, notify, continuationId) => {
      vi.stubEnv("FAKE_NOTIFY", notify);
      await expect(run({ continuationId, cliMode: "default", interactionBridge: bridgeAnswering(0).bridge })).rejects.toThrow(ALLOW_ALL_STUCK_MESSAGE);
      expect(promptTexts()).toEqual([]);
    });

    // The snapshot's newline lands in a later read than the reply, which the line reader waits for.
    it.each([
      ["session/load", "off"],
      ["session/set_config_option", "on"],
    ])("in Ask to approve, a snapshot whose newline arrives after the %s reply still stops the prompt", async (split, saved) => {
      vi.stubEnv("FAKE_SPLIT", split);
      vi.stubEnv("FAKE_ALLOW_ALL", saved);
      vi.stubEnv("FAKE_NOTIFY", "on");
      await expect(run({ continuationId: "sess-1", cliMode: "default", interactionBridge: bridgeAnswering(0).bridge })).rejects.toThrow(ALLOW_ALL_STUCK_MESSAGE);
      expect(promptTexts()).toEqual([]);
    });

    it("in Ask to approve, a snapshot that contradicts the set_config_option reply does not prompt", async () => {
      vi.stubEnv("FAKE_ALLOW_ALL", "on");
      vi.stubEnv("FAKE_NOTIFY", "on");
      await expect(run({ cliMode: "default", interactionBridge: bridgeAnswering(0).bridge })).rejects.toThrow(ALLOW_ALL_STUCK_MESSAGE);
      expect(promptTexts()).toEqual([]);
    });

    // A reported session is one the next send loads, and a loaded session gets no instructions.
    it.each([
      ["fails Ask to approve's check", "allow-all-stuck", ALLOW_ALL_STUCK_MESSAGE],
      ["loses Copilot right after sending its prompt", "exit-on-prompt", "Copilot exited before the turn completed (exit code 3)."],
    ])("a first run that %s reports no session", async (_label, behavior, message) => {
      vi.stubEnv("FAKE_BEHAVIOR", behavior);
      vi.stubEnv("FAKE_ALLOW_ALL", "on");
      const chunks: ContentChunk[] = [];
      const error = await failure(run({ cliMode: "default", interactionBridge: bridgeAnswering().bridge }, (chunk) => void chunks.push(chunk)));
      expect(error!.message).toBe(message);
      expect(error!.continuationId).toBeUndefined();
      expect(chunks.map((chunk) => chunk.type)).not.toContain("convoy/acp_session");
    });

    it("sends a solo slash command as the whole prompt, with no instructions or notice", async () => {
      const prepared = await githubCopilotRuntime.prepareRunExecution({
        messages: [{ id: "m1", createdAt: 1, contentText: " /review src ", runtimeCommand: true, attachments: [] }],
      });
      expect(prepared).toEqual({ prompt: "/review src", rawRuntimeCommand: true, inputFormat: "prompt" });
      const runner = githubCopilotRuntime.createRunner({});
      await collect(runner.execute(tmpDir, prepared.prompt, options({ continuationId: "sess-1", rawRuntimeCommand: true, agentPrompt: "Be terse.", workspaceNotice: "Moved." })));
      expect(promptTexts()).toEqual(["/review src"]);
    });

    it("a slash command in a thread with no session yet fails without starting Copilot", async () => {
      const error = await failure(run({ rawRuntimeCommand: true, agentPrompt: "Be terse." }));
      // The server matches this text to keep the refused command out of the next run (COPILOT_COMMAND_NEEDS_SESSION_REASON).
      expect(error!.message).toBe("Copilot runs slash commands only after the thread's first reply. Send an ordinary message first, then the command.");
      expect(error!.continuationId).toBeUndefined();
      expect(readFileSync(recordFile, "utf8")).toBe("");
    });

    it("a session Copilot no longer has fails with the new-thread message and keeps the continuation", async () => {
      vi.stubEnv("FAKE_BEHAVIOR", "load-missing");
      const error = await failure(run({ continuationId: "sess-gone" }));
      expect(error!.message).toBe(sessionLostMessage("Copilot"));
      expect(error!.continuationId).toBe("sess-gone");
      expect(recorded().some((entry) => entry.in?.method === "session/new" || entry.in?.method === "session/prompt")).toBe(false);
    });

    it("a load while signed out fails with the sign-in message and keeps the continuation", async () => {
      vi.stubEnv("FAKE_BEHAVIOR", "signed-out");
      const error = await failure(run({ continuationId: "sess-1" }));
      expect(error!.message).toBe(COPILOT_SIGN_IN_MESSAGE);
      expect(error!.continuationId).toBe("sess-1");
    });

    it("a not-found error on a first run keeps Copilot's own message", async () => {
      vi.stubEnv("FAKE_BEHAVIOR", "new-missing");
      await expect(run()).rejects.toThrow("Resource not found: model");
    });

    it("an agent that can't load sessions fails a follow-up instead of opening a fresh session", async () => {
      vi.stubEnv("FAKE_BEHAVIOR", "no-load");
      const error = await failure(run({ continuationId: "sess-1" }));
      expect(error!.message).toBe(continuationUnsupportedMessage("Copilot"));
      expect(error!.continuationId).toBe("sess-1");
      expect(recorded().some((entry) => entry.in?.method === "session/new" || entry.in?.method === "session/load")).toBe(false);
    });
  });
  // Closest is the follow-up load test, which pins `mcpServers: []` for a runner given no project MCP; these need one.
  describe("project MCP (OS-3220)", () => {
    const convoyMcp = { url: "https://site.example/api/mcp?project=acme/OS", apiKey: "sk_live_key" };
    const runWith = (extra?: Partial<RunnerExecutionOptions>) =>
      collect(githubCopilotRuntime.createRunner({ convoyMcp }).execute(tmpDir, "Create a.txt", options(extra)));
    const failureOf = (extra?: Partial<RunnerExecutionOptions>) => runWith(extra).then(() => null, (caught: unknown) => caught as RunnerExecutionError);
    const sessionParams = (method: string) => recorded().find((entry) => entry.in?.method === method)?.in?.params;
    const launch = () => recorded().find((entry) => entry.argv)!;
    const convoyEntry = (context: string) => ({
      mcpServers: { convoy: { type: "http", url: convoyMcp.url, headers: { Authorization: "Bearer sk_live_key", "X-Convoy-Thread-Context": context }, tools: ["*"] } },
    });

    it("gives Copilot the server in a private launch file, which wins over its own convoy entries, and removes it after the run", async () => {
      vi.stubEnv("FAKE_MODELS", "1");
      for (const [context, continuationId] of [["ctx.1", undefined], ["ctx.2", "sess-1"]] as const) {
        writeFileSync(recordFile, "");
        await runWith({ threadContext: context, continuationId });
        const { argv, mcpConfig, keyInEnv } = launch();
        expect(argv!.slice(0, 3)).toEqual(["--acp", "--allow-all-mcp-server-instructions", "--additional-mcp-config"]);
        expect(argv![3]!.startsWith("@")).toBe(true);
        const file = argv![3]!.slice(1);
        if (process.platform !== "win32") expect(launch().mcpMode).toBe(0o600);
        // Outside the workspace, gone once the run ended; each run carries its own context.
        expect(file.startsWith(tmpDir)).toBe(false);
        expect(existsSync(file)).toBe(false);
        expect(mcpConfig).toEqual(convoyEntry(context));
        expect(keyInEnv).toBe(false);
        expect(JSON.stringify(argv)).not.toContain("sk_live_key");
        expect(sessionParams(continuationId ? "session/load" : "session/new")).toMatchObject({ mcpServers: [] });
      }
    });

    it("an agent without a launch file gets the server in session/new as an HTTP entry", async () => {
      const runner = createAcpRunner(
        { label: "Copilot", args: ["--acp"], env: () => ({ ...process.env }), signInMessage: COPILOT_SIGN_IN_MESSAGE, resolveExecutable: resolveCopilotExecutablePath },
        { convoyMcp }
      );
      await collect(runner.execute(tmpDir, "Create a.txt", options({ threadContext: "ctx.1" })));
      expect(sessionParams("session/new")).toMatchObject({
        mcpServers: [{ type: "http", name: "convoy", url: convoyMcp.url, headers: [{ name: "Authorization", value: "Bearer sk_live_key" }, { name: "X-Convoy-Thread-Context", value: "ctx.1" }] }],
      });
    });

    it("fails before opening a session when the agent can't connect over HTTP", async () => {
      vi.stubEnv("FAKE_BEHAVIOR", "no-http-mcp");
      const error = await failureOf({ continuationId: "sess-1" });
      expect(error!.message).toBe(mcpTransportUnsupportedMessage("Copilot"));
      expect(error!.continuationId).toBe("sess-1");
      expect(recorded().some((entry) => entry.in?.method === "session/new" || entry.in?.method === "session/load")).toBe(false);
    });

    // Windows: a symlink needs Developer Mode, and it can refuse to open a junction a standard user made.
    it.each(process.platform === "win32" ? ["tmp", "..tmp"] : ["tmp", "..tmp", "link"])("a temp folder inside the workspace (%s) fails the run before the key is written there", async (name) => {
      const inside = join(tmpDir, name === "link" ? "..real" : name);
      mkdirSync(inside, { mode: 0o700 });
      if (name === "link") symlinkSync(inside, join(tmpDir, name));
      // Node reads TEMP or TMP on Windows.
      for (const variable of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(variable, join(tmpDir, name));
      const error = await failureOf();
      expect(error!.message).toMatch(/^Convoy can't keep Copilot's MCP config private: .* is inside the workspace/);
      expect(existsSync(recordFile)).toBe(false);
      expect(readdirSync(inside)).toEqual([]);
    });

    // Closest is "fails a launch when the executable is missing"; a worktree gone after preflight must stay a launch failure, so the processor recovers.
    it("a working directory that's gone fails as a launch failure, not a privacy error", async () => {
      const error = await collect(githubCopilotRuntime.createRunner({ convoyMcp }).execute(join(tmpDir, "gone"), "Create a.txt", options({ continuationId: "sess-1" }))).then(
        () => null,
        (caught: unknown) => caught as RunnerExecutionError
      );
      expect(error!.message).not.toMatch(/private/);
      expect(error!.launchFailed).toBe(true);
      expect(error!.continuationId).toBe("sess-1");
    });

    it("a launch that throws before Copilot starts removes the file and fails as a launch failure", async () => {
      let file = "";
      const runner = createAcpRunner(
        {
          label: "Copilot", args: ["--acp"], signInMessage: COPILOT_SIGN_IN_MESSAGE, resolveExecutable: resolveCopilotExecutablePath,
          env: () => { throw new Error("E2BIG"); },
          mcpConfigFile: { content: () => "{}", args: (path) => ((file = path), []) },
        },
        { convoyMcp }
      );
      const error = await collect(runner.execute(tmpDir, "Create a.txt", options({ continuationId: "sess-1" }))).then(() => null, (caught: unknown) => caught);
      expect(error).toBeInstanceOf(RunnerExecutionError);
      expect((error as RunnerExecutionError).launchFailed).toBe(true);
      expect((error as RunnerExecutionError).continuationId).toBe("sess-1");
      expect(file).not.toBe("");
      expect(existsSync(file)).toBe(false);
    });

    it("no uploaded chunk or debug line carries a piece of the key a tool or the reply echoes", async () => {
      vi.stubEnv("FAKE_BEHAVIOR", "echo-key");
      vi.stubEnv("CONVOY_CLI_DEBUG", "1");
      const logs = vi.spyOn(console, "log").mockImplementation(() => {});
      const { chunks } = await runWith();
      const printed = JSON.stringify(logs.mock.calls);
      logs.mockRestore();
      expect(chunks.some((chunk) => chunk.data.includes("x".repeat(100)))).toBe(true);
      for (const fragment of ["sk_li", "ive_k", "_key"]) {
        expect(chunks.map((chunk) => chunk.data).join("")).not.toContain(fragment);
        expect(printed).not.toContain(fragment);
      }
    });

    it.each(["mcp-echo", "stderr-key", "stderr-long", "stderr-long-whole"])("redacts the key from the failure and debug lines (%s)", async (behavior) => {
      vi.stubEnv("FAKE_BEHAVIOR", behavior);
      vi.stubEnv("CONVOY_CLI_DEBUG", "1");
      const logs = vi.spyOn(console, "log").mockImplementation(() => {});
      const error = await failureOf();
      const printed = JSON.stringify(logs.mock.calls);
      logs.mockRestore();
      if (!behavior.startsWith("stderr-long")) expect(error!.message).toContain("Bearer [redacted]");
      // A line past the limit is left out whatever the read boundaries; the next one survives.
      if (behavior.startsWith("stderr-long")) expect(error!.message).toMatch(/left out/);
      if (behavior === "stderr-long-whole") expect(error!.message).toContain("short line");
      expect(error!.message).not.toContain("yyyy");
      for (const text of [error!.message, printed]) expect(text).not.toMatch(/sk_live|live_|_key/);
    });
  });

  describe("host files and terminals (OS-3219)", () => {
    let workspace: string;
    const host = (steps: unknown[]) => {
      vi.stubEnv("FAKE_BEHAVIOR", "host");
      vi.stubEnv("FAKE_HOST", JSON.stringify(steps));
    };
    const runIn = (extra?: Partial<RunnerExecutionOptions>, onChunk?: (chunk: ContentChunk, runner: ReturnType<typeof githubCopilotRuntime.createRunner>) => unknown) => {
      const runner = githubCopilotRuntime.createRunner({});
      return collect(runner.execute(workspace, "Work in the workspace", options(extra)), onChunk && ((chunk) => onChunk(chunk, runner)));
    };
    const hostReplies = () => recorded().flatMap((entry) => (String(entry.in?.id).startsWith("host-") ? [entry.in!] : []));
    const node = (script: string) => ({ command: process.execPath, args: ["-e", script] });
    /** A bridge that answers each card with the next index. */
    const bridgeAnsweringInTurn = (answers: number[]) => {
      const payloads: Array<Record<string, unknown>> = [];
      const bridge: InteractionBridge = {
        request: (input) => {
          payloads.push(JSON.parse(input.payloadJson) as Record<string, unknown>);
          return Promise.resolve(JSON.stringify({ decisionIndex: answers.shift() }));
        },
        cancel: vi.fn(),
      };
      return { bridge, payloads };
    };

    beforeEach(() => {
      workspace = join(tmpDir, "ws");
      mkdirSync(workspace);
      writeFileSync(join(workspace, "notes.txt"), "line1\nline2\nline3\n");
    });

    // POSIX: the kill's SIGKILL status; Windows ends a tree with exit code 1.
    it.skipIf(process.platform === "win32")("in Act, reads and writes workspace files and runs commands with bounded output the tool row shows", async () => {
      host([
        { method: "fs/read_text_file", params: { path: join(workspace, "notes.txt") } },
        { method: "fs/read_text_file", params: { path: join(workspace, "notes.txt"), line: 2, limit: 1 } },
        { method: "fs/write_text_file", params: { path: join(workspace, "new/dir/out.txt"), content: "written" } },
        { method: "terminal/create", params: { ...node("console.log(process.env.FAKE_VAR, process.env.CONVOY_API_KEY ?? 'no-key'); process.exit(3)"), env: [{ name: "FAKE_VAR", value: "x" }] } },
        { method: "terminal/wait_for_exit", params: { terminalId: "term-1" } },
        { update: { sessionUpdate: "tool_call", toolCallId: "call_t", title: "run", kind: "execute", status: "pending", rawInput: { command: "run" }, content: [{ type: "terminal", terminalId: "term-1" }] } },
        { method: "terminal/output", params: { terminalId: "term-1" } },
        { method: "terminal/release", params: { terminalId: "term-1" } },
        { update: { sessionUpdate: "tool_call_update", toolCallId: "call_t", status: "completed", content: [{ type: "terminal", terminalId: "term-1" }] } },
        { method: "terminal/output", params: { terminalId: "term-1" } },
        // The agent stops a command; its output and status stay readable.
        { method: "terminal/create", params: node("console.log('started'); setInterval(() => {}, 1000)") },
        { method: "terminal/output", params: { terminalId: "term-2" }, until: "started" },
        { method: "terminal/kill", params: { terminalId: "term-2" } },
        // Finalized right after the kill's reply: the row already has the kill.
        { update: { sessionUpdate: "tool_call_update", toolCallId: "call_k", title: "loop", kind: "execute", status: "completed", content: [{ type: "terminal", terminalId: "term-2" }] } },
        { method: "terminal/wait_for_exit", params: { terminalId: "term-2" } },
        { method: "terminal/output", params: { terminalId: "term-2" } },
        // An argument that isn't a string is refused, never dropped from what runs.
        { method: "terminal/create", params: { command: process.execPath, args: ["-e", 5] } },
        { method: "fs/read_text_file", params: { path: join(workspace, "big.bin") } },
        { method: "fs/no_such_method", params: {} },
        // 10 bytes, cut to the last 7: the cut lands inside "é", so the output starts after it.
        { method: "terminal/create", params: { ...node("process.stdout.write('xx\u00e9yyyyyy')"), outputByteLimit: 7 } },
        { method: "terminal/wait_for_exit", params: { terminalId: "term-3" } },
        { method: "terminal/output", params: { terminalId: "term-3" } },
      ]);
      // Sparse, so it costs no disk: one byte past the read limit.
      writeFileSync(join(workspace, "big.bin"), "");
      truncateSync(join(workspace, "big.bin"), 10 * 1024 * 1024 + 1);
      const { chunks } = await runIn();

      const initialize = recorded().find((entry) => entry.in?.method === "initialize")!.in!.params!;
      expect(initialize.clientCapabilities).toEqual({ fs: { readTextFile: true, writeTextFile: true }, terminal: true });
      const replies = hostReplies();
      expect(replies.slice(0, 3).map((reply) => reply.result)).toEqual([{ content: "line1\nline2\nline3\n" }, { content: "line2" }, {}]);
      expect(readFileSync(join(workspace, "new/dir/out.txt"), "utf8")).toBe("written");
      expect(replies[3]!.result).toEqual({ terminalId: "term-1" });
      expect(replies[4]!.result).toEqual({ exitCode: 3, signal: null });
      // The agent's env, without Convoy's key, plus the request's.
      expect(replies[5]!.result).toEqual({ output: "x no-key\n", truncated: false, exitStatus: { exitCode: 3, signal: null } });
      expect(replies[6]!.result).toEqual({});
      expect(replies[7]!.error).toMatchObject({ code: -32603, message: 'Unknown terminal "term-1".' });
      expect(replies[8]!.result).toEqual({ terminalId: "term-2" });
      expect(replies[9]!.result).toEqual({});
      expect(replies[10]!.result).toEqual({ exitCode: null, signal: "SIGKILL" });
      expect(replies[11]!.result).toEqual({ output: "started\n", truncated: false, exitStatus: { exitCode: null, signal: "SIGKILL" } });
      expect(replies[12]!.error).toMatchObject({ code: -32603, message: "terminal/create args must be strings without NUL characters." });
      expect(replies[13]!.error?.message).toContain("bytes; the limit is 10485760");
      expect(replies[14]!.error).toMatchObject({ code: -32601 });
      expect(replies[17]!.result).toEqual({ output: "yyyyyy", truncated: true, exitStatus: { exitCode: 0, signal: null } });
      // A released terminal's output and exit still fill the row the agent embedded it in; an unseen final row gets its start too.
      const row = [{ type: "content", content: { type: "text", text: "x no-key\n" } , _meta: { "convoy/terminal": { command: expect.stringContaining("process.env.FAKE_VAR"), truncated: false, exitStatus: { exitCode: 3, signal: null } } } }];
      const killed = [{ type: "content", content: { type: "text", text: "started\n" }, _meta: { "convoy/terminal": { command: quoteArgv([process.execPath, "-e", "console.log('started'); setInterval(() => {}, 1000)"]), truncated: false, exitStatus: { exitCode: null, signal: "SIGKILL" } } } }];
      expect(toolUpdates(chunks).map((update) => update.content)).toEqual([row, row, killed, killed]);
    });

    // The outside-path test below stops at resolution. Check the final open for an ordinary read.
    it.skipIf(!constants.O_NOFOLLOW)("reads the resolved file without following a final link", async () => {
      const path = realpathSync(join(workspace, "notes.txt"));
      await readWorkspaceFile(workspace, { path });
      const flags = vi.mocked(open).mock.calls.find(([target]) => target === path)?.[1];
      expect(Number(flags) & constants.O_NOFOLLOW).toBe(constants.O_NOFOLLOW);
    });

    // Symlinks need privileges Windows hosts can lack.
    it.skipIf(process.platform === "win32")("refuses paths outside the workspace, relative or through symlinks, and another session's requests", async () => {
      writeFileSync(join(tmpDir, "secret.txt"), "secret");
      symlinkSync(tmpDir, join(workspace, "link"));
      symlinkSync(join(tmpDir, "nowhere"), join(workspace, "dangling"));
      host([
        { method: "fs/read_text_file", params: { path: join(tmpDir, "secret.txt") } },
        { method: "fs/read_text_file", params: { path: join(workspace, "link", "secret.txt") } },
        { method: "fs/read_text_file", params: { path: "notes.txt" } },
        { method: "fs/write_text_file", params: { path: join(workspace, "..", "escape.txt"), content: "x" } },
        { method: "fs/write_text_file", params: { path: join(workspace, "link", "escape.txt"), content: "x" } },
        { method: "fs/write_text_file", params: { path: join(workspace, "dangling"), content: "x" } },
        { method: "terminal/create", params: { ...node(""), cwd: tmpDir } },
        { method: "fs/read_text_file", params: { path: join(workspace, "notes.txt"), sessionId: "other" } },
        { method: "fs/read_text_file", params: { path: join(workspace, "missing.txt") } },
        { method: "fs/read_text_file", params: { path: join(workspace, "fifo") } },
        { method: "fs/write_text_file", params: { path: join(workspace, "fifo"), content: "x" } },
      ]);
      if (process.platform !== "win32") execFileSync("mkfifo", [join(workspace, "fifo")]);
      await runIn();

      const errors = hostReplies().map((reply) => reply.error);
      expect(errors.slice(0, 8).map((error) => error?.code)).toEqual(Array(8).fill(-32603));
      expect(errors[0]!.message).toContain("is outside the workspace");
      expect(errors[1]!.message).toContain("is outside the workspace");
      expect(errors[2]!.message).toBe('"notes.txt" is not an absolute path.');
      expect(errors[5]!.message).toContain("is a broken symlink");
      expect(errors[7]!.message).toBe("fs/read_text_file is answered only during this session's prompt.");
      // A missing file is ACP's resource-not-found.
      expect(errors[8]!.code).toBe(-32002);
      // A FIFO would block the read or the write forever.
      if (process.platform !== "win32") expect(errors.slice(9).map((error) => error?.message)).toEqual([`${join(workspace, "fifo")} is not a regular file.`, `${join(workspace, "fifo")} is not a regular file.`]);
      expect(existsSync(join(tmpDir, "escape.txt")) || existsSync(join(tmpDir, "nowhere"))).toBe(false);
    });

    // Closest is the card test below; this one needs a runner with the project's server, so the run has a key to redact.
    it("a write card's preview and a terminal row never carry a piece of the key, and the write keeps it", async () => {
      const bearer = "Bearer sk_live_key";
      host([
        { method: "fs/write_text_file", params: { path: join(workspace, "a.txt"), content: "y".repeat(1988) + bearer } },
        { update: { sessionUpdate: "tool_call", toolCallId: "call_t", title: "t", kind: "execute", status: "pending" } },
        // The key comes from env, whose values no card shows, so only the output carries it.
        { method: "terminal/create", params: { ...node(`process.stdout.write("z".repeat(10) + process.env.K + "z".repeat(59995))`), env: [{ name: "K", value: bearer }] } },
        { method: "terminal/wait_for_exit", params: { terminalId: "term-1" } },
        { update: { sessionUpdate: "tool_call_update", toolCallId: "call_t", status: "completed", content: [{ type: "terminal", terminalId: "term-1" }] } },
      ]);
      const { bridge, payloads } = bridgeAnsweringInTurn([0, 0]);
      const runner = githubCopilotRuntime.createRunner({ convoyMcp: { url: "https://site.example/api/mcp", apiKey: "sk_live_key" } });
      const { chunks } = await collect(runner.execute(workspace, "Work", options({ cliMode: "default", interactionBridge: bridge })));
      expect(readFileSync(join(workspace, "a.txt"), "utf8").endsWith(bearer)).toBe(true);
      for (const text of [JSON.stringify(payloads), chunks.map((chunk) => chunk.data).join("")]) expect(text).not.toMatch(/sk_l|live_|_key/);
    });

    // The denied-card test uses one fixed program. This peer varies Copilot's scope list.
    it("describes Always allow only when every program is known", async () => {
      host([["cat", "ls", "cat"], ["cat", null], ["cat", " "]].map((commands) => ({
        method: "session/request_permission",
        params: {
          toolCall: { toolCallId: "read", kind: "execute", rawInput: { command: "cat a && ls", commands } },
          options: [{ optionId: "always", kind: "allow_always", name: "Always allow" }, { optionId: "deny", kind: "reject_once", name: "Deny" }],
        },
      })));
      const { bridge, payloads } = bridgeAnsweringInTurn([1, 1, 1]);
      await runIn({ cliMode: "default", interactionBridge: bridge });
      expect(payloads.map((payload) => payload.description)).toEqual(["Always allow covers every cat and ls command in this thread.", undefined, undefined]);
    });

    it("in Ask to approve, every host write and command gets its own card, after the agent's own too; a malformed one gets none", async () => {
      const version = { command: process.execPath, args: ["--version"] };
      writeFileSync(join(workspace, "allowed.txt"), "old");
      host([
        { method: "session/request_permission", params: { toolCall: { toolCallId: "call_t", title: "run", kind: "execute", status: "pending", rawInput: { command: `${process.execPath} --version` } },
          options: [{ optionId: "allow_once", kind: "allow_once", name: "Allow once" }, { optionId: "reject_once", kind: "reject_once", name: "Deny" }] } },
        // Approved on the agent's card, asked again as what runs (OS-3232).
        { method: "terminal/create", params: { ...version, env: [{ name: "SECRET_TOKEN", value: "hidden" }] } },
        { method: "fs/write_text_file", params: { path: join(workspace, "denied.txt"), content: "x" } },
        { method: "fs/write_text_file", params: { path: join(workspace, "allowed.txt"), content: "y".repeat(5000) } },
        // Refused before a card: a NUL, a cwd that doesn't exist or is a file.
        { method: "terminal/create", params: { command: "echo", args: ["a\0b"] } },
        { method: "terminal/create", params: { command: "echo", cwd: join(workspace, "missing") } },
        { method: "terminal/create", params: { command: "echo", cwd: join(workspace, "notes.txt") } },
        // Malformed limits.
        ...["1", -1].map((outputByteLimit) => ({ method: "terminal/create", params: { command: "echo", outputByteLimit } })),
        ...[{ line: "1" }, { line: 0 }, { line: 1.5 }, { limit: -1 }].map((range) => ({ method: "fs/read_text_file", params: { path: join(workspace, "notes.txt"), ...range } })),
        // Another session's permission request shows no card.
        { method: "session/request_permission", params: { sessionId: "other", toolCall: { toolCallId: "call_x", kind: "execute" }, options: [{ optionId: "allow_once", kind: "allow_once", name: "Allow once" }] } },
        { method: "terminal/create", params: version },
      ]);
      const { bridge, payloads } = bridgeAnsweringInTurn([0, 0, 1, 0, 1]);
      await runIn({ cliMode: "default", interactionBridge: bridge });

      expect(payloads.map((payload) => payload.title)).toEqual([
        "Copilot wants to run a command",
        "Copilot wants to run a command",
        "Copilot wants to write a file",
        "Copilot wants to write a file",
        "Copilot wants to run a command",
      ]);
      // The argv with its bounds, the resolved cwd and env names only.
      const command = quoteArgv([process.execPath, "--version"]);
      expect(JSON.parse(payloads[1]!.inputJson as string)).toEqual({ command, cwd: realpathSync(workspace), env: ["SECRET_TOKEN"] });
      // The web card shows the description beside the command (interaction-request-cards.tsx).
      expect(payloads[1]!.description).toBe(`Runs in ${realpathSync(workspace)}. Sets SECRET_TOKEN (values hidden).`);
      expect(payloads[2]!.description).toBe("Creates this file.");
      expect(payloads[3]!.description).toBe("Replaces this file's content. Shows the first 2000 of 5000 characters.");
      const denied = join(realpathSync(workspace), "denied.txt");
      expect(payloads[2]).toMatchObject({ toolName: `writing ${denied}`, availableDecisions: [{ label: "Allow once", primary: true }, { label: "Deny" }] });
      expect((JSON.parse(payloads[3]!.inputJson as string) as { content: string }).content).toHaveLength(2000);
      const replies = hostReplies();
      expect(replies[1]!.result).toEqual({ terminalId: "term-1" });
      expect(replies[2]!.error?.message).toBe(`The user did not approve writing ${denied}.`);
      expect(replies.slice(4, 7).map((reply) => reply.error?.message)).toEqual([
        "terminal/create args must be strings without NUL characters.",
        `${join(workspace, "missing")} is not a directory.`,
        `${join(workspace, "notes.txt")} is not a directory.`,
      ]);
      expect(replies.slice(7, 13).map((reply) => reply.error?.message)).toEqual([
        ...Array(2).fill("terminal/create outputByteLimit must be a whole number of bytes."),
        ...Array(3).fill("fs/read_text_file line must be a whole number from 1."),
        "fs/read_text_file limit must be a whole number from 0.",
      ]);
      expect(replies[13]!.result).toEqual({ outcome: { outcome: "cancelled" } });
      expect(replies[14]!.error?.message).toBe(`The user did not approve running ${command}.`);
      expect(existsSync(join(workspace, "denied.txt"))).toBe(false);
      expect(readFileSync(join(workspace, "allowed.txt"), "utf8")).toHaveLength(5000);
    });

    it.skipIf(process.platform === "win32")("a write or command whose target moves while its card is open is refused", async () => {
      writeFileSync(join(workspace, "a.txt"), "a");
      writeFileSync(join(workspace, "b.txt"), "b");
      symlinkSync(join(workspace, "a.txt"), join(workspace, "link"));
      mkdirSync(join(workspace, "d1"));
      mkdirSync(join(workspace, "d2"));
      symlinkSync(join(workspace, "d1"), join(workspace, "dir"));
      host([
        { method: "fs/write_text_file", params: { path: join(workspace, "link"), content: "x" } },
        { method: "terminal/create", params: { ...node("require('node:fs').writeFileSync('ran', '')"), cwd: join(workspace, "dir") } },
        // Approved as a new file, then as a replacement.
        { method: "fs/write_text_file", params: { path: join(workspace, "new.txt"), content: "x" } },
        { method: "fs/write_text_file", params: { path: join(workspace, "old.txt"), content: "x" } },
        { method: "fs/write_text_file", params: { path: join(workspace, "notes.txt"), content: "x" } },
        { method: "terminal/create", params: { ...node(""), cwd: join(workspace, "d1") } },
      ]);
      writeFileSync(join(workspace, "old.txt"), "old");
      // Each card's target changes before the user's approval comes back.
      const relink = (name: string, target: string) => {
        rmSync(join(workspace, name));
        symlinkSync(join(workspace, target), join(workspace, name));
      };
      const changes = [() => relink("link", "b.txt"), () => relink("dir", "d2"), () => writeFileSync(join(workspace, "new.txt"), "theirs"), () => rmSync(join(workspace, "old.txt"))];
      changes.push(
        () => renameSync(join(workspace, "b.txt"), join(workspace, "notes.txt")),
        () => {
          renameSync(join(workspace, "d1"), join(workspace, "old-dir"));
          mkdirSync(join(workspace, "d1"));
        }
      );
      const request = vi.fn(() => {
        changes.shift()!();
        return Promise.resolve(JSON.stringify({ decisionIndex: 0 }));
      });
      await runIn({ cliMode: "default", interactionBridge: { request, cancel: vi.fn() } });
      const replies = hostReplies();
      expect(replies[0]!.error?.message).toContain("not the approved");
      expect(readFileSync(join(workspace, "a.txt"), "utf8")).toBe("a");
      expect.soft(readFileSync(join(workspace, "notes.txt"), "utf8")).toBe("b");
      expect.soft(replies[4]!.error?.message).toBe(`${join(workspace, "notes.txt")} changed while the card was open.`);
      expect.soft(replies[5]!.error?.message).toBe(`${join(workspace, "d1")} changed while the card was open.`);
      expect(replies[1]!.error?.message).toBe(`${join(workspace, "dir")} changed while the card was open.`);
      expect(replies.slice(2, 4).map((reply) => reply.error?.message)).toEqual([
        `${join(workspace, "new.txt")} was created while the card was open.`,
        `${join(workspace, "old.txt")} was removed while the card was open.`,
      ]);
      expect([readFileSync(join(workspace, "new.txt"), "utf8"), existsSync(join(workspace, "old.txt"))]).toEqual(["theirs", false]);
      expect([existsSync(join(workspace, "d1", "ran")), existsSync(join(workspace, "d2", "ran"))]).toEqual([false, false]);
    });

    it.skipIf(process.platform === "win32")("release answers once the command closed, so the row finalized next shows its exit; output keeps whole characters", async () => {
      // A child in its own session holds the pipes, so the close comes only after the drain grace.
      const holder = node("const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { detached: true, stdio: 'inherit' }); console.log(c.pid); setInterval(() => {}, 1000)");
      host([
        { method: "terminal/create", params: holder },
        { method: "terminal/output", params: { terminalId: "term-1" }, until: "\n" },
        { method: "terminal/release", params: { terminalId: "term-1" } },
        { update: { sessionUpdate: "tool_call_update", toolCallId: "call_t", title: "run", kind: "execute", status: "completed", rawInput: { command: "sleep 30" }, content: [{ type: "terminal", terminalId: "term-1" }] } },
        // 40,000 bytes, released after it finished: the kept tail says it was cut.
        { method: "terminal/create", params: node("process.stdout.write('z'.repeat(40000))") },
        { method: "terminal/wait_for_exit", params: { terminalId: "term-2" } },
        { method: "terminal/release", params: { terminalId: "term-2" } },
        { update: { sessionUpdate: "tool_call_update", toolCallId: "call_z", title: "z", kind: "execute", status: "completed", content: [{ type: "terminal", terminalId: "term-2" }] } },
        // 13 terminals in one row would pass the chunk budget at 8,000 characters each, so they share 60,000, commands included.
        { update: { sessionUpdate: "tool_call_update", toolCallId: "call_m", title: "many", kind: "execute", status: "completed", content: Array(13).fill({ type: "terminal", terminalId: "term-2" }) } },
        // "é" split across two reads: a poll between them never shows half a character.
        { method: "terminal/create", params: node("process.stdout.write(Buffer.from([0x78, 0xc3])); setTimeout(() => process.stdout.write(Buffer.from([0xa9])), 1000)") },
        { method: "terminal/output", params: { terminalId: "term-3" }, until: "x" },
        { method: "terminal/output", params: { terminalId: "term-3" } },
        { method: "terminal/wait_for_exit", params: { terminalId: "term-3" } },
        { method: "terminal/output", params: { terminalId: "term-3" } },
        // Their commands count too: 13 long ones would pass the budget on their own.
        { method: "terminal/create", params: node(`process.stdout.write('z'.repeat(40000)) /*${"c".repeat(8000)}*/`) },
        { method: "terminal/wait_for_exit", params: { terminalId: "term-4" } },
        { method: "terminal/create", params: node("process.stdout.write(String.fromCharCode(10).repeat(10000) + 'end'); process.exitCode = 4") },
        { method: "terminal/wait_for_exit", params: { terminalId: "term-5" } },
        { update: { sessionUpdate: "tool_call_update", toolCallId: "call_l", title: "long", kind: "execute", status: "completed", content: Array(13).fill({ type: "terminal", terminalId: "term-4" }) } },
        { update: { sessionUpdate: "tool_call_update", toolCallId: "call_escaped", kind: "execute", status: "completed", content: Array(13).fill({ type: "terminal", terminalId: "term-5" }) } },
      ]);
      const { chunks } = await runIn();

      const finals = toolUpdates(chunks).filter((update) => update.sessionUpdate === "tool_call_update");
      onTestFinished(() => {
        const holderPid = Number((finals[0]?.content as Array<{ content: { text: string } }> | undefined)?.[0]?.content.text.trim());
        if (holderPid && isRunning(holderPid)) process.kill(holderPid, "SIGKILL");
      });
      const meta = (update: Record<string, unknown>) => ((update.content as Array<{ _meta: Record<string, unknown> }>)[0]!._meta["convoy/terminal"]);
      expect(meta(finals[0]!)).toMatchObject({ truncated: false, exitStatus: { exitCode: null, signal: "SIGKILL" } });
      // The kept 32 KiB tail, clipped to the transcript's 8,000 characters.
      const released = (finals[1]!.content as Array<{ content: { text: string } }>)[0]!.content.text;
      expect(meta(finals[1]!)).toMatchObject({ truncated: true });
      expect(released).toBe(`[${32 * 1024 + EARLIER_OUTPUT_OMITTED.length - 8000} characters omitted]\n${"z".repeat(8000)}`);
      const replies = hostReplies();
      const shared = Math.floor(60_000 / 13) - quoteArgv([process.execPath, "-e", "process.stdout.write('z'.repeat(40000))"]).length;
      expect((finals[2]!.content as Array<{ content: { text: string } }>).map((entry) => entry.content.text)).toEqual(Array(13).fill(`${EARLIER_OUTPUT_OMITTED}${"z".repeat(shared)}`));
      expect(JSON.stringify(finals[3]).length).toBeLessThan(80_000);
      expect(meta(finals[3]!)).toMatchObject({ command: expect.stringMatching(/c…$/), exitStatus: { exitCode: 0 } });
      const escaped = chunks.filter((chunk) => chunk.data.includes("call_escaped")).at(-1)!;
      expect(escaped.data.length).toBeLessThanOrEqual(100_000);
      const stored = toolUpdates([scrubOversizedChunk(escaped)])[0]!;
      expect(stored.content).toHaveLength(13);
      expect(meta(stored)).toMatchObject({ exitStatus: { exitCode: 4 } });
      expect((stored.content as Array<{ content: { text: string } }>)[0]!.content.text).toMatch(/^\[earlier output omitted\]\n+end$/);
      expect(replies[6]!.result).toMatchObject({ output: "x" });
      expect(replies[8]!.result).toMatchObject({ output: "x\u00e9" });
    });

    it("a Stop while a host card is open refuses the request and writes nothing", async () => {
      host([{ method: "fs/write_text_file", params: { path: join(workspace, "never.txt"), content: "x" } }]);
      const { bridge, payloads } = bridgeAnswering();
      const runner = githubCopilotRuntime.createRunner({});
      const execution = collect(runner.execute(workspace, "Write", options({ cliMode: "default", interactionBridge: bridge })));
      await vi.waitFor(() => expect(payloads).toHaveLength(1));
      runner.abort();
      await expect(execution).rejects.toThrow("Copilot run aborted");
      expect(bridge.cancel).toHaveBeenCalledWith(expect.any(String), { abandoned: true, reason: "run ended" });
      expect(existsSync(join(workspace, "never.txt"))).toBe(false);
    });

    it.skipIf(process.platform === "win32")("caps open terminals, also for two creates in one write, and a released one frees its slot", async () => {
      const sleep = { command: "sleep", args: ["30"] };
      host([
        ...Array.from({ length: 31 }, () => ({ method: "terminal/create", params: sleep })),
        { batch: [{ method: "terminal/create", params: sleep }, { method: "terminal/create", params: sleep }] },
        { method: "terminal/release", params: { terminalId: "term-1" } },
        { method: "terminal/create", params: sleep },
      ]);
      await runIn();
      const replies = hostReplies().slice(31);
      expect(replies.filter((reply) => reply.result).length).toBe(1 + 2);
      expect(replies.find((reply) => reply.error)!.error!.message).toBe("At most 32 terminals may be open at once; release one first.");
    });

    // The fixture can't overlap two writes on demand or pause one mid-way, so these drive files.ts directly.
    it("two writes to one file at once, also through two hard links, leave one of them whole, never a mix", async () => {
      const target = join(workspace, "raced.txt");
      writeFileSync(target, "");
      linkSync(target, join(workspace, "twin.txt"));
      const live = new AbortController().signal;
      for (let round = 0; round < 20; round++) {
        const [long, short] = await Promise.all([
          parseWriteRequest(workspace, { path: target, content: "a".repeat(200_000) }),
          parseWriteRequest(workspace, { path: round % 2 ? target : join(workspace, "twin.txt"), content: "b".repeat(9) }),
        ]);
        await Promise.all([writeWorkspaceFile(workspace, long, live), writeWorkspaceFile(workspace, short, live)]);
        expect([long.content, short.content]).toContain(readFileSync(target, "utf8"));
      }
    });

    // The queued Stop test never reaches mkdir. Stop this write while it prepares the parent.
    it("a Stop during mkdir prevents the file open", async () => {
      const path = join(workspace, "new", "file");
      const request = await parseWriteRequest(workspace, { path, content: "late" });
      const run = new AbortController();
      vi.mocked(mkdir).mockImplementationOnce(async () => {
        mkdirSync(join(workspace, "new"));
        run.abort();
        return undefined;
      });
      await expect(writeWorkspaceFile(workspace, request, run.signal)).rejects.toThrow("The run has ended.");
      expect(existsSync(path)).toBe(false);
    });

    it("a write still queued when the run stops never reaches the file", async () => {
      const target = join(workspace, "stopped.txt");
      const first = await parseWriteRequest(workspace, { path: target, content: "a".repeat(5_000_000) });
      const queued = await parseWriteRequest(workspace, { path: target, content: "late" });
      const run = new AbortController();
      const writing = writeWorkspaceFile(workspace, first, new AbortController().signal);
      const late = writeWorkspaceFile(workspace, queued, run.signal);
      run.abort();
      await writing;
      await expect(late).rejects.toThrow("The run has ended.");
      expect(readFileSync(target, "utf8")).toHaveLength(5_000_000);
    });

    it.skipIf(process.platform === "win32")("a path through a symlink and .. is refused rather than read as another file", async () => {
      mkdirSync(join(workspace, "inner", "deep"), { recursive: true });
      writeFileSync(join(workspace, "inner", "file"), "inner");
      writeFileSync(join(workspace, "file"), "root");
      symlinkSync(join(workspace, "inner", "deep"), join(workspace, "alias"));
      const viaAlias = `${join(workspace, "alias")}/../file`;
      await expect(readWorkspaceFile(workspace, { path: viaAlias })).rejects.toThrow("is not a normalized absolute path");
      await expect(parseWriteRequest(workspace, { path: viaAlias, content: "x" })).rejects.toThrow("is not a normalized absolute path");
      await expect(parseWriteRequest(workspace, { path: `${join(workspace, "file")}/`, content: "x" })).rejects.toThrow("is not a normalized absolute path");
    });

    // Not folded into the cap test: the fixture's requests can't overlap deterministically, so this drives the terminals directly.
    it.skipIf(process.platform === "win32")("a command that can't start frees its slot; two creates racing for the last one start one command", async () => {
      const terminals = createAcpTerminals({ env: process.env });
      onTestFinished(() => terminals.killAll());
      const request = await parseTerminalRequest(workspace, { command: "sleep", args: ["30"] });
      for (let index = 1; index < MAX_OPEN_TERMINALS; index++) await terminals.create(request);
      await expect(terminals.create(await parseTerminalRequest(workspace, { command: "no-such-command-os3219" }))).rejects.toThrow("ENOENT");
      const results = await Promise.allSettled([terminals.create(request), terminals.create(request)]);
      expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
    });

    it.skipIf(process.platform === "win32")("a Stop kills a running command and what it started; so does the end of a turn that left one running", async () => {
      const pidFile = join(tmpDir, "pids");
      const spawnPair = { command: "sh", args: ["-c", `sleep 30 & echo $$ $! > ${pidFile}; wait`] };
      const pids = () => readFileSync(pidFile, "utf8").trim().split(" ").map(Number);
      host([
        { method: "terminal/create", params: spawnPair },
        { update: { sessionUpdate: "tool_call", toolCallId: "call_t", title: "run", kind: "execute", status: "pending" } },
        { method: "terminal/wait_for_exit", params: { terminalId: "term-1" } },
      ]);
      const error = await runIn({}, async (chunk, runner) => {
        if (chunk.type !== "session/update" || !chunk.data.includes("call_t")) return;
        await vi.waitFor(() => expect(existsSync(pidFile) && pids().length === 2).toBe(true));
        runner.abort();
      }).then(() => null, (caught: unknown) => caught);
      expect((error as RunnerExecutionError).message).toBe("Copilot run aborted");
      await vi.waitFor(() => expect(pids().map(isRunning)).toEqual([false, false]));

      rmSync(pidFile);
      host([{ method: "terminal/create", params: spawnPair }, { wait: 300 }]);
      await runIn();
      await vi.waitFor(() => expect(pids().map(isRunning)).toEqual([false, false]));

      // The leader exits on its own. Check the group while the run is still open.
      rmSync(pidFile);
      const terminals = createAcpTerminals({ env: process.env });
      onTestFinished(() => terminals.killAll());
      const request = await parseTerminalRequest(workspace, { command: "sh", args: ["-c", `sleep 30 & echo $$ $! > ${pidFile}`] });
      const terminal = await terminals.create(request);
      await terminals.waitForExit(terminal);
      await vi.waitFor(() => expect(pids().map(isRunning)).toEqual([false, false]));
    });

    it.skipIf(process.platform === "win32")("a command whose create is still starting when the turn ends doesn't outlive the run", async () => {
      const pidFile = join(tmpDir, "pids");
      host([{ method: "terminal/create", params: { command: "sh", args: ["-c", `echo $$ > ${pidFile}; sleep 30`] }, withAnswer: true }]);
      await runIn();
      await new Promise((resolve) => setTimeout(resolve, 500));
      if (existsSync(pidFile)) expect(isRunning(Number(readFileSync(pidFile, "utf8").trim()))).toBe(false);
    });
  });
});
