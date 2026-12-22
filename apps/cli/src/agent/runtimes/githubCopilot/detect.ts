import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { ENV_THREAD_CONTEXT, ENV_THREAD_ID } from "../../../lib/constants.js";
import type { ResolvedExecutable, Spawnable } from "../../sdk/types.js";
import type { DetectedCli, RunnerExecutionOptions } from "../contracts.js";
import { hasReceipt, resolveAcpExecutable } from "../acp/install.js";
import { runAcpInventory, type AcpModelInventory } from "../acp/models.js";
import type { AcpPackage } from "../acp/registry.js";

const execFileAsync = promisify(execFile);

/** Env var override for the copilot executable path. */
export const COPILOT_EXECUTABLE_ENV = "CONVOY_COPILOT_EXECUTABLE";

/**
 * `copilot --version` prints "GitHub Copilot CLI 1.0.129."; other tools install as `copilot` too (AWS Copilot).
 * Undefined for those, and when it doesn't run.
 */
async function readCopilotVersion({ command, args }: Spawnable): Promise<string | undefined> {
  const { stdout } = await execFileAsync(command, [...args, "--version"], { timeout: 10_000 }).catch(() => ({ stdout: "" }));
  return /GitHub Copilot CLI (\d+\.\d+\.\d+\S*?)\.?(?:\s|$)/.exec(stdout)?.[1];
}

/** Copilot in the ACP registry, for `convoy acp`. */
export const COPILOT_PACKAGE: AcpPackage = {
  cliType: "github-copilot",
  providerId: "copilot",
  registryId: "github-copilot-cli",
  label: "GitHub Copilot",
  npmPackage: "@github/copilot",
  bin: "copilot",
  acpFlag: "--acp",
  executableEnv: COPILOT_EXECUTABLE_ENV,
  loginArgs: ["login"],
  // Copilot otherwise runs the newest version in its own cache, whatever is installed (verified on 1.0.128).
  pinArgs: ["--no-auto-update"],
  readVersion: readCopilotVersion,
};

export async function resolveCopilotExecutablePath(): Promise<ResolvedExecutable> {
  return resolveAcpExecutable(COPILOT_PACKAGE);
}

export function buildCopilotSubprocessEnv(options: Partial<Pick<RunnerExecutionOptions, "threadId" | "threadContext">>): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.CONVOY_API_KEY;
  // Convoy answers every permission request; this would let Copilot skip asking.
  delete env.COPILOT_ALLOW_ALL;
  // Each run and the inventory start in another folder, so a relative one would name several.
  if (env.COPILOT_HOME) env.COPILOT_HOME = resolve(env.COPILOT_HOME);
  if (options.threadId) env[ENV_THREAD_ID] = options.threadId;
  // Credits the run's `convoy` commands to the thread (docs/specs/agent-attribution.md).
  if (options.threadContext) env[ENV_THREAD_CONTEXT] = options.threadContext;
  return env;
}

/** A reconnect within this reuses the last inventory instead of spawning Copilot again. */
export const INVENTORY_CACHE_MS = 10 * 60_000;

let damagedInstallWarned = false;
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
  damagedInstallWarned = false;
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
    const spec = { executable, args: [COPILOT_PACKAGE.acpFlag], env: buildCopilotSubprocessEnv({}), cwd, label: "Copilot" };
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

/** Detection only says "not installed", and Convoy's install hides a working Copilot on PATH. */
function warnDamagedInstall(): void {
  if (!damagedInstallWarned) console.warn("The GitHub Copilot that Convoy installed doesn't run, so it isn't offered. Run `convoy acp status`.");
  damagedInstallWarned = true;
}

/** No sign-in check: a signed-out Copilot registers with no models, and its run says so. */
export async function detectCopilot(): Promise<DetectedCli | null> {
  try {
    const executable = await resolveCopilotExecutablePath().catch(() => undefined);
    const version = executable && await readCopilotVersion(executable);
    if (!version) {
      if (executable?.source !== "configured" && hasReceipt(COPILOT_PACKAGE)) warnDamagedInstall();
      return null;
    }
    const models = await loadCopilotModels(executable, version);
    return { type: "github-copilot", version, ...(models ? { models } : {}) };
  } catch {
    return null;
  }
}
