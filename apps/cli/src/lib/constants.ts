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
/** Set on each worker so a process sweep only reaches what that worker started (OS-2678). */
export const ENV_WORKER_ID = "CONVOY_WORKER_ID";
