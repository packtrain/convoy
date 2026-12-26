import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { ProviderId, Spawnable } from "../../sdk/types.js";

/** The ACP registry's published index. Spec: docs/specs/cli-acp-runtime.md#installing-from-the-registry */
export const ACP_REGISTRY_URL = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";

/** A registry entry Convoy can run, and what that entry must say for Convoy to install it. */
export interface AcpPackage {
  cliType: string;
  providerId: ProviderId;
  registryId: string;
  label: string;
  npmPackage: string;
  /** The command the package installs. */
  bin: string;
  /** How Convoy starts the agent over ACP; an entry without it changed in a way this CLI doesn't know. */
  acpFlag: string;
  /** Environment variable naming an executable to run instead of any other. */
  executableEnv: string;
  /** argv of the agent's own sign-in. */
  loginArgs: string[];
  /** argv that stops an installed agent from running a newer version it downloaded itself. */
  pinArgs: string[];
  /** Undefined when the executable doesn't run or isn't this agent. */
  readVersion(executable: Spawnable): Promise<string | undefined>;
}

const entrySchema = z.object({
  id: z.string(),
  version: z.string(),
  distribution: z.object({ npx: z.object({ package: z.string(), args: z.array(z.string()).default([]) }).optional() }),
});
const cacheSchema = z.object({ fetchedAt: z.number(), agents: z.array(entrySchema) });
export type AcpRegistry = z.infer<typeof cacheSchema>;

/** Machine-local: `~/.config/convoy` can be shared with a container of another platform. */
export const acpDirectory = () => join(homedir(), ".convoy", "acp");
const cacheFile = () => join(acpDirectory(), "registry.json");

export function writeJsonAtomically(file: string, value: unknown): void {
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, file);
}

/** npm would read anything else as a range or a tag, and the version names a folder. */
export const isExactVersion = (version: string) => /^\d+\.\d+\.\d+$/.test(version);

/** The registry as last fetched; undefined when never fetched or unreadable. */
export function readAcpRegistry(): AcpRegistry | undefined {
  try {
    return cacheSchema.parse(JSON.parse(readFileSync(cacheFile(), "utf8")));
  } catch {
    return undefined;
  }
}

/** Fetches the registry and caches it; a failure keeps the cached copy. */
export async function refreshAcpRegistry(): Promise<AcpRegistry> {
  let body: { agents: unknown[] };
  try {
    const response = await fetch(ACP_REGISTRY_URL, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    body = z.object({ agents: z.array(z.unknown()) }).parse(await response.json());
  } catch (error) {
    const reason = error instanceof z.ZodError ? "it isn't in the format Convoy knows" : error instanceof Error ? error.message : String(error);
    throw new Error(`Couldn't read the ACP registry at ${ACP_REGISTRY_URL}: ${reason}`, { cause: error });
  }
  // Another agent's malformed entry doesn't block this one's.
  const agents = body.agents.flatMap((agent) => entrySchema.safeParse(agent).data ?? []);
  const registry = { fetchedAt: Date.now(), agents };
  mkdirSync(acpDirectory(), { recursive: true, mode: 0o700 });
  writeJsonAtomically(cacheFile(), registry);
  return registry;
}

/** The exact version the registry pins. Throws unless the entry is the package Convoy knows, at one plain version. */
export function pinnedVersion(registry: AcpRegistry, agent: AcpPackage): string {
  const entries = registry.agents.filter(({ id }) => id === agent.registryId);
  if (entries.length !== 1) throw new Error(`The ACP registry has ${entries.length ? "several entries" : "no usable entry"} for ${agent.label} (${agent.registryId}).`);
  const { version, distribution: { npx } } = entries[0]!;
  if (!isExactVersion(version) || npx?.package !== `${agent.npmPackage}@${version}` || !npx.args.includes(agent.acpFlag)) {
    throw new Error(`The ACP registry's ${agent.label} entry isn't the npm package Convoy knows (${agent.npmPackage}, started with ${agent.acpFlag}), so it wasn't installed. Update Convoy with \`convoy update\`.`);
  }
  return version;
}
