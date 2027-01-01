import { fallbackSiteUrl } from "../../../web/lib/onboarding/url";
import { ConvexHttpClient } from "convex/browser";
import { api } from "../convex/_generated/api";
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
  approval?: { enrollment: Enrollment; origin: string } | null;
  computer?: { url: string; environmentId: string; destination: string; name: string; folder?: string; agent: string } | null;
  /** Setup asks about the CLI's connection first, though this Mac has profiles. */
  offer?: boolean;
  primaryProfile?: string | null;
}

export function loadConfig(): Promise<ConfigInfo> {
  return invoke<ConfigInfo>("load_config");
}

/** Desktop no longer runs this connection. A running turn finishes, and config.toml stays as it is. */
export function forgetConnection(profileKey: string): Promise<void> {
  return invoke<void>("forget_connection", { profileKey });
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
export interface Enrollment {
  url: string;
  apiKey: string;
  environmentId: string;
  name: string;
}

/** An enrollment `convoy environment enroll` saved on this Mac. Its key stays with the CLI. */
export interface SavedConnection {
  url: string;
  environmentId: string;
  name: string;
}

export function listConnections() {
  return desktopRequest<SavedConnection[]>({ op: "enrollments" });
}

export function desktopRequest<T = void>(input: Record<string, unknown>) {
  return invoke<T>("desktop_request", { input });
}

export function backendClient(url: string) {
  return new ConvexHttpClient(url, { logger: false, fetch: (input, init) => tauriFetch(input, { ...init, connectTimeout: 15000 }) });
}

export async function resolveSiteUrl(url: string) {
  try {
    const reported = await backendClient(url).query(api.appVersion.core.siteUrl, {});
    if (reported) {
      const site = new URL(reported);
      if (site.protocol === "https:" || site.protocol === "http:") return site.origin;
    }
  } catch {
    // Older deployments do not expose the HTTP actions origin.
  }
  const fallback = fallbackSiteUrl(url);
  if (fallback) return fallback;
  throw new Error(
    `Couldn’t find the sign-in service for ${new URL(url).host}. Check the domain or use your .convex.cloud URL.`
  );
}

export interface LoginStart {
  siteUrl: string;
  challengeId: string;
  userCode: string;
  loginUrl: string;
  deviceUrl: string;
  expiresAt: number;
  verifier: string;
}

export type LoginOutcome =
  | { status: "approved"; enrollment: Enrollment; email: string }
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

export async function startBrowserLogin(siteUrl: string, hostname: string): Promise<LoginStart> {
  const verifier = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const hashBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const verifierHash = toHex(new Uint8Array(hashBytes));

  const raw = (await postJson(`${siteUrl}/api/cli/login/start`, {
    verifierHash,
    hostname, purpose: "environment", mode: "shared",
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
    siteUrl,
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
  signal: AbortSignal,
  checks?: EventTarget
): Promise<LoginOutcome> {
  const { siteUrl } = start;
  const deadline = Math.min(start.expiresAt, Date.now() + MAX_WAIT_MS);

  while (Date.now() < deadline) {
    await new Promise<void>((resolve) => {
      function wake() {
        clearTimeout(timer);
        checks?.removeEventListener("check", wake);
        resolve();
      }
      const timer = setTimeout(wake, POLL_INTERVAL_MS);
      checks?.addEventListener("check", wake);
    });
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
    if (record.status === "approved" && typeof record.apiKey === "string" &&
        typeof record.environmentId === "string" && typeof record.environmentName === "string") {
      return { status: "approved", email: String(record.email ?? ""), enrollment: {
        url: convexUrl, apiKey: record.apiKey, name: record.environmentName, environmentId: record.environmentId,
      } };
    }
    if (record.status === "denied") return { status: "denied" };
    break; // expired / not_found / malformed terminal payload
  }

  return { status: "expired" };
}

// ---------- this computer's projects (apps/cli/src/commands/environment/desktop.ts) ----------

export type FolderProblem = "missing" | "unusable" | "replaced" | "overlap";
export interface DesktopProject {
  profileKey: string;
  /** Missing from a CLI before 0.286.0. */
  projectId?: string;
  /** Only the CLI registered it, so it stays on this Mac after sign-out. */
  source?: "cli";
  /** Registered with the CLI too, which stays on this Mac after sign-out. */
  hasCliProfile?: true;
  /** Profiles in `ConfigInfo` that run this same workspace. */
  older?: string[];
  name: string;
  folder: string;
  /** A service status, or "disconnected". */
  status: string;
  activeRuns: number;
  /** "access": the owner may not run threads in the project now. */
  problem?: FolderProblem | "access";
}

/** `concurrency`: the threads at once on this computer, and whether its service uses that number yet. A CLI older than that setting sends neither. */
export function listProjects(computer: ConfigInfo["computer"]) {
  const { url, environmentId } = computer ?? {};
  return desktopRequest<{ projects: DesktopProject[]; concurrency?: number; applied?: boolean }>({ op: "projects", url, environmentId });
}

/** `confirmed` is the `identity` of the folder the user agreed to. Without it this only tells whether it is the folder the project used. */
export function locateProject(profileKey: string, folder: string, confirmed?: string) {
  return desktopRequest<{ folder: string; same: boolean; identity: string; saved: boolean }>({ op: "locate", profileKey, folder, ...(confirmed && { confirmed }) });
}
