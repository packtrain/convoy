import { randomUUID } from "crypto";
import * as os from "node:os";
import * as path from "node:path";
import chalk from "chalk";
import { type ClaudeAuth, type CodexAuth, type CursorAuth, type AntigravityAuth, type OpencodeAuth } from "../../lib/config/credentials/validators.js";
import { loginRuntimeLabels, type LoginRuntime } from "../../commands/project/validators.js";
import type { CodexProviderKey } from "../../lib/config/types.js";
import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";
import { createConvexClient, type ConvoyClient } from "../../lib/config/index.js";
import { codexSecret } from "../runtimes/codex/auth.js";
import { createRunnerForCliType, detectAvailableClis } from "../runtimes/registry.js";
import { shutdownOpencodeServer } from "../runtimes/opencode/server.js";
import { prepareWorkerProcess } from "../sdk/runtime/process-group.js";
import type { DetectedCli } from "../runtimes/contracts.js";
import { createMessageHandler, type MessageHandler } from "./thread-processor.js";
import { createInteractionRouter } from "./interaction-router.js";
import { createWorktreeOpProcessor } from "./worktree-op-processor.js";
import { startWorktreeCleanup } from "./worktree-cleanup.js";
import { createPrecheckProcessor } from "./precheck-op-processor.js";
import { getGitRemoteUrl } from "../../lib/git/index.js";
import { buildMcpUrl, resolveConvexSiteUrl, toConvexSiteUrl } from "../../lib/url.js";
import { AGENT_CREDENTIAL_PREFIX, type ConvoyMcpServer } from "../../lib/constants.js";
import { getCliVersion } from "../../lib/version.js";
import { satisfiesVersionRange } from "../sdk/versioning/provider-version.js";
import { EXIT_FATAL, EXIT_SESSION_REPLACED, emitConnectEvent, exitAfterFlush, type ConnectFailureReason, type RunPermits } from "../../lib/connect-events.js";

export interface AgentRunnerOptions {
  drainSignal?: AbortSignal;
  onDrained?: () => void;
  /** Asked before each turn: why the project can't run in its folder now. Spec: docs/specs/cli-user-environments.md#a-moved-folder */
  folderProblem?: () => string | undefined;
  /** The workspace has one folder, which may have moved: Convoy moves its threads along, and its work waits for the first report. */
  oneFolder?: boolean;
  convexUrl: string;
  apiKey: string;
  projectId: string;
  paths: string[];
  connectionName?: string;
  profileKey?: string;
  force?: boolean;
  streamFile?: string;
  streamDelayMs?: number;
  maxConcurrentChats?: number;
  /** Set by a service that limits the runs of all its projects together. */
  permits?: RunPermits;
  partialStreaming?: boolean;
  /** OS-sandbox agents to the profile's paths (OS-1242). */
  isolated?: boolean;
  codexAuth?: CodexAuth;
  /** Managed Claude Code credential from the project launcher (OS-2108). */
  claudeAuth?: ClaudeAuth;
  /** Managed Cursor key from the project launcher (OS-2017). */
  cursorAuth?: CursorAuth;
  /** Managed Gemini key for Antigravity from the project launcher (OS-2476). */
  antigravityAuth?: AntigravityAuth;
  /** Managed OpenCode keys from the project launcher (OS-2018). */
  opencodeAuth?: OpencodeAuth;
  /** Token of the profile's Claude provider key, redacted from uploads. */
  claudeProviderToken?: string;
  /** Env of the profile's Claude provider key; only the Claude child sees it (OS-2705). */
  claudeProviderEnv?: Record<string, string>;
  /** Env of the other Claude keys a run may pick, by name (OS-2802). */
  claudeKeyEnvs?: Record<string, Record<string, string>>;
  /** AWS provider assigned to Codex (OS-2105); requires app-server. */
  codexProvider?: CodexProviderKey;
  /** The other AWS keys a Codex run may pick, by name (OS-2845); requires app-server. */
  codexKeyProviders?: Record<string, CodexProviderKey>;
  codexAppServer?: boolean;
  /** Runtimes the shared service found logged out, registered as `login: "signed-out"`. Spec: docs/specs/cli-shared-environments.md#runtimes-and-logins */
  signedOutClis?: LoginRuntime[];
  /** The background service that runs this worker: Convoy refuses it once another service holds the environment. */
  serviceInstanceId?: string;
  /** A team environment's member workspace: organization keys only, and MCP configs checked before each run. */
  team?: boolean;
  /** The project's service account's Space (docs/specs/automations.md#run-as-project). */
  projectRun?: boolean;
}

export interface AgentRunner {
  run(): Promise<void>;
  stop(): Promise<void>;
  /** Report the runtimes now logged out; sends only a change. */
  reportSignedOut(runtimes: LoginRuntime[]): void;
}

/** An intentional, credential-free startup diagnostic that isolated connect may show. */
export class ConnectDiagnosticError extends Error {
  constructor(message: string, readonly reason?: ConnectFailureReason) {
    super(message);
    this.name = "ConnectDiagnosticError";
  }
}

/**
 * Error thrown when there's an active session conflict.
 * The CLI should catch this, prompt the user, and retry with force=true.
 */
export class SessionConflictError extends Error {
  public readonly activeSessionCount: number;

  constructor(message: string, activeSessionCount: number) {
    super(message);
    this.name = "SessionConflictError";
    this.activeSessionCount = activeSessionCount;
  }
}

async function postJsonWithTimeout(url: string, apiKey: string, body: unknown, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Minimum codex-cli exposing the app-server protocol this integration speaks.
 * The transport is the default since OS-1659, so an older binary must fall
 * back to `codex exec` instead of failing every Codex run — the user did not
 * ask for app-server, they just got the default.
 */
export const MIN_CODEX_APP_SERVER_VERSION = ">=0.142.0";

export function supportsCodexAppServer(availableClis: DetectedCli[]): boolean {
  const codex = availableClis.find((cli) => cli.type === "codex");
  return (
    codex !== undefined &&
    satisfiesVersionRange(codex.version, MIN_CODEX_APP_SERVER_VERSION)
  );
}

function formatDetectedCli(cli: DetectedCli): string {
  const base = `${cli.type}@${cli.version}`;

  if (cli.provider) {
    // "anthropic" is the internal slug for a direct claude.ai connection.
    const provider = cli.provider === "anthropic" ? "claude" : cli.provider;
    return `${base} (provider=${provider}${cli.region ? `, region=${cli.region}` : ""})`;
  }

  return base;
}

/** The runtimes a registration advertises, with the ones found logged out marked. */
export async function detectRegisteredClis(options: Pick<AgentRunnerOptions, "codexProvider" | "codexKeyProviders" | "claudeAuth" | "claudeProviderEnv" | "claudeKeyEnvs" | "antigravityAuth" | "opencodeAuth">,
  signedOut: readonly LoginRuntime[]): Promise<DetectedCli[]> {
  const detected = await detectAvailableClis({ codexProvider: options.codexProvider, codexKeyProviders: options.codexKeyProviders, claudeAuth: options.claudeAuth, claudeProviderEnv: options.claudeProviderEnv,
    claudeKeyEnvs: options.claudeKeyEnvs, antigravityAuth: options.antigravityAuth, opencodeAuth: options.opencodeAuth });
  return detected.map((cli) => signedOut.includes(cli.type as LoginRuntime) ? { ...cli, login: "signed-out" as const } : cli);
}

const REOPEN_MS = 5_000;
const MAX_REOPEN_MS = 60_000;

/**
 * Convex answers a subscription again only when something it read changes, so one failed answer would leave this worker
 * without its work for good. `retry` opens it again soon, later and later while it keeps failing. An older server lacks the query.
 */
function keepOpen(open: (retry: (error?: Error) => void) => () => void): { close: () => void; retry: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined, delay = 0, failedAt = 0, closed = false;
  const retry = (error?: Error) => {
    // A claim may still fail after the session ended.
    if (closed || timer || error?.message.includes("Could not find public function")) return;
    delay = Date.now() - failedAt > 2 * MAX_REOPEN_MS ? REOPEN_MS : Math.min(2 * delay, MAX_REOPEN_MS);
    failedAt = Date.now();
    timer = setTimeout(() => { timer = undefined; unsubscribe(); unsubscribe = open(retry); }, delay);
  };
  let unsubscribe = open(retry);
  return { retry, close: () => { closed = true; clearTimeout(timer); unsubscribe(); } };
}

/**
 * Create the main agent runner
 */
export async function createAgentRunner(options: AgentRunnerOptions): Promise<AgentRunner> {
  const {
    convexUrl,
    apiKey,
    projectId,
    paths,
    connectionName,
    profileKey,
    force,
    streamFile,
    streamDelayMs,
    maxConcurrentChats,
    partialStreaming,
    isolated,
    codexAppServer,
  } = options;

  // Isolation (OS-1242): the profile's paths become the sandbox write
  // boundary for every spawned agent. Resolved to absolute so relative
  // config entries cannot silently widen or miss the boundary.
  const sandbox = isolated
    ? { writableRoots: paths.map((p) => path.resolve(p)) }
    : undefined;

  // Generate unique instance ID for this CLI process
  // This allows multiple CLI instances to be tracked separately
  const instanceId = randomUUID();

  let client: ConvoyClient | null = null;
  let running = false;
  let heartbeatInterval: NodeJS.Timeout | null = null;
  let heartbeatInFlight = false;
  let sessionId: string | null = null;
  let signedOut: LoginRuntime[] = [...(options.signedOutClis ?? [])].sort();
  let profileId: string | null = null;
  let messageHandler: MessageHandler | null = null;
  let stopSession: () => Promise<void> = async () => {};
  let finishWorktreeOps: () => Promise<void> = async () => {};
  let stopPromise: Promise<void> | null = null;
  // Settled during registration, once codex's version is known: the requested
  // transport, downgraded to exec when the installed codex is too old.
  let effectiveCodexAppServer = codexAppServer ?? false;

  // Asked from the backend on each registration; the guess only until then.
  let httpBaseUrl = toConvexSiteUrl(convexUrl);
  // Resolved on each registration; a renamed project alias takes effect on the next one.
  let convoyMcp: ConvoyMcpServer | undefined;

  /** The project's MCP endpoint as `convoy init` builds it; by project id when the lookup fails, which loses only the link format hints. */
  async function resolveConvoyMcp(): Promise<ConvoyMcpServer> {
    // A Space's runs get the agent credential, never the worker key (docs/specs/cli-team-environments.md#agent-access-to-convoy).
    const mcpKey = options.team ? AGENT_CREDENTIAL_PREFIX : apiKey;
    const fallback = { url: `${httpBaseUrl}/api/mcp?project=${encodeURIComponent(projectId)}`, apiKey: mcpKey };
    try {
      const projects = await client!.query(api.projects.core.listAccessible, {});
      const project = projects.find((candidate: { _id: string }) => candidate._id === projectId);
      return project ? { url: buildMcpUrl(httpBaseUrl, project.organizationSlug, project.alias), apiKey: mcpKey } : fallback;
    } catch (error) {
      console.log(chalk.dim(`[MCP] Project lookup failed (${error instanceof Error ? error.message : String(error)}); using the project id`));
      return fallback;
    }
  }

  /**
   * Register the agent with the backend
   */
  async function registerAgent(takeOver = force): Promise<void> {
    httpBaseUrl = await resolveConvexSiteUrl(convexUrl);
    const availableClis = await detectRegisteredClis(options, signedOut);

    if (!streamFile && availableClis.length === 0) {
      throw new ConnectDiagnosticError(process.env.CONVOY_PROJECT_IDENTITY
        ? `No runtime started in this project. Detected for this project: ${process.env.CONVOY_PROJECT_RUNTIMES || "none"}. Install ${Object.values(loginRuntimeLabels).join(", ")} root-owned, for example under /usr/local/bin, then reload the project.`
        : "No supported CLI runtime was detected on PATH. Install Claude Code or use --stream for fixture-based testing.", "runtime-missing");
    }

    // Credentialed Codex never downgrades: exec cannot carry the provider checks.
    if (codexAppServer && !options.codexAuth && !options.codexProvider && !supportsCodexAppServer(availableClis)) {
      effectiveCodexAppServer = false;
      const codex = availableClis.find((cli) => cli.type === "codex");
      if (codex) {
        console.log(
          chalk.yellow(
            `⚠ codex ${codex.version} predates the app-server protocol (needs ${MIN_CODEX_APP_SERVER_VERSION.slice(2)}); Codex threads will run through \`codex exec\`. Upgrade codex-cli for approvals, plan mode, and steering.`
          )
        );
      }
    }

    // Detect git remote URLs for each path in parallel
    const pathsWithRemotes = await Promise.all(
      paths.map(async (p) => ({
        path: p,
        gitRemoteUrl: (await getGitRemoteUrl(p)) ?? undefined,
      }))
    );

    const effectiveName = connectionName ?? os.hostname();

    const response = await postJsonWithTimeout(
      `${httpBaseUrl}/api/agent/register`,
      apiKey,
      {
        instanceId,
        projectId,
        hostname: os.hostname(),
        name: effectiveName,
        appVersion: getCliVersion(),
        profileKey,
        paths: pathsWithRemotes,
        availableClis,
        supportsPartialStreaming: partialStreaming ?? false,
        supportsInteractiveApprovals: true,
        // Legacy boolean kept for older backends; `steeringCliTypes` is the
        // per-runtime capability (codex steers only over app-server).
        supportsSteering: true,
        steeringCliTypes: effectiveCodexAppServer
          ? ["claude-code", "codex", "antigravity"]
          : ["claude-code", "antigravity"],
        force: takeOver,
        serviceInstanceId: options.serviceInstanceId,
        oneFolder: options.oneFolder,
      },
      5000
    ).catch(() => {
      throw new ConnectDiagnosticError(`Cannot reach Convoy at ${httpBaseUrl}. Check this host's network, DNS and proxy.`, "backend-unreachable");
    });

    if (!response.ok) {
      const errorData = (await response.json().catch(() => ({}))) as {
        error?: string;
        code?: string;
        activeSessionCount?: number;
      };

      // Handle session conflict - throw specific error so CLI can prompt user
      if (response.status === 409 && errorData.code === "SESSION_CONFLICT") {
        throw new SessionConflictError(
          errorData.error ?? "Another CLI session is already active for this folder.",
          errorData.activeSessionCount ?? 1
        );
      }

      if (response.status === 401 || response.status === 403) {
        throw new ConnectDiagnosticError("Convoy rejected this project's API key. It may be revoked or expired.", "auth-rejected");
      }
      const errorMessage = errorData.error ?? "Failed to register agent";
      throw new Error(errorMessage);
    }

    const data = (await response.json()) as { sessionId: string; profileId: string };
    sessionId = data.sessionId;
    profileId = data.profileId;
    const drain = options.drainSignal;
    if (drain?.aborted) return;
    if (drain) {
      let cancel!: () => void;
      const canceled = new Promise<undefined>(resolve => { cancel = () => resolve(undefined); });
      drain.addEventListener("abort", cancel, { once: true });
      try { convoyMcp = await Promise.race([resolveConvoyMcp(), canceled]); }
      finally { drain.removeEventListener("abort", cancel); }
      if (!convoyMcp || drain.aborted) return;
    } else convoyMcp = await resolveConvoyMcp();
    // Overrides a `convoy` entry in the project's MCP config for thread runs (docs/specs/agent-attribution.md).
    console.log(chalk.dim(`[MCP] Claude Code, Codex, Antigravity and Copilot threads get convoy at ${convoyMcp.url}`));
    emitConnectEvent({ event: "status", status: "online", sessionId, versions: Object.fromEntries(availableClis.map(cli => [cli.type, cli.version])) });
    console.log(chalk.green("✓") + " Agent registered");
    console.log(chalk.dim(`[Registered] Instance: ${instanceId.slice(0, 8)}..., Profile: ${profileId.slice(0, 8)}...`));

    if (availableClis.length > 0) {
      console.log(chalk.dim(`[CLIs] ${availableClis.map(formatDetectedCli).join(", ")}`));
    } else {
      console.log(chalk.dim("[CLIs] none detected"));
    }
  }

  function reportHeartbeatRetry(message: string): void {
    if (!running) return;
    emitConnectEvent({ event: "status", status: "retrying", message });
    console.log(chalk.dim(`[Heartbeat] ${message}, will retry...`));
  }

  async function exitReplaced(): Promise<void> {
    // Exit code 3 tells supervisors not to respawn (another CLI took over).
    emitConnectEvent({
      event: "status",
      status: "failed",
      message: "Session was replaced or its profile deleted",
    });
    console.log(chalk.yellow("\nSession was replaced or its profile deleted."));
    console.log(chalk.dim("Exiting..."));
    running = false;
    await stopSession();
    exitAfterFlush(EXIT_SESSION_REPLACED);
  }

  /** The sweep deleted a session that slept past VISIBLE_THRESHOLD_MS: register again unless the profile is gone or taken. */
  async function recoverLostSession(): Promise<void> {
    // The next session gets an unfinished operation again and would run it a second time beside the first.
    await finishWorktreeOps();
    if (!running) return;
    const profiles = await client!.query(api.cli.profiles.listByProject, { projectId: projectId as Id<"projects"> });
    if (!running) return;
    if (!profiles.some((profile: { _id: string }) => profile._id === profileId)) return exitReplaced();
    reportHeartbeatRetry("Session expired while offline, registering again");
    try {
      await registerAgent(false);
    } catch (error) {
      if (error instanceof SessionConflictError) return exitReplaced();
      throw error;
    }
    if (!running) return;
    await stopSession();
    await messageHandler?.shutdown();
    if (running) stopSession = startSession();
  }

  async function handleHeartbeatResult(result: string): Promise<void> {
    if (!running) return;
    if (result === "ok") {
      emitConnectEvent({ event: "status", status: "online", sessionId: sessionId ?? undefined });
      const parts = [`[Heartbeat] ${new Date().toISOString()}`];
      if (profileKey) parts.push(`Profile: ${profileKey}`);
      parts.push(`Endpoint: ${convexUrl}`);
      console.log(chalk.dim(parts.join(" | ")));
    } else if (result === "session_not_found") {
      await recoverLostSession();
    } else if (result === "unauthorized") {
      // Auth is broken (revoked API key): fatal, but a supervisor may respawn.
      emitConnectEvent({
        event: "status",
        status: "failed",
        message: "Heartbeat authentication failed",
        reason: "auth-rejected",
      });
      console.log(chalk.red("\nHeartbeat authentication failed. Exiting."));
      running = false;
      await stopSession();
      exitAfterFlush(EXIT_FATAL);
    } else {
      // A status newer than this CLI: not a reason to exit.
      reportHeartbeatRetry(`Heartbeat status ${result}`);
    }
  }

  /**
   * Heartbeat over the Convex client: one function call (OS-2551). The client
   * queues a mutation while its WebSocket reconnects, so one stays in flight at
   * a time; a slow one reports `retrying` and its reply still counts when it lands.
   */
  function sendHeartbeat(): void {
    if (!sessionId || !client || heartbeatInFlight) return;

    const slow = setTimeout(() => reportHeartbeatRetry("Heartbeat timed out"), 5000);
    heartbeatInFlight = true;
    client
      .mutation(api.cli.sessions.heartbeatByKey, { sessionId: sessionId as Id<"cliSessions"> })
      .then(handleHeartbeatResult)
      .catch((error: unknown) => {
        // Transient trouble (network, server error, older backend): keep the session.
        reportHeartbeatRetry(`Heartbeat failed: ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => {
        clearTimeout(slow);
        heartbeatInFlight = false;
      });
  }

  /**
   * Disconnect the agent session
   */
  async function disconnectAgent(): Promise<void> {
    if (!sessionId) return;

    try {
      await postJsonWithTimeout(`${httpBaseUrl}/api/agent/disconnect`, apiKey, { sessionId }, 2000);
      console.log(chalk.dim("[Disconnected]"));
    } catch (error) {
      // Abort is expected during shutdown; keep it quiet.
      if (error instanceof Error && error.name === "AbortError") {
        return;
      }
      // Ignore - session will expire naturally
    }
  }

  /**
   * Subscribe to pending threads for this profile
   */
  function subscribeToPendingChats(onError: (error: Error) => void): () => void {
    if (!client || !profileId) {
      return () => {};
    }

    console.log(chalk.dim("[Subscribed] Listening for pending threads..."));

    return client.subscribe(
      api.cli.threads.lists.listPendingThreads,
      { profileId: profileId as Id<"cliProfiles"> },
      {
        onUpdate: (threads) => {
          messageHandler?.syncPendingChats(threads);
        },
        onError: (error) => {
          console.error(chalk.red(`[Subscription] ${error.message}`));
          onError(error);
        },
      }
    );
  }

  /** Wire the subscriptions and message handler to the current session; returns their teardown. */
  function startSession(): () => Promise<void> {
    // Fulfill web-requested worktree ops (rescan/remove) and push the
    // initial worktree scan so synced entries appear in the selector.
    let opList: ReturnType<typeof keepOpen> | undefined, precheckList: ReturnType<typeof keepOpen> | undefined;
    const worktreeOps = createWorktreeOpProcessor(client!, sessionId!, profileId!, paths, () => opList?.retry(), options.folderProblem);
    finishWorktreeOps = worktreeOps.drain;
    // Without its folder this worker finishes what runs and exits, and the queue waits for the next one.
    const canRun = () => {
      const problem = options.folderProblem?.();
      if (problem) { console.error(chalk.yellow(`[Workspace] ${problem}`)); drain(); }
      return !problem;
    };
    const awaitsReport = options.oneFolder === true;
    if (!awaitsReport) void worktreeOps.scanAndSync(paths).catch((error) => {
      console.error(chalk.red(`[Worktree] Initial scan failed: ${error instanceof Error ? error.message : String(error)}`));
    });
    // Repos in a multi-repo folder, refreshed before each run too (cli-multi-repo-projects.md#when-it-runs).
    // Another folder in its place has other repos, and reporting those would drop the project's.
    const syncRepos = (folder: string, syncOptions?: { published?: boolean }) =>
      (paths.includes(folder) && !options.folderProblem?.() ? worktreeOps.syncRepos(folder, syncOptions) : Promise.resolve([]));

    /**
     * A workspace's one folder may have moved, and until this report Convoy only assumes where its repositories and
     * their worktrees are now. So its work waits for it. Spec: docs/specs/cli-user-environments.md#a-moved-folder
     */
    let ended = false;
    async function report(folder: string): Promise<void> {
      while (!ended) {
        try {
          const repos = await syncRepos(folder, awaitsReport ? { published: true } : undefined);
          if (awaitsReport && !options.folderProblem?.()) await worktreeOps.scanAndSync(repos.length ? repos.map((repo) => path.join(folder, repo)) : [folder], { isFolder: true });
          return;
        } catch (error) {
          console.error(chalk.yellow(`[Repos] Scan of ${folder} failed: ${error instanceof Error ? error.message : String(error)}`));
          if (!awaitsReport) return;
          await new Promise((resolve) => setTimeout(resolve, 5000).unref());
        }
      }
    }
    const reported = Promise.all(paths.map(report));
    const whenReported = (subscribe: () => () => void): (() => void) => {
      if (!awaitsReport) return subscribe();
      let unsubscribe: (() => void) | undefined;
      void reported.then(() => { if (!ended) unsubscribe = subscribe(); });
      return () => unsubscribe?.();
    };
    const unsubscribeWorktreeOps = whenReported(() => (opList = keepOpen((retry) => client!.subscribe(
      api.cli.worktreeOps.listPending,
      { profileId: profileId! as Id<"cliProfiles"> },
      {
        onUpdate: (ops) => {
          if (ops.length && canRun()) worktreeOps.enqueue(ops);
        },
        onError: (error) => {
          console.error(chalk.red(`[Worktree] ${error.message}`));
          retry(error);
        },
      }
    ))).close);

    const prechecks = createPrecheckProcessor(client!, sessionId!, canRun, paths, () => precheckList?.retry());
    const unsubscribePrechecks = whenReported(() => (precheckList = keepOpen((retry) => client!.subscribe(api.cli.prechecks.listPending, { profileId: profileId! }, {
      onUpdate: (ops) => { prechecks.enqueue(ops); },
      onError: (error) => { console.error(chalk.red("[Precheck] Could not subscribe to pending checks.")); retry(error); },
    }))).close);

    // Route answered approval requests back to parked provider callbacks.
    const interactionRouter = createInteractionRouter();
    const unsubscribeInteractions = keepOpen((retry) => client!.subscribe(
      api.cli.interactionRequests.listAnsweredBySession,
      { sessionId: sessionId! as Id<"cliSessions"> },
      {
        onUpdate: (answered) => {
          interactionRouter.dispatch(
            answered.map((item: { requestId: string; responseJson?: string }) => ({
              requestId: item.requestId,
              responseJson: item.responseJson ?? "{}",
            }))
          );
        },
        onError: (error) => {
          console.error(chalk.red(`[Approvals] ${error.message}`));
          retry(error);
        },
      }
    )).close;

    // Create message handler (needs sessionId from registration)
    messageHandler = createMessageHandler(
      (cliType) =>
        createRunnerForCliType(cliType, {
          streamFile,
          streamDelayMs,
          partialStreaming,
          codexAppServer: effectiveCodexAppServer,
          codexAuth: options.codexAuth,
          codexProvider: options.codexProvider,
          codexKeyProviders: options.codexKeyProviders,
          claudeAuth: options.claudeAuth,
          claudeProviderEnv: options.claudeProviderEnv,
          claudeKeyEnvs: options.claudeKeyEnvs,
          cursorAuth: options.cursorAuth,
          antigravityAuth: options.antigravityAuth,
          opencodeAuth: options.opencodeAuth,
          sandbox,
          convoyMcp,
          team: options.team,
        }),
      client!,
      sessionId!,
      {
        maxConcurrentChats,
        permits: options.permits,
        interactionRouter,
        canRun,
        onClaimFailed: () => pending?.retry(),
        syncRepos,
        syncWorktrees: worktreeOps.scanAndSync,
        resendBranches: worktreeOps.resendBranches,
        team: options.team,
        projectRun: options.projectRun,
      }
    );

    const handler = messageHandler;
    // The last run may take long, and the web app reads its checkout meanwhile.
    function drain() { void Promise.all([handler.drain(), prechecks.drain()]).then(() => worktreeOps.drain()).then(options.onDrained); }
    if (options.drainSignal?.aborted) drain();
    else options.drainSignal?.addEventListener("abort", drain, { once: true });
    let pending: ReturnType<typeof keepOpen> | undefined;
    const unsubscribe = whenReported(() => (pending = keepOpen(subscribeToPendingChats)).close);
    // Idle worktree cleanup; the backend says whether this environment has it on (docs/specs/cli-worktrees.md#automatic-cleanup).
    const stopCleanup = paths[0]
      ? startWorktreeCleanup({
          client: client!,
          sessionId: sessionId!,
          runExclusive: (threadIds, fn) => handler.runExclusive(threadIds, fn),
          syncWorktrees: worktreeOps.scanAndSync,
        }, paths)
      : () => undefined;
    let cleanup: Promise<void> | undefined;
    return () => {
      if (cleanup) return cleanup;
      ended = true;
      options.drainSignal?.removeEventListener("abort", drain);
      cleanup = prechecks.stop();
      stopCleanup();
      unsubscribe();
      unsubscribeInteractions();
      unsubscribeWorktreeOps();
      unsubscribePrechecks();
      return cleanup;
    };
  }

  return {
    reportSignedOut(runtimes) {
      const next = [...runtimes].sort();
      if (next.join() === signedOut.join()) return;
      signedOut = next;
      if (!sessionId || !client) return;
      // An older backend lacks the mutation; the next registration carries the list.
      client.mutation(api.cli.sessions.updateRuntimeLoginByKey, { sessionId: sessionId as Id<"cliSessions">, signedOut: next }).catch(() => {});
    },

    async run(): Promise<void> {
      running = true;
      prepareWorkerProcess();

      // Create Convex client
      client = createConvexClient({
        url: convexUrl,
        apiKey,
        secrets: [
          // The connection's own Claude token, then every key a run may pick (OS-2802, OS-2835).
          options.claudeProviderToken ?? (options.claudeAuth && "secret" in options.claudeAuth ? options.claudeAuth.secret : undefined),
          ...Object.values(options.claudeKeyEnvs ?? {}).flatMap((env) => [env.AWS_BEARER_TOKEN_BEDROCK, env.ANTHROPIC_API_KEY]),
          codexSecret(options.codexAuth, options.codexProvider),
          ...Object.values(options.codexKeyProviders ?? {}).map((key) => key.token),
          options.cursorAuth?.mode === "managed" ? options.cursorAuth.secret : undefined,
          options.antigravityAuth?.mode === "managed" ? options.antigravityAuth.secret : undefined,
          ...(options.opencodeAuth?.mode === "managed" ? Object.values(options.opencodeAuth.keys).map((key) => typeof key === "string" ? key : key.secret) : []),
        ],
      });

      // No work can start until registration finishes.
      const signal = options.drainSignal;
      const cancel = () => options.onDrained?.();
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        if (signal?.aborted) { cancel(); return; }
        await registerAgent();
      } catch (error) {
        if (running) {
          running = false;
          const failedClient = client;
          client = null;
          await failedClient.close().catch(() => undefined);
        }
        if (signal?.aborted) return;
        throw error;
      } finally { signal?.removeEventListener("abort", cancel); }
      if (!running) return;

      stopSession = startSession();

      // Start heartbeat (every 30 seconds)
      heartbeatInterval = setInterval(sendHeartbeat, 30000);

      // Keep running until stopped
      await new Promise<void>((resolve) => {
        const checkRunning = setInterval(() => {
          if (!running) {
            clearInterval(checkRunning);
            void stopSession().then(resolve);
          }
        }, 100);
      });
    },

    async stop(): Promise<void> {
      if (stopPromise) {
        await stopPromise;
        return;
      }

      stopPromise = (async () => {
        running = false;
        const cleanup = stopSession();

        // Clear heartbeat
        if (heartbeatInterval) {
          clearInterval(heartbeatInterval);
          heartbeatInterval = null;
        }

        await Promise.all([cleanup, messageHandler?.shutdown()]);
        messageHandler = null;

        // The shared opencode serve process outlives per-thread runners.
        await shutdownOpencodeServer().catch(() => {});

        // Disconnect agent session
        await disconnectAgent();

        // Close client
        if (client) {
          if (options.drainSignal?.aborted) void client.close().catch(() => {});
          else await client.close();
          client = null;
        }
      })();

      try {
        await stopPromise;
      } finally {
        stopPromise = null;
      }
    },
  };
}
