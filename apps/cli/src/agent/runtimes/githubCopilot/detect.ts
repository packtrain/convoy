import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { ENV_THREAD_CONTEXT, ENV_THREAD_ID } from "../../../lib/constants.js";
import { resolveExecutable } from "../../sdk/adapters/executable-resolution.js";
import type { ResolvedExecutable } from "../../sdk/types.js";
import type { DetectedCli, RunnerExecutionOptions } from "../contracts.js";
import { runAcpInventory, type AcpModelInventory } from "../acp/models.js";

const execFileAsync = promisify(execFile);

/** Env var override for the copilot executable path. */
export const COPILOT_EXECUTABLE_ENV = "CONVOY_COPILOT_EXECUTABLE";

export async function resolveCopilotExecutablePath(): Promise<ResolvedExecutable> {
  const configured = process.env[COPILOT_EXECUTABLE_ENV]?.trim();
  return resolveExecutable("copilot", configured ? { executablePath: configured } : undefined);
}

export function buildCopilotSubprocessEnv(options: Partial<Pick<RunnerExecutionOptions, "threadId" | "threadContext">>): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.CONVOY_API_KEY;
  // Convoy answers every permission request; this would let Copilot skip asking.
  delete env.COPILOT_ALLOW_ALL;
  if (options.threadId) env[ENV_THREAD_ID] = options.threadId;
  // Credits the run's `convoy` commands to the thread (docs/specs/agent-attribution.md).
  if (options.threadContext) env[ENV_THREAD_CONTEXT] = options.threadContext;
  return env;
}

/** A reconnect within this reuses the last inventory instead of spawning Copilot again. */
export const INVENTORY_CACHE_MS = 10 * 60_000;

let inventoryCache: { key: string; at: number; inventory: AcpModelInventory } | undefined;
let inventoryInFlight: { key: string; promise: Promise<AcpModelInventory | undefined> } | undefined;

/**
 * What a new session gets: the inventory's model and each model's level, read again once the cache
 * window is past. The last good one when that read fails; undefined when none ever succeeded.
 */
export async function copilotModelDefaults(): Promise<AcpModelInventory["defaults"] | undefined> {
  await detectCopilot();
  return inventoryCache?.inventory.defaults;
}

export function resetCopilotInventoryCache(): void {
  inventoryCache = undefined;
  inventoryInFlight = undefined;
}

/** Copilot's folders for sessions opened in `cwd`, found by the `cwd:` line of their `workspace.yaml`; folders in `before` aren't read. */
async function removeSessionFolders(root: string, cwd: string, before: Set<string>): Promise<void> {
  // macOS's temp directory is behind a link; Copilot may record either path.
  const lines = new Set([cwd, await realpath(cwd).catch(() => cwd)].map((path) => `cwd: ${path}`));
  for (const id of await readdir(root).catch(() => [])) {
    if (before.has(id)) continue;
    const yaml = await readFile(join(root, id, "workspace.yaml"), "utf8").catch(() => "");
    if (yaml.split("\n").some((line) => lines.has(line))) await rm(join(root, id), { recursive: true, force: true }).catch(() => {});
  }
}

/** One throwaway session in a temp directory; its session folder is deleted after, also when setup failed. */
async function runInventory(executable: ResolvedExecutable): Promise<AcpModelInventory | undefined> {
  let cwd: string | undefined;
  let sessionId: string | undefined;
  const root = join(process.env.COPILOT_HOME?.trim() || join(homedir(), ".copilot"), "session-state");
  // Only a folder made during the probe can be its own, so a failure never scans the whole history.
  const before = new Set(await readdir(root).catch(() => []));
  try {
    cwd = await mkdtemp(join(tmpdir(), "convoy-copilot-models-"));
    const spec = { executable, args: ["--acp"], env: buildCopilotSubprocessEnv({}), cwd, label: "Copilot" };
    return await runAcpInventory(spec, (id) => (sessionId = id));
  } catch {
    return undefined;
  } finally {
    if (sessionId && /^[\w-]+$/.test(sessionId)) await rm(join(root, sessionId), { recursive: true, force: true }).catch(() => {});
    // A session/new that failed (signed out, timed out) still made a folder, with no id to find it by.
    else if (cwd) await removeSessionFolders(root, cwd, before);
    if (cwd) await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Copilot's models and their reasoning-effort levels, cached per executable and version.
 * Undefined (catalog unknown) on any failure: signed out, past the budget. Failures aren't cached.
 */
export async function loadCopilotModels(executable: ResolvedExecutable, version: string) {
  const now = Date.now();
  const key = [executable.command, ...executable.args, version].join("\0");
  if (inventoryCache?.key === key && now - inventoryCache.at < INVENTORY_CACHE_MS) return inventoryCache.inventory.models;
  if (inventoryInFlight?.key !== key) {
    const promise = runInventory(executable).then((inventory) => {
      if (inventory) inventoryCache = { key, at: now, inventory };
      return inventory;
    }).finally(() => {
      if (inventoryInFlight?.promise === promise) inventoryInFlight = undefined;
    });
    inventoryInFlight = { key, promise };
  }
  return (await inventoryInFlight.promise)?.models;
}

/**
 * `copilot --version` prints "GitHub Copilot CLI 1.0.129."; other tools install as `copilot` too (AWS Copilot).
 * No sign-in check: a signed-out Copilot registers with no models, and its run says so.
 */
export async function detectCopilot(): Promise<DetectedCli | null> {
  try {
    const executable = await resolveCopilotExecutablePath();
    const { stdout } = await execFileAsync(executable.command, [...executable.args, "--version"], { timeout: 10_000 });
    const version = String(stdout ?? "").match(/GitHub Copilot CLI (\d+\.\d+\.\d+)/)?.[1];
    if (!version) return null;
    const models = await loadCopilotModels(executable, version);
    return { type: "github-copilot", version, ...(models ? { models } : {}) };
  } catch {
    return null;
  }
}
