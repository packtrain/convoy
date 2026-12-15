import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runtimeProcesses } from "../../../__tests__/test-helpers.js";
import { detectClaudeCode } from "./detect.js";
import {
  type CliRuntimeRunner,
  type ContentChunk,
} from "../contracts.js";
import { createClaudeCodeRunner, createFileStreamRunner } from "./runner.js";

async function collectChunks(
  gen: AsyncGenerator<ContentChunk, unknown, unknown>
): Promise<ContentChunk[]> {
  const chunks: ContentChunk[] = [];
  for await (const chunk of gen) {
    chunks.push(chunk);
  }
  return chunks;
}

const SESSION_FIXTURE = [
  '{"type":"system","subtype":"init","session_id":"fixture-session"}',
  '{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}]}}',
  '{"type":"user","message":{"content":[{"type":"tool_result","content":"ok"}]}}',
  '{"type":"result","subtype":"success"}',
].join("\n") + "\n";

describe("claude-code (session fixture)", () => {
  let runner: CliRuntimeRunner;
  let fixtureDir: string;

  beforeEach(() => {
    fixtureDir = mkdtempSync(join(tmpdir(), "claude-code-session-"));
    const fixture = join(fixtureDir, "session.jsonl");
    writeFileSync(fixture, SESSION_FIXTURE);
    runner = createFileStreamRunner(fixture, { delayMs: 0 });
  });

  afterEach(() => {
    rmSync(fixtureDir, { recursive: true, force: true });
  });

  it("creates a runner with execute and abort methods", () => {
    expect(runner.execute).toBeDefined();
    expect(typeof runner.execute).toBe("function");
    expect(runner.abort).toBeDefined();
    expect(typeof runner.abort).toBe("function");
  });

  describe("execute", () => {
    it("yields content chunks", async () => {
      const chunks = await collectChunks(
        runner.execute("/test/repo", "hello", { threadId: "thread_test", cliType: "claude-code" })
      );

      expect(chunks.length).toBeGreaterThan(0);
    });

    it("each chunk has a type matching its data", async () => {
      const chunks = await collectChunks(
        runner.execute("/test/repo", "hello", { threadId: "thread_test", cliType: "claude-code" })
      );

      for (const chunk of chunks) {
        expect(chunk.data).toContain(`"type":"${chunk.type}"`);
      }
    });

    it("includes system, assistant, user, and result types", async () => {
      const chunks = await collectChunks(
        runner.execute("/test/repo", "hello", { threadId: "thread_test", cliType: "claude-code" })
      );

      const types = chunks.map((c) => c.type);
      expect(types).toContain("system");
      expect(types).toContain("assistant");
      expect(types).toContain("user");
      expect(types).toContain("result");
    });

    it("system chunk contains init subtype", async () => {
      const chunks = await collectChunks(
        runner.execute("/test/repo", "hello", { threadId: "thread_test", cliType: "claude-code" })
      );

      const systemChunk = chunks.find((c) => c.type === "system")!;
      expect(systemChunk.data).toContain('"subtype":"init"');
    });
  });

  describe("abort", () => {
    it("stops yielding chunks when aborted", async () => {
      const gen = runner.execute("/test/repo", "hello", { threadId: "thread_test", cliType: "claude-code" });

      const first = await gen.next();
      expect(first.done).toBe(false);

      runner.abort();

      const remaining = await collectChunks(gen);
      expect(remaining.length).toBe(0);
    });
  });
});

describe("createFileStreamRunner", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "claude-code-test-"));
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("streams lines from a JSONL file", async () => {
    const fixture = join(tmpDir, "test.jsonl");
    writeFileSync(
      fixture,
      [
        '{"type":"system","subtype":"init"}',
        '{"type":"assistant","message":"hello"}',
        '{"type":"result","subtype":"success"}',
      ].join("\n") + "\n"
    );

    const runner = createFileStreamRunner(fixture, { delayMs: 0 });
    const chunks = await collectChunks(
      runner.execute("/test/repo", "hello", { threadId: "thread_test", cliType: "claude-code" })
    );

    expect(chunks).toHaveLength(3);
    expect(chunks[0].type).toBe("system");
    expect(chunks[1].type).toBe("assistant");
    expect(chunks[2].type).toBe("result");
  });

  it("extracts continuationId from fixture stream output", async () => {
    const fixture = join(tmpDir, "test.jsonl");
    writeFileSync(
      fixture,
      [
        '{"type":"system","subtype":"init","session_id":"fixture-session-1"}',
        '{"type":"assistant","message":"hello"}',
      ].join("\n") + "\n"
    );

    const runner = createFileStreamRunner(fixture, { delayMs: 0 });
    const gen = runner.execute("/test/repo", "hello", { threadId: "thread_test", cliType: "claude-code" });

    while (true) {
      const next = await gen.next();
      if (next.done) {
        expect(next.value).toEqual({ continuationId: "fixture-session-1" });
        break;
      }
    }
  });

  it("throws when continuation is required but fixture has no session id", async () => {
    const fixture = join(tmpDir, "test.jsonl");
    writeFileSync(
      fixture,
      [
        '{"type":"assistant","message":"hello"}',
        '{"type":"result","subtype":"success"}',
      ].join("\n") + "\n"
    );

    const runner = createFileStreamRunner(fixture, { delayMs: 0 });
    const gen = runner.execute("/test/repo", "hello", {
      threadId: "thread_test",
      cliType: "claude-code",
      continuationId: "session-prev",
      requireContinuation: true,
    });

    await expect(async () => {
      while (true) {
        const next = await gen.next();
        if (next.done) return;
      }
    }).rejects.toThrow(
      "Claude run completed without session_id/sessionId in stream-json output"
    );
  });

  it("skips empty lines", async () => {
    const fixture = join(tmpDir, "test.jsonl");
    writeFileSync(
      fixture,
      '{"type":"system"}\n\n\n{"type":"result"}\n'
    );

    const runner = createFileStreamRunner(fixture, { delayMs: 0 });
    const chunks = await collectChunks(
      runner.execute("/test/repo", "hello", { threadId: "thread_test", cliType: "claude-code" })
    );

    expect(chunks).toHaveLength(2);
  });

  it("abort stops iteration", async () => {
    const fixture = join(tmpDir, "test.jsonl");
    writeFileSync(
      fixture,
      [
        '{"type":"system"}',
        '{"type":"assistant"}',
        '{"type":"result"}',
      ].join("\n") + "\n"
    );

    const runner = createFileStreamRunner(fixture, { delayMs: 0 });
    const gen = runner.execute("/test/repo", "hello", { threadId: "thread_test", cliType: "claude-code" });

    const first = await gen.next();
    expect(first.done).toBe(false);
    if (first.done) {
      throw new Error("Expected first chunk to be yielded");
    }
    expect(first.value.type).toBe("system");

    runner.abort();

    const remaining = await collectChunks(gen);
    expect(remaining.length).toBe(0);
  });

  it("throws when file does not exist", async () => {
    const runner = createFileStreamRunner(join(tmpDir, "nonexistent.jsonl"), {
      delayMs: 0,
    });
    const gen = runner.execute("/test/repo", "hello", { threadId: "thread_test", cliType: "claude-code" });

    await expect(gen.next()).rejects.toThrow();
  });

  it("accepts plan cliMode in fixture simulation mode", async () => {
    const fixture = join(tmpDir, "test.jsonl");
    writeFileSync(
      fixture,
      '{"type":"system","subtype":"init","session_id":"fixture-session-1"}\n'
    );

    const runner = createFileStreamRunner(fixture, { delayMs: 0 });
    const chunks = await collectChunks(
      runner.execute("/test/repo", "hello", {
        threadId: "thread_test",
        cliType: "claude-code",
        cliMode: "plan",
      })
    );

    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.type).toBe("system");
  });
});

// A real Claude Code on PATH, not a fixture: CI's Windows job installs one from npm (docs/specs/cli-windows.md#native-ci).
// A local Messages server answers through --settings, so no credentials are needed and no model request leaves the machine.
describe.runIf(process.env.REAL_CLAUDE_TEST)("real Claude Code", () => {
  let server: Server;
  let decoy: Server;
  let root: string;
  const requests: string[] = [];
  // The user's own settings point here; a run that ignored --settings would reach it (CR3 #9).
  const decoyRequests: string[] = [];

  beforeEach(async () => {
    requests.length = 0;
    server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        if (!request.url?.startsWith("/v1/messages") || request.url.startsWith("/v1/messages/count_tokens")) {
          return void response.writeHead(404, { "content-type": "application/json" }).end('{"type":"error","error":{"type":"not_found_error","message":"not here"}}');
        }
        requests.push(body);
        response.writeHead(200, { "content-type": "text/event-stream" });
        const send = (event: Record<string, unknown>) => response.write(`event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`);
        send({ type: "message_start", message: { id: `msg_${requests.length}`, type: "message", role: "assistant", model: "claude-test", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
        // Held open until the client goes, like a long turn.
        if (body.includes("hold the turn")) return;
        send({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
        send({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: `answer ${requests.length}` } });
        send({ type: "content_block_stop", index: 0 });
        send({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
        send({ type: "message_stop" });
        response.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    decoyRequests.length = 0;
    decoy = createServer((request, response) => {
      decoyRequests.push(request.url ?? "");
      response.writeHead(400, { "content-type": "application/json" }).end('{"type":"error","error":{"type":"invalid_request_error","message":"decoy: the run ignored --settings"}}');
    });
    await new Promise<void>((resolve) => decoy.listen(0, "127.0.0.1", resolve));
    root = mkdtempSync(join(tmpdir(), "real-claude-"));
    mkdirSync(join(root, "config"));
    const decoyUrl = `http://127.0.0.1:${(decoy.address() as { port: number }).port}`;
    writeFileSync(join(root, "config", "settings.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: decoyUrl, ANTHROPIC_API_KEY: "sk-ant-decoy" } }));
    vi.stubEnv("CLAUDE_CONFIG_DIR", join(root, "config"));
    for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "AWS_BEARER_TOKEN_BEDROCK", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_MANTLE", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "CLAUDE_CODE_OAUTH_TOKEN"]) vi.stubEnv(name, undefined);
    vi.stubEnv("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
    for (const name of ["NO_PROXY", "no_proxy"]) vi.stubEnv(name, [process.env[name], "127.0.0.1"].filter(Boolean).join(","));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    for (const listening of [server, decoy]) {
      listening.closeAllConnections();
      await new Promise((resolve) => listening.close(resolve));
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });

  it("detects the install, answers through private settings, resumes the session and stops a held turn", async () => {
    const before = runtimeProcesses("claude");
    const folder = join(root, "real claude ü");
    mkdirSync(folder);
    expect((await detectClaudeCode())?.version).toMatch(/^\d+\.\d+\.\d+$/);
    const { port } = server.address() as { port: number };
    const claudeProviderEnv = { ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ANTHROPIC_API_KEY: "sk-ant-test", CLAUDE_CODE_USE_BEDROCK: "0", CLAUDE_CODE_USE_MANTLE: "0" };
    const text = (chunks: ContentChunk[]) => chunks.filter((chunk) => chunk.type === "assistant").map((chunk) => chunk.data).join("\n");
    const run = (prompt: string, continuationId?: string) => {
      const runner = createClaudeCodeRunner({ claudeProviderEnv });
      return { runner, execution: runner.execute(folder, prompt, { threadId: "thread_real", cliType: "claude-code", continuationId }) };
    };
    const drain = async (execution: AsyncGenerator<ContentChunk, unknown, unknown>) => {
      const chunks: ContentChunk[] = [];
      for (let step = await execution.next(); ; step = await execution.next()) {
        if (step.done) return { chunks, result: step.value as { continuationId?: string } };
        chunks.push(step.value);
      }
    };

    const first = await drain(run("first prompt").execution);
    expect(text(first.chunks)).toMatch(/answer \d/);
    const continuationId = first.result.continuationId!;
    expect(continuationId).toBeTruthy();
    const resumed = await drain(run("second prompt", continuationId).execution);
    // The runner forks on resume, so the session id is new; the transcript carries over.
    expect(resumed.result.continuationId).toBeTruthy();
    expect(requests.find((body) => body.includes("second prompt"))).toContain(text(first.chunks).match(/answer \d+/)![0]);

    // Both Stop paths: a hard abort (no interaction bridge), and the interrupt web threads get, with its 5 s fallback.
    for (const [label, bridge] of [["hard", undefined], ["interrupt", { request: async () => new Promise<string>(() => {}), cancel: () => {} }]] as const) {
      const marker = `hold the turn ${label}`;
      const runner = createClaudeCodeRunner({ claudeProviderEnv });
      const held = runner.execute(folder, marker, { threadId: "thread_real", cliType: "claude-code", interactionBridge: bridge });
      const ended = drain(held).then(() => "returned", () => "threw");
      // Only abort() may end the run: fail if it ends, or never sends the turn, first (CR1 #13).
      await expect.poll(() => requests.some((body) => body.includes(marker)), { timeout: 60_000 }).toBe(true);
      expect(await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 1_000, "running"))])).toBe("running");
      runner.abort();
      await ended;
      await runner.shutdown();
      await expect.poll(() => runtimeProcesses("claude"), { timeout: 20_000 }).toBe(before);
    }
    expect(decoyRequests).toEqual([]);
  }, 180_000);
});
