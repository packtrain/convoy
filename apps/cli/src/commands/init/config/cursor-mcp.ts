import * as fs from "node:fs";
import * as path from "node:path";

type AnyRecord = Record<string, unknown>;

/** cursor-agent's remote MCP entry in `.cursor/mcp.json`. */
export interface CursorMcpServerConfig {
  url: string;
  headers: Record<string, string>;
}

function isRecord(value: unknown): value is AnyRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function getCursorMcpConfigPath(dir: string): string {
  return path.join(dir, ".cursor", "mcp.json");
}

export function readCursorMcpConfig(dir: string): AnyRecord | undefined {
  const filePath = getCursorMcpConfigPath(dir);
  if (!fs.existsSync(filePath)) {
    return undefined;
  }
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf-8"));
  if (!isRecord(parsed)) {
    throw new Error(`Invalid ${filePath}: expected a top-level JSON object`);
  }
  return parsed;
}

export function hasCursorConvoyServer(config: AnyRecord | undefined): boolean {
  const servers = config?.mcpServers;
  return isRecord(servers) && "convoy" in servers;
}

export function upsertCursorConvoyServer(
  existing: AnyRecord | undefined,
  server: CursorMcpServerConfig,
): AnyRecord {
  const config: AnyRecord = existing ? { ...existing } : {};
  if ("mcpServers" in config && !isRecord(config.mcpServers)) {
    throw new Error('Invalid .cursor/mcp.json: expected "mcpServers" to be an object');
  }
  config.mcpServers = {
    ...(isRecord(config.mcpServers) ? config.mcpServers : {}),
    convoy: server,
  };
  return config;
}

export function writeCursorMcpConfig(dir: string, config: AnyRecord): void {
  const filePath = getCursorMcpConfigPath(dir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(config, null, 2)}\n`, "utf-8");
}

export function isCursorMcpConfigGitignored(dir: string): boolean {
  const gitignorePath = path.join(dir, ".gitignore");
  if (!fs.existsSync(gitignorePath)) return false;
  const ignored = new Set([".cursor", "/.cursor", ".cursor/", "/.cursor/", ".cursor/mcp.json", "/.cursor/mcp.json"]);
  return fs
    .readFileSync(gitignorePath, "utf-8")
    .split("\n")
    .some((line) => ignored.has(line.trim()));
}
