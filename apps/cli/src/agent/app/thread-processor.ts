import chalk from "chalk";
import { execFileSync } from "node:child_process";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";
import type { ConvoyClient } from "../../lib/config/convex-client.js";
import {
  CLI_MODES,
  RunnerExecutionError,
  type CliMode,
  type CliRuntimeRunner,
  type ContentChunk,
  type InteractionBridge,
  type PreparedRuntimeExecution,
  type RunnerExecutionResult,
} from "../runtimes/contracts.js";
import { createScriptRunner } from "./script-runner.js";
import { prepareWorktree, unapprovedWorktreeSetupMessage, unapprovedWorktreeSetupNotice } from "./worktree-setup.js";
import { projectFolderInstruction, repositoryContextInstruction, withPromptLine, withRunAttachmentInstructions } from "../runtimes/agent-instructions.js";
import type { RuntimeResolvedAttachment } from "../runtimes/contracts.js";
import type { InteractionRouter } from "./interaction-router.js";
import { getDebugLevel } from "../runtimes/debug.js";
import { getChunkStreamPolicy, isInlineImageAttachment, normalizeCliRuntimeModel, prepareRunExecution, signalsVcsStateChange } from "../runtimes/registry.js";
import { createChunkFlushBuffer, type ChunkFlushBuffer } from "./chunk-flush-buffer.js";
import { createThreadAttachmentCache } from "./thread-attachment-cache.js";
import { captureRunBaseline, captureRunChanges, commitAuthorEnv, createWorktree, gitIdentityEnv, setGitIdentityEnv, folderRepoPaths, getCurrentBranch, isRealChild, readRepoBranches, restoreSavedChanges, type RestoreWorktreeResult, type RunBaseline, type RunDiffSummary } from "../../lib/git/index.js";
import { restoreNoticeMessage } from "./worktree-cleanup.js";
import { lookupRepoPullRequests, lookupThreadPullRequest } from "../../lib/pull-requests.js";
import { DEFAULT_MAX_CONCURRENT_CHATS, MESSAGE_HANDLER_SHUTDOWN_TIMEOUT_MS } from "./runtime-config.js";
import { emitConnectEvent, memoryMessage, type MemoryPressure, type RunPermits } from "../../lib/connect-events.js";
import { killThreadProcesses, oomKills } from "../sdk/runtime/process-group.js";
import { formatWorkspaceNotice, resolveRunWorkspace } from "./workspace-resolution.js";
import { resolveExecutionWorkspace, workingDirectoryExists } from "../../lib/git/worktrees.js";
import { ENV_THREAD_CONTEXT } from "../../lib/constants.js";

const CLAIM_LEASE_MS = 120_000;

/** `heartbeatClaim` refused a renewal: the lease expired or another session holds the claim. */
class ClaimLeaseLostError extends Error {
  constructor() {
    super("Lost chat claim lease");
  }
}
const CLAIM_HEARTBEAT_MS = 30_000;
const ATTACHMENT_CACHE_GC_INTERVAL_MS = 6 * 60 * 60 * 1000;
const CLI_SHUTDOWN_REASON = "CLI stopped during response generation";
const OUT_OF_MEMORY = "Out of memory. This machine had no memory left for agents, so the system ended this run. Retry it, or run fewer tasks at once.";

/** A single pending chat from the listPendingThreads query */
export type PendingChat = FunctionReturnType<typeof api.cli.threads.lists.listPendingThreads>[number];

/** A single unprocessed user message in a claimed chat */
export type UnprocessedUserMessage = FunctionReturnType<typeof api.cli.messages.listUnprocessedUserMessages>[number];
/** A queued user message the user asked to inject into the active run */
export type SteerRequestedUserMessage = FunctionReturnType<typeof api.cli.messages.listSteerRequestedUserMessages>[number];
export type ThreadResumeHandle = FunctionReturnType<typeof api.cli.messages.getResumeHandleForThread>;

export interface MessageHandler {
  /** Add a pending chat to the processing queue */
  enqueueChat(chat: PendingChat): void;
  /** Apply a full `listPendingThreads` result: enqueue each chat, drop parked ones no longer pending (OS-2625). */
  syncPendingChats(chats: PendingChat[]): void;
  /** Whether a chat is currently being processed */
  isProcessing(): boolean;
  /** Run `fn` while none of these threads can start (their pickups wait); null, without running it, when one is running or queued. */
  runExclusive<T>(threadIds: string[], fn: () => Promise<T>): Promise<T | null>;
  /** Stop dispatching and wait for claims and runs without aborting them. */
  drain(): Promise<void>;
  shutdown(): Promise<void>;
}

export interface MessageHandlerOptions {
  memoryPressureLevel?: () => number;
  attachmentCacheDir?: string;
  attachmentCacheTtlMs?: number;
  attachmentCacheGcIntervalMs?: number;
  maxConcurrentChats?: number;
  /** The service limits the runs, instead of `maxConcurrentChats`. */
  permits?: RunPermits;
  interactionRouter?: InteractionRouter;
  /** Whether this worker may start another turn now; without it the messages stay queued for the next worker. */
  canRun?: () => boolean;
  /** A claim got no answer, so its thread still waits: the caller lists the waiting threads again. */
  onClaimFailed?: () => void;
  /** The working directory's repos by relative path, [] unless it is a multi-repo folder; syncs them in the background, or before resolving with `published`. */
  syncRepos?: (folder: string, options?: { published?: boolean }) => Promise<string[]>;
  /** Rescans the parents' worktrees into the profile; called once as each run ends. Spec: docs/specs/cli-worktrees.md#run-end-rescan */
  syncWorktrees?: (parentPaths: string[]) => Promise<unknown>;
  /** Sends a repository's branches to the composer that last asked for them. Spec: docs/specs/cli-worktrees.md#a-deleted-base-branch */
  resendBranches?: (path: string) => Promise<void>;
  /** One per script run (OS-1886), so abort stays scoped to its chat; defaults to the real `bash -c` runner. */
  createScriptRunner?: () => CliRuntimeRunner;
  /** A team Space: its agent can't attach to the reply, report Checks or edit agent files yet (cli-team-environments.md#agent-access-to-convoy). */
  team?: boolean;
  /** The project's service account's Space: a run sees its own repository only (docs/specs/automations.md#run-as-project). */
  projectRun?: boolean;
}

function macMemoryPressureLevel(): number {
  if (process.platform !== "darwin") return 0;
  try {
    const level = execFileSync("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"], {
      encoding: "utf8", timeout: 500, maxBuffer: 1024, stdio: ["ignore", "pipe", "ignore"],
    });
    return Number(level);
  } catch {
    return 0;
  }
}

function normalizeCliMode(mode: unknown): CliMode | undefined {
  return CLI_MODES.includes(mode as CliMode) ? (mode as CliMode) : undefined;
}

function extractMessageText(message: UnprocessedUserMessage): string {
  return message.content.map((chunk: { data: string }) => chunk.data).join("\n");
}

/**
 * Select messages for one run while honoring solo-run boundaries. A runtime
 * command ("/compact") is always its own run so runtimes can deliver it raw,
 * and so is a Workflow script request (OS-1886), which the script runner
 * executes; prose messages share a run up to the next boundary. Remaining
 * messages are picked up by the following loop iteration.
 */
export function sliceRunMessagesAtSoloRunBoundary(messages: UnprocessedUserMessage[]): UnprocessedUserMessage[] {
  const boundary = messages.findIndex((message) => message.runtimeCommand === true || message.scriptRequest !== undefined);
  if (boundary === 0) {
    return messages.slice(0, 1);
  }
  if (boundary > 0) {
    return messages.slice(0, boundary);
  }
  return messages;
}

type ResolvedAttachmentMap = Map<string, RuntimeResolvedAttachment[]>;

async function resolveAttachmentsForMessages(
  cliType: string,
  threadId: string,
  messages: UnprocessedUserMessage[],
  cache: ReturnType<typeof createThreadAttachmentCache>
): Promise<ResolvedAttachmentMap> {
  const resolved = new Map<string, RuntimeResolvedAttachment[]>();

  for (const message of messages) {
    const messageAttachments: RuntimeResolvedAttachment[] = [];

    for (const attachment of message.attachments) {
      if (!attachment.url) {
        continue;
      }

      let localPath: string;
      try {
        localPath = await cache.ensureLocalPath({
          threadId,
          storageId: attachment.storageId,
          fileName: attachment.fileName,
          url: attachment.url,
        });
      } catch (error) {
        console.warn("[Attachment] Failed to resolve local attachment path", {
          storageId: attachment.storageId,
          fileName: attachment.fileName,
          error: error instanceof Error ? error.message : String(error),
        });
        continue;
      }

      messageAttachments.push({
        storageId: attachment.storageId,
        fileName: attachment.fileName,
        contentType: attachment.contentType,
        localPath,
        inlineImage: isInlineImageAttachment(cliType, attachment.contentType),
        ...(attachment.annotation ? { annotation: attachment.annotation } : {}),
      });
    }

    resolved.set(message._id as string, messageAttachments);
  }

  return resolved;
}

function resolveRunCliMode(messages: UnprocessedUserMessage[]): CliMode | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const mode = normalizeCliMode(messages[index]?.cliMode);
    if (mode) {
      return mode;
    }
  }
  return undefined;
}

function resolveRunCliModel(cliType: string, messages: UnprocessedUserMessage[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const model = normalizeCliRuntimeModel(cliType, messages[index]?.cliModel);
    if (model) {
      return model;
    }
  }
  return undefined;
}

function debugClaimEvent(kind: string, payload: unknown): void {
  if (getDebugLevel() < 1) {
    return;
  }

  let rendered = "";
  try {
    rendered =
      typeof payload === "string" ? payload : JSON.stringify(payload, (_key, value) => (typeof value === "bigint" ? String(value) : value));
  } catch {
    rendered = String(payload);
  }

  const compact = rendered.replace(/\s+/g, " ").trim();
  console.log(`[Claim:${kind}] ${compact}`);
}

function isStaleRunStartError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return error.message.includes("One or more user messages are no longer pending");
}

/**
 * Create a handler that processes pending threads with bounded concurrency.
 *
 * Flow per chat: claimThread -> while(listUnprocessedUserMessages) startRunResponse -> stream -> complete/fail -> releaseClaim
 */
export function createMessageHandler(
  createRunner: (cliType: string) => CliRuntimeRunner | null,
  client: ConvoyClient,
  sessionId: string,
  options: MessageHandlerOptions = {}
): MessageHandler {
  const configuredMaxConcurrentChats = options.maxConcurrentChats;
  const maxConcurrentChats =
    configuredMaxConcurrentChats != null && Number.isInteger(configuredMaxConcurrentChats) && configuredMaxConcurrentChats > 0
      ? configuredMaxConcurrentChats
      : DEFAULT_MAX_CONCURRENT_CHATS;
  const { permits } = options;
  if (permits) permits.start = () => !draining && !shuttingDown && !isMemoryCritical() && startNext();
  const newScriptRunner = options.createScriptRunner ?? createScriptRunner;
  // A team worker's own git identity, back in force when the deployment names no bot (cli-team-environments.md#commits-in-a-space).
  const workerGitIdentity = options.team ? gitIdentityEnv() : undefined;
  const memoryPressureLevel = options.memoryPressureLevel ?? macMemoryPressureLevel;
  let pressureRetry: NodeJS.Timeout | undefined;
  let pressure: MemoryPressure = null;
  const queue: PendingChat[] = [];
  const queuedChatIds = new Set<string>();
  const activeChatIds = new Set<string>();
  /** The active ones whose claim is being given back. */
  const releases = new Map<string, Promise<void>>();
  // Threads worktree cleanup holds (docs/specs/cli-worktrees.md#automatic-cleanup): their pickups defer like an active one's.
  const exclusiveChatIds = new Set<string>();
  // Threads that flipped back to pending while their worker was still
  // running (edit-resend, OS-1374): the pending-list subscription fires once
  // at that moment and not again after the worker exits, so remember the
  // chat and re-enqueue it when the worker drains.
  const deferredChats = new Map<string, PendingChat>();
  const activeRunners = new Map<string, CliRuntimeRunner>();
  /** Every thread this worker ran, swept at shutdown (OS-2678). */
  const ranThreadIds = new Set<string>();
  const typedSessionId = sessionId as Id<"cliSessions">;
  const attachmentCache = createThreadAttachmentCache({
    rootDir: options.attachmentCacheDir,
    ttlMs: options.attachmentCacheTtlMs,
  });
  void attachmentCache.runGc();
  const attachmentGcInterval = setInterval(() => {
    void attachmentCache.runGc();
  }, options.attachmentCacheGcIntervalMs ?? ATTACHMENT_CACHE_GC_INTERVAL_MS);
  attachmentGcInterval.unref?.();

  let shuttingDown = false;
  let draining = false;
  const idleWaiters: Array<() => void> = [];

  function resolveIdleWaitersIfIdle(): void {
    if (activeChatIds.size !== 0) {
      return;
    }
    while (idleWaiters.length > 0) {
      const resolve = idleWaiters.shift();
      resolve?.();
    }
  }

  async function waitForWorkersToDrain(timeoutMs: number): Promise<boolean> {
    if (activeChatIds.size === 0) {
      return true;
    }

    let idleResolver: (() => void) | null = null;
    let timeoutHandle: NodeJS.Timeout | null = null;
    const drainedPromise = new Promise<"drained">((resolve) => {
      idleResolver = () => {
        resolve("drained");
      };
      idleWaiters.push(idleResolver);
    });
    const timeoutPromise = new Promise<"timeout">((resolve) => {
      timeoutHandle = setTimeout(() => {
        resolve("timeout");
      }, timeoutMs);
      timeoutHandle.unref?.();
    });

    const result = await Promise.race([drainedPromise, timeoutPromise]);
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }

    if (result === "timeout" && idleResolver) {
      const idleResolverIndex = idleWaiters.indexOf(idleResolver);
      if (idleResolverIndex >= 0) {
        idleWaiters.splice(idleResolverIndex, 1);
      }
    }

    return result === "drained";
  }

  async function ensureClaimHeartbeat(threadId: Id<"cliThreads">): Promise<void> {
    debugClaimEvent("heartbeat_request", {
      threadId: threadId as string,
      leaseMs: CLAIM_LEASE_MS,
    });

    let ok = false;
    try {
      ok = await client.mutation(api.cli.threads.runControl.heartbeatClaim, {
        threadId,
        sessionId: typedSessionId,
        leaseMs: CLAIM_LEASE_MS,
      });
    } catch (error) {
      debugClaimEvent("heartbeat_error", {
        threadId: threadId as string,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }

    if (!ok) {
      debugClaimEvent("lease_lost", {
        threadId: threadId as string,
      });
      throw new ClaimLeaseLostError();
    }

    debugClaimEvent("heartbeat_ok", {
      threadId: threadId as string,
      leaseMs: CLAIM_LEASE_MS,
    });
  }

  async function processChat(chat: PendingChat, runner: CliRuntimeRunner): Promise<void> {
    const shortId = (chat._id as string).slice(0, 8);

    // While the worktree spec is pending, `workingDirectory` is the parent
    // repo; it is swapped for the created worktree before the first run.
    let workingDirectory = chat.workingDirectory;
    let pendingWorktree = chat.worktree?.status === "pending" ? chat.worktree : null;
    let executionWorktree = chat.worktree;
    // A repo or repo-worktree thread's folder, as the server resolves it (cli-multi-repo-projects.md#folder-access).
    let projectFolder = chat.projectFolder;
    /** The repository in `projectFolder` this thread works in, also through a worktree. */
    const projectRepo = () => (executionWorktree && !pendingWorktree ? executionWorktree.parentPath : workingDirectory);
    let workspaceNotice = chat.previousWorkingDirectory
      ? { previousPath: chat.previousWorkingDirectory, path: workingDirectory }
      : undefined;

    // Branch snapshot (OS-1247), per repo in a multi-repo folder (OS-2523); null (detached HEAD / non-Git)
    // clears it. Display metadata only — fail soft, never block the run.
    const reportBranch = async (path: string, repoPaths: string[] | null): Promise<void> => {
      try {
        await client.mutation(api.cli.threads.runControl.reportExecutionBranch, {
          threadId: chat._id,
          sessionId: typedSessionId,
          ...(repoPaths ? { repos: await readRepoBranches(path, repoPaths) } : { branch: (await getCurrentBranch(path)) ?? undefined }),
          path,
        });
      } catch {
        // ignore: branch display must never interfere with execution
      }
    };

    // Branch + last-known PR (OS-1370) snapshot. Display metadata
    // only — strictly fail-soft, must never interfere with execution.
    const reportVcsSnapshot = async (): Promise<void> => {
      const repoPaths = await folderRepoPaths(workingDirectory);
      await reportBranch(workingDirectory, repoPaths);

      // A failed lookup reports nothing (last-known snapshot survives); only
      // a successful lookup writes — or clears — the snapshot.
      try {
        if (repoPaths) {
          const repos = await lookupRepoPullRequests(workingDirectory, repoPaths);
          if (repos.length > 0) {
            await client.mutation(api.cli.threads.runControl.reportPullRequest, {
              threadId: chat._id, sessionId: typedSessionId, repos, path: workingDirectory,
            });
          }
          return;
        }
        const lookup = await lookupThreadPullRequest(workingDirectory);
        if (lookup) {
          await client.mutation(api.cli.threads.runControl.reportPullRequest, {
            threadId: chat._id,
            sessionId: typedSessionId,
            pullRequest: lookup.pullRequest ?? undefined,
            path: workingDirectory,
          });
        }
      } catch {
        // ignore: PR display must never interfere with execution
      }
    };

    // Mid-run VCS signals (OS-1386 vcs_state_changed, OS-1387
    // code_change_published) coalesce into one in-flight refresh with a
    // trailing re-run, so a burst of commits spawns one forge-CLI lookup.
    let vcsRefreshRunning = false;
    let vcsRefreshQueued = false;
    const scheduleVcsSnapshotRefresh = (): void => {
      if (vcsRefreshRunning) {
        vcsRefreshQueued = true;
        return;
      }
      vcsRefreshRunning = true;
      void (async () => {
        do {
          vcsRefreshQueued = false;
          await reportVcsSnapshot();
        } while (vcsRefreshQueued);
        vcsRefreshRunning = false;
      })();
    };

    const claimed = await client.mutation(api.cli.threads.runControl.claimThread, {
      threadId: chat._id,
      sessionId: typedSessionId,
      leaseMs: CLAIM_LEASE_MS,
    }).catch((error: unknown) => {
      options.onClaimFailed?.();
      throw error;
    });

    if (!claimed) {
      console.log(chalk.dim(`[Skip] chat ${shortId} already claimed`));
      return;
    }

    console.log(chalk.dim(`[Claimed] chat ${shortId}`));
    emitConnectEvent({ event: "thread", phase: "claimed", threadId: chat._id as string });

    let ran = false;
    try {
      while (!draining) {
        if (shuttingDown) {
          break;
        }

        // ConvoyClient injects the configured API key on every query.
        const allPendingMessages: UnprocessedUserMessage[] = await client.query(api.cli.messages.listUnprocessedUserMessages, {
          threadId: chat._id,
          includeInterruptedContext: chat.cliType === "claude-code" || chat.cliType === "codex",
        });

        const queuedMessages = allPendingMessages.filter((message) => !message.contextOnly);
        // Shutdown aborts the runners registered when it starts; one created after this query never hears it (OS-2985).
        if (queuedMessages.length === 0 || draining || shuttingDown) {
          break;
        }
        // A run's permit covers one turn, so a thread with follow-ups waits in line again.
        if (isMemoryCritical() || permits && ran) {
          deferredChats.set(chat._id as string, chat);
          break;
        }

        const pendingMessages = sliceRunMessagesAtSoloRunBoundary(queuedMessages);
        // A script request is always a solo run (the boundary above), executed
        // by the script runner in place of the agent runtime (OS-1886).
        const scriptRequest = pendingMessages[0]?.scriptRequest;
        // Script and runtime-command runs skip the agent-facing extras (interrupted context, attach line, notices).
        const isPlainRun = !scriptRequest && !pendingMessages[0]?.runtimeCommand;
        const runRunner = scriptRequest ? newScriptRunner() : runner;
        activeRunners.set(chat._id as string, runRunner);
        ranThreadIds.add(chat._id as string);

        await ensureClaimHeartbeat(chat._id);

        const includesInterruptedContext = isPlainRun &&
          (chat.cliType === "claude-code" || chat.cliType === "codex");
        const inputMessages = includesInterruptedContext
          ? [...allPendingMessages.filter((message) => message.contextOnly), ...pendingMessages] : pendingMessages;
        const resolvedAttachments = await resolveAttachmentsForMessages(chat.cliType, chat._id as string, inputMessages, attachmentCache);
        const cliMode = resolveRunCliMode(pendingMessages);
        const cliModel = resolveRunCliModel(chat.cliType, pendingMessages);
        const runtimeExecution: PreparedRuntimeExecution = scriptRequest
          ? { prompt: scriptRequest.script, inputFormat: "prompt" }
          : await prepareRunExecution(chat.cliType, {
              messages: inputMessages.map((message) => ({
                contextOnly: message.contextOnly,
                id: message._id as string,
                createdAt: message.createdAt,
                cliMode: normalizeCliMode(message.cliMode),
                taskRef: message.task?.refId,
                pullRequest: message.pullRequest,
                issue: message.issue,
                artifacts: message.artifacts,
                contentText: extractMessageText(message),
                runtimeCommand: !message.contextOnly && message.runtimeCommand === true,
                attachments: resolvedAttachments.get(message._id as string) ?? [],
              })),
            });
        const resume: ThreadResumeHandle = await client.query(api.cli.messages.getResumeHandleForThread, {
          threadId: chat._id,
        });
        // A deleted repo, or one that became a link, leaves the server's list first, so the run starts in its folder (cli-multi-repo-projects.md#vanished-repo).
        const ownRepo = projectRepo();
        if (projectFolder && ownRepo && !(await isRealChild(projectFolder, ownRepo))) {
          await options.syncRepos?.(projectFolder, { published: true }).catch(() => []);
        }
        // Preparing can take long. A drain, or a folder gone by now, starts no run.
        if (draining || shuttingDown || options.canRun?.() === false) break;
        if (isMemoryCritical()) {
          deferredChats.set(chat._id as string, chat);
          break;
        }
        let started: FunctionReturnType<typeof api.cli.messages.startRunResponse> | undefined;
        try {
          started = await client.mutation(api.cli.messages.startRunResponse, {
            threadId: chat._id,
            sessionId: typedSessionId,
            userMessageIds: pendingMessages.map((message) => message._id),
          });
        } catch (error) {
          if (isStaleRunStartError(error)) {
            console.log(chalk.dim(`[Skip] chat ${shortId} stale pending message snapshot while starting run`));
            continue;
          }

          const isClaimActive = await client.query(api.cli.threads.runControl.isClaimActiveForSession, {
            threadId: chat._id,
            sessionId: typedSessionId,
          });
          if (!isClaimActive) {
            console.log(chalk.dim(`[Skip] chat ${shortId} claim no longer active`));
            break;
          }

          throw error;
        }

        if (!started) {
          console.log(chalk.dim(`[Skip] chat ${shortId} could not start a response run for pending messages`));
          continue;
        }

        ran = true;
        emitConnectEvent({ event: "thread", phase: "streaming", threadId: chat._id as string, runId: started.runId });
        // One bot per deployment: every run of this team worker, and its own commits, author as it.
        if (workerGitIdentity) setGitIdentityEnv(started.commitAuthor ? commitAuthorEnv(started.commitAuthor) : workerGitIdentity);
        let runExecution = isPlainRun && !options.team
          ? withRunAttachmentInstructions(runtimeExecution, {
              threadId: chat._id as string,
              messageId: started.assistantMessageId as string,
              sessionId: typedSessionId as string,
            })
          : runtimeExecution;

        let execution: AsyncGenerator<ContentChunk, RunnerExecutionResult, unknown> | undefined;
        let claimLost = false;
        let claimHeartbeatError: Error | null = null;
        let claimPollError: Error | null = null;
        // Latched: a Stop that lands before the worktree setup script spawns still stops it.
        const runAbort = new AbortController();
        const abortRun = () => {
          runRunner.abort();
          runAbort.abort();
        };
        let claimHeartbeatTimer: NodeJS.Timeout | null = null;
        let unsubscribeClaim: (() => void) | null = null;
        let flushBuffer: ChunkFlushBuffer | null = null;
        const oomKillsBefore = oomKills();
        // A stopped run's last upload, which teardown does not wait for (OS-3224).
        let stoppedUpload: Promise<void> | undefined;
        let unsubscribeSteer: (() => void) | null = null;
        // Serializes steer handling; every link catches, so awaiting it never throws.
        let steerChain: Promise<void> = Promise.resolve();
        let lastHeartbeatAt = Date.now();
        let renewal: Promise<void> | undefined;
        const renewClaim = () => {
          renewal ??= ensureClaimHeartbeat(chat._id).finally(() => {
            renewal = undefined;
          });
          return renewal;
        };

        try {
          claimHeartbeatTimer = setInterval(() => {
            if (renewal || claimHeartbeatError) return;
            void renewClaim().catch((error) => {
              if (!claimHeartbeatTimer) return;
              if (!claimHeartbeatError) {
                claimHeartbeatError = error instanceof Error ? error : new Error(String(error));
              }
              abortRun();
            });
          }, CLAIM_HEARTBEAT_MS);
          claimHeartbeatTimer.unref?.();

          // Watch the claim instead of polling it: a poll's cost scaled with run
          // duration (a 20-minute run re-read the thread 400×), and a
          // subscription reacts on the write rather than up to an interval later
          // (OS-1719).
          unsubscribeClaim = client.subscribe(
            api.cli.threads.runControl.isClaimActiveForSession,
            { threadId: chat._id, sessionId: typedSessionId, messageId: started.assistantMessageId },
            {
              onUpdate: (isClaimActive) => {
                if (isClaimActive || claimPollError) {
                  return;
                }
                claimPollError = new Error("Chat claim no longer active");
                abortRun();
              },
              onError: (error) => {
                if (claimPollError) {
                  return;
                }
                claimPollError = error instanceof Error ? error : new Error(String(error));
                abortRun();
              },
            }
          );

          const workspace = started.workspace ?? (pendingWorktree
            ? await client.query(api.cli.worktrees.getExecutionWorkspace, { threadId: chat._id, sessionId: typedSessionId })
            : undefined);
          if (workspace?.repoRemoved && workspace.previousPath) {
            const moved = { previousPath: workspace.previousPath, path: workspace.path };
            await client.mutation(api.cli.messages.appendRunContent, {
              messageId: started.assistantMessageId,
              sessionId: typedSessionId,
              chunks: [{ type: "convoy_notice", data: JSON.stringify({
                code: "workspace-recovered", title: "Working directory recovered", message: formatWorkspaceNotice(moved), change: "folder", ...moved,
              }) }],
            });
          }
          if (workspace) {
            projectFolder = workspace.projectFolder;
            workingDirectory = workspace.path;
            executionWorktree = workspace.worktree;
            pendingWorktree = workspace.worktree?.status === "pending" ? workspace.worktree : null;
          }
          const repo = projectRepo();
          if (projectFolder && repo && await workingDirectoryExists(repo) && !(await isRealChild(projectFolder, repo))) {
            throw new Error(`${repo} is a link to another folder now, so nothing ran there. Put the repository back, or start a thread in the project's folder.`);
          }
          let createdWorktreeThisRun = false;

          // One factory for the setup output and the run, so both stream under the runtime's policy.
          const newFlushBuffer = (onFailure?: () => void) => createChunkFlushBuffer({
            onFailure,
            policy: getChunkStreamPolicy(chat.cliType),
            secrets: client.secrets,
            send: (chunks) =>
              client.mutation(api.cli.messages.appendRunContent, {
                messageId: started.assistantMessageId,
                sessionId: typedSessionId,
                chunks,
              }),
          });

          if (pendingWorktree) {
            const spec = pendingWorktree;
            const setup = started.worktreeSetup;
            if (setup?.status === "unapproved") {
              await client.mutation(api.cli.messages.appendRunContent, {
                messageId: started.assistantMessageId,
                sessionId: typedSessionId,
                chunks: [unapprovedWorktreeSetupNotice(setup.repoKey)],
              });
              throw new Error(unapprovedWorktreeSetupMessage(setup.repoKey));
            }
            await resolveExecutionWorkspace(workingDirectory);
            await client.mutation(api.cli.messages.appendRunContent, {
              messageId: started.assistantMessageId,
              sessionId: typedSessionId,
              chunks: [
                {
                  type: "convoy_notice",
                  data: JSON.stringify({
                    code: "worktree-create",
                    title: "Worktree",
                    message: `Creating worktree for branch \`${spec.branch}\`${spec.baseRef ? ` from \`${spec.baseRef}\`` : ""}…`,
                    previousPath: workingDirectory, branch: spec.branch, baseRef: spec.baseRef,
                  }),
                },
              ],
            });

            // Idempotent: an existing worktree on this branch (from a prior
            // failed attempt) is reused instead of erroring. The setup script
            // runs before `resolveCreated`, so a failure leaves the worktree pending.
            // A rejected append stops the script at once, even if it prints nothing more.
            const setupFlush = newFlushBuffer(abortRun);
            flushBuffer = setupFlush;
            const setupRunner = newScriptRunner();
            // CLI shutdown aborts `activeRunners`; route it to the latched abort.
            activeRunners.set(chat._id as string, { ...setupRunner, abort: abortRun });
            // A shutdown that already ran its abort loop missed this runner (OS-2985).
            if (shuttingDown) abortRun();
            const prepared = await prepareWorktree({
              parentPath: workingDirectory,
              branch: spec.branch,
              create: async () => {
                const created = await createWorktree({
                  parentPath: workingDirectory,
                  branch: spec.branch,
                  baseRef: spec.baseRef,
                  startFromOrigin: spec.startFromOrigin,
                  team: options.team,
                  ...(started.threadContext && { fetchEnv: { [ENV_THREAD_CONTEXT]: started.threadContext } }),
                }).catch((error: unknown) => {
                  // The failure may have dropped a deleted base branch.
                  void options.resendBranches?.(workingDirectory).catch(() => undefined);
                  throw error;
                });
                // Saved changes belong to the branch: whichever thread brings its worktree back restores them
                // (docs/specs/cli-worktrees.md#automatic-cleanup). Said now, before setup or resolution can fail.
                const outcome: RestoreWorktreeResult = await restoreSavedChanges(created.path, spec.branch)
                  .catch((error: unknown) => ({ kept: `git failed: ${error instanceof Error ? error.message : String(error)}` }));
                // A reused worktree with nothing to restore was never removed (cleanup kept it), or a sibling restored it.
                if (outcome !== "none" || (spec.restore && !created.reused)) {
                  // Never fails the creation: a throw here, before setup marks the worktree, would skip setup on Retry.
                  await client.mutation(api.cli.messages.appendRunContent, {
                    messageId: started.assistantMessageId,
                    sessionId: typedSessionId,
                    chunks: [{ type: "convoy_notice", data: JSON.stringify({
                      code: "worktree-restored", title: "Worktree", message: restoreNoticeMessage(spec.restore, outcome, spec.branch),
                    }) }],
                  }).catch((error: unknown) => console.warn(chalk.yellow(`[Worktree] restore notice not sent: ${error instanceof Error ? error.message : String(error)}`)));
                }
                return created;
              },
              setup: setup?.status === "approved" ? setup : undefined,
              signal: runAbort.signal,
              threadId: chat._id as string,
              // The script's own context, whose git only reads; an older backend's tokens never push anyway (OS-2688).
              threadContext: setup?.status === "approved" ? (setup.threadContext ?? started.threadContext) : started.threadContext,
              cliType: chat.cliType,
              runner: setupRunner,
              emit: (chunk) => {
                setupFlush.enqueue(chunk);
                if (setupFlush.failure) abortRun();
              },
            }).then((result) => ({ result }), (error: unknown) => ({ error }));
            // A Stop returns from prepareWorktree before the script's kill ends; wait, so shutdown never exits mid-kill (OS-2985).
            await setupRunner.shutdown();
            activeRunners.set(chat._id as string, runRunner);
            // Drain first: the failure path stops the buffer, which would drop the script's last output.
            await setupFlush.drain();
            if (shuttingDown) throw new RunnerExecutionError(CLI_SHUTDOWN_REASON);
            if (claimHeartbeatError) throw claimHeartbeatError;
            if (claimPollError) throw claimPollError;
            if ("error" in prepared) throw prepared.error;
            const created = prepared.result;
            await client.mutation(api.cli.worktrees.resolveCreated, {
              threadId: chat._id,
              sessionId: typedSessionId,
              path: created.path,
              branch: spec.branch,
            });

            // Replaces the "Creating worktree…" divider (docs/specs/cli-worktrees.md#worktree-change-notices).
            await client.mutation(api.cli.messages.appendRunContent, {
              messageId: started.assistantMessageId,
              sessionId: typedSessionId,
              chunks: [{ type: "convoy_notice", data: JSON.stringify({
                code: "worktree-created", title: "Worktree",
                message: `Created worktree for branch \`${spec.branch}\` at ${created.path}.`,
                change: "created", previousPath: workingDirectory, path: created.path, branch: spec.branch, baseRef: spec.baseRef,
              }) }],
            });

            createdWorktreeThisRun = true;
            workingDirectory = created.path;
            executionWorktree = { ...spec, status: "created" };
            pendingWorktree = null;
            console.log(chalk.dim(`[Worktree] chat ${shortId} → ${created.path}${created.reused ? " (reused)" : ""}`));
          }

          let checkpointRunId = started.runId;
          const resolveWorkspace = async (snapshot?: FunctionReturnType<typeof api.cli.worktrees.getExecutionWorkspace>) => {
            const resolved = await resolveRunWorkspace(client, chat._id, typedSessionId, {
              workingDirectory, executionWorktree, workspaceNotice,
            }, snapshot);
            // The first run after `convoy threads move-worktree` shows the move (cli-worktrees.md#agent-driven-worktree-move).
            const movedByAgent = snapshot?.movedByAgent === true && resolved.workingDirectory === snapshot.path;
            if ((movedByAgent || resolved.workingDirectory !== workingDirectory) && resolved.workspaceNotice) {
              await client.mutation(api.cli.messages.appendRunContent, {
                messageId: started.assistantMessageId,
                sessionId: typedSessionId,
                chunks: [{ type: "convoy_notice", data: JSON.stringify({
                  code: movedByAgent ? "workspace-moved" : "workspace-recovered",
                  title: movedByAgent ? "Working directory moved" : "Working directory recovered",
                  message: formatWorkspaceNotice(resolved.workspaceNotice),
                  // Recovery keeps the worktree only when Git found it at a new path.
                  change: movedByAgent ? "agent" : resolved.executionWorktree ? "moved" : "parent",
                  ...resolved.workspaceNotice,
                  branch: await getCurrentBranch(resolved.workingDirectory).catch(() => null) ?? undefined,
                }) }],
              });
            }
            return resolved;
          };
          const snapshotRunStart = async (path: string, runId: string): Promise<RunBaseline | null> => {
            // Record the checkout actually used for this run.
            await reportBranch(path, await folderRepoPaths(path));

            // Pre-run git checkpoint (OS-1142), per repo in a multi-repo folder. Fail soft:
            // a checkpoint problem must never block the run; null also covers non-git directories.
            try {
              return await captureRunBaseline(path, chat._id as string, runId, { folder: projectFolder });
            } catch (error) {
              console.warn(
                chalk.yellow(
                  `[Checkpoint] chat ${shortId} pre-run capture failed: ${error instanceof Error ? error.message : String(error)}`
                )
              );
            }
            return null;
          };
          ({ workingDirectory, executionWorktree, workspaceNotice } = await resolveWorkspace(
            createdWorktreeThisRun ? undefined : workspace,
          ));
          let checkpointBaseline = await snapshotRunStart(workingDirectory, checkpointRunId);
          let additionalDirectories: string[] | undefined;
          if (isPlainRun) {
            const repos = await options.syncRepos?.(projectFolder ?? workingDirectory).catch((error: unknown) => {
              console.warn(chalk.yellow(`[Repos] chat ${shortId} scan failed: ${error instanceof Error ? error.message : String(error)}`));
              return [];
            }) ?? [];
            // A project run reports its clones but is told of no other repository, nor given the folder that holds them.
            if (repos.length > 0 && !options.projectRun) {
              runExecution = withPromptLine(runExecution, projectFolder
                ? projectFolderInstruction(projectFolder, workingDirectory, repos)
                : repositoryContextInstruction(repos));
            }
            additionalDirectories = projectFolder && repos.length > 0 && !options.projectRun ? [projectFolder] : undefined;
          }

          const interactionRouter = options.interactionRouter;
          const interactionCreates = new Map<string, Promise<unknown>>();
          const interactionBridge: InteractionBridge | undefined = interactionRouter
            ? {
                request(input, signal) {
                  return new Promise<string>((resolve, reject) => {
                    if (signal.aborted) {
                      reject(new Error("Approval request aborted"));
                      return;
                    }

                    const cleanup = () => {
                      interactionRouter.unregister(input.requestId);
                      signal.removeEventListener("abort", onAbort);
                    };
                    const onAbort = () => {
                      cleanup();
                      // Deliberately no server-side cancel (OS-1463): an abort is the CLI
                      // abandoning the run, and the pending row is the signal the wind-down
                      // mutations use to park the thread as waiting_input instead of failing
                      // it. They cancel the thread's pending rows themselves; racing a
                      // fire-and-forget cancel against them destroyed the signal.
                      reject(new Error("Approval request aborted"));
                    };

                    // Register before creating the row so an instant answer
                    // from the standing subscription cannot be missed.
                    interactionRouter.register(input.requestId, (responseJson) => {
                      cleanup();
                      resolve(responseJson);
                    });
                    signal.addEventListener("abort", onAbort);

                    const creation = client
                      .mutation(api.cli.interactionRequests.create, {
                        threadId: chat._id,
                        messageId: started.assistantMessageId,
                        sessionId: typedSessionId,
                        requestId: input.requestId,
                        kind: input.kind,
                        payloadJson: input.payloadJson,
                        expiresAt: Date.now() + CLAIM_LEASE_MS,
                      })
                      .catch((error) => {
                        cleanup();
                        reject(error instanceof Error ? error : new Error(String(error)));
                      });
                    interactionCreates.set(input.requestId, creation);
                    void creation.finally(() => interactionCreates.delete(input.requestId));
                  });
                },
                cancel(requestId, opts) {
                  interactionRouter.unregister(requestId);
                  // Abandonment (runner teardown/abort) keeps the server row pending (OS-1463):
                  // it is the signal the wind-down mutations use to park the thread as
                  // waiting_input, and they cancel the thread's rows themselves. Only a
                  // provider-withdrawn request — the run continues without it — cancels here.
                  if (opts.abandoned) {
                    return;
                  }
                  void (interactionCreates.get(requestId) ?? Promise.resolve())
                    .then(() => client.mutation(api.cli.interactionRequests.cancel, {
                      threadId: chat._id,
                      sessionId: typedSessionId,
                      requestId,
                      reason: opts.reason,
                    }))
                    .catch(() => {});
                },
              }
            : undefined;

          const steerRunner = runRunner.steer?.bind(runRunner);

          const deliversWorkspaceNotice = isPlainRun;
          const openExecution = () => {
            if (claimHeartbeatError) throw claimHeartbeatError;
            if (claimPollError) throw claimPollError;
            return runRunner.execute(workingDirectory, runExecution.prompt, {
              cliType: chat.cliType,
              threadId: chat._id as string,
              threadContext: started.threadContext,
              team: options.team,
              projectRun: options.projectRun,
              workflowStep: started.workflowStep,
              continuationId: resume?.continuationId,
              claudeResumeFallbacks: resume?.claudeResumeFallbacks,
              forkTurnId: resume?.forkTurnId,
              cliMode,
              cliModel,
              // Bound Project agent (OS-1138): the creation-time prompt
              // snapshot, never a live lookup. Attribution-only bindings carry
              // a name but no snapshot — runners then deliver nothing.
              agentPrompt: chat.agentPromptSnapshot,
              agentName: chat.agentName,
              agentFiles: chat.agentFiles,
              workspaceNotice: deliversWorkspaceNotice && workspaceNotice
                ? formatWorkspaceNotice(workspaceNotice) : undefined,
              resolvedCliModel: started.resolvedCliModel,
              resolvedCliEffort: started.resolvedCliEffort,
              requireContinuation: resume !== null,
              inputFormat: runExecution.inputFormat,
              bootstrapInput: runExecution.bootstrapInput,
              runtimeCommand: runExecution.runtimeCommand,
              rawRuntimeCommand: runExecution.rawRuntimeCommand,
              scriptRequest,
              interactionBridge,
              steerEnabled: steerRunner !== undefined,
              additionalDirectories,
            });
          };

          execution = openExecution();

          if (steerRunner) {
            const startedRun = started;
            const handledSteerIds = new Set<string>();

            const handleSteeredMessages = async (messages: SteerRequestedUserMessage[]): Promise<void> => {
              const fresh = messages.filter((message) => !handledSteerIds.has(message._id as string));
              if (fresh.length === 0) {
                return;
              }
              for (const message of fresh) {
                handledSteerIds.add(message._id as string);
              }

              const steerAttachments = await resolveAttachmentsForMessages(
                chat.cliType,
                chat._id as string,
                fresh,
                attachmentCache
              );
              const injection = await prepareRunExecution(chat.cliType, {
                messages: fresh.map((message) => ({
                  id: message._id as string,
                  createdAt: message.createdAt,
                  cliMode: normalizeCliMode(message.cliMode),
                  taskRef: message.task?.refId,
                  pullRequest: message.pullRequest,
                  issue: message.issue,
                  artifacts: message.artifacts,
                  contentText: extractMessageText(message),
                  attachments: steerAttachments.get(message._id as string) ?? [],
                })),
              });

              // Push first, consume after: a run that already ended resolves
              // false and the messages stay queued for the next run; a
              // successful push is guaranteed a full turn, so a failed
              // consume degrades to a rare duplicate turn, never lost input.
              if (!(await steerRunner(injection, resolveRunCliMode(fresh)))) {
                for (const message of fresh) {
                  handledSteerIds.delete(message._id as string);
                }
                return;
              }

              await client.mutation(api.cli.messages.consumeSteeredMessages, {
                threadId: chat._id,
                sessionId: typedSessionId,
                assistantMessageId: startedRun.assistantMessageId,
                userMessageIds: fresh.map((message) => message._id),
              });
              console.log(chalk.dim(`[Steered] chat ${shortId} +${fresh.length} message(s)`));
            };

            unsubscribeSteer = client.subscribe(
              api.cli.messages.listSteerRequestedUserMessages,
              { threadId: chat._id, sessionId: typedSessionId },
              {
                onUpdate: (messages) => {
                  steerChain = steerChain
                    .then(() => handleSteeredMessages(messages))
                    .catch((error) => {
                      console.warn(
                        chalk.yellow(
                          `[Steer] chat ${shortId} failed to inject steered message: ${error instanceof Error ? error.message : String(error)}`
                        )
                      );
                    });
                },
              }
            );
          }

          // One in-flight append per message; deltas buffer while a send is in
          // flight and consecutive deltas coalesce per flush window (OS-991).
          flushBuffer = newFlushBuffer(abortRun);

          let runResult: RunnerExecutionResult = {};
          let endedByShutdown = false;
          let producedOutput = false;
          let retriedLaunch = false;
          while (true) {
            let next: IteratorResult<ContentChunk, RunnerExecutionResult>;
            try {
              next = await execution.next();
            } catch (error) {
              const launchFailed = error instanceof RunnerExecutionError && error.launchFailed;
              if (
                producedOutput || retriedLaunch || !launchFailed || claimHeartbeatError || claimPollError ||
                await workingDirectoryExists(workingDirectory)
              ) throw error;
              await renewClaim();
              const previousDirectory = workingDirectory;
              checkpointRunId = `${started.runId}-recovered`;
              ({ workingDirectory, executionWorktree, workspaceNotice } = await resolveWorkspace());
              checkpointBaseline = await snapshotRunStart(workingDirectory, checkpointRunId);
              if (workingDirectory === previousDirectory) throw error;
              retriedLaunch = true;
              execution = openExecution();
              continue;
            }
            if (next.done) {
              runResult = next.value;
              endedByShutdown = shuttingDown;
              break;
            }

            producedOutput = true;
            flushBuffer.enqueue(next.value);

            if (signalsVcsStateChange(chat.cliType, next.value)) {
              scheduleVcsSnapshotRefresh();
            }

            if (flushBuffer.failure) {
              throw flushBuffer.failure;
            }
            if (claimHeartbeatError) {
              throw claimHeartbeatError;
            }
            if (claimPollError) {
              throw claimPollError;
            }

            if (Date.now() - lastHeartbeatAt >= CLAIM_HEARTBEAT_MS) {
              await renewClaim();
              lastHeartbeatAt = Date.now();
              // Stop may have landed during the renewal; reading on could start new work (OS-3224).
              if (claimPollError) throw claimPollError;
            }
          }

          await flushBuffer.drain();

          // Stop accepting steers and let any in-flight consume land before
          // completing, so it cannot race the next run snapshot.
          unsubscribeSteer?.();
          unsubscribeSteer = null;
          await steerChain;

          if (claimHeartbeatError) {
            throw claimHeartbeatError;
          }
          if (claimPollError) {
            throw claimPollError;
          }
          // A graceful interrupt returns normally; completing it would bury the prompt (OS-2098).
          if (endedByShutdown) {
            throw new RunnerExecutionError(CLI_SHUTDOWN_REASON, { continuationId: runResult.continuationId });
          }

          // Post-run checkpoint + change summary (OS-1142); null when nothing
          // changed. Same fail-soft rule as the pre-run capture.
          let diffSummary: RunDiffSummary | null = null;
          if (checkpointBaseline) {
            try {
              diffSummary = await captureRunChanges(workingDirectory, checkpointBaseline, chat._id as string, checkpointRunId);
            } catch (error) {
              console.warn(
                chalk.yellow(
                  `[Checkpoint] chat ${shortId} post-run capture failed: ${error instanceof Error ? error.message : String(error)}`
                )
              );
            }
          }

          await renewClaim();

          const completeArgs = {
            messageId: started.assistantMessageId,
            sessionId: typedSessionId,
            cliContext: runResult.continuationId ? {
              continuationId: runResult.continuationId,
              ...(runResult.turnId ? { turnId: runResult.turnId } : {}),
              ...(includesInterruptedContext ? { interruptedContextIncluded: true } : {}),
            } : undefined,
            diffSummary: diffSummary ?? undefined,
            scriptResult: runResult.scriptResult,
            workspaceNotice: deliversWorkspaceNotice ? workspaceNotice : undefined,
          };
          await client.mutation(api.cli.messages.complete, completeArgs).catch(async (error: unknown) => {
            // A backend older than CLI 0.187.0 rejects a multi-repo summary; the run still completes, without its card.
            if (!diffSummary?.repos || !String(error instanceof Error ? error.message : error).includes("ArgumentValidationError")) throw error;
            console.warn(chalk.yellow(`[Checkpoint] chat ${shortId}: the server is older than this CLI and can't store a multi-repo change summary`));
            await client.mutation(api.cli.messages.complete, { ...completeArgs, diffSummary: undefined });
          });

          if (deliversWorkspaceNotice) workspaceNotice = undefined;

          console.log(chalk.green(`[Completed] chat ${shortId} run ${started.runId}`));
          emitConnectEvent({ event: "thread", phase: "completed", threadId: chat._id as string, runId: started.runId });

          // Post-run branch + PR snapshot (OS-1247/OS-1370), after complete
          // so forge-CLI latency never delays the visible run completion. The
          // pre-run branch report goes stale when the agent switches or
          // creates a branch during the run.
          await reportVcsSnapshot();
        } catch (error) {
          if (flushBuffer?.failure) await execution?.return({}).catch(() => undefined);

          // A refused renewal is the server's lease check; the claim query reads no lease (OS-2615).
          // The cast undoes TS narrowing: the heartbeat timer's closure assigns the variable.
          let claimStillActive = !((claimHeartbeatError as Error | null) instanceof ClaimLeaseLostError);
          try {
            claimStillActive &&= await client.query(api.cli.threads.runControl.isClaimActiveForSession, {
              threadId: chat._id,
              sessionId: typedSessionId,
              messageId: started.assistantMessageId,
            });
          } catch {
            // If we cannot verify claim state, keep default behavior and try fail mutation.
            claimStillActive = true;
          }

          // Save the run's last output (OS-3224). After Stop the runner is not read again: it hands
          // over what it holds, and the server takes it from this session for a short window.
          // Teardown below does not wait for that upload.
          if (!claimStillActive) {
            runRunner.takeUnsent?.().forEach((chunk) => flushBuffer?.enqueue(chunk));
            stoppedUpload = flushBuffer?.drain().catch(() => undefined);
            claimLost = true;
            console.log(chalk.dim(`[Stopped] chat ${shortId}: ${error instanceof Error ? error.message : String(error)}`));
            break;
          }
          // Then stop the buffer, so no flush lands after `fail`.
          await flushBuffer?.drain().catch(() => undefined);
          flushBuffer?.stop();
          const providerMessage = error instanceof Error ? error.message : String(error);
          // Every runner names the signal that ended its runtime in its first clause, before any stderr. Spec: docs/specs/cli-project-isolation.md#memory-cap-cli-02660-os-2679
          const outOfMemory = /^[^.:]*signal SIGKILL/.test(providerMessage) && oomKills() > oomKillsBefore;
          const reason = outOfMemory ? OUT_OF_MEMORY : providerMessage;
          const diagnostics = (error instanceof RunnerExecutionError ? error.diagnostics : undefined) ?? (outOfMemory ? providerMessage : undefined);
          const uploadFailure = flushBuffer?.failure;
          const errorMessage = uploadFailure && uploadFailure !== error
            ? `${reason} (the reply's last output was not saved: ${uploadFailure.message})`
            : reason;

          console.error(chalk.red(`[Failed] chat ${shortId}: ${errorMessage}${diagnostics ? ` (${diagnostics})` : ""}`));
          emitConnectEvent({ event: "thread", phase: "failed", threadId: chat._id as string, error: errorMessage });
          abortRun();

          try {
            const failArgs = {
              messageId: started.assistantMessageId,
              sessionId: typedSessionId,
              errorMessage,
              cliContext:
                error instanceof RunnerExecutionError && error.continuationId
                  ? { continuationId: error.continuationId, ...(error.turnId ? { turnId: error.turnId } : {}) }
                  : undefined,
              failure: error instanceof RunnerExecutionError ? error.failure : undefined,
              diagnostics,
            };
            // An older backend lacks `failure` (before CLI 0.193.0), knows only its `usageLimit` (before 0.216.0),
            // lacks `diagnostics` (before 0.237.0) or `failure.scope`/`limitResetsAt` (before 0.238.0): resend without the field it rejects.
            const sendFail = async (args: typeof failArgs): Promise<void> => {
              await client.mutation(api.cli.messages.fail, args).catch(async (failError: unknown) => {
                const text = String(failError instanceof Error ? failError.message : failError);
                if (!text.includes("ArgumentValidationError")) throw failError;
                if (/extra field `(scope|limitResetsAt)`/.test(text) && args.failure?.reason === "usageLimit" && (args.failure.scope || args.failure.limitResetsAt)) {
                  const { scope: _scope, limitResetsAt: _limitResetsAt, ...unscoped } = args.failure;
                  await sendFail({ ...args, failure: unscoped });
                  return;
                }
                const named = /extra field `(failure|diagnostics)`/.exec(text)?.[1] as "failure" | "diagnostics" | undefined;
                const field = named ?? (args.failure ? "failure" : undefined);
                if (!field || args[field] === undefined) throw failError;
                if (field === "failure") console.warn(chalk.yellow(`[Usage limit] chat ${shortId}: the server is older than this CLI and can't schedule a continuation`));
                await sendFail({ ...args, [field]: undefined });
              });
            };
            await sendFail(failArgs);
          } catch (markFailedError) {
            if (markFailedError instanceof Error && markFailedError.message.includes("Message not claimed by this session")) {
              console.log(chalk.dim(`[Stopped] chat ${shortId} lost message claim before fail mutation`));
            } else {
              console.error(chalk.red(`[Error] Could not mark chat ${shortId} run as failed`));
            }
          }
        } finally {
          if (!stoppedUpload) flushBuffer?.stop();
          unsubscribeSteer?.();
          unsubscribeSteer = null;
          await steerChain;
          if (claimHeartbeatTimer) {
            clearInterval(claimHeartbeatTimer);
            claimHeartbeatTimer = null;
          }
          unsubscribeClaim?.();
          unsubscribeClaim = null;
          // The run may have added or removed worktrees in a shell; display only, so off the run's path and fail-soft.
          void options.syncWorktrees?.([executionWorktree?.parentPath ?? workingDirectory]).catch(() => undefined);
          // Stop sweeps processes that left the run's group, before the acknowledgment lets a new run start (OS-2678).
          const sweep = () => killThreadProcesses([chat._id as string]);
          if (claimLost && (chat.cliType === "claude-code" || chat.cliType === "codex")) {
            runRunner.abort();
            try {
              await execution?.return({});
              await runRunner.shutdown().finally(sweep);
              await client.mutation(api.cli.threads.runControl.acknowledgeStop, {
                threadId: chat._id, sessionId: typedSessionId,
                runId: started.runId, messageId: started.assistantMessageId,
                ...(runRunner.stopReport?.()?.goalPaused ? { goalPaused: true } : {}),
              });
            } catch (error) {
              console.warn(chalk.yellow(`[Stop] chat ${shortId} shutdown confirmation failed: ${error instanceof Error ? error.message : String(error)}`));
            }
          } else {
            // Every exit closes an unfinished generator: its finally clears its watchdog and kills the agent.
            await execution?.return({}).catch(() => undefined);
            if (claimLost) await sweep();
          }
          await stoppedUpload;
          flushBuffer?.stop();
          if (runRunner !== runner) {
            activeRunners.set(chat._id as string, runner);
            await runRunner.shutdown().catch(() => undefined);
          }
        }
      }
    } finally {
      // Not awaited: without a connection it gets no answer, and nobody else may wait for this one's run then.
      releases.set(chat._id as string, client.mutation(api.cli.threads.runControl.releaseClaim, {
        threadId: chat._id,
        sessionId: typedSessionId,
      }).then(() => console.log(chalk.dim(`[Released] chat ${shortId}`)),
        (error: unknown) => console.error(chalk.red(`[Error] chat ${shortId}: ${error instanceof Error ? error.message : String(error)}`))));
    }
  }

  function isMemoryCritical(): boolean {
    const level = memoryPressureLevel();
    const next = level >= 4 ? "critical" : level >= 2 ? "warning" : null;
    if (next !== pressure) {
      pressure = next;
      emitConnectEvent({ event: "memory", pressure });
      console.warn(memoryMessage(pressure));
      void client.mutation(api.cli.sessions.updateMemoryPressureByKey, {
        sessionId: typedSessionId, pressure,
      }).catch(() => console.warn("[Memory] Could not report memory pressure to Convoy."));
    }
    if (pressure && !pressureRetry && !draining && !shuttingDown) {
      pressureRetry = setTimeout(() => {
        pressureRetry = undefined;
        dispatchQueue();
      }, 5000);
      pressureRetry.unref();
    }
    return pressure === "critical";
  }

  function dispatchQueue(): void {
    if (draining || shuttingDown || (!pressure && !queue.length)) return;
    // A batch of queued threads shares the retry timer while no slot can open.
    if (pressureRetry && pressure === "critical") return;
    if (!permits && !pressure && activeChatIds.size >= maxConcurrentChats) return;
    if (isMemoryCritical()) return;
    if (permits) permits.ask(queue.length);
    else while (activeChatIds.size < maxConcurrentChats && startNext());
  }

  /** Starts the oldest waiting thread; false when none is left. */
  function startNext(): boolean {
    for (let chat = queue.shift(); chat; chat = queue.shift()) {
      const threadId = chat._id as string;
      const runner = createRunner(chat.cliType);

      queuedChatIds.delete(threadId);
      if (!runner) {
        console.error(chalk.red(`[Failed] chat ${threadId.slice(0, 8)}: Unsupported cliType "${chat.cliType}" in this CLI build.`));
        resolveIdleWaitersIfIdle();
        continue;
      }

      activeChatIds.add(threadId);
      activeRunners.set(threadId, runner);

      // Spawn concurrent worker; each worker handles one claimed chat lifecycle.
      void (async () => {
        try {
          await processChat(chat, runner);
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : String(error);
          console.error(chalk.red(`[Error] chat ${threadId.slice(0, 8)}: ${errorMessage}`));
        } finally {
          activeRunners.delete(threadId);
          try {
            await runner.shutdown();
          } catch {
            // Ignore runner shutdown errors during queue teardown.
          }
          // Its supervisor counts the thread, and its run, until its assistant is gone.
          if (releases.has(threadId)) emitConnectEvent({ event: "thread", phase: "released", threadId });
          permits?.release();
          // Active until its runner shut down, which may still be removing the run's key files, and its claim is free to take again. The drain waits for both.
          await releases.get(threadId);
          releases.delete(threadId);
          activeChatIds.delete(threadId);
          const deferred = deferredChats.get(threadId);
          if (deferred) {
            deferredChats.delete(threadId);
            enqueueChat(deferred);
          }
          resolveIdleWaitersIfIdle();
          queueMicrotask(dispatchQueue);
        }
      })();
      return true;
    }
    return false;
  }

  function enqueueChat(chat: PendingChat): void {
    if (addToQueue(chat)) dispatchQueue();
  }

  function addToQueue(chat: PendingChat): boolean {
    if (draining || shuttingDown) {
      return false;
    }

    const threadId = chat._id as string;
    if (activeChatIds.has(threadId) || exclusiveChatIds.has(threadId)) {
      deferredChats.set(threadId, chat);
      return false;
    }
    if (queuedChatIds.has(threadId)) {
      return false;
    }

    queuedChatIds.add(threadId);
    queue.push(chat);
    return true;
  }

  return {
    enqueueChat,

    syncPendingChats(chats: PendingChat[]): void {
      const pendingIds = new Set(chats.map((chat) => chat._id as string));
      for (let index = queue.length - 1; index >= 0; index--) {
        const threadId = queue[index]!._id as string;
        if (!pendingIds.has(threadId)) {
          queue.splice(index, 1);
          queuedChatIds.delete(threadId);
        }
      }
      for (const threadId of deferredChats.keys()) {
        if (!pendingIds.has(threadId)) {
          deferredChats.delete(threadId);
        }
      }
      permits?.withdraw(queue.length);
      // One dispatch for all: each reads the memory pressure.
      if (chats.filter(addToQueue).length) dispatchQueue();
    },

    isProcessing(): boolean {
      return activeChatIds.size > 0 || queue.length > 0;
    },

    async runExclusive<T>(threadIds: string[], fn: () => Promise<T>): Promise<T | null> {
      if (draining || shuttingDown || threadIds.some((id) => activeChatIds.has(id) || queuedChatIds.has(id) || exclusiveChatIds.has(id))) return null;
      for (const id of threadIds) exclusiveChatIds.add(id);
      try {
        return await fn();
      } finally {
        for (const id of threadIds) {
          exclusiveChatIds.delete(id);
          const deferred = deferredChats.get(id);
          if (deferred) {
            deferredChats.delete(id);
            enqueueChat(deferred);
          }
        }
      }
    },

    async drain() {
      draining = true;
      clearTimeout(pressureRetry);
      queue.length = 0;
      queuedChatIds.clear();
      deferredChats.clear();
      if (activeChatIds.size) await new Promise<void>(resolve => idleWaiters.push(resolve));
    },

    async shutdown(): Promise<void> {
      shuttingDown = true;
      clearTimeout(pressureRetry);
      queue.length = 0;
      queuedChatIds.clear();
      deferredChats.clear();
      for (const runner of activeRunners.values()) {
        runner.abort();
      }
      const drained = await waitForWorkersToDrain(MESSAGE_HANDLER_SHUTDOWN_TIMEOUT_MS);
      if (!drained) {
        console.log(
          chalk.yellow(`[Warning] Message handler shutdown timed out after ${MESSAGE_HANDLER_SHUTDOWN_TIMEOUT_MS}ms; continuing cleanup`)
        );
      }
      await killThreadProcesses(ranThreadIds);
      clearInterval(attachmentGcInterval);
      await attachmentCache.runGc();
    },
  };
}
