import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { RunnerExecutionError, type ContentChunk, type InteractionBridge, type RunnerExecutionOptions } from "../contracts.js";
import { threadIdentityInstruction } from "../agent-instructions.js";
import { COPILOT_EXECUTABLE_ENV } from "../githubCopilot/detect.js";
import { ALLOW_ALL_STUCK_MESSAGE, COPILOT_SIGN_IN_MESSAGE, githubCopilotRuntime } from "../githubCopilot/runtime.js";
import { isRunning, writeNodeCommand } from "../../../__tests__/test-helpers.js";
import { copilotModelDefaults, detectCopilot, INVENTORY_CACHE_MS, loadCopilotModels, resetCopilotInventoryCache, resolveCopilotExecutablePath } from "../githubCopilot/detect.js";
import { DEFAULT_UNKNOWN_MESSAGE, isCopilotModel } from "../githubCopilot/models.js";
import { continuationUnsupportedMessage, createAcpRunner, modelRefusedMessage, sessionLostMessage } from "./runner.js";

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
record({ pid: process.pid, argv: process.argv.slice(2), env: { thread: process.env.CONVOY_THREAD_ID ?? null, key: process.env.CONVOY_API_KEY ?? null, allowAll: process.env.COPILOT_ALLOW_ALL ?? null } });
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
const modelOptions = () => !process.env.FAKE_MODELS ? [] : [
  { type: "select", id: "model", category: "model", currentValue: model, options: listed().map((value) => ({ value, name: value })) },
  ...(CATALOG[model]?.length ? [{ type: "select", id: "reasoning_effort", category: "thought_level", currentValue: effort, options: CATALOG[model].map((value) => ({ value, name: value })) }] : []),
];
const shell = { toolCallId: "call_1", title: "printf hi > a.txt && cat a.txt", kind: "execute" };
const output = "hi\n<shellId: 0 completed with exit code 0>";
let prompt = null;
let permissionOpen = false;
let cancelRequested = false;
// FAKE_HOLD names a request answered only once the test writes FAKE_RECORD + ".release".
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  record({ in: msg });
  if (!msg.method || msg.method !== process.env.FAKE_HOLD) return handle(msg);
  const poll = setInterval(() => fs.existsSync(process.env.FAKE_RECORD + ".release") && (clearInterval(poll), handle(msg)), 20);
});
function handle(msg) {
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
    const agentCapabilities = { loadSession: behavior !== "no-load", promptCapabilities: { image: behavior !== "no-image", audio: false, embeddedContext: true } };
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

type Recorded = { version?: string; pid?: number; streamed?: boolean; orphan?: number; argv?: string[]; env?: Record<string, string | null>; in?: { id?: unknown; method?: string; params?: Record<string, unknown>; result?: unknown } };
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

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(tmpDir, { recursive: true, force: true });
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
    expect(launch!.argv).toEqual(["--acp"]);
    expect(launch!.env).toEqual({ thread: "thread_1", key: null, allowAll: null });
    const promptText = (recorded().find((entry) => entry.in?.method === "session/prompt")!.in!.params!.prompt as Array<{ text: string }>)[0]!.text;
    expect(promptText).toContain("Be terse.");
    expect(promptText).toContain(threadIdentityInstruction("thread_1"));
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
    expect(payloads).toMatchObject([{ title: "Copilot wants to run a command", availableDecisions: [{ label: "Allow once" }, { label: "Always allow" }, { label: "Deny" }] }]);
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

    it("a descendant holding Copilot's pipes doesn't stall the inventory", async () => {
      vi.stubEnv("FAKE_BEHAVIOR", "inventory-holder");
      const started = Date.now();
      try {
        expect(await inventory()).toHaveLength(2);
        expect(Date.now() - started).toBeLessThan(5_000);
      } finally {
        const holder = recorded().find((entry) => entry.orphan)?.orphan;
        if (holder) process.kill(holder, "SIGKILL");
      }
    });

    it("an exit while a selection is pending, with a descendant holding the pipes, fails the inventory soon after", async () => {
      vi.stubEnv("FAKE_BEHAVIOR", "inventory-holder-exit");
      const started = Date.now();
      try {
        expect(await inventory()).toBeUndefined();
        expect(Date.now() - started).toBeLessThan(4_000);
      } finally {
        const holder = recorded().find((entry) => entry.orphan)?.orphan;
        if (holder) process.kill(holder, "SIGKILL");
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
      ["a loaded session at another level", { continuationId: "sess-1", resolvedCliModel: "gpt-5.4", resolvedCliEffort: "max" }, "max", "gpt-5.4", "it offers low, medium, high, xhigh."],
      ["a model with no levels", { resolvedCliModel: "auto", resolvedCliEffort: "high" }, "high", "auto", "it offers no levels."],
    ])("a level the live model doesn't offer fails before the prompt: %s", async (_label, extra, effort, model, reason) => {
      await inventory();
      writeFileSync(recordFile, "");
      vi.stubEnv("FAKE_LOADED", "gpt-5.4:high");
      const error = await failure(run(extra));
      expect(error!.message).toBe(`Copilot can't use the reasoning effort "${effort}" on "${model}": ${reason} Pick another level in the composer.`);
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
        "Copilot can't run the model \"gpt-retired\": Invalid modelId 'gpt-retired': not one of this session's models. Pick another model in the composer."
      );
      expect(error!.continuationId).toBe(continuationId);
      expect(methods()).not.toContain("session/prompt");
    });

    // Copilot 1.0.129's auto refusal ends without a period.
    it("ends Copilot's reason with a period before the hint", () => {
      expect(modelRefusedMessage("Copilot", "auto", true, "choose a concrete model")).toBe(
        'Copilot can\'t run its default model "auto": choose a concrete model. Pick another model in the composer.'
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
      const { chunks, result } = await run({ continuationId: "sess-1", agentPrompt: "Be terse." });
      expect(result).toEqual({ continuationId: "sess-1" });
      const load = recorded().find((entry) => entry.in?.method === "session/load")!.in!.params;
      expect(load).toEqual({ sessionId: "sess-1", cwd: tmpDir, mcpServers: [] });
      expect(recorded().some((entry) => entry.in?.method === "session/new")).toBe(false);
      expect(chunks.map((chunk) => chunk.data).join("")).not.toMatch(/Replayed reply|user_message_chunk/);
      // This turn's rows only: one tool's input and result, then its reply.
      expect(chunks.map((chunk) => chunk.type)).toEqual(["convoy/acp_session", "session/update", "session/update", "session/update", "convoy/acp_text", "convoy/acp_prompt_result"]);
      // The loaded session already holds the instructions.
      expect(promptTexts()).toEqual(["Create a.txt"]);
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
});
