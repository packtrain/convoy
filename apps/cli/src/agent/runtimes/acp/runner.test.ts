import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { RunnerExecutionError, type ContentChunk, type InteractionBridge, type RunnerExecutionOptions } from "../contracts.js";
import { threadIdentityInstruction } from "../agent-instructions.js";
import { COPILOT_EXECUTABLE_ENV } from "../githubCopilot/detect.js";
import { ALLOW_ALL_STUCK_MESSAGE, COPILOT_SIGN_IN_MESSAGE, githubCopilotRuntime } from "../githubCopilot/runtime.js";
import { isRunning, writeNodeCommand } from "../../../__tests__/test-helpers.js";
import { resolveCopilotExecutablePath } from "../githubCopilot/detect.js";
import { continuationUnsupportedMessage, createAcpRunner, sessionLostMessage } from "./runner.js";

// Replays Copilot CLI 1.0.129 ACP shapes recorded for OS-3213 (docs/specs/cli-acp-runtime.md#github-copilot).
const FAKE_COPILOT = String.raw`
const fs = require("node:fs");
const readline = require("node:readline");
const behavior = process.env.FAKE_BEHAVIOR ?? "happy";
const record = (entry) => fs.appendFileSync(process.env.FAKE_RECORD, JSON.stringify(entry) + "\n");
record({ pid: process.pid, argv: process.argv.slice(2), env: { thread: process.env.CONVOY_THREAD_ID ?? null, key: process.env.CONVOY_API_KEY ?? null, allowAll: process.env.COPILOT_ALLOW_ALL ?? null } });
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
const update = (u) => send({ method: "session/update", params: { sessionId: "sess-1", update: u } });
// Several messages in one stdout write, as Copilot batches them.
// FAKE_SPLIT names a method whose reply write holds back its last newline for 50 ms.
const sendAll = (msgs, method) => {
  const text = msgs.map((msg) => JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n").join("");
  if (!method || process.env.FAKE_SPLIT !== method) return process.stdout.write(text);
  process.stdout.write(text.slice(0, -1));
  setTimeout(() => process.stdout.write("\n"), 50);
};
const allowAllOption = (value) => ({ type: "select", id: "allow_all", category: "permissions", currentValue: value, options: [{ value: "off", name: "Manual" }, { value: "on", name: "Allow All" }] });
const modeOption = { type: "select", id: "mode", currentValue: "agent", options: [{ value: "agent", name: "Agent" }] };
// The full snapshot Copilot sends after a session opens, in the same write as the reply (verified on 1.0.129).
// FAKE_NOTIFY: "on" or "dropped" (no allow_all) makes it disagree with the reply.
const configUpdate = (value) => ({ method: "session/update", params: { sessionId: "sess-1", update: { sessionUpdate: "config_option_update",
  configOptions: process.env.FAKE_NOTIFY === "dropped" ? [modeOption] : [modeOption, allowAllOption(process.env.FAKE_NOTIFY ?? value)] } } });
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
    return send({ id: msg.id, result: { protocolVersion: behavior === "protocol-2" ? 2 : 1, agentCapabilities: { loadSession: behavior !== "no-load" }, agentInfo: { name: "Copilot", version: "1.0.129" } } });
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
    const reply = [{ id: msg.id, result: { configOptions: [modeOption, allowAllOption(value)] } }, configUpdate(value)];
    return sendAll(behavior === "load-permission-after" ? [...reply, ...early] : [...early, ...reply], "session/load");
  }
  if (msg.method === "session/new") {
    if (behavior === "signed-out") return send({ id: msg.id, error: { code: -32000, message: "Authentication required" } });
    // FAKE_ALLOW_ALL: a value, "absent" (no option), "unset" (no currentValue) or "boolean".
    const setting = process.env.FAKE_ALLOW_ALL ?? "off";
    const currentValue = setting === "unset" ? undefined : setting === "boolean" ? true : setting;
    if (behavior === "new-missing") return send({ id: msg.id, error: { code: -32002, message: "Resource not found: model" } });
    const allowAll = allowAllOption(currentValue);
    sendAll([{ id: msg.id, result: { sessionId: "sess-1", configOptions: setting === "absent" ? [] : [allowAll] } }, ...(setting === "absent" ? [] : [configUpdate(currentValue)])]);
    // FAKE_BEHAVIOR "huge-commands": a workspace with many skills, past the chunk budget.
    // "huger-commands": so many that names alone are past it too.
    const many = Array.from({ length: behavior === "huger-commands" ? 5000 : 200 }, (_, index) => ({ name: "project-specific-skill-" + index, description: "d".repeat(600), input: { hint: "args" } }));
    return update({ sessionUpdate: "available_commands_update", availableCommands: behavior.startsWith("huge") ? many : [{ name: "compact" }] });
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

type Recorded = { pid?: number; streamed?: boolean; orphan?: number; argv?: string[]; env?: Record<string, string | null>; in?: { id?: unknown; method?: string; params?: Record<string, unknown>; result?: unknown } };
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

  describe("follow-ups", () => {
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
      expect(recorded().filter((entry) => entry.in?.method === "session/set_config_option")).toHaveLength(1);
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
      expect(existsSync(recordFile)).toBe(false);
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
