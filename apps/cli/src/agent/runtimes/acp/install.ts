import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, sep } from "node:path";
import { z } from "zod";
import { acquireLock, LockHeldError } from "../../../commands/service/paths.js";
import { ENV_API_KEY } from "../../../lib/constants.js";
import { resolveExecutable } from "../../sdk/adapters/executable-resolution.js";
import type { ResolvedExecutable } from "../../sdk/types.js";
import { acpDirectory, isExactVersion, writeJsonAtomically, type AcpPackage } from "./registry.js";

// A folder name only: `remove` and the sweep act on what a receipt names.
const folder = z.string().regex(/^\w[\w.-]*$/);
const receiptSchema = z.object({
  version: z.string(),
  directory: folder,
  /** The install this one replaced, kept for a run that started on it. */
  previous: folder.optional(),
  installedAt: z.number(),
  /** Every package npm put on disk, with the hash npm checked its download against. */
  packages: z.array(z.object({ name: z.string(), version: z.string(), integrity: z.string().startsWith("sha512-") })),
});
export type AcpReceipt = z.infer<typeof receiptSchema>;

const RECEIPT = "receipt.json";
const agentDirectory = (agent: Pick<AcpPackage, "cliType">) => join(acpDirectory(), agent.cliType);
const binPath = (directory: string, bin: string) => join(directory, "node_modules", ".bin", process.platform === "win32" ? `${bin}.cmd` : bin);

/** The current install; undefined when there is none or its receipt can't be read. */
export function readReceipt(agent: Pick<AcpPackage, "cliType">): AcpReceipt | undefined {
  try {
    return receiptSchema.parse(JSON.parse(readFileSync(join(agentDirectory(agent), RECEIPT), "utf8")));
  } catch {
    return undefined;
  }
}

/** Whether Convoy installed the agent, also when the receipt can't be read. */
export function hasReceipt(agent: Pick<AcpPackage, "cliType">): boolean {
  try {
    return statSync(join(agentDirectory(agent), RECEIPT), { throwIfNoEntry: false }) !== undefined;
  } catch {
    return true;
  }
}

async function resolveFrom(agent: AcpPackage, directory: string | undefined, executablePath?: string, commandCandidates?: string[]): Promise<ResolvedExecutable> {
  const bundledBinaryPath = directory && binPath(join(agentDirectory(agent), directory), agent.bin);
  const found = await resolveExecutable(agent.providerId, { executablePath, bundledBinaryPath, commandCandidates });
  return found.source === "bundled" ? { ...found, args: [...found.args, ...agent.pinArgs] } : found;
}

/** What a run starts: the override, else Convoy's own install, else the command on PATH. A damaged install never gives way to PATH, whose version nothing holds. */
export async function resolveAcpExecutable(agent: AcpPackage): Promise<ResolvedExecutable> {
  try {
    return await resolveFrom(agent, readReceipt(agent)?.directory, process.env[agent.executableEnv]?.trim() || undefined, hasReceipt(agent) ? [] : undefined);
  } catch (cause) {
    throw new Error(`${cause instanceof Error ? cause.message.replace(/\.$/, "") : String(cause)}. Install it with \`convoy acp install ${agent.cliType}\`.`, { cause });
  }
}

/** The version Convoy's install in `directory` reports; undefined when it doesn't run. */
export async function installedVersion(agent: AcpPackage, directory: string): Promise<string | undefined> {
  const executable = await resolveFrom(agent, directory, undefined, []).catch(() => undefined);
  return executable && agent.readVersion(executable);
}

/** Runs one change of `agent` at a time. Read what the change depends on inside `action`: another command may have just changed it. */
export async function withAgentLock<T>(agent: AcpPackage, action: () => Promise<T>): Promise<T> {
  mkdirSync(acpDirectory(), { recursive: true, mode: 0o700 });
  let release: () => void;
  try {
    release = acquireLock(join(acpDirectory(), `${agent.cliType}.lock`), "acp");
  } catch (error) {
    if (error instanceof LockHeldError) throw new Error(`Another \`convoy acp\` command is changing ${agent.label}. Try again when it finishes.`, { cause: error });
    throw error;
  }
  try {
    return await action();
  } finally {
    release();
  }
}

/** Whether Convoy made this entry: `npmInstall` writes the folder's own name into its package.json, and npm keeps it. */
function isInstall(root: string, name: string): boolean {
  try {
    return (JSON.parse(readFileSync(join(root, name, "package.json"), "utf8")) as { convoyInstall?: unknown }).convoyInstall === name;
  } catch {
    return false;
  }
}

/** Deletes the installs `keep` doesn't name, finished or not, and nothing else in the folder. */
function sweep(agent: AcpPackage, keep?: AcpReceipt): void {
  const root = agentDirectory(agent);
  const left = readdirSync(root).filter((name) => name !== keep?.directory && name !== keep?.previous && isInstall(root, name)).filter((name) => {
    // Windows refuses while an old version still runs.
    try { rmSync(join(root, name), { recursive: true, force: true, maxRetries: 3 }); return false; } catch { return true; }
  });
  if (left.length) console.warn(`Couldn't delete ${left.map((name) => join(root, name)).join(", ")}. A thread may still run it; the next install, update or remove tries again.`);
}

/** For npm and the agent's sign-in, which have no use for Convoy's key. */
export function keylessEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env[ENV_API_KEY];
  return env;
}

/** Installs into `directory`, a new npm project. npm's own output goes to stderr, so `--json` stays clean. */
async function npmInstall(directory: string, spec: string): Promise<void> {
  writeFileSync(join(directory, "package.json"), JSON.stringify({ private: true, convoyInstall: basename(directory) }));
  // The flags before the spec undo what a user's .npmrc may set.
  const args = ["install", "--ignore-scripts", "--include=optional", "--package-lock", "--no-global", "--no-audit", "--no-fund", "--save-exact", spec];
  const code = await new Promise<number | null>((resolve, reject) => {
    // `cwd` names the project, so no path goes through Windows' shell; the spec is a checked name and version.
    const child = spawn("npm", args, { cwd: directory, env: keylessEnv(), stdio: ["ignore", 2, 2], shell: process.platform === "win32" });
    child.once("error", (error) => reject(new Error(`Could not run npm: ${error.message}`, { cause: error })));
    child.once("close", resolve);
  });
  if (code !== 0) throw new Error(`npm could not install ${spec} (exit code ${code}).`);
}

/** What npm put on disk, from the lockfile it writes inside node_modules. */
function installedPackages(directory: string): AcpReceipt["packages"] {
  const lock = z.object({ packages: z.record(z.string(), z.object({ version: z.string(), integrity: z.string().optional() })) })
    .parse(JSON.parse(readFileSync(join(directory, "node_modules", ".package-lock.json"), "utf8")));
  return Object.entries(lock.packages).map(([path, { version, integrity }]) => {
    const name = path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
    if (!integrity?.startsWith("sha512-")) throw new Error(`npm has no SHA-512 hash for ${name}@${version}, so its download couldn't be checked.`);
    return { name, version, integrity };
  });
}

/**
 * Installs exactly `version` beside the current install, checks it, then points the receipt at it. A failure at any
 * step leaves the current install in use. Call under `withAgentLock`. Spec: docs/specs/cli-acp-runtime.md#installing-from-the-registry
 */
export async function installAcpPackage(agent: AcpPackage, version: string): Promise<void> {
  if (!isExactVersion(version)) throw new Error(`"${version}" is not an exact version.`);
  const spec = `${agent.npmPackage}@${version}`;
  const root = agentDirectory(agent);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const directory = mkdtempSync(join(root, `${version}-`));
  let receipt: AcpReceipt;
  try {
    await npmInstall(directory, spec);
    const packages = installedPackages(directory);
    if (packages.find(({ name }) => name === agent.npmPackage)?.version !== version) throw new Error(`npm installed another version of ${agent.npmPackage} than ${version}.`);
    const executable = await resolveFrom(agent, basename(directory), undefined, []).catch(() => undefined);
    // The file that runs, ahead of the pin args: on Windows the script npm's shim names, not the shim.
    const target = executable && [executable.command, ...executable.args].at(-1 - agent.pinArgs.length)!;
    if (!target || !realpathSync(target).startsWith(realpathSync(directory) + sep)) throw new Error(`${spec} installed no \`${agent.bin}\` command of its own.`);
    const reported = await agent.readVersion(executable);
    if (reported !== version) throw new Error(`${spec} ${reported ? `reports version ${reported}` : "doesn't run on this machine"}.`);
    receipt = { version, directory: basename(directory), previous: readReceipt(agent)?.directory, installedAt: Date.now(), packages };
    writeJsonAtomically(join(root, RECEIPT), receipt);
  } catch (error) {
    try { rmSync(directory, { recursive: true, force: true }); } catch { /* the next change sweeps it */ }
    throw error;
  }
  // The new version is in use from here on, so a cleanup that fails can't fail the change.
  try { sweep(agent, receipt); } catch (error) { console.warn(`Couldn't clean up older installs in ${root}: ${(error as Error).message}`); }
}

/** Removes every version Convoy installed; false when there was none. The receipt goes first, so a run never finds half an install. */
export async function removeAcpPackage(agent: AcpPackage): Promise<boolean> {
  return withAgentLock(agent, async () => {
    const root = agentDirectory(agent);
    if (!existsSync(root)) return false;
    const removed = readdirSync(root).some((name) => name === RECEIPT || isInstall(root, name));
    rmSync(join(root, RECEIPT), { force: true });
    sweep(agent);
    try { rmdirSync(root); } catch { /* it holds files that aren't Convoy's */ }
    return removed;
  });
}
