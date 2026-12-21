/**
 * Centralized constants for the CLI
 */

/** Expected prefix for user API keys */
export const API_KEY_PREFIX = "sk_user_";

// =============================================================================
// Config File Names
// =============================================================================

/** Config directory name (under home) */
export const CONFIG_DIR_NAME = ".config/convoy";

/** Config file name */
export const CONFIG_FILE_NAME = "config.toml";

// =============================================================================
// Environment Variable Names
// =============================================================================

/** Env var for Convex URL override */
export const ENV_URL = "CONVOY_URL";

/** Env var for direct API key */
export const ENV_API_KEY = "CONVOY_API_KEY";

/** Env var for profile name */
export const ENV_PROFILE = "CONVOY_PROFILE";

/** Set by a Windows bridge: the quoted command line its agents' `convoy.cmd` runs (OS-2780). */
export const ENV_SELF_COMMAND = "CONVOY_SELF_COMMAND";

/**
 * Env var set ON the spawned coding runtime (not read by the CLI): the
 * Convoy thread ID the run belongs to (OS-1223).
 */
export const ENV_THREAD_ID = "CONVOY_THREAD_ID";
/**
 * Set on the spawned runtime: the run's signed CLI thread context, which a
 * `convoy` command passes so its write is credited to the thread (docs/specs/agent-attribution.md).
 * Must not end in TOKEN, KEY or SECRET: Codex can filter those out.
 */
export const ENV_THREAD_CONTEXT = "CONVOY_THREAD_CONTEXT";

/** The run's CLI thread context as mutation args; set only inside a thread run (docs/specs/agent-attribution.md). */
export function threadAttributionArgs(): { attributionToken?: string } {
  const attributionToken = process.env[ENV_THREAD_CONTEXT]?.trim();
  return attributionToken ? { attributionToken } : {};
}

/**
 * What a team Space's agent holds instead of the worker key: a key that is this prefix plus the run's thread context.
 * The backend reads the same prefix. Spec: docs/specs/cli-team-environments.md#agent-access-to-convoy
 */
export const AGENT_CREDENTIAL_PREFIX = "sk_agent_";

/** The key for a call: a Space's agent credential gets the run's context appended. */
export function withAgentContext(apiKey: string, threadContext: string | undefined): string {
  return apiKey === AGENT_CREDENTIAL_PREFIX ? `${apiKey}${threadContext ?? ""}` : apiKey;
}

/** Carries the run's CLI thread context on Convoy MCP calls; the backend reads the same name. */
export const HEADER_THREAD_CONTEXT = "X-Convoy-Thread-Context";
/** opencode's stand-in for the header: a tool argument the MCP endpoint strips (docs/specs/agent-attribution.md). */
export const ARG_THREAD_CONTEXT = "_convoyThreadContext";
/** The opencode session metadata key that holds the run's CLI thread context. */
export const OPENCODE_METADATA_THREAD_CONTEXT = "convoyThreadContext";

/** The Convoy MCP server the CLI supplies to a thread's runtime (docs/specs/agent-attribution.md#the-convoy-cli-supplies-the-mcp-server-on-every-run). */
export interface ConvoyMcpServer {
  url: string;
  apiKey: string;
}

/** Its request headers: the API key, and the run's CLI thread context when attribution is on. */
export function convoyMcpHeaders(server: ConvoyMcpServer, threadContext: string | undefined): Record<string, string> {
  return { Authorization: `Bearer ${withAgentContext(server.apiKey, threadContext)}`, ...(threadContext && { [HEADER_THREAD_CONTEXT]: threadContext }) };
}
/** Set on each worker so a process sweep only reaches what that worker started (OS-2678). */
export const ENV_WORKER_ID = "CONVOY_WORKER_ID";
