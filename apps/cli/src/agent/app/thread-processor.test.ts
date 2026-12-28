import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { api } from "../../convex/_generated/api.js";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createMessageHandler,
  sliceRunMessagesAtSoloRunBoundary,
  type PendingChat,
  type ThreadResumeHandle,
  type SteerRequestedUserMessage,
  type UnprocessedUserMessage,
} from "./thread-processor.js";
import type {
  CliRuntimeRunner,
  ContentChunk,
  RunnerExecutionResult,
  RunnerExecutionOptions,
} from "../runtimes/contracts.js";
import { RunnerExecutionError } from "../runtimes/contracts.js";
import { runGit } from "../../lib/git/exec.js";
import { captureRunBaseline, captureRunChanges, getCurrentBranch, readRepoBranches } from "../../lib/git/index.js";
import { createWorktree, inspectWorktreeMoveTarget, resolveExecutionWorkspace, saveWorktreeChanges } from "../../lib/git/worktrees.js";
import type { ConvoyClient } from "../../lib/config/convex-client.js";
import { lookupRepoPullRequests } from "../../lib/pull-requests.js";
import { killThreadProcesses, oomKills } from "../sdk/runtime/process-group.js";
import { hasScriptShell, isRunning } from "../../__tests__/test-helpers.js";
import { disableConnectEvents, enableConnectEvents, RunPermits } from "../../lib/connect-events.js";

// Setup scripts run in Git Bash on Windows, which MinGit lacks; tests that run one skip there (OS-2985).
const itBash = it.skipIf(!(await hasScriptShell()));
const TEST_ROOT = mkdtempSync(join(tmpdir(), "convoy-thread-tests-"));
mkdirSync(join(TEST_ROOT, "repo"));
mkdirSync(join(TEST_ROOT, "repo-a"));
mkdirSync(join(TEST_ROOT, "repo-b"));
mkdirSync(join(TEST_ROOT, "repo-c"));
mkdirSync(join(TEST_ROOT, "repo-dedupe"));
mkdirSync(join(TEST_ROOT, "repo-deferred"));
mkdirSync(join(TEST_ROOT, "repo-seq-a"));
mkdirSync(join(TEST_ROOT, "repo-seq-b"));
mkdirSync(join(TEST_ROOT, "repo-shutdown-a"));
mkdirSync(join(TEST_ROOT, "repo-shutdown-b"));
mkdirSync(join(TEST_ROOT, "multi", "old-app", ".git"), { recursive: true });
mkdirSync(join(TEST_ROOT, "multi", "new-app", ".git"), { recursive: true });
afterAll(() => rm(TEST_ROOT, { recursive: true, force: true }));

vi.mock("../../lib/git/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/git/index.js")>();
  return {
    ...actual,
    getCurrentBranch: vi.fn().mockResolvedValue("feat/test"),
    readRepoBranches: vi.fn(actual.readRepoBranches),
    captureRunBaseline: vi.fn(actual.captureRunBaseline),
    captureRunChanges: vi.fn(actual.captureRunChanges),
  };
});

vi.mock("../sdk/runtime/process-group.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../sdk/runtime/process-group.js")>(),
  killThreadProcesses: vi.fn().mockResolvedValue(undefined),
  oomKills: vi.fn().mockReturnValue(0),
}));

vi.mock("../../lib/pull-requests.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/pull-requests.js")>();
  return { ...actual, lookupRepoPullRequests: vi.fn(actual.lookupRepoPullRequests) };
});

function makePendingChat(overrides: Partial<PendingChat> = {}): PendingChat {
  return {
    _id: "chat_test123" as PendingChat["_id"],
    profileId: "profile_test123" as PendingChat["profileId"],
    cliType: "claude-code",
    pathId: "path_test123",
    workingDirectory: join(TEST_ROOT, "repo"),
    status: "pending",
    processingState: "idle",
    hasPendingUserMessages: true,
    lastActivityAt: 1000,
    ...overrides,
  } as PendingChat;
}

function makeUserMessage(
  overrides: Partial<UnprocessedUserMessage> = {}
): UnprocessedUserMessage {
  return {
    _id: "msg_user_1" as UnprocessedUserMessage["_id"],
    threadId: "chat_test123" as UnprocessedUserMessage["threadId"],
    role: "user",
    profileId: "profile_test123" as UnprocessedUserMessage["profileId"],
    cliType: "claude-code",
    content: [{ type: "text", data: "hello", timestamp: 1000 }],
    attachments: [],
    status: "completed",
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  } as UnprocessedUserMessage;
}

function makeMockClient(): ConvoyClient {
  return {
    query: vi.fn(),
    mutation: vi.fn(),
    subscribe: vi.fn().mockReturnValue(() => {}),
    close: vi.fn().mockResolvedValue(undefined),
    client: {} as ConvoyClient["client"],
  } as unknown as ConvoyClient;
}

/**
 * `api.*` accessors return a fresh proxy per read, so subscriptions are matched
 * by function name rather than reference.
 */
function isSameFunction(fn: unknown, reference: unknown): boolean {
  return getFunctionName(fn as Parameters<typeof getFunctionName>[0]) === getFunctionName(reference as Parameters<typeof getFunctionName>[0]);
}

/** Called function names; `api.*` proxies all compare equal, so `toHaveBeenCalledWith(api.x)` matches any call. */
const calledNames = (mock: ReturnType<typeof vi.fn>) => mock.mock.calls.map(([fn]) => getFunctionName(fn));

/** A Claude text delta: deferrable, so it waits in the flush buffer. */
function textDelta(text: string): ContentChunk {
  return {
    type: "stream_event",
    data: JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } } }),
  };
}

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = () => {
      res();
    };
  });
  return { promise, resolve };
}

// Every run spawns Git, about 300 ms each on Windows, so waits get more than vi.waitFor's 1 s. Real-git fixtures resolve their root, as Git does.
const waitFor = <T>(callback: () => T | Promise<T>, options?: { timeout?: number; interval?: number }) => vi.waitFor(callback, { timeout: 20_000, ...options });

describe("message-handler", () => {
  let mockRunner: CliRuntimeRunner;
  let mockClient: ConvoyClient;
  let mockMutation: ReturnType<typeof vi.fn>;
  let mockQuery: ReturnType<typeof vi.fn>;
  const sessionId = "session_test123";
  const attachmentCacheDirs: string[] = [];
  /** Every chunk's `data` sent through `appendRunContent`, in send order; a delta contributes its text. */
  const appendedData = () => mockMutation.mock.calls
    .filter(([fn]) => isSameFunction(fn, api.cli.messages.appendRunContent))
    .flatMap(([, args]) => (args as { chunks: ContentChunk[] }).chunks)
    .map((chunk) => chunk.type === "stream_event"
      ? (JSON.parse(chunk.data) as { event: { delta: { text: string } } }).event.delta.text
      : chunk.data);

  function setQueryResponses(params: {
    pendingRuns?: UnprocessedUserMessage[][];
    continuationIds?: Array<string | ThreadResumeHandle>;
  }): void {
    const sequence: Array<{ kind: "pending" | "continuation"; value: unknown }> = [];
    const pendingRuns = [...(params.pendingRuns ?? [])];
    const continuationIds = [...(params.continuationIds ?? [])];
    let continuationIndex = 0;

    for (const run of pendingRuns) {
      sequence.push({ kind: "pending", value: run });
      if (run.length > 0 && continuationIndex < continuationIds.length) {
        const handle = continuationIds[continuationIndex];
        sequence.push({
          kind: "continuation",
          value: typeof handle === "string" ? { continuationId: handle } : handle,
        });
        continuationIndex += 1;
      }
    }

    mockQuery.mockImplementation(async (_fn, args) => {
      if (args && "threadId" in args && "sessionId" in args) {
        return true;
      }

      const next = sequence.shift();
      if (!next) {
        return [];
      }
      return next.value;
    });
  }

  function setPerThreadQueryResponses(
    pendingByThread: Map<string, UnprocessedUserMessage[]>
  ): void {
    const threadQueryStage = new Map<string, number>();
    mockQuery.mockImplementation(async (_fn, args) => {
      if (args && "threadId" in args && "sessionId" in args) {
        return true;
      }
      if (!args || !("threadId" in args)) {
        return [];
      }

      const threadId = (args as { threadId: string }).threadId;
      const stage = threadQueryStage.get(threadId) ?? 0;
      const pending = pendingByThread.get(threadId) ?? [];

      if (stage === 0) {
        threadQueryStage.set(threadId, pending.length > 0 ? 1 : 2);
        pendingByThread.set(threadId, []);
        return pending;
      }

      if (stage === 1) {
        threadQueryStage.set(threadId, 2);
        return null;
      }

      return [];
    });
  }

  beforeEach(() => {
    vi.mocked(killThreadProcesses).mockClear();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});

    const testChunks: ContentChunk[] = [{ type: "assistant", data: "chunk-1" }];

    mockRunner = {
      execute: vi.fn().mockImplementation(async function* () {
        for (const chunk of testChunks) {
          yield chunk;
        }
        return { continuationId: "session-new" } satisfies RunnerExecutionResult;
      }),
      abort: vi.fn(),
      shutdown: vi.fn().mockResolvedValue(undefined),
    };

    mockClient = makeMockClient();
    mockMutation = mockClient.mutation as ReturnType<typeof vi.fn>;
    mockQuery = mockClient.query as ReturnType<typeof vi.fn>;

    mockMutation.mockImplementation(async (_fn, args) => {
      if ("leaseMs" in args && "threadId" in args && "sessionId" in args) {
        return true;
      }
      if ("userMessageIds" in args) {
        return {
          assistantMessageId: "msg_assistant_1",
          runId: "run_1",
        };
      }
      return null;
    });

    setQueryResponses({ pendingRuns: [[]] });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  afterEach(async () => {
    await Promise.all(
      attachmentCacheDirs.map(async (dir) => {
        // A stopped setup's run ends before Windows' ~2 s tree kill does (OS-2985), so its folder may still be held.
        await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
      })
    );
    attachmentCacheDirs.length = 0;
  });

  it.each(["before-run", "during-launch", "after-output", "silent-runtime-error"])("handles worktree deletion %s without replaying executed work", async (when) => {
    const parentPath = realpathSync.native(mkdtempSync(join(tmpdir(), "convoy-recovery-")));
    attachmentCacheDirs.push(parentPath);
    await runGit(parentPath, ["init", "-b", "main"]);
    await runGit(parentPath, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "initial"]);
    const worktreePath = join(parentPath, "checkout");
    await runGit(parentPath, ["worktree", "add", "-b", "feat/test", worktreePath]);
    if (when === "before-run") await runGit(parentPath, ["worktree", "remove", worktreePath]);
    vi.mocked(getCurrentBranch).mockImplementation(async (path) => path === parentPath ? "main-in-parent" : "feat/test");
    if (when !== "before-run") {
      vi.mocked(mockRunner.execute).mockImplementationOnce(async function* () {
        if (when === "after-output") yield { type: "assistant", data: "Already started work" };
        await runGit(parentPath, ["worktree", "remove", worktreePath]);
        throw new RunnerExecutionError("Runtime failed", { launchFailed: when !== "silent-runtime-error" });
      });
    }
    const chat = makePendingChat({ workingDirectory: worktreePath, worktree: {
      parentPathId: "parent", parentPath, branch: "feat/test", status: "created",
    } });
    setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: ["session-prev"] });
    const mutate = mockMutation.getMockImplementation()!;
    mockMutation.mockImplementation(async (fn, args) => {
      const result = await Reflect.apply(mutate, undefined, [fn, args]);
      return getFunctionName(fn) === "cli/messages:startRunResponse"
        ? { ...result, workspace: { pathId: chat.pathId, path: worktreePath, worktree: chat.worktree } }
        : result;
    });
    const query = mockQuery.getMockImplementation()!;
    mockQuery.mockImplementation((fn, args) => getFunctionName(fn) === "cli/worktrees:getExecutionWorkspace"
      ? { pathId: chat.pathId, path: worktreePath, worktree: chat.worktree }
      : Reflect.apply(query, undefined, [fn, args]));
    const syncWorktrees = vi.fn(async () => true);
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId, { syncWorktrees });
    handler.enqueueChat(chat);
    try {
      await waitFor(() => expect(handler.isProcessing()).toBe(false));
      expect(mockQuery.mock.calls.filter(([fn]) => getFunctionName(fn) === "cli/worktrees:getExecutionWorkspace"))
        .toHaveLength(when === "during-launch" ? 1 : 0);
      // The run's end rescans the parent, so a worktree removed in a shell leaves the profile.
      expect(syncWorktrees.mock.calls).toEqual([[[parentPath]]]);
      if (when === "after-output" || when === "silent-runtime-error") {
        expect(mockRunner.execute).toHaveBeenCalledTimes(1);
        expect(mockRunner.execute).toHaveBeenCalledWith(worktreePath, expect.any(String), expect.anything());
        return;
      }
      expect(mockRunner.execute).toHaveBeenCalledWith(parentPath, expect.any(String), expect.objectContaining({
        continuationId: "session-prev", requireContinuation: true,
      }));
      const notices = mockMutation.mock.calls
        .filter(([fn]) => getFunctionName(fn) === "cli/messages:appendRunContent")
        .flatMap(([, args]) => args.chunks as ContentChunk[])
        .filter((chunk) => chunk.type === "convoy_notice").map((chunk) => JSON.parse(chunk.data));
      expect(notices.filter((notice) => notice.code === "workspace-recovered")).toEqual([expect.objectContaining({
        change: "parent", previousPath: worktreePath, path: parentPath, branch: "main-in-parent",
      })]);
      expect(mockMutation.mock.calls.some(([fn, args]) => getFunctionName(fn) === "cli/worktrees:resolveExecutionWorkspace" && args.path === parentPath)).toBe(true);
      expect(mockRunner.execute).toHaveBeenCalledTimes(when === "before-run" ? 1 : 2);
    } finally {
      await handler.shutdown();
      vi.mocked(getCurrentBranch).mockResolvedValue("feat/test");
    }
  });

  it.each([
    ["a SIGKILL with a new OOM kill", "Claude Code process terminated by signal SIGKILL", 1, true],
    ["a SIGKILL the kernel's OOM killer did not send", "Claude Code process terminated by signal SIGKILL", 0, false],
    ["another failure while a tool was OOM-killed", "Codex exited with exit code 1. Stderr: child ended by signal SIGKILL", 1, false],
  ])("names out of memory only for %s", async (_, message, newKills, outOfMemory) => {
    vi.mocked(oomKills).mockReturnValueOnce(4).mockReturnValue(4 + newKills);
    vi.mocked(mockRunner.execute).mockImplementationOnce(async function* () {
      yield { type: "assistant", data: "Working" };
      throw new RunnerExecutionError(message, { continuationId: "session-old" });
    });
    setQueryResponses({ pendingRuns: [[makeUserMessage()]] });
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());
    try {
      await waitFor(() => expect(handler.isProcessing()).toBe(false));
      const failed = mockMutation.mock.calls.find(([, args]) => "errorMessage" in args)?.[1];
      expect(failed.errorMessage).toMatch(outOfMemory ? /^Out of memory\./ : message);
      expect(failed.diagnostics).toBe(outOfMemory ? message : undefined);
      expect(failed.cliContext).toEqual({ continuationId: "session-old" });
    } finally {
      vi.mocked(oomKills).mockReset().mockReturnValue(0);
      await handler.shutdown();
    }
  });

  it("reports a moved worktree as moved, with its new path and branch (OS-2609)", async () => {
    const parent = realpathSync.native(mkdtempSync(join(tmpdir(), "convoy-moved-workspace-")));
    attachmentCacheDirs.push(parent);
    await runGit(parent, ["init", "-b", "main"]);
    await runGit(parent, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "initial"]);
    const checkout = join(parent, "checkout");
    await runGit(parent, ["worktree", "add", "-b", "feat/test", checkout]);
    const spec = { parentPathId: "parent", parentPath: parent, branch: "feat/test", status: "created" as const };
    const identity = await resolveExecutionWorkspace(checkout, spec);
    const worktree = { ...spec, repositoryId: identity.repositoryId, worktreeId: identity.worktreeId };
    const moved = join(parent, "moved");
    await runGit(parent, ["worktree", "move", checkout, moved]);
    const chat = makePendingChat({ workingDirectory: checkout, worktree });
    setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: ["session"] });
    const mutate = mockMutation.getMockImplementation()!;
    mockMutation.mockImplementation(async (fn, args) => {
      const result = await Reflect.apply(mutate, undefined, [fn, args]);
      return getFunctionName(fn) === "cli/messages:startRunResponse"
        ? { ...result, workspace: { pathId: chat.pathId, path: checkout, worktree } }
        : result;
    });
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(chat);
    try {
      await waitFor(() => expect(handler.isProcessing()).toBe(false));
      expect(mockRunner.execute).toHaveBeenCalledWith(moved, expect.any(String), expect.anything());
      const notice = mockMutation.mock.calls
        .filter(([fn]) => getFunctionName(fn) === "cli/messages:appendRunContent")
        .flatMap(([, args]) => args.chunks as ContentChunk[])
        .filter((chunk) => chunk.type === "convoy_notice").map((chunk) => JSON.parse(chunk.data))
        .find((data) => data.code === "workspace-recovered");
      expect(notice).toMatchObject({ change: "moved", previousPath: checkout, path: moved, branch: "feat/test" });
    } finally {
      await handler.shutdown();
    }
  });

  it("shows an agent's worktree move once, on the run that starts there (OS-2622)", async () => {
    const parent = realpathSync.native(mkdtempSync(join(tmpdir(), "convoy-agent-move-")));
    attachmentCacheDirs.push(parent);
    await runGit(parent, ["init", "-b", "main"]);
    await runGit(parent, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "initial"]);
    const checkout = join(parent, "checkout");
    await runGit(parent, ["worktree", "add", "-b", "feat/test", checkout]);
    const target = await inspectWorktreeMoveTarget(parent, checkout);
    const worktree = { parentPathId: "parent", parentPath: parent, repositoryId: target.repositoryId, worktreeId: target.worktreeId, branch: "feat/test", status: "created" as const };
    const chat = makePendingChat({ workingDirectory: checkout, worktree, previousWorkingDirectory: parent });
    setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: ["session"] });
    const mutate = mockMutation.getMockImplementation()!;
    mockMutation.mockImplementation(async (fn, args) => {
      const result = await Reflect.apply(mutate, undefined, [fn, args]);
      return getFunctionName(fn) === "cli/messages:startRunResponse"
        ? { ...result, workspace: { pathId: chat.pathId, path: checkout, worktree, previousPath: parent, movedByAgent: true } }
        : result;
    });
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(chat);
    try {
      await waitFor(() => expect(handler.isProcessing()).toBe(false));
      expect(mockRunner.execute).toHaveBeenCalledWith(checkout, expect.any(String), expect.objectContaining({
        workspaceNotice: expect.stringContaining(`previously ran in ${parent}`),
      }));
      const notices = mockMutation.mock.calls
        .filter(([fn]) => getFunctionName(fn) === "cli/messages:appendRunContent")
        .flatMap(([, args]) => args.chunks as ContentChunk[])
        .filter((chunk) => chunk.type === "convoy_notice").map((chunk) => JSON.parse(chunk.data));
      expect(notices).toEqual([expect.objectContaining({
        code: "workspace-moved", change: "agent", previousPath: parent, path: checkout, branch: "feat/test",
      })]);
      expect(mockMutation.mock.calls.some(([fn]) => getFunctionName(fn) === "cli/worktrees:resolveExecutionWorkspace")).toBe(false);
      expect(mockMutation.mock.calls.find(([fn]) => getFunctionName(fn) === "cli/threads/runControl:reportExecutionBranch")?.[1])
        .toMatchObject({ path: checkout });
    } finally {
      await handler.shutdown();
    }
  });

  it.each(["created", "pending"] as const)("uses the canonical run-start workspace over a %s snapshot without a separate query", async (status) => {
    const parent = realpathSync.native(mkdtempSync(join(tmpdir(), "convoy-dispatch-workspace-")));
    attachmentCacheDirs.push(parent);
    await runGit(parent, ["init", "-b", "main"]);
    await runGit(parent, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "initial"]);
    const checkout = join(parent, "checkout");
    await runGit(parent, ["worktree", "add", "-b", "feat/test", checkout]);
    const spec = { parentPathId: "parent", parentPath: parent, branch: "feat/test", status: "created" as const };
    const identity = await resolveExecutionWorkspace(checkout, spec);
    const worktree = { ...spec, repositoryId: identity.repositoryId, worktreeId: identity.worktreeId };
    const chat = makePendingChat({ workingDirectory: status === "pending" ? parent : checkout, worktree: { ...worktree, status } });
    setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: ["session"] });
    const mutate = mockMutation.getMockImplementation()!;
    mockMutation.mockImplementation(async (fn, args) => {
      const result = await Reflect.apply(mutate, undefined, [fn, args]);
      return getFunctionName(fn) === "cli/messages:startRunResponse"
        ? { ...result, workspace: { pathId: chat.pathId, path: checkout, worktree } }
        : result;
    });
    const query = mockQuery.getMockImplementation()!;
    mockQuery.mockImplementation((fn, args) => getFunctionName(fn) === "cli/worktrees:getExecutionWorkspace"
      ? { pathId: chat.pathId, path: checkout, worktree }
      : Reflect.apply(query, undefined, [fn, args]));
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(chat);
    try {
      await waitFor(() => expect(handler.isProcessing()).toBe(false));
      expect(mockRunner.execute).toHaveBeenCalledWith(checkout, expect.any(String), expect.anything());
      expect(mockQuery.mock.calls.filter(([fn]) => getFunctionName(fn) === "cli/worktrees:getExecutionWorkspace"))
        .toHaveLength(0);
      expect(mockMutation.mock.calls.filter(([fn]) => getFunctionName(fn).startsWith("cli/worktrees:")))
        .toHaveLength(0);
    } finally {
      await handler.shutdown();
    }
  });

  it.each(["claude-code", "codex"])("preserves interrupted %s input without consuming it", async (cliType) => {
    const history = makeUserMessage({ _id: "old-message" as UnprocessedUserMessage["_id"],
      content: [{ type: "text", data: "Use only one pill", timestamp: 1000 }],
      contextOnly: true });
    const followUp = makeUserMessage({ _id: "new-message" as UnprocessedUserMessage["_id"], createdAt: 2000,
      content: [{ type: "text", data: "What about this screenshot?", timestamp: 2000 }] });
    setQueryResponses({ pendingRuns: [[history, followUp], []], continuationIds: ["session-prev"] });
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat({ cliType }));
    await waitFor(() => expect(handler.isProcessing()).toBe(false));
    const prompt = vi.mocked(mockRunner.execute).mock.calls[0]?.[1];
    expect(prompt).toContain("Interrupted conversation history");
    expect(prompt).toContain("Use only one pill");
    expect(prompt).toContain("What about this screenshot?");
    const start = mockMutation.mock.calls.find(([fn]) => getFunctionName(fn) === "cli/messages:startRunResponse");
    expect(start?.[1].userMessageIds).toEqual([followUp._id]);
    await handler.shutdown();
  });

  it.each(["claude-code", "codex"])("keeps stopped text in the %s screenshot-only follow-up", async (cliType) => {
    const cacheDir = mkdtempSync(join(tmpdir(), "convoy-history-attachments-"));
    attachmentCacheDirs.push(cacheDir);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("image-bytes", { status: 200 })));
    const history = makeUserMessage({ contextOnly: true, _id: "stopped" as UnprocessedUserMessage["_id"],
      content: [{ type: "text", data: "Use only one pill", timestamp: 1000 }],
      attachments: [{ storageId: "old-image", fileName: "before.png", contentType: "image/png", fileSize: 10,
        uploadedAt: 1000, url: "https://example.test/before.png" }] });
    const followUp = makeUserMessage({ content: [], _id: "screenshot" as UnprocessedUserMessage["_id"],
      attachments: [{ storageId: "new-image", fileName: "after.png", contentType: "image/png", fileSize: 10,
        uploadedAt: 2000, url: "https://example.test/after.png" }] });
    setQueryResponses({ pendingRuns: [[history, followUp], []], continuationIds: ["existing-session"] });
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId, { attachmentCacheDir: cacheDir });
    handler.enqueueChat(makePendingChat({ cliType }));
    await waitFor(() => expect(handler.isProcessing()).toBe(false));
    const call = vi.mocked(mockRunner.execute).mock.calls[0];
    expect(call[1]).toContain("Use only one pill");
    expect(call[1]).toContain("Interrupted conversation history");
    if (cliType === "claude-code") {
      const serialized = JSON.stringify(call[2].bootstrapInput);
      expect(serialized).toContain("Use only one pill");
      expect(serialized).toContain("Interrupted conversation history");
      expect(serialized.match(/"type":"image"/g)).toHaveLength(2);
    } else {
      expect(call[1]).toContain("before.png");
      expect(call[1]).toContain("after.png");
    }
    await handler.shutdown();
  });

  it.each(["claude-code", "codex"])("defers interrupted history across a %s runtime command", async (cliType) => {
    const history = makeUserMessage({ _id: "old" as UnprocessedUserMessage["_id"], contextOnly: true,
      runtimeCommand: true, content: [{ type: "text", data: "/old-command", timestamp: 1000 }] });
    const command = makeUserMessage({ runtimeCommand: true, content: [{ type: "text", data: "/compact", timestamp: 2000 }] });
    const next = makeUserMessage({ content: [{ type: "text", data: "Continue the conversation", timestamp: 3000 }] });
    const previous = cliType === "claude-code" ? { continuationId: "stopped", claudeResumeFallbacks: ["previous"] } : "previous";
    setQueryResponses({ pendingRuns: [[history, command, next], [history, next], []], continuationIds: [previous, "after-command"] });
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat({ cliType }));
    await waitFor(() => expect(handler.isProcessing()).toBe(false));
    const calls = vi.mocked(mockRunner.execute).mock.calls;
    expect(calls[0][1]).toBe("/compact");
    expect(calls[0][2].claudeResumeFallbacks).toEqual(cliType === "claude-code" ? ["previous"] : undefined);
    expect(calls[1][1]).toContain("Interrupted conversation history");
    expect(calls[1][1]).toContain("/old-command");
    expect(calls[1][2].runtimeCommand).toBeUndefined();
    const complete = mockMutation.mock.calls.filter(([fn]) => getFunctionName(fn) === "cli/messages:complete");
    expect(complete[0][1].cliContext.interruptedContextIncluded).toBeUndefined();
    expect(complete[1][1].cliContext.interruptedContextIncluded).toBe(true);
    await handler.shutdown();
  });

  it("refreshes the workspace once after creating a pending worktree", async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "convoy-create-workspace-")));
    attachmentCacheDirs.push(root);
    const parent = join(root, "repo");
    mkdirSync(parent);
    await runGit(parent, ["init", "-b", "main"]);
    await runGit(parent, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "initial"]);
    const chat = makePendingChat({ workingDirectory: parent, worktree: {
      parentPathId: "parent", parentPath: parent, branch: "feat/test", status: "pending",
    } });
    let workspace = { pathId: chat.pathId, path: parent, worktree: chat.worktree };
    setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: [null] });
    const mutate = mockMutation.getMockImplementation()!;
    mockMutation.mockImplementation(async (fn, args) => {
      const result = await Reflect.apply(mutate, undefined, [fn, args]);
      if (getFunctionName(fn) === "cli/messages:startRunResponse") return { ...result, workspace, workflowStep: true };
      if (getFunctionName(fn) === "cli/worktrees:resolveCreated") {
        workspace = { ...workspace, path: args.path, worktree: { ...chat.worktree!, status: "created" } };
      }
      return result;
    });
    const query = mockQuery.getMockImplementation()!;
    mockQuery.mockImplementation((fn, args) => getFunctionName(fn) === "cli/worktrees:getExecutionWorkspace"
      ? workspace : Reflect.apply(query, undefined, [fn, args]));
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(chat);
    try {
      await waitFor(() => expect(handler.isProcessing()).toBe(false));
      expect(mockRunner.execute).toHaveBeenCalledWith(join(root, "repo-worktrees", "feat-test"), expect.any(String), expect.objectContaining({ workflowStep: true }));
      expect(mockQuery.mock.calls.filter(([fn]) => getFunctionName(fn) === "cli/worktrees:getExecutionWorkspace"))
        .toHaveLength(1);
    } finally {
      await handler.shutdown();
    }
  });

  // Spec: docs/specs/cli-worktrees.md#automatic-cleanup. The test above has no saved changes to restore.
  it("brings a cleaned-up worktree back on its kept branch, restores the saved changes, and says why", async () => {
    const root = mkdtempSync(join(tmpdir(), "convoy-restore-workspace-"));
    attachmentCacheDirs.push(root);
    const parent = join(root, "repo");
    mkdirSync(parent);
    await runGit(parent, ["init", "-b", "main"]);
    await runGit(parent, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "initial"]);
    const removed = (await createWorktree({ parentPath: parent, branch: "feat/back" })).path;
    writeFileSync(join(removed, "saved.txt"), "kept\n");
    expect(await saveWorktreeChanges(removed, { parentPath: parent, branch: "feat/back", maxBytes: 1000 })).toMatchObject({ saved: expect.any(String) });
    await runGit(parent, ["worktree", "remove", "--force", removed]);

    const chat = makePendingChat({ workingDirectory: parent, worktree: {
      parentPathId: "parent", parentPath: parent, branch: "feat/back", status: "pending",
      restore: { reason: "idle", idleDays: 7, removedAt: 1 },
    } as PendingChat["worktree"] });
    let workspace = { pathId: chat.pathId, path: parent, worktree: chat.worktree };
    setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: [null] });
    const mutate = mockMutation.getMockImplementation()!;
    mockMutation.mockImplementation(async (fn, args) => {
      // A notice that fails to send must not fail the worktree's creation, which would skip its setup on Retry.
      if (getFunctionName(fn) === "cli/messages:appendRunContent" && JSON.stringify(args.chunks).includes("worktree-restored")) throw new Error("offline");
      const result = await Reflect.apply(mutate, undefined, [fn, args]);
      if (getFunctionName(fn) === "cli/messages:startRunResponse") return { ...result, workspace };
      if (getFunctionName(fn) === "cli/worktrees:resolveCreated") {
        workspace = { ...workspace, path: args.path, worktree: { ...chat.worktree!, status: "created" } };
      }
      return result;
    });
    const query = mockQuery.getMockImplementation()!;
    mockQuery.mockImplementation((fn, args) => {
      if (getFunctionName(fn) === "cli/worktrees:getExecutionWorkspace") return workspace;
      return Reflect.apply(query, undefined, [fn, args]);
    });
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(chat);
    try {
      await waitFor(() => expect(handler.isProcessing()).toBe(false));
      expect(mockRunner.execute).toHaveBeenCalledWith(removed, expect.any(String), expect.anything());
      expect(readFileSync(join(removed, "saved.txt"), "utf8")).toBe("kept\n");
      const calls = mockMutation.mock.calls.map(([fn, args]) => ({ name: getFunctionName(fn), args }));
      expect(calls.find((call) => call.name === "cli/worktrees:resolveCreated")?.args).toEqual({
        threadId: chat._id, sessionId, path: removed, branch: "feat/back",
      });
      const notices = calls.filter((call) => call.name === "cli/messages:appendRunContent").flatMap((call) => call.args.chunks)
        .filter((chunk: ContentChunk) => chunk.type === "convoy_notice").map((chunk: ContentChunk) => JSON.parse(chunk.data));
      expect(notices).toContainEqual(expect.objectContaining({
        code: "worktree-restored", message: "Worktree removed after 7 idle days. Changes saved and restored. Ignored files, such as .env, weren't kept.",
      }));
      // Said before resolution drops `restore`, so a failure in between can't lose it.
      const noticeAt = calls.findIndex((call) => call.name === "cli/messages:appendRunContent" && JSON.stringify(call.args.chunks).includes("worktree-restored"));
      expect(noticeAt).toBeLessThan(calls.findIndex((call) => call.name === "cli/worktrees:resolveCreated"));
    } finally {
      await handler.shutdown();
    }
  });

  it("holds a thread for worktree cleanup: a second hold is refused, and its pickup waits until cleanup ends", async () => {
    setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: [null] });
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    const chat = makePendingChat();
    let release!: () => void;
    const held = handler.runExclusive([chat._id as string], () => new Promise<string>((resolve) => { release = () => resolve("done"); }));
    expect(await handler.runExclusive([chat._id as string], async () => "again")).toBeNull();
    handler.enqueueChat(chat);
    // Deferred, not queued: nothing is waiting to run until the hold ends.
    expect(handler.isProcessing()).toBe(false);
    release();
    expect(await held).toBe("done");
    await vi.waitFor(() => expect(mockRunner.execute).toHaveBeenCalled());
    await vi.waitFor(() => expect(handler.isProcessing()).toBe(false));
    await handler.shutdown();
  });

  describe("worktree setup scripts (OS-2572)", () => {
    const BRANCH = "feat/setup";

    async function pendingWorktreeChat(worktreeSetup: unknown, messages: UnprocessedUserMessage[] = [makeUserMessage()], worktree: Partial<NonNullable<PendingChat["worktree"]>> = {}) {
      const root = realpathSync.native(mkdtempSync(join(tmpdir(), "convoy-worktree-setup-")));
      attachmentCacheDirs.push(root);
      const parent = join(root, "repo");
      mkdirSync(parent);
      await runGit(parent, ["init", "-b", "main"]);
      await runGit(parent, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "initial"]);
      return { root, parent, worktreePath: join(root, "repo-worktrees", "feat-setup"), run: (arm?: () => void, options?: Parameters<typeof createMessageHandler>[3]) => runChat(parent, worktreeSetup, messages, arm, options, worktree) };
    }

    let currentHandler: ReturnType<typeof createMessageHandler> | undefined;

    async function runChat(parent: string, worktreeSetup: unknown, messages: UnprocessedUserMessage[], arm?: () => void, options?: Parameters<typeof createMessageHandler>[3], worktree: Partial<NonNullable<PendingChat["worktree"]>> = {}) {
      mockMutation.mockClear();
      const chat = makePendingChat({ workingDirectory: parent, worktree: {
        parentPathId: "parent", parentPath: parent, branch: BRANCH, status: "pending", ...worktree,
      } });
      let workspace = { pathId: chat.pathId, path: parent, worktree: chat.worktree };
      setQueryResponses({ pendingRuns: [messages, []], continuationIds: [null] });
      mockMutation.mockImplementation(async (fn, args) => {
        const name = getFunctionName(fn);
        if (name === "cli/messages:startRunResponse") return { assistantMessageId: "msg_assistant_1", runId: "run_1", workspace, worktreeSetup, threadContext: "turn.context" };
        if (name === "cli/worktrees:resolveCreated") workspace = { ...workspace, path: args.path, worktree: { ...chat.worktree!, status: "created" } };
        if ("leaseMs" in args) return true;
        return null;
      });
      arm?.();
      const query = mockQuery.getMockImplementation()!;
      mockQuery.mockImplementation((fn, args) => getFunctionName(fn) === "cli/worktrees:getExecutionWorkspace"
        ? workspace : Reflect.apply(query, undefined, [fn, args]));
      const handler = createMessageHandler(() => mockRunner, mockClient, sessionId, options);
      currentHandler = handler;
      handler.enqueueChat(chat);
      try {
        await waitFor(() => expect(handler.isProcessing()).toBe(false));
      } finally {
        await handler.shutdown();
      }
      const calls = mockMutation.mock.calls.map(([fn, args]) => ({ name: getFunctionName(fn), args }));
      const chunks: ContentChunk[] = calls.filter((call) => call.name === "cli/messages:appendRunContent").flatMap((call) => call.args.chunks);
      return {
        calls,
        chunks,
        output: chunks.filter((chunk) => chunk.type === "convoy_script_output").map((chunk) => chunk.data).join(""),
        failure: calls.find((call) => call.name === "cli/messages:fail")?.args.errorMessage as string | undefined,
      };
    }

    const approved = (script: string) => ({ status: "approved", repoKey: "packtrain/convoy", script, revision: 3 });

    it("announces the worktree before creating it and its path after (OS-2609)", async () => {
      const repo = await pendingWorktreeChat(undefined);
      const result = await repo.run();
      expect(result.failure).toBeUndefined();
      const notices = (codes: string[]) => result.chunks.filter((chunk) => chunk.type === "convoy_notice")
        .map((chunk) => JSON.parse(chunk.data)).filter((data) => codes.includes(data.code));
      expect(notices(["worktree-create", "worktree-created"])).toEqual([
        expect.objectContaining({ code: "worktree-create", previousPath: repo.parent, branch: BRANCH }),
        expect.objectContaining({ code: "worktree-created", change: "created", previousPath: repo.parent, path: repo.worktreePath, branch: BRANCH }),
      ]);
    });

    it("sends the branch list again only when git can't create the worktree (OS-3372)", async () => {
      const repo = await pendingWorktreeChat(undefined);
      const resendBranches = vi.fn().mockRejectedValue(new Error("offline"));
      const blocker = join(repo.worktreePath, "taken");
      mkdirSync(blocker, { recursive: true });
      expect((await repo.run(undefined, { resendBranches })).failure).toContain("already exists");
      expect(resendBranches.mock.calls).toEqual([[repo.parent]]);
      rmSync(repo.worktreePath, { recursive: true });
      expect((await repo.run(undefined, { resendBranches })).failure).toBeUndefined();
      expect(resendBranches).toHaveBeenCalledTimes(1);
    });

    // Closest: the one above, whose worktree never fetches. Git's causes are covered in worktrees.test.ts.
    it("tells a team run about its GitHub connection when the base can't be fetched, not to sign in (OS-3401)", async () => {
      const repo = await pendingWorktreeChat(undefined, undefined, { baseRef: "main", startFromOrigin: true });
      await runGit(repo.parent, ["remote", "add", "origin", "git@github.com:packtrain/convoy.git"]);
      await runGit(repo.parent, ["config", "core.sshCommand", 'echo "ERROR: Repository not found." >&2; exit 255;']);
      expect((await repo.run(undefined, { team: true })).failure).toContain("Check this repository's GitHub connection");
      expect((await repo.run()).failure).toContain("Sign in to Git on this thread's machine");
    });

    it("fails an unapproved setup before creating the worktree, with a notice the web links", async () => {
      const repo = await pendingWorktreeChat({ status: "unapproved", repoKey: "packtrain/convoy" });
      const result = await repo.run();
      expect(result.failure).toBe("This project has a worktree setup script for packtrain/convoy that you haven't approved. Review it in Project settings → Worktrees, then retry.");
      expect(result.chunks.map((chunk) => JSON.parse(chunk.data))).toEqual([{
        code: "worktree-setup-unapproved",
        title: "Worktree setup",
        message: "The setup script for `packtrain/convoy` needs your approval.",
      }]);
      expect(existsSync(repo.worktreePath)).toBe(false);
      expect(result.calls.some((call) => call.name === "cli/worktrees:resolveCreated")).toBe(false);
      expect(mockRunner.execute).not.toHaveBeenCalled();
    });

    itBash("runs the approved script in the new worktree with the three env vars and its own read-only context, then the agent", async () => {
      // Git Bash's `pwd -W` prints C:/a/b; its $PWD would be /tmp/… for the temp folder.
      const script = 'echo "parent=$CONVOY_PARENT_PATH wt=$CONVOY_WORKTREE_PATH branch=$CONVOY_BRANCH cwd=$(pwd -W 2>/dev/null || pwd) context=$CONVOY_THREAD_CONTEXT"; touch .mcp.json';
      const repo = await pendingWorktreeChat({ ...approved(script), threadContext: "setup.context" });
      const result = await repo.run();
      expect(result.failure).toBeUndefined();
      // Both paths native, as the CLI's other paths are (OS-2985).
      const cwd = process.platform === "win32" ? repo.worktreePath.replaceAll("\\", "/") : repo.worktreePath;
      // The script never holds the turn's context, whose git token can push (OS-2688).
      expect(result.output).toContain(`parent=${repo.parent} wt=${repo.worktreePath} branch=${BRANCH} cwd=${cwd} context=setup.context`);
      expect(mockRunner.execute).toHaveBeenCalledWith(repo.worktreePath, expect.any(String), expect.objectContaining({ threadContext: "turn.context" }));
      const notice = result.chunks.find((chunk) => chunk.type === "convoy_notice" && JSON.parse(chunk.data).code === "worktree-setup");
      expect(JSON.parse(notice!.data).message).toBe("Running worktree setup for `packtrain/convoy`…");
      expect(existsSync(join(repo.worktreePath, ".mcp.json"))).toBe(true);
      const gitDir = (await runGit(repo.worktreePath, ["rev-parse", "--absolute-git-dir"])).stdout.trim();
      expect(readFileSync(join(gitDir, "convoy-worktree-setup"), "utf8")).toBe("done 3\n");
      expect((await runGit(repo.worktreePath, ["status", "--porcelain", "--ignored"])).stdout).not.toContain("convoy-worktree-setup");
      expect(mockRunner.execute).toHaveBeenCalledWith(repo.worktreePath, expect.any(String), expect.anything());
    });

    itBash("leaves the worktree pending when the script fails, keeping its output", async () => {
      const repo = await pendingWorktreeChat(approved("echo installing; exit 7"));
      const result = await repo.run();
      expect(result.failure).toBe("Worktree setup for packtrain/convoy exited with code 7. Retry runs it again in the same worktree.");
      expect(result.output).toContain("installing");
      expect(result.chunks.some((chunk) => chunk.type === "convoy_notice" && JSON.parse(chunk.data).code === "script-exit")).toBe(true);
      expect(result.calls.some((call) => call.name === "cli/worktrees:resolveCreated")).toBe(false);
      expect(mockRunner.execute).not.toHaveBeenCalled();
      const gitDir = (await runGit(repo.worktreePath, ["rev-parse", "--absolute-git-dir"])).stdout.trim();
      expect(readFileSync(join(gitDir, "convoy-worktree-setup"), "utf8")).toBe("pending\n");
    });

    itBash("runs again on retry after a failure, and never once the marker is written", async () => {
      const repo = await pendingWorktreeChat(approved('echo run >> "$CONVOY_PARENT_PATH/../runs.txt"; test -f "$CONVOY_PARENT_PATH/../ok"'));
      expect((await repo.run()).failure).toContain("exited with code 1");
      writeFileSync(join(repo.root, "ok"), "");
      expect((await repo.run()).failure).toBeUndefined();
      const third = await repo.run();
      expect(third.failure).toBeUndefined();
      expect(third.chunks.some((chunk) => chunk.type === "convoy_notice" && JSON.parse(chunk.data).code === "worktree-setup")).toBe(false);
      expect(readFileSync(join(repo.root, "runs.txt"), "utf8")).toBe("run\nrun\n");
    });

    it("a Stop during worktree creation keeps the script from starting", async () => {
      const repo = await pendingWorktreeChat(approved('touch "$CONVOY_PARENT_PATH/../ran"'));
      let stop: ((active: boolean) => void) | undefined;
      vi.mocked(mockClient.subscribe).mockImplementation(((fn: unknown, _args: unknown, handlers: { onUpdate: (value: boolean) => void }) => {
        if (getFunctionName(fn as Parameters<typeof getFunctionName>[0]) === "cli/threads/runControl:isClaimActiveForSession") stop = handlers.onUpdate;
        return () => {};
      }) as unknown as ConvoyClient["subscribe"]);
      const result = await repo.run(() => {
        const inner = mockMutation.getMockImplementation()!;
        mockMutation.mockImplementation(async (fn, args) => {
          if (getFunctionName(fn) === "cli/messages:appendRunContent" && args.chunks.some((chunk: ContentChunk) => chunk.data.includes("worktree-create"))) stop?.(false);
          return Reflect.apply(inner, undefined, [fn, args]);
        });
      });
      expect(existsSync(join(repo.root, "ran"))).toBe(false);
      expect(result.calls.some((call) => call.name === "cli/worktrees:resolveCreated")).toBe(false);
    });

    it("never sets up a worktree that Convoy did not create, and says so", async () => {
      const repo = await pendingWorktreeChat(approved('touch "$CONVOY_PARENT_PATH/../ran"'));
      const external = join(repo.root, "made-by-hand");
      await runGit(repo.parent, ["worktree", "add", "-b", BRANCH, external]);
      const result = await repo.run();
      expect(result.failure).toBeUndefined();
      expect(existsSync(join(repo.root, "ran"))).toBe(false);
      const notice = result.chunks.find((chunk) => chunk.type === "convoy_notice" && JSON.parse(chunk.data).code === "worktree-setup-skipped");
      expect(JSON.parse(notice!.data).message).toContain("Convoy did not create it");
      expect(mockRunner.execute).toHaveBeenCalledWith(external, expect.any(String), expect.anything());
    });

    function onSetupOutput(react: () => void, text = "") {
      return () => {
        const inner = mockMutation.getMockImplementation()!;
        mockMutation.mockImplementation(async (fn, args) => {
          if (getFunctionName(fn) === "cli/messages:appendRunContent" && args.chunks.some((chunk: ContentChunk) => chunk.type === "convoy_script_output" && chunk.data.includes(text))) react();
          return Reflect.apply(inner, undefined, [fn, args]);
        });
      };
    }

    itBash("starts no setup script when shutdown lands while the worktree is announced (OS-2985)", async () => {
      const repo = await pendingWorktreeChat(approved('touch "$CONVOY_PARENT_PATH/../ran"'));
      const result = await repo.run(() => {
        const inner = mockMutation.getMockImplementation()!;
        mockMutation.mockImplementation(async (fn, args) => {
          if (getFunctionName(fn) === "cli/messages:appendRunContent" && args.chunks.some((chunk: ContentChunk) => chunk.data.includes("worktree-create"))) void currentHandler?.shutdown();
          return Reflect.apply(inner, undefined, [fn, args]);
        });
      });
      expect(result.failure).toBe("CLI stopped during response generation");
      expect(existsSync(join(repo.root, "ran"))).toBe(false);
    });

    // Shutdown also waits for the script's kill: a foreground CLI exits right after, and Windows' MSYS sweep comes last (OS-2985).
    itBash("reports a CLI shutdown during setup as a shutdown, not a script failure, once the script is gone", async () => {
      const pid = process.platform === "win32" ? "$(cat /proc/$!/winpid)" : "$!";
      const repo = await pendingWorktreeChat(approved(`sleep 30 & echo "pid=${pid}"; wait`));
      const result = await repo.run(onSetupOutput(() => void currentHandler?.shutdown(), "pid="));
      expect(result.failure).toBe("CLI stopped during response generation");
      const child = Number(/pid=(\d+)/.exec(result.output)?.[1]);
      expect(child).toBeGreaterThan(0);
      expect(isRunning(child)).toBe(false);
    });

    itBash("kills the script once its output can no longer reach the thread", async () => {
      // One line, then quiet: the rejection itself must stop the script, not a later chunk (OS-2985).
      const repo = await pendingWorktreeChat(approved('echo first-line; sleep 30; touch "$CONVOY_PARENT_PATH/../ran"'));
      const startedAt = Date.now();
      const result = await repo.run(onSetupOutput(() => {
        throw new ConvexError("Message not claimed by this session");
      }, "first-line"));
      // Well before the 30 s sleep; the run waits for the kill, about 2 s on Windows and more under load.
      expect(Date.now() - startedAt).toBeLessThan(25_000);
      expect(existsSync(join(repo.root, "ran"))).toBe(false);
      expect(result.calls.some((call) => call.name === "cli/worktrees:resolveCreated")).toBe(false);
    });

    itBash("sets up a Workflow Lane's worktree before its first Bash step", async () => {
      const step = makeUserMessage({ scriptRequest: { script: "cat setup-done", timeoutMs: 10_000 } });
      const repo = await pendingWorktreeChat(approved("echo from-setup > setup-done"), [step]);
      const result = await repo.run();
      expect(result.failure).toBeUndefined();
      expect(result.output).toContain("from-setup");
      const complete = result.calls.find((call) => call.name === "cli/messages:complete");
      expect(complete?.args.scriptResult).toMatchObject({ exitCode: 0 });
    });
  });

  // Shutdown aborts only the runners registered so far; a Bash step whose runner comes after must not start (OS-2985).
  it("starts no Bash step when shutdown lands while the pending messages load", async () => {
    const script = makeUserMessage({ scriptRequest: { script: "touch ran", timeoutMs: 60_000 } });
    setQueryResponses({ pendingRuns: [[script], []], continuationIds: [null] });
    const query = mockQuery.getMockImplementation()!;
    mockQuery.mockImplementation(async (fn, args) => {
      const result = await Reflect.apply(query, undefined, [fn, args]);
      // Runs after `handler` below is assigned: the query comes once the chat is enqueued.
      if (getFunctionName(fn) === "cli/messages:listUnprocessedUserMessages") void handler.shutdown();
      return result;
    });
    const scriptRunner: CliRuntimeRunner = { execute: vi.fn(), abort: vi.fn(), shutdown: vi.fn().mockResolvedValue(undefined) };
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId, { createScriptRunner: () => scriptRunner });
    handler.enqueueChat(makePendingChat());
    await waitFor(() => expect(handler.isProcessing()).toBe(false));
    await handler.shutdown();
    expect(scriptRunner.execute).not.toHaveBeenCalled();
  });

  it("defers recovery context for commands, delivers it once, and acknowledges completion", async () => {
    const chat = makePendingChat({ previousWorkingDirectory: "/removed" });
    setQueryResponses({ pendingRuns: [
      [makeUserMessage({ runtimeCommand: true, content: [{ type: "text", data: "/compact", timestamp: 1000 }] })],
      [makeUserMessage()], [makeUserMessage()], [],
    ], continuationIds: ["session", "session", "session"] });
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(chat);
    try {
      await waitFor(() => expect(handler.isProcessing()).toBe(false));
      const runs = vi.mocked(mockRunner.execute).mock.calls;
      expect(runs).toHaveLength(3);
      expect(runs[0][2].workspaceNotice).toBeUndefined();
      expect(runs[1][2].workspaceNotice).toContain("/removed");
      expect(runs[2][2].workspaceNotice).toBeUndefined();
      const completions = mockMutation.mock.calls.filter(([fn]) => getFunctionName(fn) === "cli/messages:complete");
      expect(completions.map(([, args]) => args.workspaceNotice)).toEqual([
        undefined, { previousPath: "/removed", path: chat.workingDirectory }, undefined,
      ]);
    } finally {
      await handler.shutdown();
    }
  });

  it("names this run's reply and session in the attach command, resumed runs included, but not for runtime commands (OS-2091)", async () => {
    setQueryResponses({ pendingRuns: [
      [makeUserMessage({ runtimeCommand: true, content: [{ type: "text", data: "/compact", timestamp: 1000 }] })],
      [makeUserMessage()], [],
    ], continuationIds: ["session", "session"] });
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());
    try {
      await waitFor(() => expect(handler.isProcessing()).toBe(false));
      const runs = vi.mocked(mockRunner.execute).mock.calls;
      expect(runs).toHaveLength(2);
      expect(runs[0][1]).toBe("/compact");
      expect(runs[1][1]).toContain(`convoy threads attach chat_test123 <file...> --message-id msg_assistant_1 --session-id ${sessionId}`);
    } finally {
      await handler.shutdown();
    }
  });

  it("lists a multi-repo folder's repos in each plain run, not in runtime commands, and rescans worktrees after every run", async () => {
    setQueryResponses({ pendingRuns: [
      [makeUserMessage({ runtimeCommand: true, content: [{ type: "text", data: "/compact", timestamp: 1000 }] })],
      [makeUserMessage()], [],
    ], continuationIds: ["session", "session"] });
    const syncRepos = vi.fn(async () => ["old-app", "packages/api"]);
    const syncWorktrees = vi.fn(async () => true);
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId, { syncRepos, syncWorktrees });
    handler.enqueueChat(makePendingChat());
    try {
      await waitFor(() => expect(handler.isProcessing()).toBe(false));
      const runs = vi.mocked(mockRunner.execute).mock.calls;
      expect(runs[0][1]).toBe("/compact");
      expect(runs[1][1]).toContain("This folder contains git repositories: old-app, packages/api.");
      expect(syncRepos).toHaveBeenCalledTimes(1);
      expect(syncRepos).toHaveBeenCalledWith(runs[1][0]);
      expect(syncWorktrees.mock.calls).toEqual([[[runs[0][0]]], [[runs[1][0]]]]);
    } finally {
      await handler.shutdown();
    }
  });

  it("gives a repo thread its project folder: the folder's repos in the prompt and the folder as an extra directory", async () => {
    setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: [null] });
    const syncRepos = vi.fn(async () => ["old-app", "repo"]);
    const chat = makePendingChat({ projectFolder: TEST_ROOT });
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId, { syncRepos });
    handler.enqueueChat(chat);
    try {
      await waitFor(() => expect(handler.isProcessing()).toBe(false));
      const [run] = vi.mocked(mockRunner.execute).mock.calls;
      expect(run[1]).toContain(`You are working in repo, inside the project folder ${TEST_ROOT}, which contains git repositories: old-app, repo. You can read and edit all of them.`);
      expect(run[2].additionalDirectories).toEqual([TEST_ROOT]);
      expect(syncRepos).toHaveBeenCalledWith(TEST_ROOT);
    } finally {
      await handler.shutdown();
    }
  });

  // Closest is the test above; a project run is granted its pull request's repository alone (docs/specs/automations.md#run-as-project).
  it("gives a project run neither its project folder nor its other repositories, though it still reports them", async () => {
    setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: [null] });
    const syncRepos = vi.fn(async () => ["old-app", "repo"]);
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId, { syncRepos, team: true, projectRun: true });
    handler.enqueueChat(makePendingChat({ projectFolder: TEST_ROOT }));
    try {
      await waitFor(() => expect(handler.isProcessing()).toBe(false));
      const [run] = vi.mocked(mockRunner.execute).mock.calls;
      expect(run[1]).not.toContain("git repositories");
      expect(run[2].additionalDirectories).toBeUndefined();
      expect(run[2]).toMatchObject({ team: true, projectRun: true });
      expect(syncRepos).toHaveBeenCalledWith(TEST_ROOT);
    } finally {
      await handler.shutdown();
    }
  });

  // Closest is the override in the next test, which is about workspace recovery; this one checks the run start's commit identity (OS-2688).
  it("sets the App's bot as git's author and committer for a team run, and the worker's own once the deployment stops naming one", async () => {
    setQueryResponses({ pendingRuns: [[makeUserMessage()], [makeUserMessage({ _id: "msg_user_2" as UnprocessedUserMessage["_id"] })], []], continuationIds: [null, null] });
    const bot = { name: "convoy[bot]", email: "1+convoy[bot]@users.noreply.github.com" };
    const mutate = mockMutation.getMockImplementation()!;
    let runs = 0;
    mockMutation.mockImplementation(async (fn, args) => {
      const result = await Reflect.apply(mutate, undefined, [fn, args]);
      // The first run names the bot; the deployment's bot id is gone by the second (CR round 3 #2).
      return getFunctionName(fn) === "cli/messages:startRunResponse" && runs++ === 0 ? { ...result, commitAuthor: bot } : result;
    });
    const keys = ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"] as const;
    const saved = keys.map((key) => [key, process.env[key]] as const);
    process.env.GIT_AUTHOR_NAME = "Space";
    delete process.env.GIT_AUTHOR_EMAIL;
    const seen: Array<Record<string, string | undefined>> = [];
    const execute = vi.mocked(mockRunner.execute).getMockImplementation()!;
    vi.mocked(mockRunner.execute).mockImplementation((...args) => {
      seen.push(Object.fromEntries(keys.map((key) => [key, process.env[key]])));
      return execute(...args);
    });
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId, { team: true });
    handler.enqueueChat(makePendingChat());
    try {
      await waitFor(() => expect(handler.isProcessing()).toBe(false));
      expect(seen).toEqual([
        { GIT_AUTHOR_NAME: bot.name, GIT_AUTHOR_EMAIL: bot.email, GIT_COMMITTER_NAME: bot.name, GIT_COMMITTER_EMAIL: bot.email },
        { GIT_AUTHOR_NAME: "Space", GIT_AUTHOR_EMAIL: undefined, GIT_COMMITTER_NAME: saved[2][1], GIT_COMMITTER_EMAIL: saved[3][1] },
      ]);
    } finally {
      await handler.shutdown();
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("moves a thread whose repo is gone to its folder, with a notice", async () => {
    const chat = makePendingChat({ workingDirectory: join(TEST_ROOT, "gone-app"), projectFolder: TEST_ROOT });
    setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: [null] });
    const order: string[] = [];
    const syncRepos = vi.fn(async (_folder: string, options?: { published?: boolean }) => {
      order.push(options?.published ? "sync-published" : "sync");
      return ["old-app"];
    });
    const mutate = mockMutation.getMockImplementation()!;
    mockMutation.mockImplementation(async (fn, args) => {
      const result = await Reflect.apply(mutate, undefined, [fn, args]);
      if (getFunctionName(fn) !== "cli/messages:startRunResponse") return result;
      order.push("start");
      return { ...result, workspace: { pathId: "folder", path: TEST_ROOT, previousPath: chat.workingDirectory, repoRemoved: true } };
    });
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId, { syncRepos });
    handler.enqueueChat(chat);
    try {
      await waitFor(() => expect(handler.isProcessing()).toBe(false));
      // A deleted repo is synced away before the run starts, so the server can move the thread.
      expect(order.slice(0, 2)).toEqual(["sync-published", "start"]);
      expect(mockRunner.execute).toHaveBeenCalledWith(TEST_ROOT, expect.any(String), expect.anything());
      const notices = mockMutation.mock.calls
        .filter(([fn]) => getFunctionName(fn) === "cli/messages:appendRunContent")
        .flatMap(([, args]) => args.chunks as { type: string; data: string }[])
        .filter((chunk) => chunk.type === "convoy_notice")
        .map((chunk) => JSON.parse(chunk.data));
      expect(notices).toContainEqual(expect.objectContaining({
        code: "workspace-recovered", change: "folder", previousPath: chat.workingDirectory, path: TEST_ROOT,
      }));
    } finally {
      await handler.shutdown();
    }
  });

  // Closest is the one above, whose repo is gone and not replaced (CR OS-3358 round 3 #5).
  it.each([undefined, { parentPathId: "api", branch: "new-feature", status: "pending" as const }, { parentPathId: "api", branch: "old-feature", status: "created" as const }])("never runs in a repo that became a link to another folder, nor adds a worktree to it (%o)", async (worktree) => {
    const [folder, elsewhere] = ["linked-project", "elsewhere"].map((name) => join(TEST_ROOT, `${name}-${worktree?.status}`));
    mkdirSync(folder); mkdirSync(elsewhere); symlinkSync(elsewhere, join(folder, "api"), "junction");
    const chat = makePendingChat({ workingDirectory: join(folder, "api"), projectFolder: folder, ...(worktree && { worktree: { ...worktree, parentPath: join(folder, "api") } }) });
    if (worktree?.status === "created") chat.workingDirectory = TEST_ROOT;
    setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: [null] });
    // The server still has the repo, because the scan didn't reach it.
    const syncRepos = vi.fn(async () => { throw new Error("offline"); });
    const mutate = mockMutation.getMockImplementation()!;
    mockMutation.mockImplementation(async (fn, args) => {
      const result = await Reflect.apply(mutate, undefined, [fn, args]);
      return getFunctionName(fn) === "cli/messages:startRunResponse" ? { ...result, workspace: { pathId: "api", path: chat.workingDirectory, projectFolder: folder, worktree: chat.worktree } } : result;
    });
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId, { syncRepos });
    handler.enqueueChat(chat);
    try {
      await waitFor(() => expect(handler.isProcessing()).toBe(false));
      expect(syncRepos).toHaveBeenCalledWith(folder, { published: true });
      expect(mockRunner.execute).not.toHaveBeenCalled();
      expect(mockMutation.mock.calls.filter(([fn]) => getFunctionName(fn) === "cli/messages:fail").map(([, args]) => args.errorMessage)).toEqual([expect.stringContaining("is a link")]);
    } finally { await handler.shutdown(); }
  });

  it("reports a missing parent before attempting pending worktree creation", async () => {
    const chat = makePendingChat({ workingDirectory: join(TEST_ROOT, "missing"), worktree: {
      parentPathId: "parent", branch: "new-feature", status: "pending",
    } });
    setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: [null] });
    const query = mockQuery.getMockImplementation()!;
    mockQuery.mockImplementation((fn, args) => getFunctionName(fn) === "cli/worktrees:getExecutionWorkspace"
      ? { pathId: chat.pathId, path: chat.workingDirectory, worktree: chat.worktree }
      : Reflect.apply(query, undefined, [fn, args]));
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(chat);
    try {
      await waitFor(() => expect(handler.isProcessing()).toBe(false));
      expect(mockRunner.execute).not.toHaveBeenCalled();
      const failure = mockMutation.mock.calls.find(([, args]) => "errorMessage" in args);
      expect(failure?.[1].errorMessage).toContain(`Working directory no longer exists: ${chat.workingDirectory}`);
    } finally {
      await handler.shutdown();
    }
  });

  it("processes a pending chat with all unprocessed user messages in one run", async () => {
    const msg1 = makeUserMessage({
      _id: "msg_user_1" as UnprocessedUserMessage["_id"],
      content: [{ type: "text", data: "first", timestamp: 1000 }],
      createdAt: 1000,
    });
    const msg2 = makeUserMessage({
      _id: "msg_user_2" as UnprocessedUserMessage["_id"],
      content: [{ type: "text", data: "second", timestamp: 2000 }],
      createdAt: 2000,
    });

    setQueryResponses({
      pendingRuns: [[msg1, msg2], []],
      continuationIds: ["session-prev"],
    });

    mockMutation.mockImplementation(async (_fn, args) => {
      if ("leaseMs" in args && "threadId" in args && "sessionId" in args) {
        return true;
      }
      if ("userMessageIds" in args) {
        return {
          assistantMessageId: "msg_assistant_1",
          runId: "run_1",
          resolvedCliModel: "claude-opus-4-6",
        };
      }
      return null;
    });

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());

    await waitFor(() => {
      expect(mockMutation).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          userMessageIds: [msg1._id, msg2._id],
        })
      );
    });

    await waitFor(() => {
      expect(mockMutation).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          messageId: "msg_assistant_1",
          sessionId,
          cliContext: { continuationId: "session-new", interruptedContextIncluded: true },
        })
      );
    });

    expect(mockRunner.execute).toHaveBeenCalledTimes(1);
    expect(mockRunner.execute).toHaveBeenCalledWith(
      join(TEST_ROOT, "repo"),
      expect.stringContaining("first"),
      expect.objectContaining({
        cliType: "claude-code",
        continuationId: "session-prev",
        requireContinuation: true,
      })
    );
    expect(mockRunner.execute).toHaveBeenCalledWith(
      join(TEST_ROOT, "repo"),
      expect.stringContaining("second"),
      expect.objectContaining({ cliType: "claude-code" })
    );

    expect(mockMutation).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ threadId: "chat_test123", sessionId })
    );
  });

  it("looks up continuation before starting the next assistant run", async () => {
    const msg1 = makeUserMessage();
    let runStarted = false;
    let nonSessionThreadQueryCount = 0;

    mockQuery.mockImplementation(async (_fn, args) => {
      if (args && "threadId" in args && "sessionId" in args) {
        return true;
      }

      nonSessionThreadQueryCount += 1;
      if (nonSessionThreadQueryCount === 1) {
        return [msg1];
      }
      if (nonSessionThreadQueryCount === 2) {
        return runStarted ? null : { continuationId: "session-prev" };
      }
      return [];
    });

    mockMutation.mockImplementation(async (_fn, args) => {
      if ("leaseMs" in args && "threadId" in args && "sessionId" in args) {
        return true;
      }
      if ("userMessageIds" in args) {
        runStarted = true;
        return {
          assistantMessageId: "msg_assistant_1",
          runId: "run_1",
        };
      }
      return null;
    });

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());

    await waitFor(() => {
      expect(mockRunner.execute).toHaveBeenCalledWith(
        join(TEST_ROOT, "repo"),
        expect.any(String),
        expect.objectContaining({
          continuationId: "session-prev",
          requireContinuation: true,
        })
      );
    });
  });

  it("reports the execution branch snapshot when a run starts (OS-1247)", async () => {
    const msg1 = makeUserMessage();
    setQueryResponses({ pendingRuns: [[msg1], []], continuationIds: [null] });

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());

    await waitFor(() => {
      expect(mockMutation).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          threadId: "chat_test123",
          sessionId,
          branch: "feat/test",
        })
      );
    });
  });

  // Unlike shutdown, memory pressure must retain pending work, then retry without a new subscription update.
  it("pauses claims under memory pressure and resumes only still-pending chats", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let pressure = 4;
    const memoryPressureLevel = vi.fn(() => pressure);
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId, { memoryPressureLevel });
    try {
      const chat = makePendingChat();
      const canceled = makePendingChat({ _id: "canceled" as PendingChat["_id"] });
      handler.syncPendingChats([chat, canceled]);
      expect(memoryPressureLevel).toHaveBeenCalledOnce();
      handler.syncPendingChats([chat]);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(warn).toHaveBeenCalledOnce();
      expect(mockMutation.mock.calls.some(([, args]) => "leaseMs" in args)).toBe(false);
      expect(mockMutation).toHaveBeenCalledWith(api.cli.sessions.updateMemoryPressureByKey, { sessionId, pressure: "critical" });
      pressure = 2;
      await vi.advanceTimersByTimeAsync(5000);
      expect(mockMutation).toHaveBeenCalledWith(api.cli.sessions.updateMemoryPressureByKey, { sessionId, pressure: "warning" });
      expect(mockMutation.mock.calls.some(([, args]) => "leaseMs" in args)).toBe(true);
      pressure = 1;
      await vi.advanceTimersByTimeAsync(5000);
      expect(mockMutation).toHaveBeenCalledWith(api.cli.sessions.updateMemoryPressureByKey, { sessionId, pressure: null });
      expect(mockMutation.mock.calls.filter(([, args]) => "leaseMs" in args).map(([, args]) => args.threadId)).toEqual([chat._id]);
    } finally {
      vi.useRealTimers();
      await handler.shutdown();
    }
  });

  // Closest is "pauses claims under memory pressure" and "drains an outstanding claim": here the service gives the runs.
  it("with permits a thread runs only once it is given a run, one turn each, and waits in line again for the next (OS-3392)", async () => {
    const a = makePendingChat({ _id: "a" as PendingChat["_id"] }), b = makePendingChat({ _id: "b" as PendingChat["_id"] });
    const message = (id: string, thread: PendingChat) => makeUserMessage({ _id: id as UnprocessedUserMessage["_id"], threadId: thread._id as UnprocessedUserMessage["threadId"] });
    const pending = new Map([["a", [message("a1", a), message("a2", a)]], ["b", [message("b1", b)]]]);
    let whilePreparing: (() => void) | undefined;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    mockQuery.mockImplementation(async (fn, args) => getFunctionName(fn) === getFunctionName(api.cli.messages.getResumeHandleForThread) ? (whilePreparing?.(), null) : getFunctionName(fn) === getFunctionName(api.cli.messages.listUnprocessedUserMessages) ? pending.get(args.threadId)!.slice(0, 1) : "sessionId" in args ? true : null);
    mockMutation.mockImplementation(async (_fn, args) => {
      if ("leaseMs" in args) return true;
      if ("userMessageIds" in args) { pending.get(args.threadId)!.shift(); return { assistantMessageId: "answer", runId: "run" }; }
      return null;
    });
    const events: string[] = [];
    enableConnectEvents(line => { const { event, phase, threadId } = JSON.parse(line); if (event === "permit" || phase === "streaming") events.push(threadId ?? phase); });
    let pressure = 1;
    const permits = new RunPermits();
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId, { permits, maxConcurrentChats: 1, memoryPressureLevel: () => pressure });
    const seen = async (...expected: string[]) => { await vi.waitFor(() => expect(events).toHaveLength(expected.length)); expect(events.splice(0)).toEqual(expected); };
    try {
      handler.enqueueChat(a); handler.enqueueChat(b);
      await seen("ask", "ask");
      permits.grant();
      await seen("a", "return", "ask");
      permits.grant();
      await seen("b", "return");
      // Memory got critical, or the drain byte came, after the service gave it.
      vi.spyOn(console, "warn").mockImplementation(() => {});
      pressure = 4; permits.grant();
      await seen("return");
      pressure = 1; await vi.advanceTimersByTimeAsync(5000);
      await seen("ask");
      // Critical only once the turn is prepared: it waits too (CR round 1 #12).
      whilePreparing = () => { pressure = 4; };
      permits.grant();
      await seen("return");
      whilePreparing = undefined; pressure = 1; await vi.advanceTimersByTimeAsync(5000);
      await seen("ask");
      permits.grant();
      await seen("a", "return");
      handler.enqueueChat(b);
      await seen("ask");
      await handler.drain();
      permits.grant();
      await seen("return");
      expect(mockRunner.execute).toHaveBeenCalledTimes(3);
    } finally { vi.useRealTimers(); disableConnectEvents(); await handler.shutdown(); }
  });

  // Closest is the one above, whose release is answered (CR OS-3392 round 3 #3, #8).
  it("gives its run back once its assistant is gone, though Convoy never confirms the release; a batch reads the memory once", async () => {
    let release = () => {};
    mockMutation.mockImplementation((fn) => getFunctionName(fn) === getFunctionName(api.cli.threads.runControl.releaseClaim) ? new Promise<void>((resolve) => { release = resolve; }) : Promise.resolve(true));
    setQueryResponses({ pendingRuns: [[]] });
    const events: string[] = [];
    enableConnectEvents(line => { const { event, phase } = JSON.parse(line); events.push(`${event} ${phase}`); });
    const permits = new RunPermits(), memoryPressureLevel = vi.fn(() => 1);
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId, { permits, memoryPressureLevel });
    try {
      const chat = makePendingChat();
      handler.syncPendingChats([chat, ...Array.from({ length: 9 }, (_, n) => makePendingChat({ _id: `t${n}` as PendingChat["_id"] }))]);
      expect([events.splice(0).length, memoryPressureLevel.mock.calls.length]).toEqual([10, 1]);
      // Canceled while they wait: the service must not read them as queued (CR OS-3156 #7).
      handler.syncPendingChats([chat]);
      expect(events.splice(0)).toEqual(Array(9).fill("permit withdraw"));
      permits.grant();
      await vi.waitFor(() => expect(events).toEqual(["thread claimed", "thread released", "permit return"]));
      // Its claim may still stand, so the same thread waits.
      handler.enqueueChat(chat);
      expect(events).toHaveLength(3);
      release();
      await vi.waitFor(() => expect(events.slice(3)).toEqual(["permit ask"]));
      // Canceled while its run is on the way: the service counts that request twice, so the next one asks twice (CR OS-3156 second merge #9).
      handler.syncPendingChats([]);
      permits.grant();
      handler.enqueueChat(makePendingChat({ _id: "next" as PendingChat["_id"] }));
      expect(events.slice(4)).toEqual(["permit withdraw", "permit return", "permit ask", "permit ask"]);
    } finally { release(); disableConnectEvents(); await handler.shutdown(); }
  });

  it("skips a chat when claim fails", async () => {
    mockMutation.mockImplementationOnce(async () => false);

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());

    await waitFor(() => {
      expect(mockMutation).toHaveBeenCalledTimes(1);
    });

    expect(mockQuery).not.toHaveBeenCalled();
    expect(mockRunner.execute).not.toHaveBeenCalled();
  });

  it("processes new user messages arriving during generation in the next loop iteration", async () => {
    const msg1 = makeUserMessage({ _id: "msg_user_1" as UnprocessedUserMessage["_id"] });
    const msg2 = makeUserMessage({ _id: "msg_user_2" as UnprocessedUserMessage["_id"] });

    setQueryResponses({
      pendingRuns: [[msg1], [msg2], []],
      continuationIds: [null, "session-1"],
    });

    let runCounter = 0;
    mockMutation.mockImplementation(async (_fn, args) => {
      if ("leaseMs" in args && "threadId" in args && "sessionId" in args) {
        return true;
      }
      if ("userMessageIds" in args) {
        runCounter += 1;
        return {
          assistantMessageId: `msg_assistant_${runCounter}`,
          runId: `run_${runCounter}`,
        };
      }
      return null;
    });

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());

    await waitFor(() => {
      expect(mockRunner.execute).toHaveBeenCalledTimes(2);
    });

    const startRunCalls = mockMutation.mock.calls.filter(
      ([, args]) => args && "userMessageIds" in args
    );
    expect(startRunCalls).toHaveLength(2);
  });

  // The setup-script output failure test uses a separate buffer. This runner stays quiet after one chunk.
  it("aborts a quiet runtime on append failure and closes its iterator", async () => {
    setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: [null] });
    const mutate = mockMutation.getMockImplementation()!;
    mockMutation.mockImplementation(async (fn, args) => {
      if (getFunctionName(fn) === "cli/messages:appendRunContent") throw new ConvexError("append refused");
      return Reflect.apply(mutate, undefined, [fn, args]);
    });
    const closed = vi.fn();
    const quiet = createDeferred();
    vi.mocked(mockRunner.abort).mockImplementation(quiet.resolve);
    vi.mocked(mockRunner.execute).mockImplementationOnce(async function* () {
      try {
        yield { type: "assistant", data: "first" };
        await quiet.promise;
        return {};
      } finally {
        closed();
      }
    });
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());
    try {
      await waitFor(() => expect(mockRunner.abort).toHaveBeenCalled(), { timeout: 1500 });
      expect(closed).toHaveBeenCalledOnce();
      await waitFor(() => expect(mockMutation.mock.calls.some(([, args]) => args.errorMessage === "append refused")).toBe(true));
    } finally {
      quiet.resolve();
      await handler.shutdown();
    }
  });

  it("marks failed run and continues with later pending messages", async () => {
    const msg1 = makeUserMessage({ _id: "msg_user_1" as UnprocessedUserMessage["_id"] });
    const msg2 = makeUserMessage({ _id: "msg_user_2" as UnprocessedUserMessage["_id"] });

    setQueryResponses({
      pendingRuns: [[msg1], [msg2], []],
      continuationIds: [null, null],
    });

    let executeCall = 0;
    (mockRunner.execute as ReturnType<typeof vi.fn>).mockImplementation(
      async function* () {
        executeCall += 1;
        if (executeCall === 1) {
          throw new Error("runner boom");
        }
        yield { type: "assistant", data: "ok" };
        return { continuationId: "session-after-retry" };
      }
    );

    let runCounter = 0;
    mockMutation.mockImplementation(async (_fn, args) => {
      if ("leaseMs" in args && "threadId" in args && "sessionId" in args) {
        return true;
      }
      if ("userMessageIds" in args) {
        runCounter += 1;
        return {
          assistantMessageId: `msg_assistant_${runCounter}`,
          runId: `run_${runCounter}`,
        };
      }
      return null;
    });

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());

    await waitFor(() => {
      expect(mockRunner.execute).toHaveBeenCalledTimes(2);
    });

    expect(mockMutation).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        messageId: "msg_assistant_1",
        errorMessage: "runner boom",
      })
    );

    expect(mockMutation).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        messageId: "msg_assistant_2",
        sessionId,
        cliContext: { continuationId: "session-after-retry", interruptedContextIncluded: true },
      })
    );
  });

  it("marks run as failed when runner rejects missing continuation id", async () => {
    const msg1 = makeUserMessage();
    setQueryResponses({
      pendingRuns: [[msg1], []],
      continuationIds: ["session-prev"],
    });

    (mockRunner.execute as ReturnType<typeof vi.fn>).mockImplementation(
      // eslint-disable-next-line require-yield
      async function* (_workingDirectory, _prompt, options) {
        if (options.requireContinuation) {
          throw new Error(
            "Claude run completed without session_id/sessionId in stream-json output"
          );
        }
        return {} satisfies RunnerExecutionResult;
      }
    );

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());

    await waitFor(() => {
      expect(mockMutation).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          messageId: "msg_assistant_1",
          errorMessage: "Claude run completed without session_id/sessionId in stream-json output",
        })
      );
    });
  });

  it("persists the observed continuation when the runner fails after starting", async () => {
    const msg1 = makeUserMessage();
    setQueryResponses({
      pendingRuns: [[msg1], []],
      continuationIds: ["session-prev"],
    });

    (mockRunner.execute as ReturnType<typeof vi.fn>).mockImplementation(
      async function* () {
        // TypeScript needs at least one yield to keep this typed as an async generator.
        // eslint-disable-next-line no-constant-condition
        if (false) {
          yield { type: "assistant", data: "unreachable" };
        }
        throw new RunnerExecutionError("runner boom", {
          continuationId: "session-failed",
          turnId: "turn-9",
          failure: { reason: "usageLimit", resetsAt: 1_800_000_000_000 },
          diagnostics: "reason=sdk_error stderrTail=boom",
        });
      }
    );

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());

    await waitFor(() => {
      expect(mockMutation).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          messageId: "msg_assistant_1",
          errorMessage: "runner boom",
          cliContext: { continuationId: "session-failed", turnId: "turn-9" },
          failure: { reason: "usageLimit", resetsAt: 1_800_000_000_000 },
          diagnostics: "reason=sdk_error stderrTail=boom",
        })
      );
    });
  });

  // Closest is "persists the observed continuation…" above, but its runner fails before any output.
  it("sends the closing output before failing a run while an append is in flight (OS-3224)", async () => {
    setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: [null] });
    const mutate = mockMutation.getMockImplementation()!;
    const inFlight = createDeferred();
    let appends = 0;
    mockMutation.mockImplementation(async (fn, args) => {
      if (isSameFunction(fn, api.cli.messages.appendRunContent) && ++appends === 1) await inFlight.promise;
      return Reflect.apply(mutate, undefined, [fn, args]);
    });
    (mockRunner.execute as ReturnType<typeof vi.fn>).mockImplementation(async function* () {
      yield { type: "assistant", data: "first" };
      yield { type: "assistant", data: "closing segment" };
      throw new Error("provider boom");
    });

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());
    // The failure path checks the claim first; `fail` must still wait for the upload.
    await waitFor(() => expect(calledNames(mockQuery)).toContain("cli/threads/runControl:isClaimActiveForSession"));
    expect(calledNames(mockMutation)).not.toContain("cli/messages:fail");
    inFlight.resolve();
    await waitFor(() => expect(handler.isProcessing()).toBe(false));

    const names = mockMutation.mock.calls.map(([fn]) => getFunctionName(fn));
    expect(appendedData()).toEqual(["first", "closing segment"]);
    expect(names.lastIndexOf("cli/messages:appendRunContent")).toBeLessThan(names.indexOf("cli/messages:fail"));
  });

  it.each([
    // The upload fails while the failure path drains it.
    ["drains", false],
    // The upload had already failed when the provider error came.
    ["already failed", true],
  ] as const)("names a failed last upload next to the provider error when it %s (OS-3224)", async (_case, failsFirst) => {
    setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: [null] });
    const mutate = mockMutation.getMockImplementation()!;
    const refused = createDeferred();
    mockMutation.mockImplementation(async (fn, args) => {
      if (isSameFunction(fn, api.cli.messages.appendRunContent)) {
        refused.resolve();
        throw new ConvexError("append refused");
      }
      return Reflect.apply(mutate, undefined, [fn, args]);
    });
    (mockRunner.execute as ReturnType<typeof vi.fn>).mockImplementation(async function* () {
      if (failsFirst) {
        // An urgent chunk goes out at once; the runner fails only after it is refused.
        yield { type: "assistant", data: "sent" };
        await refused.promise;
      } else {
        yield textDelta("unsent");
      }
      throw new Error("provider boom");
    });

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());
    await waitFor(() => expect(handler.isProcessing()).toBe(false));

    expect(mockMutation).toHaveBeenCalledWith(api.cli.messages.fail, expect.objectContaining({
      errorMessage: "provider boom (the reply's last output was not saved: append refused)",
    }));
  });

  // Closest is the multi-repo `complete` fallback below; this is the same guard on `fail` (OS-2662).
  const EXTRA_FIELD = (field: string) => `[CONVEX M(cli/messages:fail)] Server Error\nArgumentValidationError: Object contains extra field \`${field}\` that is not in the validator.`;
  // A pre-0.193.0 server names one extra field per rejection; a pre-0.216.0 one knows `failure` but only `usageLimit`.
  const PRE_FAILURE = (args: Record<string, unknown>) => (["diagnostics", "failure"] as const).find((field) => args[field]);
  const USAGE_LIMIT_ONLY = (args: Record<string, unknown>) => args.diagnostics ? "diagnostics"
    : (args.failure as { reason?: string } | undefined)?.reason === "apiError" ? "reason" : undefined;
  it.each([
    ["a pre-failure server, usage limit with diagnostics", PRE_FAILURE, { reason: "usageLimit" as const }, "reason=result_success", 3],
    ["a usage-limit-only server, API error with diagnostics", USAGE_LIMIT_ONLY, { reason: "apiError" as const }, "reason=result_success", 3],
    // Codex sends no diagnostics.
    ["a usage-limit-only server, API error alone", USAGE_LIMIT_ONLY, { reason: "apiError" as const }, undefined, 2],
  ])("still fails the run on %s, dropping only what the server rejects", async (_case, rejects, failure, diagnostics, attempts) => {
    setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: [null] });
    (mockRunner.execute as ReturnType<typeof vi.fn>).mockImplementation(async function* () {
      // eslint-disable-next-line no-constant-condition
      if (false) yield { type: "assistant", data: "unreachable" };
      throw new RunnerExecutionError("limit", { failure, diagnostics });
    });
    const fallback = mockMutation.getMockImplementation() as (fn: unknown, args: unknown) => Promise<unknown>;
    mockMutation.mockImplementation(async (fn, args) => {
      const rejected = getFunctionName(fn) === "cli/messages:fail" ? rejects(args) : undefined;
      if (rejected === "reason") {
        throw new Error("[CONVEX M(cli/messages:fail)] Server Error\nArgumentValidationError: Value does not match validator.\nPath: .failure.reason\nValue: \"apiError\"");
      }
      if (rejected) throw new Error(EXTRA_FIELD(rejected));
      return fallback(fn, args);
    });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());

    const fails = () => mockMutation.mock.calls.filter(([fn]) => getFunctionName(fn) === "cli/messages:fail");
    try {
      await waitFor(() => expect(fails()).toHaveLength(attempts));
      // A diagnostics rejection keeps the failure for a server that knows it.
      if (diagnostics) expect(fails()[1][1]).toMatchObject({ failure, diagnostics: undefined });
      expect(fails().at(-1)![1]).toMatchObject({ errorMessage: "limit", failure: undefined, diagnostics: undefined });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("can't schedule a continuation"));
    } finally {
      warn.mockRestore();
    }
  });

  // Not in the table above: a pre-0.238.0 server keeps the failure, so nothing warns.
  it("resends a usage limit without `scope` and `limitResetsAt` to a server that rejects them, keeping the continuation (OS-2974)", async () => {
    setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: [null] });
    (mockRunner.execute as ReturnType<typeof vi.fn>).mockImplementation(async function* () {
      // eslint-disable-next-line no-constant-condition
      if (false) yield { type: "assistant", data: "unreachable" };
      throw new RunnerExecutionError("limit", { failure: { reason: "usageLimit", resetsAt: 1_800_000_000_000, limitResetsAt: 1_700_000_000_000, scope: "account" } });
    });
    const fallback = mockMutation.getMockImplementation() as (fn: unknown, args: unknown) => Promise<unknown>;
    mockMutation.mockImplementation(async (fn, args) => {
      const failure = (args as { failure?: { scope?: string; limitResetsAt?: number } }).failure;
      // The server names the first field it rejects; both are dropped together.
      if (getFunctionName(fn) === "cli/messages:fail" && (failure?.scope || failure?.limitResetsAt)) throw new Error(`${EXTRA_FIELD("limitResetsAt")}\nPath: .failure`);
      return fallback(fn, args);
    });

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());

    const fails = () => mockMutation.mock.calls.filter(([fn]) => getFunctionName(fn) === "cli/messages:fail");
    await vi.waitFor(() => expect(fails()).toHaveLength(2));
    expect(fails()[1][1]).toMatchObject({ failure: { reason: "usageLimit", resetsAt: 1_800_000_000_000 } });
    expect((fails()[1][1] as { failure: object }).failure).not.toHaveProperty("scope");
    expect((fails()[1][1] as { failure: object }).failure).not.toHaveProperty("limitResetsAt");
  });

  it("reports each repo's branch and PR in a multi-repo folder (OS-2523)", async () => {
    const folder = join(TEST_ROOT, "multi");
    setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: [null] });
    const repos = [{ repo: "new-app", branch: "feat/x" }, { repo: "old-app", branch: "main" }];
    vi.mocked(readRepoBranches).mockResolvedValue(repos);
    const pullRequest = {
      provider: "github" as const, number: 3, title: "T", url: "https://github.com/acme/new-app/pull/3",
      state: "open" as const, headBranch: "feat/x", baseBranch: "main", capturedAt: 1,
    };
    vi.mocked(lookupRepoPullRequests).mockResolvedValue([{ repo: "new-app", pullRequest }]);
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat({ workingDirectory: folder }));
    const reports = (name: string) => mockMutation.mock.calls.filter(([fn]) => getFunctionName(fn) === `cli/threads/runControl:${name}`).map(([, args]) => args);
    try {
      await waitFor(() => expect(reports("reportPullRequest")).toHaveLength(1));
      // At run start and after the run.
      expect(reports("reportExecutionBranch")).toEqual([
        expect.objectContaining({ repos, path: folder }),
        expect.objectContaining({ repos, path: folder }),
      ]);
      expect(reports("reportExecutionBranch")[0]).not.toHaveProperty("branch");
      expect(reports("reportPullRequest")[0]).toMatchObject({ repos: [{ repo: "new-app", pullRequest }], path: folder });
      const paths = [join(folder, "new-app"), join(folder, "old-app")];
      expect(readRepoBranches).toHaveBeenCalledWith(folder, paths);
      expect(lookupRepoPullRequests).toHaveBeenCalledWith(folder, paths);
    } finally {
      await handler.shutdown();
      vi.mocked(readRepoBranches).mockReset();
      vi.mocked(lookupRepoPullRequests).mockReset();
    }
  });

  it("completes without the multi-repo summary when an older backend rejects its fields", async () => {
    setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: [null] });
    vi.mocked(captureRunBaseline).mockResolvedValueOnce({ kind: "folder", repos: [] });
    vi.mocked(captureRunChanges).mockResolvedValueOnce({
      preRef: "pre", postRef: "post", files: [{ path: "a.ts", kind: "added", additions: 1, deletions: 0, repo: "app" }], repos: [{ path: "app" }],
    });
    const fallback = mockMutation.getMockImplementation() as (fn: unknown, args: unknown) => Promise<unknown>;
    mockMutation.mockImplementation(async (fn, args) => {
      if (getFunctionName(fn) === "cli/messages:complete" && args.diffSummary) {
        throw new Error("[CONVEX M(cli/messages:complete)] Server Error\nArgumentValidationError: Object contains extra field `repos` that is not in the validator.");
      }
      return fallback(fn, args);
    });

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());

    const completions = () => mockMutation.mock.calls.filter(([fn]) => getFunctionName(fn) === "cli/messages:complete");
    await waitFor(() => expect(completions()).toHaveLength(2));
    expect(completions()[1][1].diffSummary).toBeUndefined();
    expect(mockMutation.mock.calls.some(([fn]) => getFunctionName(fn) === "cli/messages:fail")).toBe(false);
  });

  it("branches a Codex fork through the recorded turn and stores the new turn id (OS-2073)", async () => {
    setQueryResponses({
      pendingRuns: [[makeUserMessage()], []],
      continuationIds: [{ continuationId: "t-parent", forkTurnId: "turn-7" }],
    });
    (mockRunner.execute as ReturnType<typeof vi.fn>).mockImplementation(async function* () {
      yield { type: "assistant", data: "chunk-1" };
      return { continuationId: "t-fork", turnId: "turn-1" } satisfies RunnerExecutionResult;
    });

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat({ cliType: "codex" }));

    const completeCall = () => mockMutation.mock.calls.find(([fn]) => getFunctionName(fn) === "cli/messages:complete");
    await waitFor(() => expect(completeCall()).toBeDefined());
    expect(completeCall()![1].cliContext).toMatchObject({ continuationId: "t-fork", turnId: "turn-1" });
    expect(mockRunner.execute).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      expect.objectContaining({ continuationId: "t-parent", forkTurnId: "turn-7", requireContinuation: true })
    );
  });

  it("routes a script request to the script runner and completes with its result (OS-1886)", async () => {
    const script = makeUserMessage({ scriptRequest: { script: "pnpm lint", timeoutMs: 60_000 } });
    setQueryResponses({ pendingRuns: [[script], []], continuationIds: [null] });
    const scriptRunner: CliRuntimeRunner = {
      execute: vi.fn().mockImplementation(async function* () {
        yield { type: "convoy_script_output", data: "ok\n" };
        return { scriptResult: { exitCode: 0, timedOut: false, outputTail: "ok\n" } } satisfies RunnerExecutionResult;
      }),
      abort: vi.fn(),
      shutdown: vi.fn().mockResolvedValue(undefined),
    };

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId, { createScriptRunner: () => scriptRunner });
    handler.enqueueChat(makePendingChat());

    await waitFor(() => {
      expect(mockMutation).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ messageId: "msg_assistant_1", scriptResult: { exitCode: 0, timedOut: false, outputTail: "ok\n" } })
      );
    });
    expect(scriptRunner.execute).toHaveBeenCalledWith(
      join(TEST_ROOT, "repo"),
      "pnpm lint",
      expect.objectContaining({ scriptRequest: { script: "pnpm lint", timeoutMs: 60_000 } })
    );
    expect(mockRunner.execute).not.toHaveBeenCalled();
  });

  it("creates a script runner per script run and shuts it down afterwards (OS-1886)", async () => {
    const first = makeUserMessage({ _id: "msg_1" as UnprocessedUserMessage["_id"], scriptRequest: { script: "pnpm lint", timeoutMs: 60_000 } });
    const second = makeUserMessage({ _id: "msg_2" as UnprocessedUserMessage["_id"], scriptRequest: { script: "pnpm test", timeoutMs: 60_000 } });
    setQueryResponses({ pendingRuns: [[first], [second], []], continuationIds: [null, null] });
    const runners: CliRuntimeRunner[] = [];
    const createScriptRunner = vi.fn(() => {
      const runner: CliRuntimeRunner = {
        execute: vi.fn().mockImplementation(async function* () {
          yield { type: "convoy_script_output", data: "ok\n" };
          return { scriptResult: { exitCode: 0, timedOut: false, outputTail: "ok\n" } } satisfies RunnerExecutionResult;
        }),
        abort: vi.fn(),
        shutdown: vi.fn().mockResolvedValue(undefined),
      };
      runners.push(runner);
      return runner;
    });

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId, { createScriptRunner });
    handler.enqueueChat(makePendingChat());

    await waitFor(() => {
      const released = mockMutation.mock.calls.some(
        ([fn]) => getFunctionName(fn) === getFunctionName(api.cli.threads.runControl.releaseClaim)
      );
      expect(released).toBe(true);
    });
    expect(createScriptRunner).toHaveBeenCalledTimes(2);
    for (const runner of runners) {
      expect(runner.execute).toHaveBeenCalledTimes(1);
      expect(runner.shutdown).toHaveBeenCalledTimes(1);
    }
  });

  // Closest is the one below, whose release succeeds.
  it("reports a thread as released when the release call fails, so its supervisor stops counting it (OS-3357)", async () => {
    const lines: string[] = [];
    enableConnectEvents((line) => { lines.push(line); });
    try {
      mockMutation.mockImplementation(async (fn: never) => {
        if (getFunctionName(fn) === getFunctionName(api.cli.threads.runControl.releaseClaim)) throw new Error("server error");
        return true;
      });
      setQueryResponses({ pendingRuns: [[]] });
      createMessageHandler(() => mockRunner, mockClient, sessionId).enqueueChat(makePendingChat());
      let gone = () => {};
      vi.mocked(mockRunner.shutdown).mockImplementation(() => new Promise((resolve) => { gone = resolve; }));
      await waitFor(() => expect(lines.join("")).toContain('"claimed"'));
      // Not before its assistant is gone (CR OS-3392 round 2 #4).
      await waitFor(() => expect(mockRunner.shutdown).toHaveBeenCalled());
      expect(lines.join("")).not.toContain('"released"');
      gone();
      await waitFor(() => expect(lines.join("")).toContain('"released"'));
    } finally { disableConnectEvents(); }
  });

  it("fails an undetected project runtime and releases its claim without breaking dispatch", async () => {
    const { createRunnerForCliType } = await import("../runtimes/registry.js");
    vi.stubEnv("CONVOY_PROJECT_IDENTITY", "a".repeat(64));
    vi.stubEnv("CONVOY_PROJECT_RUNTIMES", "codex");
    try {
      setQueryResponses({ pendingRuns: [[makeUserMessage()], []] });
      const handler = createMessageHandler((type) => createRunnerForCliType(type, {}), mockClient, sessionId);
      expect(() => handler.enqueueChat(makePendingChat())).not.toThrow();
      await waitFor(() => expect(mockMutation).toHaveBeenCalledWith(api.cli.messages.fail,
        expect.objectContaining({ errorMessage: expect.stringContaining("isn't available in this isolated project") })));
      await waitFor(() => expect(mockMutation).toHaveBeenCalledWith(api.cli.threads.runControl.releaseClaim, expect.anything()));
    } finally { vi.unstubAllEnvs(); }
  });

  it("fails unsupported cli types deterministically", async () => {
    const msg1 = makeUserMessage();
    setQueryResponses({
      pendingRuns: [[msg1], []],
    });

    const handler = createMessageHandler(() => null, mockClient, sessionId);
    handler.enqueueChat(makePendingChat({ cliType: "codex" }));

    await waitFor(() => {
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining('Unsupported cliType "codex" in this CLI build.')
      );
    });

    expect(mockMutation).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userMessageIds: expect.anything() })
    );
    expect(mockRunner.execute).not.toHaveBeenCalled();
  });

  it("sends claim heartbeats during long streaming runs", async () => {
    const dateNowSpy = vi.spyOn(Date, "now");
    let now = 0;
    dateNowSpy.mockImplementation(() => {
      now += 31_000;
      return now;
    });

    const msg1 = makeUserMessage();
    setQueryResponses({
      pendingRuns: [[msg1], []],
      continuationIds: [null],
    });

    (mockRunner.execute as ReturnType<typeof vi.fn>).mockImplementation(
      async function* () {
        yield { type: "assistant", data: "chunk-1" };
        yield { type: "assistant", data: "chunk-2" };
        return { continuationId: "session-heartbeat" } satisfies RunnerExecutionResult;
      }
    );

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());

    await waitFor(() => {
      const heartbeatCalls = mockMutation.mock.calls.filter(
        ([, args]) =>
          args && "leaseMs" in args && "threadId" in args && "sessionId" in args
      );
      expect(heartbeatCalls.length).toBeGreaterThanOrEqual(3);
    });
  });

  it("passes plan cliMode from the latest user message to runner execution", async () => {
    const msg1 = makeUserMessage({
      _id: "msg_user_1" as UnprocessedUserMessage["_id"],
      cliMode: "agent",
      createdAt: 1000,
    });
    const msg2 = makeUserMessage({
      _id: "msg_user_2" as UnprocessedUserMessage["_id"],
      cliMode: "plan",
      createdAt: 2000,
    });
    setQueryResponses({
      pendingRuns: [[msg1, msg2], []],
      continuationIds: ["session-prev"],
    });

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());

    await waitFor(() => {
      expect(mockRunner.execute).toHaveBeenCalledWith(
        join(TEST_ROOT, "repo"),
        expect.any(String),
        expect.objectContaining({
          cliType: "claude-code",
          continuationId: "session-prev",
          cliMode: "plan",
        })
      );
    });
  });

  it("passes the thread's agent prompt and files snapshots and agent name to runner execution", async () => {
    setQueryResponses({
      pendingRuns: [[makeUserMessage()], []],
      continuationIds: [null],
    });

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(
      makePendingChat({
        agentName: "Reviewer",
        agentPromptSnapshot: "You are a meticulous reviewer.",
        agentFiles: { agentName: "Reviewer", memory: "- Ana owns billing" },
      })
    );

    await waitFor(() => {
      expect(mockRunner.execute).toHaveBeenCalledWith(
        join(TEST_ROOT, "repo"),
        expect.any(String),
        expect.objectContaining({
          agentPrompt: "You are a meticulous reviewer.",
          agentName: "Reviewer",
          agentFiles: { agentName: "Reviewer", memory: "- Ana owns billing" },
        })
      );
    });
  });

  it("passes no agent prompt for unbound threads", async () => {
    setQueryResponses({
      pendingRuns: [[makeUserMessage()], []],
      continuationIds: [null],
    });

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());

    await waitFor(() => {
      expect(mockRunner.execute).toHaveBeenCalledWith(
        join(TEST_ROOT, "repo"),
        expect.any(String),
        expect.objectContaining({
          agentPrompt: undefined,
          agentName: undefined,
        })
      );
    });
  });

  it("passes the latest Claude model and the run's thread context to runner execution", async () => {
    const msg1 = makeUserMessage({
      _id: "msg_user_1" as UnprocessedUserMessage["_id"],
      cliModel: "sonnet",
      createdAt: 1000,
    });
    const msg2 = makeUserMessage({
      _id: "msg_user_2" as UnprocessedUserMessage["_id"],
      cliModel: "opus",
      createdAt: 2000,
    });
    setQueryResponses({
      pendingRuns: [[msg1, msg2], []],
      continuationIds: ["session-prev"],
    });

    mockMutation.mockImplementation(async (_fn, args) => {
      if ("leaseMs" in args && "threadId" in args && "sessionId" in args) {
        return true;
      }
      if ("userMessageIds" in args) {
        return {
          assistantMessageId: "msg_assistant_1",
          runId: "run_1",
          resolvedCliModel: "claude-opus-4-6",
          threadContext: "signed.context",
        };
      }
      return null;
    });

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());

    await waitFor(() => {
      expect(mockRunner.execute).toHaveBeenCalledWith(
        join(TEST_ROOT, "repo"),
        expect.any(String),
        expect.objectContaining({
          cliType: "claude-code",
          continuationId: "session-prev",
          cliModel: "opus",
          resolvedCliModel: "claude-opus-4-6",
          threadContext: "signed.context",
        })
      );
    });
  });

  it("injects the attached task ref into the runner prompt", async () => {
    const msg = makeUserMessage({
      _id: "msg_user_1" as UnprocessedUserMessage["_id"],
      content: [{ type: "text", data: "Please investigate", timestamp: 1000 }],
      task: {
        _id: "task_1" as NonNullable<UnprocessedUserMessage["task"]>["_id"],
        refId: "OS-123",
        name: "Investigate prompt injection",
        taskType: {
          key: "task",
          name: "Task",
          icon: "check-square",
          color: "#2563eb",
          isSystem: true,
        },
        isArchived: false,
      },
    });
    setQueryResponses({
      pendingRuns: [[msg], []],
      continuationIds: [null],
    });

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());

    await waitFor(() => {
      expect(mockRunner.execute).toHaveBeenCalledWith(
        join(TEST_ROOT, "repo"),
        expect.stringContaining("task(convoy): OS-123"),
        expect.objectContaining({
          cliType: "claude-code",
        })
      );
    });
  });

  it("injects the attached pull request into the runner prompt", async () => {
    const msg = makeUserMessage({
      _id: "msg_user_1" as UnprocessedUserMessage["_id"],
      content: [{ type: "text", data: "Do you have access to this PR?", timestamp: 1000 }],
      pullRequest: { owner: "contoso", name: "convoy-sandbox", number: 1, ref: "contoso/convoy-sandbox#1" },
    });
    setQueryResponses({ pendingRuns: [[msg], []], continuationIds: [null] });

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());

    await waitFor(() => {
      expect(mockRunner.execute).toHaveBeenCalledWith(
        join(TEST_ROOT, "repo"),
        expect.stringContaining("pr(github): contoso/convoy-sandbox#1 https://github.com/contoso/convoy-sandbox/pull/1"),
        expect.objectContaining({ cliType: "claude-code" })
      );
    });
  });

  it("includes non-image attachment local paths in prompt mode", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "convoy-thread-attachments-"));
    attachmentCacheDirs.push(cacheDir);
    const fetchMock = vi.fn(async () => new Response("notes", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const msg = makeUserMessage({
      _id: "msg_user_1" as UnprocessedUserMessage["_id"],
      attachments: [
        {
          storageId: "storage_1",
          fileName: "notes.txt",
          fileSize: 5,
          contentType: "text/plain",
          uploadedAt: 1000,
          url: "https://example.test/notes.txt",
        },
      ],
    });
    setQueryResponses({
      pendingRuns: [[msg], []],
      continuationIds: [null],
    });

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId, {
      attachmentCacheDir: cacheDir,
    });
    handler.enqueueChat(makePendingChat());

    await waitFor(() => {
      expect(mockRunner.execute).toHaveBeenCalledWith(
        join(TEST_ROOT, "repo"),
        expect.stringContaining("notes.txt"),
        expect.objectContaining({
          inputFormat: "prompt",
          bootstrapInput: undefined,
        })
      );
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("continues run processing when one attachment download fails", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "convoy-thread-attachments-"));
    attachmentCacheDirs.push(cacheDir);
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(async () => new Response("download failed", { status: 500 }))
      .mockImplementationOnce(async () => new Response("notes", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const msg = makeUserMessage({
      _id: "msg_user_1" as UnprocessedUserMessage["_id"],
      attachments: [
        {
          storageId: "storage_fail",
          fileName: "broken.txt",
          fileSize: 5,
          contentType: "text/plain",
          uploadedAt: 1000,
          url: "https://example.test/broken.txt",
        },
        {
          storageId: "storage_ok",
          fileName: "notes.txt",
          fileSize: 5,
          contentType: "text/plain",
          uploadedAt: 1000,
          url: "https://example.test/notes.txt",
        },
      ],
    });
    setQueryResponses({
      pendingRuns: [[msg], []],
      continuationIds: [null],
    });

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId, {
      attachmentCacheDir: cacheDir,
    });
    handler.enqueueChat(makePendingChat());

    await waitFor(() => {
      expect(mockRunner.execute).toHaveBeenCalledWith(
        join(TEST_ROOT, "repo"),
        expect.stringContaining("notes.txt"),
        expect.objectContaining({
          inputFormat: "prompt",
        })
      );
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mockRunner.execute).toHaveBeenCalledTimes(1);

    const failedMutationCalls = mockMutation.mock.calls.filter(
      ([, args]) =>
        args &&
        "messageId" in args &&
        "sessionId" in args &&
        "errorMessage" in args
    );
    expect(failedMutationCalls).toHaveLength(0);
  });

  it("uses stream-json input with base64 image blocks and reuses cached files", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "convoy-thread-attachments-"));
    attachmentCacheDirs.push(cacheDir);
    const fetchMock = vi.fn(async () => new Response("image-bytes", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const imageAttachment = {
      storageId: "storage_img_1",
      fileName: "screenshot.png",
      fileSize: 10,
      contentType: "image/png",
      uploadedAt: 1000,
      url: "https://example.test/screenshot.png",
    };
    const msg1 = makeUserMessage({
      _id: "msg_user_1" as UnprocessedUserMessage["_id"],
      attachments: [imageAttachment],
    });
    const msg2 = makeUserMessage({
      _id: "msg_user_2" as UnprocessedUserMessage["_id"],
      attachments: [imageAttachment],
      createdAt: 2000,
      updatedAt: 2000,
    });

    setQueryResponses({
      pendingRuns: [[msg1], [msg2], []],
      continuationIds: [null, null],
    });

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId, {
      attachmentCacheDir: cacheDir,
    });
    handler.enqueueChat(makePendingChat());

    await waitFor(() => {
      expect(mockRunner.execute).toHaveBeenCalledTimes(2);
    });

    const firstCall = (mockRunner.execute as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(firstCall?.[2]).toEqual(
      expect.objectContaining({
        inputFormat: "stream-json",
      })
    );
    const firstBootstrapInput = firstCall?.[2]?.bootstrapInput;
    expect(Array.isArray(firstBootstrapInput)).toBe(true);
    expect(firstBootstrapInput[0]).toEqual(
      expect.objectContaining({
        type: "user",
        message: expect.objectContaining({
          role: "user",
          content: expect.arrayContaining([
            expect.objectContaining({ type: "text" }),
            expect.objectContaining({
              type: "image",
              source: expect.objectContaining({
                type: "base64",
                media_type: "image/png",
                data: Buffer.from("image-bytes").toString("base64"),
              }),
            }),
          ]),
        }),
      })
    );

    expect(firstBootstrapInput[0].message.content.at(-1)).toEqual({
      type: "text",
      text: expect.stringContaining("--message-id msg_assistant_1"),
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps image blocks associated with their message context in stream-json bootstrap input", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "convoy-thread-attachments-"));
    attachmentCacheDirs.push(cacheDir);
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(async () => new Response("img-1", { status: 200 }))
      .mockImplementationOnce(async () => new Response("img-2", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const msg1 = makeUserMessage({
      _id: "msg_user_1" as UnprocessedUserMessage["_id"],
      content: [{ type: "text", data: "first prompt", timestamp: 1000 }],
      attachments: [
        {
          storageId: "storage_img_1",
          fileName: "first.png",
          fileSize: 10,
          contentType: "image/png",
          uploadedAt: 1000,
          url: "https://example.test/first.png",
        },
      ],
      createdAt: 1000,
      updatedAt: 1000,
    });
    const msg2 = makeUserMessage({
      _id: "msg_user_2" as UnprocessedUserMessage["_id"],
      content: [{ type: "text", data: "second prompt", timestamp: 2000 }],
      attachments: [
        {
          storageId: "storage_img_2",
          fileName: "second.png",
          fileSize: 12,
          contentType: "image/png",
          uploadedAt: 2000,
          url: "https://example.test/second.png",
        },
      ],
      createdAt: 2000,
      updatedAt: 2000,
    });

    setQueryResponses({
      pendingRuns: [[msg1, msg2], []],
      continuationIds: [null],
    });

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId, {
      attachmentCacheDir: cacheDir,
    });
    handler.enqueueChat(makePendingChat());

    await waitFor(() => {
      expect(mockRunner.execute).toHaveBeenCalledTimes(1);
    });

    const firstCall = (mockRunner.execute as ReturnType<typeof vi.fn>).mock.calls[0];
    const firstBootstrapInput = firstCall?.[2]?.bootstrapInput as
      | Array<{ type: string; message: { role: string; content: unknown[] } }>
      | undefined;

    const contentBlocks = firstBootstrapInput?.[0]?.message?.content as Array<
      { type: string; text?: string }
    >;
    const textBlocks = contentBlocks.filter((block) => block.type === "text");
    expect(textBlocks.some((block) => block.text?.includes("id: msg_user_1"))).toBe(true);
    expect(textBlocks.some((block) => block.text?.includes("content:\nfirst prompt"))).toBe(
      true
    );
    expect(textBlocks.some((block) => block.text?.includes("id: msg_user_2"))).toBe(true);
    expect(textBlocks.some((block) => block.text?.includes("content:\nsecond prompt"))).toBe(
      true
    );

    const imagePositions = contentBlocks.flatMap((block, index) => block.type === "image" ? [index] : []);
    expect(imagePositions).toHaveLength(2);
    expect(contentBlocks[imagePositions[0] - 1].text).toBe('attachment: "first.png" (image/png)');
    expect(contentBlocks[imagePositions[1] - 1].text).toBe('attachment: "second.png" (image/png)');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("completes run without continuation when no prior continuation exists", async () => {
    const msg1 = makeUserMessage({
      _id: "msg_user_1" as UnprocessedUserMessage["_id"],
      cliMode: "agent",
    });
    setQueryResponses({
      pendingRuns: [[msg1], []],
      continuationIds: [null],
    });

    (mockRunner.execute as ReturnType<typeof vi.fn>).mockImplementation(
      async function* () {
        yield { type: "assistant", data: "chunk-1" };
        return {} satisfies RunnerExecutionResult;
      }
    );

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());

    await waitFor(() => {
      expect(mockMutation).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          messageId: "msg_assistant_1",
          sessionId,
          cliContext: undefined,
        })
      );
    });

    expect(mockRunner.execute).toHaveBeenCalledWith(
      join(TEST_ROOT, "repo"),
      expect.any(String),
      expect.objectContaining({
        continuationId: undefined,
        requireContinuation: false,
      })
    );
  });

  it.each([1, 2])("processes chats in parallel up to maxConcurrentChats at pressure %i", async (level) => {
    const chatA = makePendingChat({
      _id: "chat_a" as PendingChat["_id"],
      workingDirectory: join(TEST_ROOT, "repo-a"),
    });
    const chatB = makePendingChat({
      _id: "chat_b" as PendingChat["_id"],
      workingDirectory: join(TEST_ROOT, "repo-b"),
    });
    const chatC = makePendingChat({
      _id: "chat_c" as PendingChat["_id"],
      workingDirectory: join(TEST_ROOT, "repo-c"),
    });

    const msgA = makeUserMessage({
      _id: "msg_user_a" as UnprocessedUserMessage["_id"],
      threadId: chatA._id as UnprocessedUserMessage["threadId"],
    });
    const msgB = makeUserMessage({
      _id: "msg_user_b" as UnprocessedUserMessage["_id"],
      threadId: chatB._id as UnprocessedUserMessage["threadId"],
    });
    const msgC = makeUserMessage({
      _id: "msg_user_c" as UnprocessedUserMessage["_id"],
      threadId: chatC._id as UnprocessedUserMessage["threadId"],
    });

    const pendingByThread = new Map<string, UnprocessedUserMessage[]>([
      [chatA._id as string, [msgA]],
      [chatB._id as string, [msgB]],
      [chatC._id as string, [msgC]],
    ]);

    setPerThreadQueryResponses(pendingByThread);

    mockMutation.mockImplementation(async (_fn, args) => {
      if (args && "leaseMs" in args && "threadId" in args && "sessionId" in args) {
        return true;
      }
      if (args && "threadId" in args && "userMessageIds" in args) {
        const threadId = (args as { threadId: string }).threadId;
        return {
          assistantMessageId: `msg_assistant_${threadId}`,
          runId: `run_${threadId}`,
        };
      }
      return null;
    });

    const gates = new Map<string, ReturnType<typeof createDeferred>>([
      [chatA.workingDirectory, createDeferred()],
      [chatB.workingDirectory, createDeferred()],
      [chatC.workingDirectory, createDeferred()],
    ]);
    const startedWorkingDirs: string[] = [];
    let activeRuns = 0;
    let maxActiveRuns = 0;

    const handler = createMessageHandler(
      () => {
        let activeWorkingDirectory: string | null = null;
        let aborted = false;
        return {
          execute: vi.fn().mockImplementation(
            async function* (workingDirectory: string) {
              activeWorkingDirectory = workingDirectory;
              startedWorkingDirs.push(workingDirectory);
              activeRuns += 1;
              maxActiveRuns = Math.max(maxActiveRuns, activeRuns);
              const gate = gates.get(workingDirectory);
              if (!gate) {
                throw new Error(`Missing gate for ${workingDirectory}`);
              }
              await gate.promise;
              if (aborted) {
                throw new Error("aborted");
              }
              yield { type: "assistant", data: `chunk-${workingDirectory}` };
              activeRuns -= 1;
              return {} satisfies RunnerExecutionResult;
            }
          ),
          abort: vi.fn(() => {
            aborted = true;
            if (activeWorkingDirectory) {
              gates.get(activeWorkingDirectory)?.resolve();
            }
          }),
          shutdown: vi.fn().mockResolvedValue(undefined),
        } satisfies CliRuntimeRunner;
      },
      mockClient,
      sessionId,
      { maxConcurrentChats: 2, memoryPressureLevel: () => level }
    );

    handler.enqueueChat(chatA);
    handler.enqueueChat(chatB);
    handler.enqueueChat(chatC);

    await waitFor(() => {
      expect(startedWorkingDirs).toEqual(
        expect.arrayContaining([chatA.workingDirectory, chatB.workingDirectory])
      );
    });
    expect(startedWorkingDirs).not.toContain(chatC.workingDirectory);
    expect(maxActiveRuns).toBeLessThanOrEqual(2);

    gates.get(chatA.workingDirectory)?.resolve();
    await waitFor(() => {
      expect(startedWorkingDirs).toContain(chatC.workingDirectory);
    });

    gates.get(chatB.workingDirectory)?.resolve();
    gates.get(chatC.workingDirectory)?.resolve();

    await waitFor(() => {
      expect(handler.isProcessing()).toBe(false);
    });
    expect(maxActiveRuns).toBe(2);
  });

  it("keeps sequential behavior when maxConcurrentChats is 1", async () => {
    const chatA = makePendingChat({
      _id: "chat_seq_a" as PendingChat["_id"],
      workingDirectory: join(TEST_ROOT, "repo-seq-a"),
    });
    const chatB = makePendingChat({
      _id: "chat_seq_b" as PendingChat["_id"],
      workingDirectory: join(TEST_ROOT, "repo-seq-b"),
    });

    const msgA = makeUserMessage({
      _id: "msg_seq_a" as UnprocessedUserMessage["_id"],
      threadId: chatA._id as UnprocessedUserMessage["threadId"],
    });
    const msgB = makeUserMessage({
      _id: "msg_seq_b" as UnprocessedUserMessage["_id"],
      threadId: chatB._id as UnprocessedUserMessage["threadId"],
    });

    const pendingByThread = new Map<string, UnprocessedUserMessage[]>([
      [chatA._id as string, [msgA]],
      [chatB._id as string, [msgB]],
    ]);
    setPerThreadQueryResponses(pendingByThread);
    mockMutation.mockImplementation(async (_fn, args) => {
      if (args && "leaseMs" in args && "threadId" in args && "sessionId" in args) {
        return true;
      }
      if (args && "userMessageIds" in args) {
        return {
          assistantMessageId: "msg_assistant_seq",
          runId: "run_seq",
        };
      }
      return null;
    });

    const gates = new Map<string, ReturnType<typeof createDeferred>>([
      [chatA.workingDirectory, createDeferred()],
      [chatB.workingDirectory, createDeferred()],
    ]);
    const startedWorkingDirs: string[] = [];
    let activeRuns = 0;
    let maxActiveRuns = 0;

    const handler = createMessageHandler(
      () => ({
        execute: vi.fn().mockImplementation(
          async function* (workingDirectory: string) {
            startedWorkingDirs.push(workingDirectory);
            activeRuns += 1;
            maxActiveRuns = Math.max(maxActiveRuns, activeRuns);
            const gate = gates.get(workingDirectory);
            if (!gate) {
              throw new Error(`Missing gate for ${workingDirectory}`);
            }
            await gate.promise;
            yield { type: "assistant", data: `chunk-${workingDirectory}` };
            activeRuns -= 1;
            return {} satisfies RunnerExecutionResult;
          }
        ),
        abort: vi.fn(),
        shutdown: vi.fn().mockResolvedValue(undefined),
      }),
      mockClient,
      sessionId,
      { maxConcurrentChats: 1, memoryPressureLevel: () => 2 }
    );

    handler.enqueueChat(chatA);
    handler.enqueueChat(chatB);

    await waitFor(() => {
      expect(startedWorkingDirs).toContain(chatA.workingDirectory);
    });
    expect(startedWorkingDirs).not.toContain(chatB.workingDirectory);
    expect(maxActiveRuns).toBe(1);

    gates.get(chatA.workingDirectory)?.resolve();
    await waitFor(() => {
      expect(startedWorkingDirs).toContain(chatB.workingDirectory);
    });
    gates.get(chatB.workingDirectory)?.resolve();

    await waitFor(() => {
      expect(handler.isProcessing()).toBe(false);
    });
    expect(maxActiveRuns).toBe(1);
  });

  it("dedupes enqueue for chats already active", async () => {
    const chat = makePendingChat({
      _id: "chat_dedupe" as PendingChat["_id"],
      workingDirectory: join(TEST_ROOT, "repo-dedupe"),
    });
    const msg = makeUserMessage({
      _id: "msg_dedupe" as UnprocessedUserMessage["_id"],
      threadId: chat._id as UnprocessedUserMessage["threadId"],
    });
    const gate = createDeferred();
    setPerThreadQueryResponses(
      new Map<string, UnprocessedUserMessage[]>([
        [chat._id as string, [msg]],
      ])
    );
    mockMutation.mockImplementation(async (_fn, args) => {
      if (args && "leaseMs" in args && "threadId" in args && "sessionId" in args) {
        return true;
      }
      if (args && "userMessageIds" in args) {
        return {
          assistantMessageId: "msg_assistant_dedupe",
          runId: "run_dedupe",
        };
      }
      return null;
    });

    const executeMock = vi.fn().mockImplementation(async function* () {
      await gate.promise;
      yield { type: "assistant", data: "chunk-dedupe" };
      return {} satisfies RunnerExecutionResult;
    });

    const handler = createMessageHandler(
      () => ({
        execute: executeMock,
        abort: vi.fn(),
        shutdown: vi.fn().mockResolvedValue(undefined),
      }),
      mockClient,
      sessionId,
      { maxConcurrentChats: 2 }
    );

    handler.enqueueChat(chat);
    handler.enqueueChat(chat);

    await waitFor(() => {
      expect(executeMock).toHaveBeenCalledTimes(1);
    });

    gate.resolve();

    await waitFor(() => {
      expect(handler.isProcessing()).toBe(false);
    });

    const startRunCalls = mockMutation.mock.calls.filter(
      ([, args]) => args && typeof args === "object" && "userMessageIds" in args
    );
    expect(startRunCalls).toHaveLength(1);
  });

  it("re-enqueues a chat that returned to pending while its worker was still active (OS-1374 edit-resend)", async () => {
    const chat = makePendingChat({
      _id: "chat_deferred" as PendingChat["_id"],
      workingDirectory: join(TEST_ROOT, "repo-deferred"),
    });
    const msg = makeUserMessage({
      _id: "msg_deferred" as UnprocessedUserMessage["_id"],
      threadId: chat._id as UnprocessedUserMessage["threadId"],
    });
    const gate = createDeferred();
    setPerThreadQueryResponses(
      new Map<string, UnprocessedUserMessage[]>([[chat._id as string, [msg]]])
    );
    mockMutation.mockImplementation(async (_fn, args) => {
      if (args && "leaseMs" in args && "threadId" in args && "sessionId" in args) {
        return true;
      }
      if (args && "userMessageIds" in args) {
        return {
          assistantMessageId: "msg_assistant_deferred",
          runId: "run_deferred",
        };
      }
      return null;
    });

    const executeMock = vi.fn().mockImplementation(async function* () {
      yield { type: "assistant", data: "chunk-deferred" };
      await gate.promise;
      // The edit-resend deleted the streaming assistant server-side; the
      // next append fails exactly like this.
      throw new Error("Message not found");
    });

    const handler = createMessageHandler(
      () => ({
        execute: executeMock,
        abort: vi.fn(),
        shutdown: vi.fn().mockResolvedValue(undefined),
      }),
      mockClient,
      sessionId,
      { maxConcurrentChats: 1 }
    );

    handler.enqueueChat(chat);
    await waitFor(() => {
      expect(executeMock).toHaveBeenCalledTimes(1);
    });

    // editLastResend flips the thread back to pending mid-run: the pending
    // subscription fires now — while the worker is still active — and never
    // again afterwards.
    handler.enqueueChat(chat);

    gate.resolve();

    await waitFor(() => {
      expect(handler.isProcessing()).toBe(false);
    });

    // The deferred enqueue must claim + release the chat a second time.
    const releaseCalls = mockMutation.mock.calls.filter(
      ([, args]) =>
        args &&
        "threadId" in args &&
        "sessionId" in args &&
        !("leaseMs" in args) &&
        !("userMessageIds" in args) &&
        !("messageId" in args) &&
        !("branch" in args) &&
        !("pullRequest" in args)
    );
    expect(releaseCalls).toHaveLength(2);
  });

  it("does not claim again a chat that left the pending list during its run (OS-2625)", async () => {
    const chat = makePendingChat({
      _id: "chat_left_pending" as PendingChat["_id"],
      workingDirectory: join(TEST_ROOT, "repo-deferred"),
    });
    const msg = makeUserMessage({
      _id: "msg_left_pending" as UnprocessedUserMessage["_id"],
      threadId: chat._id as UnprocessedUserMessage["threadId"],
    });
    const gate = createDeferred();
    setPerThreadQueryResponses(
      new Map<string, UnprocessedUserMessage[]>([[chat._id as string, [msg]]])
    );
    mockMutation.mockImplementation(async (_fn, args) => {
      if (args && "leaseMs" in args && "threadId" in args && "sessionId" in args) {
        return true;
      }
      if (args && "userMessageIds" in args) {
        return { assistantMessageId: "msg_assistant_left", runId: "run_left" };
      }
      return null;
    });

    const executeMock = vi.fn().mockImplementation(async function* () {
      yield { type: "assistant", data: "chunk" };
      await gate.promise;
      return {} satisfies RunnerExecutionResult;
    });

    const handler = createMessageHandler(
      () => ({
        execute: executeMock,
        abort: vi.fn(),
        shutdown: vi.fn().mockResolvedValue(undefined),
      }),
      mockClient,
      sessionId,
      { maxConcurrentChats: 1 }
    );

    handler.syncPendingChats([chat]);
    await waitFor(() => {
      expect(executeMock).toHaveBeenCalledTimes(1);
    });

    // claimThread's lastActivityAt bump re-fires the subscription with the
    // chat still listed; startRun then clears it from the list.
    handler.syncPendingChats([chat]);
    handler.syncPendingChats([]);

    gate.resolve();
    await waitFor(() => {
      expect(handler.isProcessing()).toBe(false);
    });

    const callsTo = (ref: Parameters<typeof getFunctionName>[0]) =>
      mockMutation.mock.calls.filter(([fn]) => getFunctionName(fn) === getFunctionName(ref));
    expect(callsTo(api.cli.messages.complete)).toHaveLength(1);
    expect(callsTo(api.cli.messages.fail)).toHaveLength(0);
    expect(callsTo(api.cli.threads.runControl.claimThread)).toHaveLength(1);
  });

  // Closest is the drain below, whose claim is answered; a failed one leaves the thread waiting (OS-3359).
  it("says when a claim failed, and claims the thread again once it is listed again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockMutation.mockRejectedValueOnce(new Error("Function execution timed out")).mockResolvedValue(false);
    const onClaimFailed = vi.fn(), chat = makePendingChat({ _id: "chat_claim_failed" as PendingChat["_id"] });
    const handler = createMessageHandler(() => ({ execute: vi.fn(), abort: vi.fn(), shutdown: vi.fn().mockResolvedValue(undefined) }), mockClient, sessionId, { onClaimFailed });
    handler.syncPendingChats([chat]);
    await waitFor(() => expect(handler.isProcessing()).toBe(false));
    expect([mockMutation.mock.calls.length, onClaimFailed.mock.calls.length]).toEqual([1, 1]);
    handler.syncPendingChats([chat]);
    await waitFor(() => expect(handler.isProcessing()).toBe(false));
    expect([mockMutation.mock.calls.length, onClaimFailed.mock.calls.length]).toEqual([2, 1]);
  });

  // Shutdown aborts active work. An update must let an outstanding claim settle.
  it("drains an outstanding claim without starting another", async () => {
    const gate = createDeferred();
    mockMutation.mockImplementationOnce(async () => { await gate.promise; return false; });
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());
    await waitFor(() => expect(mockMutation).toHaveBeenCalled());
    let idle = false;
    const drained = handler.drain().then(() => { idle = true; });
    handler.enqueueChat(makePendingChat({ _id: "later" as PendingChat["_id"] }));
    await Promise.resolve();
    expect(idle).toBe(false);
    expect(mockRunner.abort).not.toHaveBeenCalled();
    gate.resolve();
    await drained;
    expect(mockMutation).toHaveBeenCalledTimes(1);
    await handler.shutdown();
  });

  // Closest is the drain during a run's preparation below: here nobody asked, the turn itself finds its folder gone (OS-3358).
  it("checks the folder before every turn; without it the message stays queued and the claim is released", async () => {
    let usable = true;
    setQueryResponses({ pendingRuns: [[makeUserMessage()], [makeUserMessage({ _id: "msg_2" as UnprocessedUserMessage["_id"] })], []], continuationIds: [null, null] });
    const canRun = vi.fn(() => usable);
    vi.mocked(mockRunner.execute).mockImplementationOnce(async function* () { yield { type: "assistant", data: "one" }; usable = false; return {}; });
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId, { canRun });
    handler.enqueueChat(makePendingChat());
    await waitFor(() => { expect(canRun).toHaveBeenCalledTimes(2); expect(handler.isProcessing()).toBe(false); });
    const calls = mockMutation.mock.calls.map(([fn]) => getFunctionName(fn));
    expect(calls.filter(name => name === getFunctionName(api.cli.messages.startRunResponse))).toHaveLength(1);
    expect(calls.at(-1)).toBe(getFunctionName(api.cli.threads.runControl.releaseClaim));
  });

  // Closest is "drains an outstanding claim": there the drain comes before the claim, here while the run is prepared (OS-3357 round 1 #5).
  it("a drain during a run's preparation starts no run and releases the claim", async () => {
    setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: [null] });
    const answer = mockQuery.getMockImplementation()!;
    const gate = createDeferred();
    let preparing = false;
    mockQuery.mockImplementation(async (fn, args) => {
      if (getFunctionName(fn) === getFunctionName(api.cli.messages.getResumeHandleForThread)) { preparing = true; await gate.promise; }
      return answer(fn, args);
    });
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());
    await waitFor(() => expect(preparing).toBe(true));
    const drained = handler.drain();
    gate.resolve();
    await drained;
    const called = mockMutation.mock.calls.map(([fn]) => getFunctionName(fn));
    expect(called).not.toContain(getFunctionName(api.cli.messages.startRunResponse));
    expect(called).toContain(getFunctionName(api.cli.threads.runControl.releaseClaim));
    await handler.shutdown();
  });

  // A runner's shutdown can still be removing a run's key files; foreground connect exits after this (CR3 #6).
  it("shutdown waits for a finished worker's runner shutdown", async () => {
    setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: [null] });
    const gate = createDeferred();
    mockRunner.shutdown = vi.fn(() => gate.promise);
    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());
    await waitFor(() => expect(mockRunner.shutdown).toHaveBeenCalled());
    let stopped = false;
    const shutdown = handler.shutdown().then(() => { stopped = true; });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(stopped).toBe(false);
    gate.resolve();
    await shutdown;
  });

  it("aborts active runners and prevents queued chats from starting during shutdown", async () => {
    const chatA = makePendingChat({
      _id: "chat_shutdown_a" as PendingChat["_id"],
      workingDirectory: join(TEST_ROOT, "repo-shutdown-a"),
    });
    const chatB = makePendingChat({
      _id: "chat_shutdown_b" as PendingChat["_id"],
      workingDirectory: join(TEST_ROOT, "repo-shutdown-b"),
    });
    const msgA = makeUserMessage({
      _id: "msg_shutdown_a" as UnprocessedUserMessage["_id"],
      threadId: chatA._id as UnprocessedUserMessage["threadId"],
    });

    const pendingByThread = new Map<string, UnprocessedUserMessage[]>([
      [chatA._id as string, [msgA]],
      [chatB._id as string, []],
    ]);
    setPerThreadQueryResponses(pendingByThread);
    mockMutation.mockImplementation(async (_fn, args) => {
      if (args && "leaseMs" in args && "threadId" in args && "sessionId" in args) {
        return true;
      }
      if (args && "userMessageIds" in args) {
        return {
          assistantMessageId: "msg_assistant_shutdown",
          runId: "run_shutdown",
        };
      }
      return null;
    });

    const startedWorkingDirs: string[] = [];
    const createdRunners: Array<{ abort: ReturnType<typeof vi.fn> }> = [];
    const gates = new Map<string, ReturnType<typeof createDeferred>>([
      [chatA.workingDirectory, createDeferred()],
      [chatB.workingDirectory, createDeferred()],
    ]);

    const handler = createMessageHandler(
      () => {
        let activeWorkingDirectory: string | null = null;
        let aborted = false;
        const abort = vi.fn(() => {
          aborted = true;
          if (activeWorkingDirectory) {
            gates.get(activeWorkingDirectory)?.resolve();
          }
        });
        createdRunners.push({ abort });
        return {
          execute: vi.fn().mockImplementation(
            async function* (workingDirectory: string) {
              activeWorkingDirectory = workingDirectory;
              startedWorkingDirs.push(workingDirectory);
              const gate = gates.get(workingDirectory);
              if (!gate) {
                throw new Error(`Missing gate for ${workingDirectory}`);
              }
              await gate.promise;
              if (aborted) {
                throw new Error("aborted");
              }
              yield { type: "assistant", data: `chunk-${workingDirectory}` };
              return {} satisfies RunnerExecutionResult;
            }
          ),
          abort,
          shutdown: vi.fn().mockResolvedValue(undefined),
        } satisfies CliRuntimeRunner;
      },
      mockClient,
      sessionId,
      { maxConcurrentChats: 1 }
    );

    handler.enqueueChat(chatA);
    handler.enqueueChat(chatB);

    await waitFor(() => {
      expect(startedWorkingDirs).toContain(chatA.workingDirectory);
    });
    expect(startedWorkingDirs).not.toContain(chatB.workingDirectory);

    const shutdownPromise = handler.shutdown();

    await waitFor(() => {
      expect(createdRunners[0]?.abort).toHaveBeenCalledTimes(1);
    });
    await shutdownPromise;

    expect(startedWorkingDirs).not.toContain(chatB.workingDirectory);
    expect(handler.isProcessing()).toBe(false);
    // A stopping worker sweeps every thread it ran (OS-2678).
    expect(vi.mocked(killThreadProcesses).mock.lastCall?.[0]).toEqual(new Set([chatA._id]));
  });

  it("fails a run that a shutdown interrupted cleanly instead of completing it (OS-2098)", async () => {
    setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: [null] });
    const gate = createDeferred();
    // Claude's graceful interrupt: the run ends with a normal return, not a throw.
    vi.mocked(mockRunner.execute).mockImplementation(async function* () {
      await gate.promise;
      // eslint-disable-next-line no-constant-condition
      if (false) yield { type: "assistant", data: "unreachable" };
      return { continuationId: "session-interrupted" } satisfies RunnerExecutionResult;
    });
    vi.mocked(mockRunner.abort).mockImplementation(() => gate.resolve());

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat());
    await waitFor(() => expect(mockRunner.execute).toHaveBeenCalledTimes(1));
    await handler.shutdown();

    const calledNames = mockMutation.mock.calls.map(([fn]) => getFunctionName(fn));
    expect(calledNames).not.toContain("cli/messages:complete");
    expect(mockMutation).toHaveBeenCalledWith(api.cli.messages.fail, expect.objectContaining({
      messageId: "msg_assistant_1",
      errorMessage: "CLI stopped during response generation",
      cliContext: { continuationId: "session-interrupted" },
    }));
  });

  describe("claim status watch", () => {
    // The claim query answers false once Stop has taken the claim.
    let claimActive = true;
    function stopTakesClaim(): void {
      claimActive = true;
      const query = mockQuery.getMockImplementation()!;
      mockQuery.mockImplementation(async (fn, args) =>
        isSameFunction(fn, api.cli.threads.runControl.isClaimActiveForSession) ? claimActive : query(fn, args));
    }
    it.each([
      ["claude-code", false], ["opencode", false],
      // Shutdown and its acknowledgment must not wait on a slow last upload.
      ["claude-code", true],
    ] as const)("%s: watches the claim over a subscription and aborts the run when it drops, upload held=%s", async (cliType, holdUpload) => {
      setQueryResponses({
        pendingRuns: [[makeUserMessage()], []],
        continuationIds: [null],
      });

      let claimOnUpdate: ((isActive: boolean) => void) | null = null;
      const unsubscribeClaim = vi.fn();
      (mockClient.subscribe as ReturnType<typeof vi.fn>).mockImplementation(
        (fn: unknown, _args: unknown, callbacks: { onUpdate: (value: unknown) => void }) => {
          if (isSameFunction(fn, api.cli.threads.runControl.isClaimActiveForSession)) {
            claimOnUpdate = callbacks.onUpdate as (isActive: boolean) => void;
            return unsubscribeClaim;
          }
          return () => {};
        }
      );

      const gate = createDeferred();
      const abort = vi.fn(gate.resolve);
      const resumedAfterStop = vi.fn();
      const closed = vi.fn();
      const upload = createDeferred();
      const mutate = mockMutation.getMockImplementation()!;
      mockMutation.mockImplementation(async (fn, args) => {
        if (holdUpload && !claimActive && isSameFunction(fn, api.cli.messages.appendRunContent)) await upload.promise;
        return Reflect.apply(mutate, undefined, [fn, args]);
      });
      const runner: CliRuntimeRunner = {
        execute: vi.fn().mockImplementation(async function* () {
          try {
            yield { type: "assistant", data: "chunk-1" };
            // Buffered for the flush window when Stop lands.
            yield textDelta("unflushed tail");
            await gate.promise;
            // What the runner was producing when the abort landed (OS-3224).
            yield textDelta("closing segment");
            // Reading on would let a runner start work Stop meant to prevent.
            resumedAfterStop();
            yield textDelta("after Stop");
            return {} satisfies RunnerExecutionResult;
          } finally {
            closed();
          }
        }),
        // Output the runner holds but never yielded, such as an open text segment.
        takeUnsent: () => [textDelta(" and the held text")],
        abort,
        shutdown: vi.fn().mockResolvedValue(undefined),
      };
      stopTakesClaim();

      const handler = createMessageHandler(() => runner, mockClient, sessionId);
      handler.enqueueChat(makePendingChat({ cliType }));

      // Read through a getter: a direct read narrows to `never` (assigned only
      // inside the closure), as the steering suite does.
      const getClaimOnUpdate = () => claimOnUpdate;
      await waitFor(() => {
        expect(getClaimOnUpdate()).not.toBeNull();
      });
      await waitFor(() => expect(appendedData()).toContain("chunk-1"));

      claimActive = false;
      getClaimOnUpdate()?.(false);

      await waitFor(() => {
        expect(abort).toHaveBeenCalled();
      });
      if (holdUpload) {
        await waitFor(() => expect(calledNames(mockMutation)).toContain("cli/threads/runControl:acknowledgeStop"));
        upload.resolve();
      }

      await waitFor(() => {
        expect(handler.isProcessing()).toBe(false);
      });
      expect(unsubscribeClaim).toHaveBeenCalled();
      expect(appendedData().join("")).toContain("unflushed tailclosing segment and the held text");
      expect(resumedAfterStop).not.toHaveBeenCalled();
      // Closed, so the runner's own cleanup (watchdog, process) runs on every runtime.
      expect(closed).toHaveBeenCalledOnce();
      expect(mockMutation.mock.calls.filter(([fn]) => isSameFunction(fn, api.cli.messages.fail))).toHaveLength(0);
    });

    // Closest is the case above, but there Stop lands while the runner is read, not during a renewal.
    it("does not read the runner again when Stop lands during a claim renewal (OS-3224)", async () => {
      let now = 0;
      vi.spyOn(Date, "now").mockImplementation(() => (now += 31_000));
      setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: [null] });
      let claimOnUpdate: ((isActive: boolean) => void) | null = null;
      (mockClient.subscribe as ReturnType<typeof vi.fn>).mockImplementation(
        (fn: unknown, _args: unknown, callbacks: { onUpdate: (value: unknown) => void }) => {
          if (isSameFunction(fn, api.cli.threads.runControl.isClaimActiveForSession)) {
            claimOnUpdate = callbacks.onUpdate as (isActive: boolean) => void;
          }
          return () => {};
        }
      );
      stopTakesClaim();
      const mutate = mockMutation.getMockImplementation()!;
      let started = false;
      mockMutation.mockImplementation(async (fn, args) => {
        started ||= isSameFunction(fn, api.cli.messages.startRunResponse);
        if (started && isSameFunction(fn, api.cli.threads.runControl.heartbeatClaim) && claimActive) {
          // Stop lands while the renewal is out; the renewal itself still succeeds.
          claimActive = false;
          (claimOnUpdate as ((isActive: boolean) => void) | null)?.(false);
        }
        return Reflect.apply(mutate, undefined, [fn, args]);
      });
      const resumedAfterStop = vi.fn();
      (mockRunner.execute as ReturnType<typeof vi.fn>).mockImplementation(async function* () {
        yield { type: "assistant", data: "chunk-1" };
        resumedAfterStop();
        yield { type: "assistant", data: "chunk-2" };
        return {};
      });

      const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
      handler.enqueueChat(makePendingChat());
      await waitFor(() => expect(handler.isProcessing()).toBe(false));
      expect(claimActive).toBe(false);
      expect(resumedAfterStop).not.toHaveBeenCalled();
    });
  });

  describe("steering", () => {
    function setupSteerableRun(params?: { steerReturns?: boolean; attachmentCacheDir?: string }) {
      const msg1 = makeUserMessage();
      setQueryResponses({
        pendingRuns: [[msg1], []],
        continuationIds: [null],
      });

      let steerOnUpdate: ((messages: SteerRequestedUserMessage[]) => void) | null = null;
      const unsubscribeMock = vi.fn();
      (mockClient.subscribe as ReturnType<typeof vi.fn>).mockImplementation(
        (fn: unknown, _args: unknown, callbacks: { onUpdate: (messages: SteerRequestedUserMessage[]) => void }) => {
          if (!isSameFunction(fn, api.cli.messages.listSteerRequestedUserMessages)) {
            return () => {};
          }
          steerOnUpdate = callbacks.onUpdate;
          return unsubscribeMock;
        }
      );

      const gate = createDeferred();
      const steerMock = vi.fn().mockReturnValue(params?.steerReturns ?? true);
      const runner: CliRuntimeRunner = {
        execute: vi.fn().mockImplementation(async function* () {
          yield { type: "assistant", data: "chunk-1" };
          await gate.promise;
          return {} satisfies RunnerExecutionResult;
        }),
        steer: steerMock,
        abort: vi.fn(),
        shutdown: vi.fn().mockResolvedValue(undefined),
      };

      const handler = createMessageHandler(() => runner, mockClient, sessionId, { attachmentCacheDir: params?.attachmentCacheDir });

      return {
        handler,
        runner,
        steerMock,
        gate,
        unsubscribeMock,
        getSteerOnUpdate: () => steerOnUpdate,
      };
    }

    it("does not subscribe to steer requests for runners without steer support", async () => {
      const msg1 = makeUserMessage();
      setQueryResponses({
        pendingRuns: [[msg1], []],
        continuationIds: [null],
      });

      const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
      handler.enqueueChat(makePendingChat());

      await waitFor(() => {
        expect(handler.isProcessing()).toBe(false);
      });

      const steerSubscriptions = (mockClient.subscribe as ReturnType<typeof vi.fn>).mock.calls.filter(([fn]) =>
        isSameFunction(fn, api.cli.messages.listSteerRequestedUserMessages)
      );
      expect(steerSubscriptions).toHaveLength(0);
      expect(mockRunner.execute).toHaveBeenCalledWith(
        join(TEST_ROOT, "repo"),
        expect.any(String),
        expect.objectContaining({ steerEnabled: false })
      );
    });

    it("injects steer-requested messages into the active run and consumes them", async () => {
      const { handler, runner, steerMock, gate, unsubscribeMock, getSteerOnUpdate } = setupSteerableRun();
      handler.enqueueChat(makePendingChat());

      await waitFor(() => {
        expect(getSteerOnUpdate()).not.toBeNull();
      });
      expect(runner.execute).toHaveBeenCalledWith(
        join(TEST_ROOT, "repo"),
        expect.any(String),
        expect.objectContaining({ steerEnabled: true })
      );

      const steerMessage = makeUserMessage({
        _id: "msg_steer_1" as UnprocessedUserMessage["_id"],
        content: [{ type: "text", data: "change of plans", timestamp: 3000 }],
        createdAt: 3000,
        steerRequestedAt: 3100,
      }) as SteerRequestedUserMessage;

      getSteerOnUpdate()?.([steerMessage]);

      await waitFor(() => {
        expect(steerMock).toHaveBeenCalledWith(
          expect.objectContaining({
            prompt: expect.stringContaining("change of plans"),
            inputFormat: "prompt",
          }),
          undefined
        );
      });

      await waitFor(() => {
        expect(mockMutation).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({
            assistantMessageId: "msg_assistant_1",
            userMessageIds: [steerMessage._id],
          })
        );
      });

      // A re-fired subscription update with the same message is a no-op.
      getSteerOnUpdate()?.([steerMessage]);
      await waitFor(() => {
        expect(handler.isProcessing()).toBe(true);
      });
      expect(steerMock).toHaveBeenCalledTimes(1);

      gate.resolve();
      await waitFor(() => {
        expect(handler.isProcessing()).toBe(false);
      });
      expect(unsubscribeMock).toHaveBeenCalled();
    });

    it("passes the steered message's mode to the runner", async () => {
      const { handler, steerMock, gate, getSteerOnUpdate } = setupSteerableRun();
      handler.enqueueChat(makePendingChat());
      await waitFor(() => {
        expect(getSteerOnUpdate()).not.toBeNull();
      });

      getSteerOnUpdate()?.([
        makeUserMessage({
          _id: "msg_steer_mode" as UnprocessedUserMessage["_id"],
          cliMode: "agent",
          steerRequestedAt: 3100,
        }) as SteerRequestedUserMessage,
      ]);

      await waitFor(() => {
        expect(steerMock).toHaveBeenCalledWith(expect.anything(), "agent");
      });
      gate.resolve();
      await waitFor(() => {
        expect(handler.isProcessing()).toBe(false);
      });
    });

    it("injects image labels with their bytes when steering", async () => {
      const cacheDir = mkdtempSync(join(tmpdir(), "convoy-steer-labels-"));
      attachmentCacheDirs.push(cacheDir);
      vi.stubGlobal("fetch", vi.fn(async () => new Response("steered-image", { status: 200 })));
      const { handler, steerMock, gate, getSteerOnUpdate } = setupSteerableRun({ attachmentCacheDir: cacheDir });
      handler.enqueueChat(makePendingChat());
      await waitFor(() => expect(getSteerOnUpdate()).not.toBeNull());
      const message = makeUserMessage({
        _id: "msg_steer_image" as UnprocessedUserMessage["_id"],
        content: [{ type: "text", data: "inspect #steered.png", timestamp: 3000 }],
        createdAt: 3000, steerRequestedAt: 3100,
        attachments: [{ storageId: `steer-image-${Date.now()}`, fileName: "steered.png", fileSize: 13, contentType: "image/png", uploadedAt: 3000, url: "https://example.test/steered.png" }],
      }) as SteerRequestedUserMessage;
      getSteerOnUpdate()?.([message]);
      await waitFor(() => expect(steerMock).toHaveBeenCalledTimes(1));
      const execution = steerMock.mock.calls[0][0];
      const blocks = execution.bootstrapInput[0].message.content as Array<{ type: string; text?: string; source?: { data: string } }>;
      const index = blocks.findIndex(block => block.type === "image");
      expect(blocks[index - 1].text).toBe('attachment: "steered.png" (image/png)');
      expect(blocks[index].source?.data).toBe(Buffer.from("steered-image").toString("base64"));
      gate.resolve();
      await waitFor(() => expect(handler.isProcessing()).toBe(false));
    });

    it("leaves messages queued when the runner declines the steer", async () => {
      const { handler, steerMock, gate, getSteerOnUpdate } = setupSteerableRun({ steerReturns: false });
      handler.enqueueChat(makePendingChat());

      await waitFor(() => {
        expect(getSteerOnUpdate()).not.toBeNull();
      });

      const steerMessage = makeUserMessage({
        _id: "msg_steer_declined" as UnprocessedUserMessage["_id"],
        steerRequestedAt: 3100,
      }) as SteerRequestedUserMessage;

      getSteerOnUpdate()?.([steerMessage]);

      await waitFor(() => {
        expect(steerMock).toHaveBeenCalledTimes(1);
      });

      const consumeCalls = mockMutation.mock.calls.filter(
        ([, args]) => args && typeof args === "object" && "assistantMessageId" in args
      );
      expect(consumeCalls).toHaveLength(0);

      // The declined message stays unhandled, so a later update retries it.
      getSteerOnUpdate()?.([steerMessage]);
      await waitFor(() => {
        expect(steerMock).toHaveBeenCalledTimes(2);
      });

      gate.resolve();
      await waitFor(() => {
        expect(handler.isProcessing()).toBe(false);
      });
    });
  });

  // The claim query reads no lease (OS-2615), so after a long sleep it can still answer true.
  it("treats a refused claim heartbeat as a lost claim even when the claim query answers true", async () => {
    vi.useFakeTimers();
    try {
      let aborted = false;
      setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: [null] });
      const mutate = mockMutation.getMockImplementation()!;
      let runStarted = false;
      const stalled = createDeferred();
      const renew = vi.fn(async () => {
        await stalled.promise;
        return false;
      });
      mockMutation.mockImplementation(async (fn, args) => {
        runStarted ||= isSameFunction(fn, api.cli.messages.startRunResponse);
        // The lease expired mid-run: the server refuses every renewal from here on.
        return runStarted && isSameFunction(fn, api.cli.threads.runControl.heartbeatClaim) ? renew() : mutate(fn, args);
      });
      (mockRunner.execute as ReturnType<typeof vi.fn>).mockImplementation(async function* () {
        yield* [];
        while (!aborted) {
          await new Promise<void>((resolve) => setTimeout(resolve, 100));
        }
        return {} satisfies RunnerExecutionResult;
      });
      (mockRunner.abort as ReturnType<typeof vi.fn>).mockImplementation(() => {
        aborted = true;
      });

      const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
      handler.enqueueChat(makePendingChat());
      await vi.advanceTimersByTimeAsync(121_000);
      stalled.resolve();
      expect(renew).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1000);
      await waitFor(() => expect(handler.isProcessing()).toBe(false));

      const calls = (reference: unknown) => mockMutation.mock.calls.filter(([fn]) => isSameFunction(fn, reference));
      expect(calls(api.cli.messages.fail)).toHaveLength(0);
      expect(calls(api.cli.threads.runControl.acknowledgeStop)).toHaveLength(1);
      expect(killThreadProcesses).toHaveBeenCalledWith(["chat_test123"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["claude-code", false], ["codex", false], ["claude-code", true], ["codex", true],
  ] as const)("%s acknowledges only successful shutdown, failure=%s", async (cliType, shutdownFails) => {
    vi.useFakeTimers();
    try {
      let finishShutdown!: () => void;
      const shutdown = new Promise<void>((resolve, reject) => {
        finishShutdown = () => shutdownFails ? reject(new Error("shutdown failed")) : resolve();
      });
      (mockRunner.shutdown as ReturnType<typeof vi.fn>).mockReturnValue(shutdown);
      // A Codex goal paused on Stop rides the acknowledgment (OS-2277).
      mockRunner.stopReport = () => (cliType === "codex" ? { goalPaused: true } : undefined);
      let aborted = false;
      let queryStep = 0;

      const msg1 = makeUserMessage({
        _id: "msg_user_1" as UnprocessedUserMessage["_id"],
      });

      mockQuery.mockImplementation(async (_fn, args) => {
        if (args && "threadId" in args && "sessionId" in args) {
          return false;
        }

        queryStep += 1;
        if (queryStep === 1) {
          return [msg1];
        }
        if (queryStep === 2) {
          return null;
        }
        return [];
      });

      // The claim watch delivers its current value on subscribe, as Convex does.
      (mockClient.subscribe as ReturnType<typeof vi.fn>).mockImplementation(
        (fn: unknown, _args: unknown, callbacks: { onUpdate: (value: unknown) => void }) => {
          if (isSameFunction(fn, api.cli.threads.runControl.isClaimActiveForSession)) {
            callbacks.onUpdate(false);
          }
          return () => {};
        }
      );

      (mockRunner.execute as ReturnType<typeof vi.fn>).mockImplementation(
        async function* () {
          // Keep this as an async generator for the runner contract without
          // emitting chunks in this test scenario.
          yield* [];
          // Intentionally never yields chunks; the handler must exit by aborting
          // this blocked execution when the claim watch reports inactive
          // ownership.
          while (!aborted) {
            await new Promise<void>((resolve) => {
              setTimeout(resolve, 100);
            });
          }
          return {} satisfies RunnerExecutionResult;
        }
      );
      (mockRunner.abort as ReturnType<typeof vi.fn>).mockImplementation(() => {
        aborted = true;
      });

      const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
      handler.enqueueChat(makePendingChat({ cliType }));

      await vi.advanceTimersByTimeAsync(3_500);

      await waitFor(() => {
        expect(mockRunner.abort).toHaveBeenCalled();
      });

      await waitFor(() => expect(mockRunner.shutdown).toHaveBeenCalled());
      const acknowledgments = () => mockMutation.mock.calls.filter(([fn]) =>
        isSameFunction(fn, api.cli.threads.runControl.acknowledgeStop));
      expect(acknowledgments()).toHaveLength(0);
      finishShutdown();
      await waitFor(() => expect(handler.isProcessing()).toBe(false));
      expect(acknowledgments()).toHaveLength(shutdownFails ? 0 : 1);
      // Stop sweeps the thread's escaped processes before it acknowledges (OS-2678).
      expect(killThreadProcesses).toHaveBeenCalledWith(["chat_test123"]);
      if (!shutdownFails) {
        expect(vi.mocked(killThreadProcesses).mock.invocationCallOrder[0])
          .toBeLessThan(mockMutation.mock.invocationCallOrder[mockMutation.mock.calls.indexOf(acknowledgments()[0])]);
        expect(acknowledgments()[0][1]).toMatchObject({ sessionId, runId: expect.any(String), messageId: expect.any(String) });
        expect(acknowledgments()[0][1].goalPaused).toBe(cliType === "codex" ? true : undefined);
      }

      expect(mockRunner.execute).not.toHaveBeenCalled();
      const failCalls = mockMutation.mock.calls.filter(
        ([, args]) =>
          args &&
          "messageId" in args &&
          "sessionId" in args &&
          "errorMessage" in args
      );
      expect(failCalls).toHaveLength(0);

      const releaseClaimCalls = mockMutation.mock.calls.filter(
        ([, args]) =>
          args &&
          "threadId" in args &&
          "sessionId" in args &&
          !("leaseMs" in args) &&
          !("userMessageIds" in args)
      );
      expect(releaseClaimCalls.length).toBeGreaterThanOrEqual(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // Its finally clears the run's idle watchdog and kills the agent, whatever the claim check says (OS-3213 CR rounds 1-2).
  it.each([
    ...["github-copilot", "antigravity", "opencode", "cursor"].map((cliType) => [cliType, "lost"] as const),
    ["github-copilot", "active"] as const,
    ["github-copilot", "unknown"] as const,
  ])("%s finishes the run's generator when the claim check finds the claim %s", async (cliType, claim) => {
    setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: [null] });
    const answer = mockQuery.getMockImplementation() as (fn: unknown, args: unknown) => Promise<unknown>;
    mockQuery.mockImplementation(async (fn, args) => {
      if (!isSameFunction(fn, api.cli.threads.runControl.isClaimActiveForSession)) return answer(fn, args);
      if (claim === "unknown") throw new Error("network down");
      return claim === "active";
    });
    let stop: ((active: boolean) => void) | undefined;
    (mockClient.subscribe as ReturnType<typeof vi.fn>).mockImplementation(
      (fn: unknown, _args: unknown, callbacks: { onUpdate: (value: unknown) => void }) => {
        if (isSameFunction(fn, api.cli.threads.runControl.isClaimActiveForSession)) stop = callbacks.onUpdate;
        return () => {};
      }
    );
    let finalized = false;
    (mockRunner.execute as ReturnType<typeof vi.fn>).mockImplementation(async function* () {
      try {
        yield { type: "convoy/acp_session", data: "{}" };
        stop?.(false);
        yield { type: "convoy/acp_text", data: "{}" };
        await new Promise<void>(() => {});
        return {} satisfies RunnerExecutionResult;
      } finally {
        finalized = true;
      }
    });

    const handler = createMessageHandler(() => mockRunner, mockClient, sessionId);
    handler.enqueueChat(makePendingChat({ cliType }));
    await waitFor(() => expect(handler.isProcessing()).toBe(false));
    expect(mockRunner.abort).toHaveBeenCalled();
    expect(finalized).toBe(true);
  });

  describe("interaction bridge cancel (OS-1463)", () => {
    function interactionCancelCalls() {
      return mockMutation.mock.calls.filter(
        ([, args]) => args && "requestId" in args && "reason" in args
      );
    }

    function runWithBridgeCancel(opts: { abandoned: boolean; reason?: string }) {
      (mockRunner.execute as ReturnType<typeof vi.fn>).mockImplementation(
        // eslint-disable-next-line require-yield
        async function* (
          _wd: string,
          _prompt: string,
          options: {
            interactionBridge?: {
              cancel(id: string, opts: { abandoned: boolean; reason?: string }): void;
            };
          }
        ) {
          options.interactionBridge?.cancel("req-parked", opts);
          return {} satisfies RunnerExecutionResult;
        }
      );

      setQueryResponses({
        pendingRuns: [[makeUserMessage()], []],
        continuationIds: [null],
      });

      const handler = createMessageHandler(() => mockRunner, mockClient, sessionId, {
        interactionRouter: {
          register: vi.fn(),
          unregister: vi.fn(),
          dispatch: vi.fn(),
        },
      });
      handler.enqueueChat(makePendingChat());
      return waitFor(() => {
        expect(handler.isProcessing()).toBe(false);
      });
    }

    it("waits for creation before cancelling a provider-resolved request", async () => {
      const created = createDeferred();
      const cancelled = createDeferred();
      let bridgeRequested = false;
      const original = mockMutation.getMockImplementation()!;
      mockMutation.mockImplementation((fn, args) => {
        if (isSameFunction(fn, api.cli.interactionRequests.create)) return created.promise;
        if (isSameFunction(fn, api.cli.interactionRequests.cancel)) cancelled.resolve();
        return Reflect.apply(original, undefined, [fn, args]);
      });
      (mockRunner.execute as ReturnType<typeof vi.fn>).mockImplementation(
        // eslint-disable-next-line require-yield
        async function* (_wd: string, _prompt: string, options: RunnerExecutionOptions) {
          const controller = new AbortController();
          const response = options.interactionBridge!.request({ requestId: "racing", kind: "question", payloadJson: "{}" }, controller.signal).catch(() => {});
          options.interactionBridge!.cancel("racing", { abandoned: false, reason: "resolved" });
          controller.abort();
          bridgeRequested = true;
          await cancelled.promise;
          await response;
          return {} satisfies RunnerExecutionResult;
        }
      );
      setQueryResponses({ pendingRuns: [[makeUserMessage()], []], continuationIds: [null] });
      const handler = createMessageHandler(() => mockRunner, mockClient, sessionId, {
        interactionRouter: { register: vi.fn(), unregister: vi.fn(), dispatch: vi.fn() },
      });
      handler.enqueueChat(makePendingChat());
      try {
        await waitFor(() => expect(bridgeRequested).toBe(true));
        expect(interactionCancelCalls()).toHaveLength(0);
      } finally { created.resolve(); }
      await waitFor(() => expect(interactionCancelCalls()).toHaveLength(1));
      await waitFor(() => expect(handler.isProcessing()).toBe(false));
    });

    it("keeps the server row pending when the runner abandons the run", async () => {
      // Abandonment is runner teardown: the pending row is the parked signal
      // the server wind-down turns into waiting_input — it must survive.
      await runWithBridgeCancel({ abandoned: true, reason: "run ended" });
      expect(interactionCancelCalls()).toHaveLength(0);
    });

    it("still cancels the server row when the provider withdraws the request", async () => {
      await runWithBridgeCancel({ abandoned: false, reason: "provider withdrew request" });
      await waitFor(() => {
        expect(interactionCancelCalls()).toHaveLength(1);
      });
      expect(interactionCancelCalls()[0]?.[1]).toMatchObject({
        requestId: "req-parked",
        reason: "provider withdrew request",
      });
    });
  });
});

describe("sliceRunMessagesAtSoloRunBoundary", () => {
  it("returns all messages when none is a runtime command", () => {
    const messages = [makeUserMessage(), makeUserMessage({ _id: "msg_user_2" as UnprocessedUserMessage["_id"] })];
    expect(sliceRunMessagesAtSoloRunBoundary(messages)).toEqual(messages);
  });

  it("runs a leading runtime command alone", () => {
    const command = makeUserMessage({ runtimeCommand: true });
    const prose = makeUserMessage({ _id: "msg_user_2" as UnprocessedUserMessage["_id"] });
    expect(sliceRunMessagesAtSoloRunBoundary([command, prose])).toEqual([command]);
  });

  it("runs a script request alone and cuts prose before one (OS-1886)", () => {
    const script = makeUserMessage({ scriptRequest: { script: "pnpm lint", timeoutMs: 60_000 } });
    const prose = makeUserMessage({ _id: "msg_user_2" as UnprocessedUserMessage["_id"] });
    expect(sliceRunMessagesAtSoloRunBoundary([script, prose])).toEqual([script]);
    expect(sliceRunMessagesAtSoloRunBoundary([prose, script])).toEqual([prose]);
  });

  it("cuts a prose run just before the next runtime command", () => {
    const prose1 = makeUserMessage();
    const prose2 = makeUserMessage({ _id: "msg_user_2" as UnprocessedUserMessage["_id"] });
    const command = makeUserMessage({
      _id: "msg_user_3" as UnprocessedUserMessage["_id"],
      runtimeCommand: true,
    });
    expect(sliceRunMessagesAtSoloRunBoundary([prose1, prose2, command])).toEqual([prose1, prose2]);
  });
});
