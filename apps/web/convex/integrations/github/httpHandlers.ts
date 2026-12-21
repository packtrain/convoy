import type { ActionCtx } from "../../_generated/server";
import { internal } from "../../_generated/api";
import { TRIGGER_EVENT_FRESH_MS, readGithubAppConfig } from "./lib/constants";
import type { VerifiedEvent } from "./lib/validators";
import { checkRunState, statusState } from "./lib/parsers";

// POST /api/integrations/github/webhook (docs/specs/github-integration.md).
// The scheduled fan-out job is the durable receipt: GitHub gets 202 only
// after it is scheduled. Events are refresh signals, never applied as data.

async function hmacSha256Hex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let index = 0; index < a.length; index++) {
    diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return diff === 0;
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
}

/** Reduce a verified payload to routing data; null for events this slice ignores. */
export function parseGithubEvent(eventName: string | null, payload: unknown): VerifiedEvent | null {
  const installationId = field(field(payload, "installation"), "id");
  if (typeof installationId !== "number") {
    return null;
  }
  if (eventName === "pull_request") {
    const repositoryId = field(field(payload, "repository"), "id");
    const number = field(field(payload, "pull_request"), "number");
    const pushed = field(payload, "action") === "synchronize" ? { pushed: true as const } : {};
    return typeof repositoryId === "number" && typeof number === "number"
      ? { provider: "github", github: { kind: "pullRequest", installationId, repositoryId, number, ...pushed } }
      : null;
  }
  if (eventName === "check_suite" || eventName === "check_run" || eventName === "status") {
    return parseChecksEvent(eventName, payload, installationId);
  }
  if (eventName === "issues" || (eventName === "issue_comment" && field(field(payload, "issue"), "pull_request") === undefined)) {
    // Deleted and transferred too: the read finds the issue gone.
    const repositoryId = field(field(payload, "repository"), "id");
    const number = field(field(payload, "issue"), "number");
    return typeof repositoryId === "number" && typeof number === "number"
      ? { provider: "github", github: { kind: "issue", installationId, repositoryId, number } }
      : null;
  }
  if (eventName === "pull_request_review" || eventName === "pull_request_review_comment" || eventName === "issue_comment") {
    return parseCommentsEvent(eventName, payload, installationId);
  }
  if (eventName === "installation" || eventName === "installation_repositories") {
    return { provider: "github", github: { kind: "accessChanged", installationId } };
  }
  return null;
}

/** A check suite or run that started or finished, or a commit status, for Pull request watches (docs/specs/pull-request-watch.md). */
function parseChecksEvent(eventName: string, payload: unknown, installationId: number): VerifiedEvent | null {
  const repositoryId = field(field(payload, "repository"), "id");
  const subject = eventName === "status" ? payload : field(payload, eventName);
  const headSha = eventName === "status" ? field(payload, "sha") : field(subject, "head_sha");
  if (typeof repositoryId !== "number" || typeof headSha !== "string") return null;
  const pulls = field(subject, "pull_requests");
  // GitHub lists PRs from any repository with this head; only this repository's are its own.
  const numbers = (Array.isArray(pulls) ? pulls : [])
    .filter((pull) => field(field(field(pull, "base"), "repo"), "id") === repositoryId)
    .map((pull) => field(pull, "number"))
    .filter((number): number is number => typeof number === "number");
  const failedBranches = failedBranchHints(eventName, payload, headSha);
  return { provider: "github", github: { kind: "checks", installationId, repositoryId, headSha, numbers, ...(failedBranches.length ? { failedBranches } : {}) } };
}

/** GitHub lists at most this many branches on a status. */
const STATUS_BRANCHES_MAX = 10;

/** A failure GitHub reports more than an hour late is no news (docs/specs/automations.md#rules-every-event-passes). */
function isStale(at: unknown): boolean {
  return typeof at === "string" && Date.now() - Date.parse(at) > TRIGGER_EVENT_FRESH_MS;
}

/**
 * The branches a fresh failed check run or status names with `headSha` as their head; a check suite repeats its runs
 * (docs/specs/automations.md#checks-failed-on-a-branch). Convoy's own runs never reach the agent, so they name none.
 */
function failedBranchHints(eventName: string, payload: unknown, headSha: string): string[] {
  if (eventName === "check_run") {
    const run = field(payload, "check_run");
    const branch = field(field(run, "check_suite"), "head_branch");
    const ours = String(field(field(run, "app"), "id")) === readGithubAppConfig()?.appId;
    const failed = checkRunState({ status: field(run, "status"), conclusion: field(run, "conclusion") }) === "failure";
    return failed && !ours && !isStale(field(run, "completed_at")) && typeof branch === "string" ? [branch] : [];
  }
  const state = field(payload, "state");
  if (eventName !== "status" || typeof state !== "string" || statusState(state) !== "failure" || isStale(field(payload, "updated_at"))) return [];
  const listed = field(payload, "branches");
  const branches = Array.isArray(listed) ? listed : [];
  const heads = branches
    .filter((branch) => field(field(branch, "commit"), "sha") === headSha)
    .map((branch) => field(branch, "name"))
    .filter((name): name is string => typeof name === "string");
  // A full list may leave the head out; the default branch is the one a deployment status is most often for.
  // ponytail: a full list misses any other branch's head; ask GitHub's branches-where-head when that shows up.
  const fallback = field(field(payload, "repository"), "default_branch");
  return branches.length >= STATUS_BRANCHES_MAX && typeof fallback === "string" ? [...new Set([...heads, fallback])] : heads;
}

/** A new review, review comment, or comment on a PR, for Pull request watches; edits and deletes are no news. A dismissed review only touches the merge status. */
function parseCommentsEvent(eventName: string, payload: unknown, installationId: number): VerifiedEvent | null {
  const repositoryId = field(field(payload, "repository"), "id");
  if (eventName === "pull_request_review" && field(payload, "action") === "dismissed") {
    const number = field(field(payload, "pull_request"), "number");
    return typeof repositoryId === "number" && typeof number === "number"
      ? { provider: "github", github: { kind: "reviewDismissed", installationId, repositoryId, number } }
      : null;
  }
  if (field(payload, "action") !== (eventName === "pull_request_review" ? "submitted" : "created")) return null;
  const subject = eventName === "issue_comment" ? field(payload, "issue") : field(payload, "pull_request");
  const number = field(subject, "number");
  return typeof repositoryId === "number" && typeof number === "number"
    ? { provider: "github", github: { kind: "comments", installationId, repositoryId, number, ...(eventName === "pull_request_review" ? { reviewed: true as const } : {}) } }
    : null;
}

export async function handleGithubWebhook(ctx: ActionCtx, request: Request): Promise<Response> {
  const config = readGithubAppConfig();
  if (!config) {
    return new Response("GitHub integration is not configured", { status: 404 });
  }
  const body = await request.text();
  const signature = request.headers.get("X-Hub-Signature-256") ?? "";
  if (!constantTimeEqual(signature, `sha256=${await hmacSha256Hex(config.webhookSecret, body)}`)) {
    return new Response("Invalid signature", { status: 401 });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }
  const eventName = request.headers.get("X-GitHub-Event");
  // Sent to every App when a person revokes its authorization; it has no installation.
  const revokedUserId = field(field(payload, "sender"), "id");
  if (eventName === "github_app_authorization" && field(payload, "action") === "revoked" && typeof revokedUserId === "number") {
    await ctx.runMutation(internal.integrations.github.accounts.markRevoked, { githubUserId: revokedUserId });
    return new Response(null, { status: 202 });
  }
  const event = parseGithubEvent(eventName, payload);
  if (event) {
    await ctx.scheduler.runAfter(0, internal.integrations.github.sync.fanOutWebhook, { event });
  }
  return new Response(null, { status: 202 });
}
