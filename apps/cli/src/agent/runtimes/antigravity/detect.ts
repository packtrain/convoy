import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { convoyMcpHeaders, ENV_THREAD_CONTEXT, ENV_THREAD_ID, type ConvoyMcpServer } from "../../../lib/constants.js";
import { isRecord } from "../../sdk/adapters/adapter-interface.js";
import { resolveExecutable } from "../../sdk/adapters/executable-resolution.js";
import type { ResolvedExecutable } from "../../sdk/types.js";
import { satisfiesVersionRange } from "../../sdk/versioning/provider-version.js";
import type { AntigravityAuth } from "../../../lib/config/credentials/validators.js";
import { runAcpInventory } from "../acp/models.js";
import type { CliRuntimeDetectOptions, DetectedCli, DetectedCliModel } from "../contracts.js";

const execFileAsync = promisify(execFile);

/** Env var override for the agy executable path. */
export const ANTIGRAVITY_EXECUTABLE_ENV = "CONVOY_ANTIGRAVITY_EXECUTABLE";
/** Oldest agy with ACP session resume and the system prompt append (docs/specs/cli-antigravity-runtime.md). */
export const MIN_ANTIGRAVITY_VERSION = "1.5.12";

export const ANTIGRAVITY_SIGN_IN_MESSAGE =
  "Antigravity is not signed in on this machine. Run `agy` in a terminal and sign in, then send the message again.";

export async function resolveAntigravityExecutablePath(): Promise<ResolvedExecutable> {
  const configured = process.env[ANTIGRAVITY_EXECUTABLE_ENV]?.trim();
  return resolveExecutable("antigravity", configured ? { executablePath: configured } : undefined);
}



/** The ACP auth method a managed Gemini key signs in with (OS-2476). */
export const GEMINI_API_KEY_METHOD = "gemini-api-key";
/** Ambient Google settings that could override the managed key; t3code strips the same list. */
const GOOGLE_ENV = [
  "GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT", "GOOGLE_GENAI_USE_VERTEXAI", "GCLOUD_PROJECT", "CLOUDSDK_CORE_PROJECT",
];

export function buildAntigravitySubprocessEnv(threadId?: string, auth?: AntigravityAuth, threadContext?: string): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.CONVOY_API_KEY;
  if (auth?.mode === "managed") {
    for (const name of GOOGLE_ENV) delete env[name];
    env.GEMINI_API_KEY = auth.secret;
  }
  if (threadId) env[ENV_THREAD_ID] = threadId;
  // Credits the run's `convoy` commands to the thread (docs/specs/agent-attribution.md).
  if (threadContext) env[ENV_THREAD_CONTEXT] = threadContext;
  env.AGY_CLI_DISABLE_AUTO_UPDATE = "1";
  return env;
}

const geminiRoot = () => join(homedir(), ".gemini");
const agyRoot = () => join(geminiRoot(), "antigravity-cli");
const MCP_CONFIG = "mcp_config.json";

/** The fallback on a missing path; any other error rejects. */
const ifMissing = <T>(fallback: T) => (error: NodeJS.ErrnoException): T => {
  if (error.code === "ENOENT") return fallback;
  throw error;
};

/**
 * The run's `--gemini-dir`: links to every entry of `~/.gemini` and `~/.gemini/config`, but its
 * `mcp_config.json` is the user's with `convoy` replaced by the CLI's. Mirrors agy 1.5.14.
 * Spec: docs/specs/cli-antigravity-runtime.md#mcp.
 */
export async function createRunGeminiDir(convoyMcp: ConvoyMcpServer, threadContext: string | undefined): Promise<string> {
  const source = geminiRoot();
  // Linked, so sign-in and conversations stay in the user's directory; agy can't create it behind a link.
  await mkdir(agyRoot(), { recursive: true });
  const userFile = await readFile(join(source, "config", MCP_CONFIG), "utf8").catch(ifMissing(""));
  let config: unknown = {};
  try {
    if (userFile.trim()) config = JSON.parse(userFile);
  } catch {
    // The parser's message quotes the file, which can hold the user's own keys.
    throw new Error(`~/.gemini/config/${MCP_CONFIG} is not JSON`);
  }
  if (!isRecord(config)) throw new Error(`~/.gemini/config/${MCP_CONFIG} is not a JSON object`);
  const dir = await mkdtemp(join(tmpdir(), "convoy-agy-"));
  try {
    await mkdir(join(dir, "config"));
    for (const name of await readdir(source)) if (name !== "config") await symlink(join(source, name), join(dir, name));
    for (const name of await readdir(join(source, "config")).catch(ifMissing([]))) {
      if (name !== MCP_CONFIG) await symlink(join(source, "config", name), join(dir, "config", name));
    }
    // A file entry, not session/new `mcpServers`: agy 1.5.14 reports no output for a session-passed server's calls.
    const convoy = { serverUrl: convoyMcp.url, headers: convoyMcpHeaders(convoyMcp, threadContext) };
    const mcpServers = { ...(isRecord(config.mcpServers) ? config.mcpServers : {}), convoy };
    await writeFile(join(dir, "config", MCP_CONFIG), JSON.stringify({ ...config, mcpServers }), { mode: 0o600 });
    return dir;
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

/** A managed key leaves `gemini-api-key` as agy's auth method, which blocks the Google sign-in until re-chosen. */
async function keyMarkerLeft(): Promise<boolean> {
  const state = await readFile(join(agyRoot(), "cache", "acp-auth-state.json"), "utf8").catch(() => "");
  return state.includes(`"${GEMINI_API_KEY_METHOD}"`);
}

/** The files agy keeps per conversation under the user's profile (verified on 1.5.13). */
async function deleteAgySessionFiles(sessionId: string): Promise<void> {
  if (!/^[\w-]+$/.test(sessionId)) return;
  const root = agyRoot();
  await Promise.all(
    [`conversations/${sessionId}.db`, `conversations/${sessionId}.db-wal`, `conversations/${sessionId}.db-shm`, `brain/${sessionId}`].map(
      (path) => rm(join(root, path), { recursive: true, force: true })
    )
  );
}

/** Runs the inventory in a fresh temp directory, then deletes the session's agy files. */
async function runInventorySession(executable: ResolvedExecutable, cwd: string, auth?: AntigravityAuth): Promise<DetectedCliModel[]> {
  // Native after a key: re-choose the Google sign-in, which the stored token completes without a browser.
  const authMethod = auth?.mode === "managed" ? GEMINI_API_KEY_METHOD : (await keyMarkerLeft()) ? "oauth-personal" : undefined;
  let sessionId: string | undefined;
  try {
    const spec = { executable, args: ["acp"], env: buildAntigravitySubprocessEnv(undefined, auth), cwd, label: "Antigravity" };
    return (await runAcpInventory({ ...spec, ...(authMethod ? { authMethod } : {}) }, (id) => (sessionId = id))).models;
  } finally {
    if (sessionId) await deleteAgySessionFiles(sessionId).catch(() => {});
  }
}

/**
 * One throwaway ACP session, deleted afterwards with its agy files. Undefined (catalog
 * unknown) on any failure: signed out, no temp directory, past the budget.
 */
export async function loadAntigravityModels(executable: ResolvedExecutable, auth?: AntigravityAuth): Promise<DetectedCliModel[] | undefined> {
  if (auth?.mode === "disabled") return undefined;
  let cwd: string | undefined;
  try {
    cwd = await mkdtemp(join(tmpdir(), "convoy-agy-models-"));
    return await runInventorySession(executable, cwd, auth);
  } catch {
    return undefined;
  } finally {
    if (cwd) await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}

/** `agy --version` prints a bare `1.5.13`; the models come from {@link loadAntigravityModels}, on the managed key if any. */
export async function detectAntigravity(options?: CliRuntimeDetectOptions): Promise<DetectedCli | null> {
  try {
    const executable = await resolveAntigravityExecutablePath();
    const { stdout } = await execFileAsync(executable.command, [...executable.args, "--version"], { timeout: 10_000 });
    const version = String(stdout ?? "").match(/(\d+\.\d+\.\d+)/)?.[1];
    if (!version || !satisfiesVersionRange(version, `>=${MIN_ANTIGRAVITY_VERSION}`)) return null;
    const models = await loadAntigravityModels(executable, options?.antigravityAuth);
    // The web profile card labels a managed key's connection (OS-2476).
    const provider = options?.antigravityAuth?.mode === "managed" ? { provider: "gemini" } : {};
    return { type: "antigravity", version, ...provider, ...(models ? { models } : {}) };
  } catch {
    return null;
  }
}
