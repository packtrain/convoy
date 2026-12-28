import { ConvexError } from "convex/values";
import { errors } from "../errors";
import { BACK_LINK_LABEL_NAME, GITHUB_API_URL, GITHUB_WEB_URL, MAX_SYNC_ATTEMPTS, githubCallbackUrl, readGithubAppConfig, syncRetryDelayMs, type GithubAppConfig } from "./constants";
import { list, normalizeRequiredChecks, record, str } from "./parsers";
import type { SyncContext } from "./validators";

// GitHub REST client and credentials: App JWT, installation tokens, token encryption, and user-to-server tokens.

const FETCH_TIMEOUT_MS = 15_000;

export class GithubError extends Error {
  constructor(
    readonly status: number | null,
    message: string,
    readonly rateLimited = false,
    /** GitHub's requested wait (Retry-After or the primary reset), when it gave one. */
    readonly retryAfterMs: number | null = null,
    /** GitHub's own `message`, such as why it refused a merge. */
    readonly detail: string | null = null
  ) {
    super(message);
  }
}

/** Public actions rethrow provider failures as catalog messages; Convex hides plain errors from clients. */
export function toUserError(error: unknown, notFound?: string): unknown {
  if (!(error instanceof GithubError)) return error;
  if (error.rateLimited) return new ConvexError(errors.GITHUB_RATE_LIMITED);
  return new ConvexError(error.status === 404 && notFound ? notFound : errors.GITHUB_UNAVAILABLE);
}

/** GitHub says the installation lost the repository. Throttling and outages never count. */
export function isAccessLoss(error: unknown): boolean {
  return error instanceof GithubError && !error.rateLimited && (error.status === 403 || error.status === 404 || error.status === 422);
}

/** The wait after failed read `attempt` (1-based): the sync backoff, or longer when a rate limit asks. Null once MAX_SYNC_ATTEMPTS have failed. */
export function syncRetryWaitMs(attempt: number, error: unknown): number | null {
  if (attempt >= MAX_SYNC_ATTEMPTS) return null;
  return Math.max(syncRetryDelayMs(attempt), error instanceof GithubError ? (error.retryAfterMs ?? 0) : 0);
}

/** Primary and secondary limits (docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api). */
function readRateLimit(response: Response, body: string): { rateLimited: boolean; retryAfterMs: number | null } {
  const retryAfter = Number(response.headers.get("retry-after"));
  const reset = Number(response.headers.get("x-ratelimit-reset"));
  const primary = response.headers.get("x-ratelimit-remaining") === "0";
  const secondary =
    response.status === 403 &&
    ((Number.isFinite(retryAfter) && retryAfter > 0) || /rate limit/i.test(body));
  const retryAfterMs = retryAfter > 0 ? retryAfter * 1000 : primary && reset > 0 ? Math.max(0, reset * 1000 - Date.now()) : null;
  return { rateLimited: response.status === 429 || primary || secondary, retryAfterMs };
}

/** One entry of a 422's `errors`: its message, else `field code`; null for a shape GitHub doesn't document. */
function validationReason(entry: unknown): string | null {
  if (typeof entry === "string") return entry || null;
  if (typeof entry !== "object" || entry === null) return null;
  const { message, field, code } = entry as Record<string, unknown>;
  if (typeof message === "string" && message) return message;
  const parts = [field, code].filter((part) => typeof part === "string" && part);
  return parts.length ? parts.join(" ") : null;
}

function githubMessage(body: string): string | null {
  try {
    const { message, errors } = record(JSON.parse(body));
    // A 422's "Validation Failed" says why only in `errors`: "No commits between main and topic", or `base invalid`.
    const reasons = message === "Validation Failed" && Array.isArray(errors) ? errors.map(validationReason).filter((text) => text !== null) : [];
    if (reasons.length) return reasons.join("; ");
    return typeof message === "string" && message ? message : null;
  } catch {
    return null;
  }
}

type GithubAuth = { token: string } | { appJwt: string };

export async function githubFetch(path: string, auth: GithubAuth, init: { method?: string; body?: unknown } = {}): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${GITHUB_API_URL}${path}`, {
      method: init.method ?? "GET",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${"token" in auth ? auth.token : auth.appJwt}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "Convoy",
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new GithubError(null, errors.GITHUB_UNAVAILABLE);
  }
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    const { rateLimited, retryAfterMs } =
      response.status === 403 || response.status === 429 ? readRateLimit(response, body) : { rateLimited: false, retryAfterMs: null };
    throw new GithubError(response.status, `GitHub returned ${response.status}`, rateLimited, retryAfterMs, githubMessage(body));
  }
  // Some writes answer 201 or 204 with no body.
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

/** REST's status for a GraphQL error type; any other type reads as GitHub refusing the change. */
const GRAPHQL_ERROR_STATUS: Record<string, number> = { FORBIDDEN: 403, NOT_FOUND: 404 };

/** GitHub GraphQL. It reports errors with a 200, so they are rethrown as REST would answer them. */
export async function githubGraphql(token: string, query: string, variables: Record<string, unknown>): Promise<unknown> {
  const body = record(await githubFetch("/graphql", { token }, { method: "POST", body: { query, variables } }));
  const [error] = list(body.errors ?? []);
  if (error !== undefined) throw graphqlError(error);
  return body.data;
}

/**
 * GraphQL that keeps the data beside field errors, with each error's path, so a batch drops only the
 * fields that failed. A rate limit, an error without a path, or no data at all still throws.
 */
export async function githubGraphqlPartial(
  token: string,
  query: string,
  variables: Record<string, unknown>
): Promise<{ data: Record<string, unknown>; errorPaths: string[][] }> {
  const body = record(await githubFetch("/graphql", { token }, { method: "POST", body: { query, variables } }));
  const errors = list(body.errors ?? []).map(record);
  const fatal = errors.find((error) => error.type === "RATE_LIMITED" || !Array.isArray(error.path)) ?? (body.data ? undefined : (errors[0] ?? {}));
  if (fatal !== undefined) throw graphqlError(fatal);
  return { data: record(body.data), errorPaths: errors.map((error) => list(error.path).map(String)) };
}

/** A GraphQL error as REST would answer it. */
function graphqlError(error: unknown): GithubError {
  const { type, message } = record(error);
  const rateLimited = type === "RATE_LIMITED";
  const status = rateLimited ? 403 : (GRAPHQL_ERROR_STATUS[String(type)] ?? 422);
  return new GithubError(status, `GitHub GraphQL returned ${String(type)}`, rateLimited, null, typeof message === "string" && message ? message : null);
}

// --- App and installation credentials ---

function base64Url(bytes: Uint8Array | string): string {
  const binary = typeof bytes === "string" ? bytes : String.fromCharCode(...bytes);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

/** RS256 App JWT. The key must be PKCS#8 ("BEGIN PRIVATE KEY"); see the deployment guide. */
export async function createAppJwt(config: GithubAppConfig, now = Date.now()): Promise<string> {
  const pem = config.privateKey.replace(/\\n/g, "\n");
  const der = base64ToBytes(pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const seconds = Math.floor(now / 1000);
  const unsigned = `${base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${base64Url(
    JSON.stringify({ iat: seconds - 60, exp: seconds + 540, iss: config.appId })
  )}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
  return `${unsigned}.${base64Url(new Uint8Array(signature))}`;
}

/** Every read Convoy makes: PRs and their comments, issues, check runs, commit statuses, and compare/file contents. */
const READ_PERMISSIONS = { pull_requests: "read", issues: "read", checks: "read", statuses: "read", contents: "read", metadata: "read" };

/** An installation token limited to the given repositories, read-only. */
export async function mintRepositoryToken(config: GithubAppConfig, installationId: number, ...providerRepositoryIds: number[]) {
  return mintToken(config, installationId, providerRepositoryIds, READ_PERMISSIONS);
}

/**
 * A token for one repository's code, with its expiry: read only for an isolated clone (OS-2675) and a Space's git
 * (OS-2687); with `write`, it can push too (OS-2688).
 */
export async function mintCloneToken(
  config: GithubAppConfig, installationId: number, providerRepositoryId: number, { write = false }: { write?: boolean } = {}
): Promise<{ token: string; expiresAt?: number }> {
  const response = await mintTokenResponse(config, installationId, [providerRepositoryId], { contents: write ? "write" : "read", metadata: "read" });
  const expiresAt = typeof response.expires_at === "string" ? Date.parse(response.expires_at) : NaN;
  return { token: str(response.token), ...(Number.isFinite(expiresAt) && { expiresAt }) };
}

/** A token that can only publish check runs on one repository (Pull request checks, OS-2401). */
export async function mintCheckRunToken(config: GithubAppConfig, installationId: number, providerRepositoryId: number) {
  return mintToken(config, installationId, [providerRepositoryId], { checks: "write", metadata: "read" });
}

/** A token that can only write one repository's issues, for the back-link (ADR 0018). */
export async function mintIssueWriteToken(config: GithubAppConfig, installationId: number, providerRepositoryId: number) {
  return mintToken(config, installationId, [providerRepositoryId], { issues: "write", metadata: "read" });
}

async function mintTokenResponse(config: GithubAppConfig, installationId: number, repositoryIds: number[], permissions: Record<string, string>) {
  return record(
    await githubFetch(
      `/app/installations/${installationId}/access_tokens`,
      { appJwt: await createAppJwt(config) },
      { method: "POST", body: { repository_ids: repositoryIds, permissions } }
    )
  );
}

async function mintToken(config: GithubAppConfig, installationId: number, repositoryIds: number[], permissions: Record<string, string>) {
  return str((await mintTokenResponse(config, installationId, repositoryIds, permissions)).token);
}

export function requireConfig(): GithubAppConfig {
  const config = readGithubAppConfig();
  if (!config) throw new ConvexError(errors.NOT_CONFIGURED);
  return config;
}

// --- Token encryption (AES-GCM, key derived from the App's client secret) ---

async function setupKey(config: GithubAppConfig): Promise<CryptoKey> {
  const material = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`convoy-github-setup:${config.clientSecret}`));
  return crypto.subtle.importKey("raw", material, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptToken(config: GithubAppConfig, token: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await setupKey(config), new TextEncoder().encode(token));
  return btoa(String.fromCharCode(...iv, ...new Uint8Array(sealed)));
}

export async function decryptToken(config: GithubAppConfig, encrypted: string): Promise<string> {
  const bytes = base64ToBytes(encrypted);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12) }, await setupKey(config), bytes.slice(12));
  return new TextDecoder().decode(plain);
}

/** A user-to-server token; `expiresAt` and `refreshToken` only when the App expires tokens (8 hours, refreshable for 6 months). */
export type UserTokens = { accessToken: string; expiresAt?: number; refreshToken?: string };

async function requestUserTokens(config: GithubAppConfig, grant: Record<string, string>): Promise<UserTokens | null> {
  const response = await fetch(`${GITHUB_WEB_URL}/login/oauth/access_token`, {
    method: "POST",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "Convoy" },
    body: JSON.stringify({ client_id: config.clientId, client_secret: config.clientSecret, ...grant }),
  }).catch(() => null);
  if (!response?.ok) throw new GithubError(response?.status ?? null, errors.GITHUB_UNAVAILABLE);
  // GitHub answers 200 with an `error` field for a bad code or refresh token.
  const body = record(await response.json().catch(() => null));
  if (typeof body.access_token !== "string") return null;
  return {
    accessToken: body.access_token,
    ...(typeof body.expires_in === "number" ? { expiresAt: Date.now() + body.expires_in * 1000 } : {}),
    ...(typeof body.refresh_token === "string" ? { refreshToken: body.refresh_token } : {}),
  };
}

/** OAuth code → user-to-server tokens. */
export async function exchangeCode(config: GithubAppConfig, code: string): Promise<UserTokens> {
  const tokens = await requestUserTokens(config, { code, redirect_uri: githubCallbackUrl() }).catch(() => null);
  if (!tokens) throw new ConvexError(errors.GITHUB_AUTHORIZATION_FAILED);
  return tokens;
}

/** A new token pair, or null when GitHub refuses the refresh token (expired or revoked). Rotates both tokens. */
export async function refreshUserTokens(config: GithubAppConfig, refreshToken: string): Promise<UserTokens | null> {
  return requestUserTokens(config, { grant_type: "refresh_token", refresh_token: refreshToken });
}

/** Revokes one token, never the App grant the person's other organizations share. Best effort. */
export async function revokeUserToken(config: GithubAppConfig, accessToken: string): Promise<void> {
  await fetch(`${GITHUB_API_URL}/applications/${encodeURIComponent(config.clientId)}/token`, {
    method: "DELETE",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Basic ${btoa(`${config.clientId}:${config.clientSecret}`)}`,
      "Content-Type": "application/json",
      "User-Agent": "Convoy",
    },
    body: JSON.stringify({ access_token: accessToken }),
  }).catch(() => null);
}

/** By id, so a rename or a reused name never points sync at another repository. */
export function repoPath(context: SyncContext): string {
  return `/repositories/${context.providerRepositoryId}`;
}


const CHECKS_PAGE_SIZE = 100;
// ponytail: 10 pages, 1,000 check runs, statuses, comments, or reviews; reviews come oldest first, so past 1,000 the newest are cut. Read them from the last page when a PR outgrows that.
const CHECKS_PAGES_MAX = 10;

/** Up to CHECKS_PAGES_MAX pages of `path`, each page's items picked by `items`. */
async function readPages(token: string, path: string, items: (page: unknown) => unknown[]): Promise<unknown[]> {
  const all: unknown[] = [];
  for (let page = 1; page <= CHECKS_PAGES_MAX; page++) {
    const batch = items(await githubFetch(`${path}${path.includes("?") ? "&" : "?"}per_page=${CHECKS_PAGE_SIZE}&page=${page}`, { token }));
    all.push(...batch);
    if (batch.length < CHECKS_PAGE_SIZE) break;
  }
  return all;
}

/** Every GitHub Actions workflow run on `headSha`. */
export async function fetchWorkflowRuns(token: string, context: SyncContext, headSha: string): Promise<unknown[]> {
  return readPages(token, `${repoPath(context)}/actions/runs?head_sha=${encodeURIComponent(headSha)}`, (page) => list(record(page).workflow_runs ?? []));
}

/** Every check run and commit status on `headSha`, as GitHub's own responses would hold them unpaged. */
export async function fetchHeadChecks(token: string, context: SyncContext, headSha: string): Promise<{ checkRuns: unknown; status: unknown }> {
  const base = `${repoPath(context)}/commits/${headSha}`;
  const readAll = async (path: string, key: string) => ({ [key]: await readPages(token, `${base}/${path}`, (page) => list(record(page)[key] ?? [])) });
  const [checkRuns, status] = await Promise.all([readAll("check-runs", "check_runs"), readAll("status", "statuses")]);
  return { checkRuns, status };
}

/**
 * PR `number`'s comments and review comments changed since `since`, and all its reviews: GitHub filters reviews by nothing.
 * Reviews are read last, so every review comment read has its review.
 */
export async function fetchPullRequestComments(token: string, context: SyncContext, number: number, since: number) {
  const base = repoPath(context);
  const after = encodeURIComponent(new Date(since).toISOString());
  const [comments, reviewComments] = await Promise.all([
    readPages(token, `${base}/issues/${number}/comments?since=${after}`, list),
    readPages(token, `${base}/pulls/${number}/comments?since=${after}&sort=created&direction=asc`, list),
  ]);
  return { comments, reviewComments, reviews: await readPages(token, `${base}/pulls/${number}/reviews`, list) };
}

/** Issue `number` and its timeline, comments included, oldest first. */
// ponytail: CHECKS_PAGES_MAX pages (1,000 items of every kind), so a longer conversation loses its newest; page from the end if issues outgrow that.
export async function fetchIssue(token: string, context: SyncContext, number: number) {
  const base = `${repoPath(context)}/issues/${number}`;
  const [issue, timeline] = await Promise.all([githubFetch(base, { token }), readPages(token, `${base}/timeline`, list)]);
  return { issue, timeline };
}

/** The repository's labels, up to CHECKS_PAGES_MAX pages. */
export async function fetchLabels(token: string, context: SyncContext): Promise<unknown[]> {
  return readPages(token, `${repoPath(context)}/labels`, list);
}

/** The checks `baseRef` requires before a merge: branch protection (Contents read) and rulesets (Metadata read). */
export async function fetchRequiredChecks(token: string, context: SyncContext, baseRef: string): Promise<string[]> {
  const branch = encodeURIComponent(baseRef);
  const [protection, rules] = await Promise.all([
    githubFetch(`${repoPath(context)}/branches/${branch}`, { token }),
    githubFetch(`${repoPath(context)}/rules/branches/${branch}?per_page=100`, { token }).catch((error: unknown) => {
      // "Upgrade to GitHub Pro or make this repository public": a private repository on a free plan has no rulesets.
      if (error instanceof GithubError && error.status === 403 && /make this repository public/i.test(error.detail ?? "")) return [];
      throw error;
    }),
  ]);
  return normalizeRequiredChecks(protection, rules);
}

/** The shared label every back-link adds (docs/specs/github-issues.md#back-link-on-github). */
const BACK_LINK_LABEL = { name: BACK_LINK_LABEL_NAME, color: "6e56cf", description: "Tracked in Convoy" };

/** Creates the `convoy` label unless the repository has it. */
export async function ensureBackLinkLabel(token: string, context: SyncContext): Promise<void> {
  const labels = `${repoPath(context)}/labels`;
  const exists = () =>
    githubFetch(`${labels}/${BACK_LINK_LABEL.name}`, { token }).then(
      () => true,
      (error: unknown) => {
        if (error instanceof GithubError && error.status === 404) return false;
        throw error;
      }
    );
  if (await exists()) return;
  await githubFetch(labels, { token }, { method: "POST", body: BACK_LINK_LABEL }).catch(async (error: unknown) => {
    // A 422 is also GitHub's answer when another back-link created it first.
    if (!(error instanceof GithubError && error.status === 422 && (await exists()))) throw error;
  });
}

/** Issue `number`'s back-link: the `convoy` label and one comment naming the task. */
export async function postBackLink(token: string, context: SyncContext, number: number, task: { refId: string; url: string }): Promise<void> {
  const issue = `${repoPath(context)}/issues/${number}`;
  await githubFetch(`${issue}/labels`, { token }, { method: "POST", body: { labels: [BACK_LINK_LABEL.name] } });
  await githubFetch(`${issue}/comments`, { token }, { method: "POST", body: { body: `Tracked in Convoy as [${task.refId}](${task.url})` } });
}
