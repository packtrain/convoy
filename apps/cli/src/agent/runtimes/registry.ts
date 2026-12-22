import type {
  AgentPromptDelivery,
  ChunkStreamPolicy,
  CliRuntimeDefinition,
  CliRuntimeDetectOptions,
  CliRuntimeRunner,
  CliRuntimeRunnerFactoryOptions,
  ContentChunk,
  DetectedCli,
  PreparedRuntimeExecution,
  RuntimeExecutionInput,
} from "./contracts.js";
import { claudeCodeRuntime } from "./claudeCode/runtime.js";
import { codexRuntime } from "./codex/runtime.js";
import { cursorRuntime } from "./cursor/runtime.js";
import { opencodeRuntime } from "./opencode/runtime.js";
import { antigravityRuntime } from "./antigravity/runtime.js";
import { githubCopilotRuntime } from "./githubCopilot/runtime.js";
import { RunnerExecutionError } from "./contracts.js";
import { loginRuntimeLabels } from "../../commands/project/validators.js";
import { readFile, realpath } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as TOML from "smol-toml";
import { API_KEY_PREFIX } from "../../lib/constants.js";

const runtimeDefinitions: Record<string, CliRuntimeDefinition> = {
  "claude-code": claudeCodeRuntime,
  opencode: opencodeRuntime,
  cursor: cursorRuntime,
  codex: codexRuntime,
  antigravity: antigravityRuntime,
  "github-copilot": githubCopilotRuntime,
};

/** The project launcher lists the tested runtimes it found root-owned at launch. */
function allowedInProject(cliType: string): boolean {
  return !process.env.CONVOY_PROJECT_IDENTITY ||
    (process.env.CONVOY_PROJECT_RUNTIMES ?? "").split(",").includes(cliType);
}

function getRuntimeDefinition(
  cliType: string,
): CliRuntimeDefinition | undefined {
  return runtimeDefinitions[cliType];
}

export async function detectAvailableClis(options?: CliRuntimeDetectOptions): Promise<DetectedCli[]> {
  const available = await Promise.all(
    Object.values(runtimeDefinitions).filter((runtime) => allowedInProject(runtime.type)).map((runtime) =>
      runtime.detectAvailableCli(options),
    ),
  );
  return available.filter(
    (runtime): runtime is DetectedCli => runtime !== null,
  );
}

export const TEAM_KEY_REQUIRED = "Team environments run on an organization key. Assign one with convoy keys use.";

/** Per runtime: whether the launcher delivered a managed key, so the run never falls back to a sign-in (OS-2685). */
const ORGANIZATION_KEY: Record<string, (options: CliRuntimeRunnerFactoryOptions) => boolean> = {
  "claude-code": (options) => options.claudeAuth !== undefined && options.claudeAuth.mode !== "disabled",
  codex: (options) => options.codexProvider !== undefined || (options.codexAuth !== undefined && options.codexAuth.mode !== "native" && options.codexAuth.mode !== "disabled"),
  cursor: (options) => options.cursorAuth?.mode === "managed",
  antigravity: (options) => options.antigravityAuth?.mode === "managed",
  opencode: (options) => options.opencodeAuth?.mode === "managed",
};

/** Whether a team workspace's run of `cliType` has an organization key. */
export function hasOrganizationKey(cliType: string, options: CliRuntimeRunnerFactoryOptions): boolean {
  return ORGANIZATION_KEY[cliType]?.(options) ?? false;
}

/** Fails through the normal per-run lifecycle so claims and the queue recover. */
function refusingRunner(message: string): CliRuntimeRunner {
  return {
    // eslint-disable-next-line require-yield
    async *execute() { throw new RunnerExecutionError(message); },
    abort() {},
    async shutdown() {},
  };
}

/** MCP configs the runtimes load from a run's folder and each folder above it, and from HOME (cli-team-environments.md#agent-access-to-convoy). */
const OPENCODE_CONFIGS = [".opencode/opencode.json", ".opencode/opencode.jsonc"];
const FOLDER_MCP_CONFIGS = [".mcp.json", ".cursor/mcp.json", "opencode.json", "opencode.jsonc", ...OPENCODE_CONFIGS, ".codex/config.toml", ".gemini/settings.json"];
const HOME_MCP_CONFIGS = [".claude.json", ".cursor/mcp.json", ".codex/config.toml", ".gemini/settings.json", ".gemini/config/mcp_config.json",
  ".config/opencode/opencode.json", ".config/opencode/opencode.jsonc", ".config/opencode/config.json", ...OPENCODE_CONFIGS];
const SERVER_TABLES = new Set(["mcpServers", "mcp", "mcp_servers"]);
// A generated key: the prefix and 32 URL-safe base64 characters, standing alone, so `ask_user_question` is no key.
const API_KEY = `(?<![A-Za-z0-9_-])${API_KEY_PREFIX}[A-Za-z0-9_-]{32}(?![A-Za-z0-9_-])`;
const hasApiKey = (text: string) => new RegExp(API_KEY).test(text);

/** Where a parsed config holds a Convoy key: `mcpServers.<name>`, or the value's path outside a server table. */
function convoyKeyEntry(value: unknown, at: string[] = []): string | undefined {
  if (typeof value === "string") {
    if (!hasApiKey(value)) return undefined;
    const table = at.findIndex((segment) => SERVER_TABLES.has(segment));
    return (table >= 0 && table + 1 < at.length ? at.slice(table, table + 2) : at).join(".");
  }
  if (typeof value !== "object" || value === null) return undefined;
  for (const [name, child] of Object.entries(value)) {
    const entry = convoyKeyEntry(child, [...at, name]);
    if (entry !== undefined) return entry;
  }
  return undefined;
}

/** JSONC as plain JSON: comments and trailing commas outside strings removed, as OpenCode and Claude accept them. One pass. */
function stripJsonc(text: string): string {
  const out: string[] = [];
  // A comma is written only once the next token shows it isn't trailing.
  let comma = false;
  const token = (value: string) => {
    if (comma) out.push(",");
    comma = false;
    out.push(value);
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (char === '"') {
      const start = i;
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
      token(text.slice(start, i + 1));
    } else if (char === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n" && text[i] !== "\r") i++;
      out.push("\n");
    } else if (char === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2);
      if (i < 0) break;
      i++;
    } else if (char === ",") {
      if (comma) out.push(",");
      comma = true;
    } else if (char === "}" || char === "]") {
      comma = false;
      out.push(char);
    } else if (/\s/.test(char)) {
      out.push(char);
    } else {
      token(char);
    }
  }
  if (comma) out.push(",");
  return out.join("");
}

/** Plain JSON first: `.claude.json` is large and never JSONC, and stripping it costs time on every run. */
function parseJsonc(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return JSON.parse(stripJsonc(text));
  }
}

export type ConvoyKeyFinding = { file: string; entry?: string; unreadable?: string };

/**
 * The first MCP config a Space's run would load that holds a Convoy API key, or null. The agent holds no key of its
 * own, so any `sk_user_` value is someone else's. Parsed values are compared; an unparsable file falls back to its text.
 */
export async function findConvoyKeyInMcpConfigs(workingDirectory: string, home = os.homedir(), claudeConfigDir?: string): Promise<ConvoyKeyFinding | null> {
  const folders: string[] = [];
  for (let folder = await realpath(workingDirectory).catch(() => path.resolve(workingDirectory)); ; folder = path.dirname(folder)) {
    folders.push(folder);
    if (path.dirname(folder) === folder) break;
  }
  // Claude reads its user config from CLAUDE_CONFIG_DIR when set, as the launcher sets it in a Space.
  const claudeConfig = claudeConfigDir ? [path.join(claudeConfigDir, ".claude.json")] : [];
  const files = [...folders.flatMap((folder) => FOLDER_MCP_CONFIGS.map((name) => path.join(folder, name))), ...HOME_MCP_CONFIGS.map((name) => path.join(home, name)), ...claudeConfig];
  for (const file of new Set(files)) {
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") continue;
      return { file, unreadable: code ?? "unknown error" };
    }
    let parsed: unknown;
    try {
      parsed = file.endsWith(".toml") ? TOML.parse(text) : parseJsonc(text);
    } catch {
      if (hasApiKey(text)) return { file };
      continue;
    }
    const entry = convoyKeyEntry(parsed);
    if (entry !== undefined) return { file, entry };
  }
  return null;
}

/** Names the file and entry, never a key, even one used as an entry name. */
export function convoyKeyMessage({ file, entry, unreadable }: ConvoyKeyFinding): string {
  const message = unreadable
    ? `Couldn't read ${file} (${unreadable}) to check it for Convoy API keys. Fix its permissions or remove it, then send the message again.`
    : `${file}${entry ? ` (${entry})` : ""} holds a Convoy API key. A team workspace's agent gets its own access, so remove ${entry ? "that entry" : "the key from that file"}. Then send the message again.`;
  return message.replace(new RegExp(API_KEY, "g"), `${API_KEY_PREFIX}…`);
}

/** Refuses a run before its runtime starts while a config it would load holds a Convoy key; a Stop during the scan starts nothing. */
function checkingMcpConfigs(runner: CliRuntimeRunner): CliRuntimeRunner {
  const execute = runner.execute.bind(runner);
  const abort = runner.abort.bind(runner);
  let stopped = false;
  runner.abort = () => { stopped = true; abort(); };
  runner.execute = async function* (workingDirectory, prompt, options) {
    stopped = false;
    const found = await findConvoyKeyInMcpConfigs(workingDirectory, os.homedir(), process.env.CLAUDE_CONFIG_DIR);
    if (found) throw new RunnerExecutionError(convoyKeyMessage(found));
    // The runtime resets its own abort flag when it starts, so a Stop that landed during the scan is checked here.
    if (stopped) throw new RunnerExecutionError("Run aborted before the agent started");
    return yield* execute(workingDirectory, prompt, options);
  };
  return runner;
}

export function createRunnerForCliType(
  cliType: string,
  options: CliRuntimeRunnerFactoryOptions,
): CliRuntimeRunner | null {
  if (!allowedInProject(cliType)) {
    return refusingRunner(`${cliType} is not available in this project. Isolated projects run ${Object.values(loginRuntimeLabels).join(", ")} installed root-owned, for example under /usr/local/bin.`);
  }
  if (options.team && !hasOrganizationKey(cliType, options)) return refusingRunner(TEAM_KEY_REQUIRED);
  const runtime = getRuntimeDefinition(cliType);
  if (!runtime) {
    return null;
  }
  const runner = runtime.createRunner(options);
  return options.team ? checkingMcpConfigs(runner) : runner;
}

export function getAgentPromptDelivery(
  cliType: string,
): AgentPromptDelivery | undefined {
  return getRuntimeDefinition(cliType)?.agentPromptDelivery;
}

export function normalizeCliRuntimeModel(
  cliType: string,
  model: unknown,
): string | undefined {
  return getRuntimeDefinition(cliType)?.normalizeCliModel(model);
}

export function isInlineImageAttachment(
  cliType: string,
  contentType: string,
): boolean {
  return (
    getRuntimeDefinition(cliType)?.isInlineImageAttachment(contentType) ?? false
  );
}

export function getChunkStreamPolicy(
  cliType: string,
): ChunkStreamPolicy | null {
  return getRuntimeDefinition(cliType)?.getChunkStreamPolicy?.() ?? null;
}

/** Chunk signals repo state changed mid-run (commit, branch switch, PR publish). */
export function signalsVcsStateChange(
  cliType: string,
  chunk: ContentChunk,
): boolean {
  return (
    getRuntimeDefinition(cliType)?.signalsVcsStateChange?.(chunk) ?? false
  );
}

export async function prepareRunExecution(
  cliType: string,
  input: RuntimeExecutionInput,
): Promise<PreparedRuntimeExecution> {
  const runtime = getRuntimeDefinition(cliType);
  if (!runtime) {
    throw new Error(`Unsupported cliType "${cliType}" in this CLI build.`);
  }
  return runtime.prepareRunExecution(input);
}
