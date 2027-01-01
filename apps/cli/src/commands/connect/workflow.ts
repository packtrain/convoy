import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { canonicalPath } from "../../lib/paths.js";
import { Command } from "commander";
import chalk from "chalk";
import ora from "ora";
import { confirm } from "@inquirer/prompts";
import { canPromptToConnect } from "./prompts.js";
import { spaceGitEnv } from "../../lib/git/index.js";
import {
  resolveProfile,
  resolveConfigFromProfileCommand,
  getAllProfiles,
  mapProfileToWorkspace,
  addPathToProfile,
  resolveProfileProviderKey,
  resolveProviderKeyByName,
  buildProviderKeyEnv,
  claudeKeyEnvs,
  codexKeyProviders,
  PROVIDER_LABELS,
  type Profile,
  type ResolvedProviderKey,
  getProfileByKey,
} from "../../lib/config/index.js";
import { CodexProviderKeySchema, type CodexProviderKey } from "../../lib/config/types.js";
import { CredentialStore } from "../../lib/config/credentials/store.js";
import { authDescriptor, connectAuth, launchAuth, assertCredentialNames } from "../../lib/config/credentials/resolution.js";
import type { ClaudeAuth, CodexAuth, CursorAuth, AntigravityAuth, OpencodeAuth } from "../../lib/config/credentials/validators.js";
import { claudeSubscriptionSignedIn, launchProject, sharedRuntimeStates, watchSharedLogins } from "../project/launcher.js";
import { environmentMode, refuseSavedOnWindows } from "../environment/resolution.js";
import { acquireLock, holdFolders, leasePath, LockHeldError, type FolderUse } from "../service/paths.js";
import { guidance } from "../project/formatters.js";
import { folderWatch, hasOneFolder, isDisconnected, markDisconnected } from "../project/workflow.js";
import { executionIdentityOf, isUnsourcedTeamRegistration, loginRuntimeSchema, projectIdentity, type LoginRuntime } from "../project/validators.js";
import { promptUnmatchedFolder } from "../setup/prompts.js";
import { ConnectDiagnosticError, createAgentRunner, detectRegisteredClis, SessionConflictError } from "../../agent/app/runner.js";
import { redactAuth } from "../../lib/config/convex-client.js";
import { NATIVE_CLAUDE_KEY } from "../../lib/config/provider-keys.js";
import {
  DEFAULT_MAX_CONCURRENT_CHATS,
  MAX_MAX_CONCURRENT_CHATS,
} from "../../agent/app/runtime-config.js";
import { runSetup } from "../setup/workflow.js";
import { maybeLogMissingProjectSkillHint } from "../../lib/skill-install-guidance.js";
import { checkForNewerVersion, getCliVersion } from "../../lib/version.js";
import { ENV_PROFILE, ENV_SELF_COMMAND } from "../../lib/constants.js";
import { shellQuote } from "../../lib/pagination.js";
import { canPromptForUpdate, offerUpdate } from "../update/prompts.js";
import {
  EXIT_FATAL, EXIT_WORKSPACE_CHANGED,
  emitConnectEvent,
  enableConnectEvents,
  exitAfterFlush,
  type RunPermits,
} from "../../lib/connect-events.js";

interface ConnectOptions {
  force?: boolean;
  repo?: string;
  name?: string;
  stream?: string;
  delay?: string;
  concurrency?: string;
  buffered?: boolean;
  isolated?: boolean;
  codexExec?: boolean;
  json?: boolean;
  providerKey?: string;
}

interface RunConnectConfig {
  convexUrl: string;
  apiKey: string;
  projectId: string;
  paths?: string[];
  connectionName?: string;
  profileKey?: string;
  force?: boolean;
  nonInteractive?: boolean;
  /** Set on retries so the update prompt shows once per process. */
  updateOffered?: boolean;
  shutdownSignal?: AbortSignal;
  drainSignal?: AbortSignal;
  onDrained?: () => void;
  streamFile?: string;
  streamDelayMs?: number;
  concurrency?: number;
  permits?: RunPermits;
  partialStreaming?: boolean;
  isolated?: boolean;
  codexAuth?: CodexAuth;
  claudeAuth?: ClaudeAuth;
  cursorAuth?: CursorAuth;
  antigravityAuth?: AntigravityAuth;
  opencodeAuth?: OpencodeAuth;
  claudeProviderToken?: string;
  /** Env of the profile's Claude key, for the Claude child only (OS-2705). */
  claudeProviderEnv?: Record<string, string>;
  claudeKeyEnvs?: Record<string, Record<string, string>>;
  codexProvider?: CodexProviderKey;
  codexKeyProviders?: Record<string, CodexProviderKey>;
  codexAppServer?: boolean;
  jsonEvents?: boolean;
  /** Who takes a shared registration's lease; the service's worker passes "service". */
  leaseHolder?: "service" | "connect";
  /** The service that runs this worker, sent when it registers. */
  serviceInstanceId?: string;
  /** A team environment's member workspace (cli-team-environments.md): organization keys only. */
  team?: boolean;
  /** The project's service account's Space: each run sees its own repository only. */
  projectRun?: boolean;
  /** The CLI's own entry for the agent's `convoy`, when this process started from another one (the isolated worker). */
  cliEntry?: string;
}

export const DEFAULT_CONNECT_CONCURRENCY = DEFAULT_MAX_CONCURRENT_CHATS;

/** How often a connection without a service looks whether its workspace was disconnected or moved. */
const WORKSPACE_CHECK_MS = 5000;

/**
 * Partial streaming and the Codex app-server transport are on by default
 * (OS-1659) — they are the experience the web app is built around. Each has a
 * single opt-out flag (`--buffered`, `--codex-exec`); there is no positive
 * twin, because passing nothing already means "on".
 */
export const DEFAULT_PARTIAL_STREAMING = true;
export const DEFAULT_CODEX_APP_SERVER = true;

/**
 * `--buffered` turns streaming off for the run; otherwise the profile's
 * `streaming` config decides. Undefined means "unset" — `runConnect` applies
 * the default (on).
 */
export function resolvePartialStreaming(
  buffered: boolean | undefined,
  profileStreaming: boolean | undefined
): boolean | undefined {
  return buffered ? false : profileStreaming;
}

/** `--isolated` flag wins; otherwise the profile's `isolated` config; default off (OS-1242). */
export function resolveIsolated(
  flag: boolean | undefined,
  profileIsolated: boolean | undefined
): boolean {
  return flag ?? profileIsolated ?? false;
}

/**
 * `--codex-exec` runs Codex through `codex exec --json` instead of the
 * app-server transport. Undefined means "unset" — `runConnect` applies the
 * default (app-server).
 */
export function resolveCodexAppServer(
  codexExec: boolean | undefined
): boolean | undefined {
  return codexExec ? false : undefined;
}

/**
 * Resolve the provider key for this run — the `--provider-key` override
 * when given, otherwise the profile's assigned key — exiting fatally when
 * the referenced key does not exist in config.toml.
 */
function resolveProviderKeyOrExit(
  profile: Profile,
  overrideName?: string
): Promise<ResolvedProviderKey | undefined> {
  return resolveOrExit(() =>
    overrideName ? resolveProviderKeyByName(overrideName) : resolveProfileProviderKey(profile)
  );
}

/** The profile's Codex key (OS-2105); same fatal handling as the Claude key. */
function resolveCodexProviderKeyOrExit(profile: Profile): Promise<ResolvedProviderKey | undefined> {
  return resolveOrExit(() => resolveProfileProviderKey(profile, "codex"));
}

async function resolveOrExit<T>(resolve: () => T): Promise<T> {
  try {
    return resolve();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    emitConnectEvent({ event: "status", status: "failed", message });
    console.error(chalk.red(`\nError: ${message}`));
    exitAfterFlush(EXIT_FATAL);
    // exitAfterFlush terminates asynchronously; never resume the caller.
    return new Promise<never>(() => {});
  }
}

export function parseConnectConcurrencyOption(
  value: string | undefined
): number {
  if (value === undefined) {
    return DEFAULT_CONNECT_CONCURRENCY;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(
      `Invalid concurrency "${value}". Use a positive integer (for example: -c 5).`
    );
  }
  if (parsed > MAX_MAX_CONCURRENT_CHATS) {
    throw new Error(
      `Invalid concurrency "${value}". Maximum supported value is ${MAX_MAX_CONCURRENT_CHATS}.`
    );
  }

  return parsed;
}

/** Explicit flag wins, then the profile setting, then the runtime default. */
export function resolveConnectConcurrency(
  flagConcurrency: number | undefined,
  profileConcurrency: number | undefined
): number {
  return flagConcurrency ?? profileConcurrency ?? DEFAULT_CONNECT_CONCURRENCY;
}

function maskApiKey(apiKey: string): string {
  if (apiKey.length <= 8) {
    return apiKey;
  }

  return `${apiKey.slice(0, 10)}...${apiKey.slice(-4)}`;
}

interface ConnectConfigSummary {
  profileKey: string;
  profileName: string;
  convexUrl: string;
  apiKey: string;
  projectId: string;
  paths: string[];
  resolutionSource?: string;
}

export function logConnectConfigSummary(summary: ConnectConfigSummary): void {
  console.log(chalk.dim("Resolved config:"));
  console.log(`  Profile key: ${chalk.green(summary.profileKey)}`);
  console.log(`  Profile name: ${chalk.cyan(summary.profileName)}`);
  if (summary.resolutionSource) {
    console.log(`  Source:      ${chalk.dim(summary.resolutionSource)}`);
  }
  console.log(`  URL:         ${chalk.cyan(summary.convexUrl)}`);
  console.log(`  Project ID:  ${chalk.dim(summary.projectId)}`);
  console.log(`  API Key:     ${chalk.dim(maskApiKey(summary.apiKey))}`);
  console.log("  Paths:");
  for (const profilePath of summary.paths) {
    console.log(`    - ${chalk.dim(profilePath)}`);
  }
  console.log("");
}

interface ConnectWithProfileConfig {
  force?: boolean;
  profileKey: string;
  profileName: string;
  convexUrl: string;
  apiKey: string;
  projectId: string;
  paths: string[];
  providerKey?: ResolvedProviderKey;
  codexProviderKey?: ResolvedProviderKey;
  resolutionSource?: string;
  connectionName?: string;
  streamFile?: string;
  streamDelayMs?: number;
  concurrency?: number;
  partialStreaming?: boolean;
  isolated?: boolean;
  codexAuth?: CodexAuth;
  codexAppServer?: boolean;
  jsonEvents?: boolean;
}

export async function connectUsingProfile(
  config: ConnectWithProfileConfig
): Promise<void> {
  if ((config.providerKey || config.codexProviderKey) && getProfileByKey(config.profileKey)?.project_isolation) {
    throw new Error("Host provider-key overrides are unavailable for project isolation. Authenticate inside convoy project shell instead.");
  }
  // Exec cannot carry the provider checks, so an AWS-assigned Codex never downgrades to it.
  if (config.codexProviderKey && config.codexAppServer === false) {
    throw new Error("Codex on AWS Bedrock needs the app-server transport. Drop --codex-exec or unassign the Codex key with 'convoy keys unassign --runtime codex'.");
  }
  const codexProvider = config.codexProviderKey && CodexProviderKeySchema.parse(config.codexProviderKey.key);
  const usingProfileMessage = config.resolutionSource
    ? `Using profile "${config.profileKey}" (matched by ${config.resolutionSource})`
    : `\nUsing profile "${config.profileKey}" (${config.profileName})`;

  console.log(chalk.dim(usingProfileMessage));
  if (config.providerKey) {
    console.log(
      chalk.dim(
        `Provider: ${PROVIDER_LABELS[config.providerKey.key.provider]} ("${config.providerKey.name}")`
      )
    );
  }
  if (config.codexProviderKey && codexProvider) {
    console.log(
      chalk.dim(
        `Codex provider: ${PROVIDER_LABELS[codexProvider.provider]} ("${config.codexProviderKey.name}", ${codexProvider.region})`
      )
    );
  }
  logConnectConfigSummary({
    profileKey: config.profileKey,
    profileName: config.profileName,
    convexUrl: config.convexUrl,
    apiKey: config.apiKey,
    projectId: config.projectId,
    paths: config.paths,
    resolutionSource: config.resolutionSource,
  });

  await runConnect({
    convexUrl: config.convexUrl,
    apiKey: config.apiKey,
    projectId: config.projectId,
    paths: config.paths,
    connectionName: config.connectionName,
    force: config.force,
    profileKey: config.profileKey,
    streamFile: config.streamFile,
    streamDelayMs: config.streamDelayMs,
    concurrency: config.concurrency,
    partialStreaming: config.partialStreaming,
    isolated: config.isolated,
    claudeProviderToken: config.providerKey?.key.token,
    claudeProviderEnv: config.providerKey && buildProviderKeyEnv(config.providerKey.key),
    claudeKeyEnvs: claudeKeyEnvs(config.providerKey?.name),
    codexProvider,
    codexKeyProviders: codexKeyProviders(config.codexProviderKey?.name),
    codexAppServer: config.codexAppServer,
    jsonEvents: config.jsonEvents,
  });
}

/**
 * Print the update banner once the newer-version lookup settles.
 * See docs/specs/cli-update-notice.md.
 */
async function logUpdateNotice(newerVersion: Promise<string | null>): Promise<void> {
  const latest = await newerVersion;
  if (!latest) {
    return;
  }
  console.log(
    chalk.yellow(`↑ Update available: ${getCliVersion()} → ${latest}`) +
      chalk.dim("  ·  convoy update")
  );
}

/**
 * Run the agent connection (reusable function)
 * This starts a long-running process that connects to the backend
 */
export async function runConnect(config: RunConnectConfig): Promise<void> {
  if (config.shutdownSignal?.aborted) return;
  const profile = config.profileKey ? getProfileByKey(config.profileKey) : undefined;
  refuseSavedOnWindows(profile, config.isolated);
  const mode = environmentMode();
  if (mode === "isolated" && !profile?.project_isolation) {
    throw new Error("Use convoy project add to register this project before connecting in this environment.");
  }
  if (mode === "shared" && profile?.project_isolation) {
    throw new Error("This environment is shared, and isolated registrations need the project launcher. Remove the registration with convoy project remove.");
  }
  if (config.profileKey && profile?.project_isolation) {
    const isolation = profile.project_isolation;
    if (config.convexUrl !== profile.url || config.projectId !== profile.project_id ||
        config.apiKey !== profile.api_key || config.paths?.length !== 1 || config.paths[0] !== profile.paths[0] ||
        projectIdentity(profile.url, isolation.organization_id, profile.project_id, executionIdentityOf(isolation)) !== isolation.identity || config.streamFile) {
      throw new Error("An isolated registration cannot override its identity, credentials, workspace or execution source.");
    }
    if (isUnsourcedTeamRegistration(isolation)) throw new Error("This team workspace names no machine key. Set it up again from the web.");
    const credentials = new CredentialStore().read();
    assertCredentialNames(credentials);
    const managedAuth = launchAuth(isolation.identity, authDescriptor(credentials,isolation.identity));
    if (managedAuth.codexAuth && config.codexAppServer === false) throw new Error("Managed Codex credentials require app-server mode.");
    await launchProject(isolation.identity, { config: {
      convexUrl: profile.url, apiKey: profile.api_key, projectId: profile.project_id,
      organizationId: isolation.organization_id, profileKey: config.profileKey, ...(isolation.execution_identity && { executionIdentity: executionIdentityOf(isolation) }),
      connectionName: config.connectionName, force: config.force,
      concurrency: config.concurrency, partialStreaming: config.partialStreaming,
      ...managedAuth,
      isolated: config.isolated, codexAppServer: config.codexAppServer, jsonEvents: config.jsonEvents,
    } });
    return;
  }
  // A shared registration has one owner at a time. Spec: docs/specs/cli-shared-environments.md#locks
  let release: (() => void) | undefined;
  if (profile?.project_mode === "shared" && profile.project_organization) {
    const identity = projectIdentity(profile.url, profile.project_organization, profile.project_id);
    // A service worker's frame already carries its assignment. Spec: docs/specs/cli-shared-environments.md#credentials
    if (config.leaseHolder !== "service") {
      const credentials = new CredentialStore().read();
      assertCredentialNames(credentials);
      const managedAuth = launchAuth(identity, authDescriptor(credentials, identity));
      if (managedAuth.codexAuth && config.codexAppServer === false) throw new Error("Managed Codex credentials require app-server mode.");
      // A shared project offers its bound keys, never this machine's [keys.*] (OS-2835).
      config = { ...config, claudeKeyEnvs: {}, ...connectAuth(managedAuth) };
    }
    try { release = acquireLock(leasePath(identity), config.leaseHolder ?? "connect"); }
    catch (error) {
      if (!(error instanceof LockHeldError)) throw error;
      if (config.jsonEvents) {
        enableConnectEvents();
        emitConnectEvent({ event: "status", status: "failed", reason: "project-active", holder: error.holder });
      }
      throw new Error(`Project is in use by ${guidance.holder(error.holder)}. Stop it before continuing.`);
    }
  }
  try {
    // The service warns about logged-out runtimes from this event. Spec: docs/specs/cli-shared-environments.md#runtimes-and-logins
    const runtimes = release && config.jsonEvents ? await sharedRuntimeStates() : undefined;
    // Beside a managed binding, the account's Claude.ai sign-in is one more key (OS-2835).
    const claudeSubscription = release && config.claudeAuth && config.claudeAuth.mode !== "disabled" ? await claudeSubscriptionSignedIn() : undefined;
    await connectAgents(config, runtimes && sharedLogins(runtimes), claudeSubscription);
  } finally { release?.(); }
}

let selfBinDir: string | undefined;
/** Agent-run `convoy` re-runs this bridge's own entry, even from source or npx. Spec: docs/specs/cli-thread-agents.md#reply-attachment-delivery-os-2091 */
function exportSelfOnPath(entry = process.argv[1]): void {
  if (!entry) return;
  if (!selfBinDir) {
    const dir = selfBinDir = fs.mkdtempSync(path.join(os.tmpdir(), "convoy-bin-"));
    process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
  }
  // tsx keeps `--tsconfig` relative to the bridge's folder; agents run `convoy` from their own.
  if (process.env.TSX_TSCONFIG_PATH) process.env.TSX_TSCONFIG_PATH = path.resolve(process.env.TSX_TSCONFIG_PATH);
  const argv = [process.execPath, ...process.execArgv, entry];
  if (process.platform === "win32") {
    // Every part is quoted for cmd; a `"` inside one would end the quoting early.
    if (argv.some((arg) => arg.includes('"'))) {
      console.warn("Agents run the installed convoy: a Node flag of this bridge holds a double quote, which convoy.cmd can't pass safely.");
      return;
    }
    // cmd reads a .cmd in the console code page, so the paths travel in the environment. Spec: docs/specs/cli-windows.md#agent-convoy
    process.env[ENV_SELF_COMMAND] = argv.map((arg) => `"${arg.replace(/(\\+)$/, "$1$1")}"`).join(" ");
    fs.writeFileSync(path.join(selfBinDir, "convoy.cmd"), [
      "@echo off",
      `if not defined ${ENV_SELF_COMMAND} (echo convoy: ${ENV_SELF_COMMAND} is not set in this shell. 1>&2 & exit /b 1)`,
      `%${ENV_SELF_COMMAND}% %*`, "",
    ].join("\r\n"));
  } else {
    fs.writeFileSync(path.join(selfBinDir, "convoy"), `#!/bin/sh\nexec ${argv.map(shellQuote).join(" ")} "$@"\n`, { mode: 0o755 });
  }
  if (!(process.env.PATH ?? "").split(path.delimiter).includes(selfBinDir)) process.env.PATH = `${selfBinDir}${path.delimiter}${process.env.PATH ?? ""}`;
}

type RuntimeAuth = Pick<RunConnectConfig, "codexAppServer" | "codexProvider" | "codexKeyProviders" | "codexAuth" | "claudeAuth" | "claudeProviderEnv" | "claudeKeyEnvs" | "cursorAuth" | "antigravityAuth" | "opencodeAuth" | "team">;

/** The runtimes that run on this account's own sign-in, not a managed key. */
function nativeLogins(config: RuntimeAuth): Record<LoginRuntime, boolean> {
  return {
    codex: !config.codexProvider && (!config.codexAuth || config.codexAuth.mode === "native"), "claude-code": !config.claudeAuth, cursor: !config.cursorAuth, antigravity: !config.antigravityAuth, opencode: !config.opencodeAuth,
  };
}

/** The keys a registration offers beside the project's own. A team workspace never runs on a sign-in (OS-2685). */
function offeredKeys(config: RuntimeAuth, claudeSignedIn: boolean) {
  return {
    claudeKeyEnvs: config.claudeAuth && config.claudeAuth.mode !== "disabled" && claudeSignedIn && !config.team
      ? { [NATIVE_CLAUDE_KEY]: buildProviderKeyEnv({ provider: "anthropic" }), ...config.claudeKeyEnvs } : config.claudeKeyEnvs,
    // Other keys need the app-server, and a managed credential pins its own (OS-2845).
    codexKeyProviders: (config.codexAppServer ?? DEFAULT_CODEX_APP_SERVER) && !config.codexAuth ? config.codexKeyProviders : undefined,
  };
}

/** The runtimes this account can use, and which of them are signed out, for the service's status. */
function sharedLogins(states: Awaited<ReturnType<typeof sharedRuntimeStates>>) {
  const usable = loginRuntimeSchema.options.filter(key => states[key].installed && !states[key].unusable);
  return {
    runtimes: usable,
    loggedOut: loginRuntimeSchema.options.filter(key => states[key].login === "signed-out"),
    logins: Object.fromEntries(usable.map(key => [key, states[key].login])),
  };
}

/** What `runConnect` would register for this shared project, as one event and without a session. */
export async function reportSharedRuntimes(config: RuntimeAuth): Promise<void> {
  enableConnectEvents();
  const native = nativeLogins(config);
  const [states, claudeSignedIn] = await Promise.all([sharedRuntimeStates(), config.claudeAuth ? claudeSubscriptionSignedIn() : false]);
  const { loggedOut: signedOut, logins } = sharedLogins(states);
  const loggedOut = signedOut.filter((runtime) => native[runtime]);
  emitConnectEvent({ event: "runtimes", availableClis: await detectRegisteredClis({ ...config, ...offeredKeys(config, claudeSignedIn) }, loggedOut), loggedOut, logins });
}

/** Best effort: an unsafe ~/.convoy must not keep a terminal from connecting. */
function useFolders(use: FolderUse): () => void {
  try { return holdFolders(use); }
  catch (error) { console.error(chalk.yellow(`Convoy Desktop can't see that this connection uses its folder: ${error instanceof Error ? error.message : String(error)}`)); return () => {}; }
}

async function connectAgents(config: RunConnectConfig, shared?: { runtimes: string[]; loggedOut: LoginRuntime[]; logins: Record<string, "signed-in" | "signed-out" | "unknown"> },
  claudeSubscription?: boolean): Promise<void> {
  const paths = config.paths ?? [canonicalPath(process.cwd())];
  const concurrency = config.concurrency ?? DEFAULT_CONNECT_CONCURRENCY;
  // Defaults land here so every caller (connect, the bare `convoy` entry,
  // setup's auto-connect) gets them without repeating the fallback.
  const partialStreaming = config.partialStreaming ?? DEFAULT_PARTIAL_STREAMING;
  const codexAppServer = config.codexAppServer ?? DEFAULT_CODEX_APP_SERVER;

  if (config.jsonEvents) {
    enableConnectEvents();
  }
  // Agent-run `convoy` commands target this bridge's profile. Spec: docs/specs/cli-thread-agents.md#thread-identity-delivery-os-1223
  if (config.profileKey) process.env[ENV_PROFILE] = config.profileKey;
  exportSelfOnPath(config.cliEntry);
  // Every runtime and the worker's own fetch inherit it; nothing is written to the Space's HOME (OS-2687).
  if (config.team) {
    if (!selfBinDir) throw new Error("A team workspace's worker needs its own convoy on PATH for git, and this platform has none.");
    Object.assign(process.env, spaceGitEnv(path.join(selfBinDir, "convoy")));
  }
  // Isolated workers report the launcher's runtime state so clients can offer logins and warn.
  const launcherList = (name: string) => (process.env[name] ?? "").split(",").filter(Boolean);
  const native = nativeLogins(config);
  const sharedLoggedOut = shared?.loggedOut.filter((runtime) => native[runtime]);
  // Beside a managed binding, the project's own Claude sign-in is one more key, when it has one (OS-2835).
  // A shared project asked Claude Code; an isolated one has the launcher's login-file check.
  const claudeSignedIn = claudeSubscription ??
    (launcherList("CONVOY_PROJECT_RUNTIMES").includes("claude-code") && !launcherList("CONVOY_PROJECT_LOGGED_OUT").includes("claude-code"));
  emitConnectEvent({ event: "status", status: "connecting", ...shared && { ...shared, loggedOut: sharedLoggedOut },
    ...(process.env.CONVOY_PROJECT_RUNTIMES !== undefined ? { runtimes: launcherList("CONVOY_PROJECT_RUNTIMES"),
      untrusted: launcherList("CONVOY_PROJECT_UNTRUSTED"), loggedOut: launcherList("CONVOY_PROJECT_LOGGED_OUT").filter((runtime) => native[runtime as LoginRuntime] === true),
      // The launcher reads the login file: a detected runtime without one is signed out. Spec: docs/specs/cli-sidecar-contract.md
      logins: Object.fromEntries(launcherList("CONVOY_PROJECT_RUNTIMES").map(runtime => [runtime, launcherList("CONVOY_PROJECT_LOGGED_OUT").includes(runtime) ? "signed-out" : "signed-in"])) } : {}) });

  console.log(chalk.bold(`\nConvoy Agent v${getCliVersion()}\n`));
  if (!config.streamFile) {
    maybeLogMissingProjectSkillHint(paths);
  }

  // Runs while we connect, so the lookup never delays an unattended startup.
  let newerVersion = config.streamFile
    ? Promise.resolve(null)
    : checkForNewerVersion();
  if (!config.updateOffered && canPromptForUpdate(config)) {
    const latest = await newerVersion;
    newerVersion = Promise.resolve(null);
    if (latest && await offerUpdate(latest)) {
      console.log(chalk.green("Updated. Run convoy connect again."));
      return;
    }
  }

  let leaveWatch: NodeJS.Timeout | undefined;
  let releaseFolders = () => {};
  const connectSpinner = ora(
    `Connecting to ${chalk.cyan(config.convexUrl)}...`
  ).start();

  try {
    const watch = folderWatch();
    const { profileKey } = config;
    // Before config.toml is read below: who gives the folder away looks here after writing there is locked.
    if (!config.isolated) releaseFolders = useFolders({ profile: profileKey, url: config.convexUrl, project_id: config.projectId, folders: paths });
    const disconnected = () => profileKey && isDisconnected(profileKey)
      ? `This workspace is disconnected on this computer. Reconnect it with convoy project reconnect ${profileKey}.` : undefined;
    const folderProblem = profileKey ? () => disconnected() ?? watch()(profileKey, paths[0]) : undefined;
    const problem = folderProblem?.();
    if (problem && config.jsonEvents && !config.serviceInstanceId && disconnected()) {
      // Nothing to retry until the user reconnects it. Desktop looks under this name. Spec: docs/specs/cli-sidecar-contract.md#exit-codes
      emitConnectEvent({ event: "status", status: "failed", message: problem });
      let code = EXIT_WORKSPACE_CHANGED;
      try { markDisconnected(profileKey!); } catch { code = EXIT_FATAL; }
      exitAfterFlush(code);
      return;
    }
    if (problem) throw new ConnectDiagnosticError(problem);
    const left = new AbortController();
    if (folderProblem && !config.drainSignal) {
      leaveWatch = setInterval(() => { if (folderProblem()) left.abort(); }, WORKSPACE_CHECK_MS);
      leaveWatch.unref();
    }
    const runner = await createAgentRunner({
      drainSignal: config.drainSignal ?? left.signal, folderProblem, oneFolder: profileKey !== undefined && hasOneFolder(profileKey),
      // Without a service to start the next worker, one that takes no more work leaves. Desktop starts it again when it should run.
      onDrained: config.onDrained ?? (() => { void shutdown(config.jsonEvents ? EXIT_WORKSPACE_CHANGED : 0); }),
      convexUrl: config.convexUrl,
      apiKey: config.apiKey,
      projectId: config.projectId,
      paths,
      connectionName: config.connectionName,
      profileKey: config.profileKey,
      force: config.force,
      streamFile: config.streamFile,
      streamDelayMs: config.streamDelayMs,
      maxConcurrentChats: concurrency, permits: config.permits,
      partialStreaming,
      isolated: config.isolated,
      codexAppServer,
      codexAuth: config.codexAuth,
      claudeAuth: config.claudeAuth,
      cursorAuth: config.cursorAuth,
      antigravityAuth: config.antigravityAuth,
      opencodeAuth: config.opencodeAuth,
      claudeProviderToken: config.claudeProviderToken,
      claudeProviderEnv: config.claudeProviderEnv,
      codexProvider: config.codexProvider,
      ...offeredKeys(config, claudeSignedIn),
      signedOutClis: sharedLoggedOut,
      serviceInstanceId: config.serviceInstanceId,
      team: config.team,
      projectRun: config.projectRun,
    });

    connectSpinner.succeed(`Connected to ${chalk.cyan(config.convexUrl)}`);
    console.log(
      chalk.dim(
        `Runtime config: concurrency=${config.permits ? "set by the service" : concurrency}, mode=${config.streamFile ? "stream" : "runtime"}, streaming=${partialStreaming ? "on" : "off"}, isolated=${config.isolated ? "on" : "off"}, codex=${codexAppServer ? "app-server" : "exec"}`
      )
    );
    await logUpdateNotice(newerVersion);
    console.log(chalk.dim("Waiting for commands... (Ctrl+C to stop)\n"));

    // Handle graceful shutdown
    let shuttingDown = false;

    const shutdown = async (code = 0) => {
      if (shuttingDown) return;
      shuttingDown = true;

      console.log(chalk.dim("\n\nShutting down..."));
      const forceExitTimer = setTimeout(() => {
        process.exit(code);
      }, 30_000);
      forceExitTimer.unref?.();

      try {
        await runner.stop();
      } catch {
        // Ignore cleanup errors
      } finally {
        clearTimeout(forceExitTimer);
        if (!config.shutdownSignal) process.exit(code);
      }
    };

    const onSignal = () => { void shutdown(); };
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
    process.once("SIGHUP", onSignal);

    // Clears or raises the web's login warning without a restart. Spec: docs/specs/cli-shared-environments.md#runtimes-and-logins
    const stopLoginWatch = sharedLoggedOut
      ? watchSharedLogins(sharedLoggedOut, (signedOut) => runner.reportSignedOut(signedOut), loginRuntimeSchema.options.filter((runtime) => native[runtime]))
      : undefined;
    let shutdownCompletion: Promise<void> | undefined;
    const onAbort = () => { shutdownCompletion = shutdown(); };
    config.shutdownSignal?.addEventListener("abort", onAbort, { once: true });
    try {
      if (config.shutdownSignal?.aborted) await shutdown();
      else await runner.run();
      await shutdownCompletion;
    } finally {
      stopLoginWatch?.();
      config.shutdownSignal?.removeEventListener("abort", onAbort);
      process.removeListener("SIGINT", onSignal);
      process.removeListener("SIGTERM", onSignal);
      process.removeListener("SIGHUP", onSignal);
    }
  } catch (error) {
    if (config.nonInteractive) {
      // Raw backend errors stay hidden; intentional diagnostics are shown redacted.
      const message = error instanceof SessionConflictError
        ? "Session conflict. Stop the other connection or retry convoy connect with --force to take it over."
        : error instanceof ConnectDiagnosticError
          ? `Isolated connection failed: ${redactAuth(error.message, config.apiKey)}`
          : "Isolated connection failed. Check backend availability, project credentials and runtime configuration.";
      if (error instanceof ConnectDiagnosticError && error.reason) emitConnectEvent({ event: "status", status: "failed", reason: error.reason,
        runtimes: (process.env.CONVOY_PROJECT_RUNTIMES ?? "").split(",").filter(Boolean) });
      connectSpinner.fail(message);
      throw new Error(message);
    }
    // Handle session conflict - prompt user to force disconnect
    if (error instanceof SessionConflictError) {
      connectSpinner.fail("Session conflict");
      console.log(
        chalk.yellow(
          `\n${error.message} (${error.activeSessionCount} active session${error.activeSessionCount > 1 ? "s" : ""})`
        )
      );

      // Supervised mode has no TTY to prompt on: take over automatically
      // (the supervisor starting connect is the takeover decision).
      if (config.jsonEvents) {
        emitConnectEvent({ event: "status", status: "blocked", message: error.message });
        if (!config.force) {
          console.log(chalk.dim("Retrying with force (json mode)..."));
          return connectAgents({ ...config, force: true, updateOffered: true });
        }
        exitAfterFlush(EXIT_FATAL);
        return;
      }

      if (!canPromptToConnect()) {
        throw new Error("Session conflict. Retry with convoy connect --force to take it over.");
      }

      const shouldForce = await confirm({
        message: "Disconnect existing session(s) and connect?",
        default: false,
      });

      if (shouldForce) {
        // Retry with force=true
        return connectAgents({ ...config, force: true, updateOffered: true });
      }

      console.log(chalk.dim("\nConnection cancelled."));
      process.exit(0);
    }

    connectSpinner.fail("Failed to connect");
    const errorMessage = error instanceof Error ? error.message : String(error);
    emitConnectEvent({ event: "status", status: "failed", message: errorMessage });
    console.error(chalk.red(`\nError: ${errorMessage}`));
    exitAfterFlush(EXIT_FATAL);
  } finally {
    releaseFolders();
    clearInterval(leaveWatch);
  }
}

/**
 * Warn about profile folders outside the devcontainer mapping; refuse the connection when none remain.
 * Spec: docs/specs/devcontainer-template.md#portable-convoy-setup
 */
function workspaceMappingAllows(profileKey: string, paths: string[], skippedPaths: string[], json?: boolean): boolean {
  if (!skippedPaths.length) return true;
  const outside = `outside the mounted checkout (${process.env.CONVOY_HOST_WORKSPACE} mounted at ${process.env.CONVOY_CONTAINER_WORKSPACE})`;
  if (paths.length) {
    console.warn(chalk.yellow(`Skipping folders of profile "${profileKey}" ${outside}: ${skippedPaths.join(", ")}`));
    return true;
  }
  const message = `Profile "${profileKey}" has no folder in this workspace: ${skippedPaths.join(", ")} ${skippedPaths.length === 1 ? "is" : "are"} ${outside}. ` +
    `Add a folder inside the checkout with 'convoy paths add <folder> --profile ${profileKey}', or open the workspace that contains it.`;
  console.error(chalk.red(`\n${message}`));
  if (json) {
    emitConnectEvent({ event: "status", status: "failed", message });
    exitAfterFlush(EXIT_FATAL);
  } else {
    process.exit(1);
  }
  return false;
}

export async function runConnectCommandAction(
  options: ConnectOptions,
  cmd: Command
): Promise<void> {
  // Reserve stdout for NDJSON before anything prints — the profile summary
  // and resolution logs below would otherwise corrupt the event stream.
  if (options.json) {
    enableConnectEvents();
  }

  let concurrencyOverride: number | undefined;
  try {
    concurrencyOverride =
      options.concurrency === undefined
        ? undefined
        : parseConnectConcurrencyOption(options.concurrency);
  } catch (error) {
    console.error(
      chalk.red(`\nError: ${error instanceof Error ? error.message : String(error)}`)
    );
    process.exit(1);
  }

  const cwd = options.repo || process.cwd();
  const globalOptions = cmd.optsWithGlobals() as {
    profile?: string;
    buffered?: boolean;
    isolated?: boolean;
    codexExec?: boolean;
  };
  const explicitProfile = globalOptions.profile;
  // The opt-out flags may be given on the root command (`convoy --buffered
  // connect`) or on the subcommand; either position turns the feature off.
  const bufferedFlag = options.buffered ?? globalOptions.buffered;
  const isolatedFlag = options.isolated ?? globalOptions.isolated;
  const codexExecFlag = options.codexExec ?? globalOptions.codexExec;
  const resolution = resolveProfile(cwd, {
    profile: explicitProfile,
  });

  if (environmentMode() === "isolated" && !resolution.profile?.project_isolation) {
    throw new Error("Use convoy project add to register a project, then connect --profile <key>.");
  }

  if (explicitProfile && !resolution.profile) {
    console.error(chalk.red(`\nProfile "${explicitProfile}" not found.`));
    console.log(chalk.dim("Run 'convoy config list' to see available profiles."));
    process.exit(1);
  }

  if (resolution.source === "none" || !resolution.profile) {
    const profiles = getAllProfiles();

    if (profiles.length === 0) {
      // Supervised mode has no TTY: fail structured instead of launching the wizard.
      if (options.json) {
        emitConnectEvent({
          event: "status",
          status: "failed",
          message: "No profiles configured. Run 'convoy setup' first.",
        });
        console.error(chalk.red("\nNo profiles configured. Run 'convoy setup' first."));
        exitAfterFlush(EXIT_FATAL);
        return;
      }
      console.log(chalk.yellow("\nNo profiles configured. Starting setup wizard...\n"));
      await runSetup();
      return;
    }

    // Same: never open the unmatched-folder prompt under a supervisor.
    if (options.json) {
      emitConnectEvent({
        event: "status",
        status: "failed",
        message:
          "No profile matches this folder. Pass --profile <key> or add the folder to a profile.",
      });
      console.error(
        chalk.red(
          "\nNo profile matches this folder. Pass --profile <key> or add the folder to a profile."
        )
      );
      exitAfterFlush(EXIT_FATAL);
      return;
    }

    const choice = await promptUnmatchedFolder(profiles);
    if (choice.action === "create") {
      await runSetup();
      return;
    }

    const selectedProfile = profiles.find((profile) => profile.key === choice.key);
    if (!selectedProfile) {
      console.error(chalk.red("Selected profile not found"));
      process.exit(1);
    }

    refuseSavedOnWindows(selectedProfile.profile);
    let paths = selectedProfile.profile.paths;
    if (choice.action === "add-folder") {
      const resolved = canonicalPath(path.resolve(cwd));
      addPathToProfile(choice.key, resolved);
      if (!paths.some((profilePath) => canonicalPath(path.resolve(profilePath)) === resolved)) {
        paths = [...paths, resolved];
      }
      console.log(chalk.green("✓") + ` Added folder to profile "${choice.key}"`);
    }
    const mapped = mapProfileToWorkspace({ ...selectedProfile.profile, paths });
    if (!workspaceMappingAllows(choice.key, mapped.profile.paths, mapped.skippedPaths, options.json)) return;
    paths = mapped.profile.paths;

    await connectUsingProfile({
      profileKey: choice.key,
      profileName: selectedProfile.profile.name,
      convexUrl: selectedProfile.profile.url,
      apiKey: selectedProfile.profile.api_key,
      projectId: selectedProfile.profile.project_id,
      paths,
      providerKey: await resolveProviderKeyOrExit(
        selectedProfile.profile,
        options.providerKey
      ),
      codexProviderKey: await resolveCodexProviderKeyOrExit(selectedProfile.profile),
      connectionName: options.name,
      force: options.force,
      streamFile: options.stream,
      streamDelayMs: options.delay ? Number(options.delay) : undefined,
      concurrency: resolveConnectConcurrency(
        concurrencyOverride,
        selectedProfile.profile.concurrency
      ),
      partialStreaming: resolvePartialStreaming(
        bufferedFlag,
        selectedProfile.profile.streaming
      ),
      isolated: resolveIsolated(isolatedFlag, selectedProfile.profile.isolated),
      codexAppServer: resolveCodexAppServer(codexExecFlag),
      jsonEvents: options.json,
    });
    return;
  }

  const config = resolveConfigFromProfileCommand(cmd, cwd);
  if (!config.convexUrl || !config.apiKey || !config.projectId) {
    console.error(chalk.red("\nMissing required configuration:"));
    if (!config.convexUrl) console.error("  - Convex URL");
    if (!config.apiKey) console.error("  - API Key");
    if (!config.projectId) console.error("  - Project ID");
    console.log(chalk.dim("\nRun 'convoy setup' to configure."));
    process.exit(1);
  }

  if (!resolution.key) {
    console.error(chalk.red("\nResolved profile key is missing."));
    process.exit(1);
  }
  if (!workspaceMappingAllows(resolution.key, resolution.profile.paths, resolution.skippedPaths, options.json)) return;

  await connectUsingProfile({
    profileKey: resolution.key,
    profileName: resolution.profile.name,
    convexUrl: config.convexUrl,
    apiKey: config.apiKey,
    projectId: config.projectId,
    paths: resolution.profile.paths,
    providerKey: await resolveProviderKeyOrExit(
      resolution.profile,
      options.providerKey
    ),
    codexProviderKey: await resolveCodexProviderKeyOrExit(resolution.profile),
    resolutionSource: resolution.source,
    connectionName: options.name,
    force: options.force,
    streamFile: options.stream,
    streamDelayMs: options.delay ? Number(options.delay) : undefined,
    concurrency: resolveConnectConcurrency(
      concurrencyOverride,
      resolution.profile.concurrency
    ),
    partialStreaming: resolvePartialStreaming(
      bufferedFlag,
      resolution.profile.streaming
    ),
    isolated: resolveIsolated(isolatedFlag, resolution.profile.isolated),
    codexAppServer: resolveCodexAppServer(codexExecFlag),
    jsonEvents: options.json,
  });
}
