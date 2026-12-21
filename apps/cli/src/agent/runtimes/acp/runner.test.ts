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
import { continuationUnsupportedMessage, createAcpRunner } from "./runner.js";

// Replays Copilot CLI 1.0.129 ACP shapes recorded for OS-3213 (docs/specs/cli-acp-runtime.md#github-copilot).
const FAKE_COPILOT = String.raw`
const fs = require("node:fs");
const readline = require("node:readline");
const behavior = process.env.FAKE_BEHAVIOR ?? "happy";
const record = (entry) => fs.appendFileSync(process.env.FAKE_RECORD, JSON.stringify(entry) + "\n");
record({ pid: process.pid, argv: process.argv.slice(2), env: { thread: process.env.CONVOY_THREAD_ID ?? null, key: process.env.CONVOY_API_KEY ?? null, allowAll: process.env.COPILOT_ALLOW_ALL ?? null } });
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
const update = (u) => send({ method: "session/update", params: { sessionId: "sess-1", update: u } });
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
    return send({ id: msg.id, result: { protocolVersion: behavior === "protocol-2" ? 2 : 1, agentCapabilities: { loadSession: true }, agentInfo: { name: "Copilot", version: "1.0.129" } } });
  }
  if (msg.method === "session/new") {
    if (behavior === "signed-out") return send({ id: msg.id, error: { code: -32000, message: "Authentication required" } });
    // FAKE_ALLOW_ALL: a value, "absent" (no option), "unset" (no currentValue) or "boolean".
    const setting = process.env.FAKE_ALLOW_ALL ?? "off";
    const currentValue = setting === "unset" ? undefined : setting === "boolean" ? true : setting;
    const allowAll = { type: "select", id: "allow_all", category: "permissions", currentValue, options: [{ value: "off", name: "Manual" }, { value: "on", name: "Allow All" }] };
    send({ id: msg.id, result: { sessionId: "sess-1", configOptions: setting === "absent" ? [] : [allowAll] } });
    return update({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact" }] });
  }
  if (msg.method === "session/set_config_option") {
    const value = behavior === "allow-all-stuck" ? "on" : msg.params.value;
    const reply = () => send({ id: msg.id, result: { configOptions: [{ type: "select", id: "allow_all", currentValue: value, options: [{ value: "off", name: "Manual" }, { value: "on", name: "Allow All" }] }] } });
    return reply();
  }
  if (msg.method === "session/cancel") {
    if (behavior === "stream") update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Info: Operation cancelled by user" } });
    cancelRequested = true;
    return permissionOpen || send({ id: prompt, result: { stopReason: "cancelled" } });
  }
  if (msg.method === "session/prompt") {
    prompt = msg.id;
    update({ sessionUpdate: "session_info_update", title: "Create a file" });
    if (behavior === "crash") { process.stderr.write("fatal: boom\n"); process.exit(3); }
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
      update({ sessionUpdate: "tool_call", ...shell, status: "completed", content: [{ type: "content", content: { type: "text", text: output } }] });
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
    expect(chunks.map((chunk) => chunk.type)).toEqual(["convoy/acp_session", "session/update", "session/update", "session/update", "convoy/acp_text", "convoy/acp_prompt_result"]);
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

  it("in Ask to approve, a denied card answers Copilot's reject option and the row says why", async () => {
    // A saved allow-all setting is turned off for the session, so Copilot still asks.
    vi.stubEnv("FAKE_ALLOW_ALL", "on");
    const { bridge, payloads } = bridgeAnswering(2);
    const { chunks } = await run({ cliMode: "default", interactionBridge: bridge });
    expect(payloads).toMatchObject([{ title: "Copilot wants to run a command", availableDecisions: [{ label: "Allow once" }, { label: "Always allow" }, { label: "Deny" }] }]);
    expect(permissionReply()).toEqual({ outcome: { outcome: "selected", optionId: "reject_once" } });
    expect(parse(chunks[2]!).update).toMatchObject({ status: "failed", rawOutput: { message: "The user rejected this tool call." } });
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

  it("sends an input row before the result when a tool's first event is already final", async () => {
    vi.stubEnv("FAKE_BEHAVIOR", "terminal-first");
    const { chunks } = await run();
    const updates = chunks.filter((chunk) => chunk.type === "session/update").map((chunk) => parse(chunk).update as Record<string, unknown>);
    expect(updates.map((update) => [update.sessionUpdate, update.status])).toEqual([["tool_call", "completed"], ["tool_call_update", "completed"]]);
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

  it("reports the exit and stderr when Copilot dies mid-turn", async () => {
    vi.stubEnv("FAKE_BEHAVIOR", "crash");
    await expect(run()).rejects.toThrow("Copilot exited before the turn completed (exit code 3). Stderr: fatal: boom");
  });

  it("fails a launch when the executable is missing", async () => {
    vi.stubEnv(COPILOT_EXECUTABLE_ENV, join(tmpDir, "missing"));
    vi.stubEnv("PATH", tmpDir + "/empty");
    const error = await run().then(() => null, (caught: unknown) => caught);
    expect((error as RunnerExecutionError).message).toMatch(/^Copilot is not installed on this machine/);
    expect((error as RunnerExecutionError).launchFailed).toBe(true);
  });

  it("refuses a follow-up without starting Copilot, instead of opening a fresh session", async () => {
    const error = await run({ continuationId: "sess-1" }).then(() => null, (caught: unknown) => caught);
    expect((error as RunnerExecutionError).message).toBe(continuationUnsupportedMessage("Copilot"));
    expect((error as RunnerExecutionError).continuationId).toBe("sess-1");
    expect(existsSync(recordFile)).toBe(false);
  });
});
