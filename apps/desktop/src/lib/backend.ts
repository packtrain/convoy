import { invoke } from "@tauri-apps/api/core";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";

/**
 * Typed bridge to the Rust commands (src-tauri/src/{lib,config,agents}.rs)
 * and to the backend's CLI login HTTP endpoints. HTTP goes through the Tauri
 * http plugin because the Convex login routes have no CORS headers.
 */

// ---------- config ----------

export interface ProfileInfo {
  key: string;
  name: string;
  url: string;
  apiKey: string;
  projectId: string;
  paths: string[];
}

/** The connections Desktop runs, not every profile in config.toml. */
export interface ConfigInfo {
  profiles: ProfileInfo[];
  /** Whose first folder is the work folder. */
  primaryProfile?: string | null;
}

export function loadConfig(): Promise<ConfigInfo> {
  return invoke<ConfigInfo>("load_config");
}

export function saveProfile(args: {
  name: string;
  url: string;
  apiKey: string;
  projectId: string;
  paths: string[];
}): Promise<{ key: string }> {
  return invoke<{ key: string }>("save_profile", { args });
}

/** Desktop runs this profile from now on. Rejects with "cli-not-found" when the CLI is missing. */
export function connectProfile(profileKey: string): Promise<void> {
  return invoke<void>("connect_profile", { profileKey });
}

/** Replaces the profile's first folder and reconnects it if it is running. */
export function setWorkFolder(profileKey: string, folder: string): Promise<void> {
  return invoke<void>("set_work_folder", { profileKey, folder });
}

/** Stops these connections, then removes them and their Convoy keys from config.toml. */
export function signOut(profileKeys: string[]): Promise<void> {
  return invoke<void>("sign_out", { profileKeys });
}

// ---------- agents ----------

export type AgentKind = "claude-code" | "codex" | "opencode" | "cursor";

export interface AgentStatus {
  kind: AgentKind;
  installed: boolean;
  version?: string | null;
}

export function detectAgents(): Promise<AgentStatus[]> {
  return invoke<AgentStatus[]>("detect_agents");
}

export function installAgent(kind: AgentKind): Promise<{ ok: boolean; error?: string | null }> {
  return invoke<{ ok: boolean; error?: string | null }>("install_agent", { kind });
}

// ---------- browser login (mirrors apps/cli/src/lib/browser-login.ts) ----------

const POLL_INTERVAL_MS = 2_000;
/** Server TTL is 10 min; cap locally so a hostile expiresAt can't run forever. */
const MAX_WAIT_MS = 15 * 60 * 1000;
/** Shown as the API key label in the web app ("CLI login (…)"). */
const LOGIN_HOSTNAME = "Convoy Desktop";

export function normalizeConvexUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

/** Convex queries use *.convex.cloud; HTTP routes live on *.convex.site (self-hosted: port 3211). */
export function toConvexSiteUrl(cloudUrl: string): string {
  if (cloudUrl.includes(".convex.cloud")) {
    return cloudUrl.replace(".convex.cloud", ".convex.site");
  }
  return cloudUrl.replace(/:3210(\/|$)/, ":3211$1");
}

export interface LoginStart {
  challengeId: string;
  userCode: string;
  loginUrl: string;
  deviceUrl: string;
  expiresAt: number;
  verifier: string;
}

export type LoginOutcome =
  | { status: "approved"; apiKey: string; email: string }
  | { status: "denied" }
  | { status: "expired" };

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function postJson(url: string, body: unknown): Promise<unknown> {
  const response = await tauriFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    connectTimeout: 15_000,
  });
  const data: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const message =
      typeof data === "object" && data !== null && "error" in data && typeof data.error === "string"
        ? data.error
        : `Request failed (${response.status})`;
    throw new Error(message);
  }
  return data;
}

export async function startBrowserLogin(convexUrl: string): Promise<LoginStart> {
  const siteUrl = toConvexSiteUrl(normalizeConvexUrl(convexUrl));

  const verifier = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const hashBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const verifierHash = toHex(new Uint8Array(hashBytes));

  const raw = (await postJson(`${siteUrl}/api/cli/login/start`, {
    verifierHash,
    hostname: LOGIN_HOSTNAME,
  })) as Record<string, unknown> | undefined;

  if (
    !raw ||
    typeof raw.challengeId !== "string" ||
    typeof raw.userCode !== "string" ||
    typeof raw.loginUrl !== "string" ||
    typeof raw.deviceUrl !== "string" ||
    typeof raw.expiresAt !== "number"
  ) {
    throw new Error("Server returned an unexpected login response");
  }

  return {
    challengeId: raw.challengeId,
    userCode: raw.userCode,
    loginUrl: raw.loginUrl,
    deviceUrl: raw.deviceUrl,
    expiresAt: raw.expiresAt,
    verifier,
  };
}

/** Poll until approved/denied/expired. `signal` aborts between polls (user cancel). */
export async function pollBrowserLogin(
  convexUrl: string,
  start: LoginStart,
  signal: AbortSignal
): Promise<LoginOutcome> {
  const siteUrl = toConvexSiteUrl(normalizeConvexUrl(convexUrl));
  const deadline = Math.min(start.expiresAt, Date.now() + MAX_WAIT_MS);

  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    if (signal.aborted) return { status: "expired" };

    let raw: unknown;
    try {
      raw = await postJson(`${siteUrl}/api/cli/login/poll`, {
        challengeId: start.challengeId,
        verifier: start.verifier,
      });
    } catch {
      continue; // transient network blips must not kill a 10-minute flow
    }

    const record = (raw ?? {}) as Record<string, unknown>;
    if (record.status === "pending") continue;
    if (record.status === "approved" && typeof record.apiKey === "string") {
      return { status: "approved", apiKey: record.apiKey, email: String(record.email ?? "") };
    }
    if (record.status === "denied") return { status: "denied" };
    break; // expired / not_found / malformed terminal payload
  }

  return { status: "expired" };
}
