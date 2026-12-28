import { env } from "../../../_generated/server";
import { getAppUrlBase } from "../../../lib/shared/appUrl";

export const GITHUB_HOST = "github.com";
export const GITHUB_API_URL = "https://api.github.com";
export const GITHUB_WEB_URL = "https://github.com";
export const GITHUB_CALLBACK_PATH = "/integrations/github/callback";

/** Rows per provider page and per scheduled batch. */
export const PAGE_SIZE = 30;

export const MAX_SYNC_ATTEMPTS = 5;

/** Backoff before retry `attempt` (1-based): 30s, 1m, 2m, 4m. */
export function syncRetryDelayMs(attempt: number): number {
  return 30_000 * 2 ** (attempt - 1);
}

/** A GitHub transition older than this when the sync stores it sets off no Automation (docs/specs/automations.md#rules-every-event-passes). */
export const TRIGGER_EVENT_FRESH_MS = 60 * 60_000;

// Checks failed on a branch (docs/specs/automations.md#checks-failed-on-a-branch).
/** A failed check's webhook is read this much later, so checks failing in one CI run are listed together. */
export const BRANCH_CHECKS_DELAY_MS = 45_000;
/** Failed checks `commit.checks_failed` lists before "and N more". */
export const BRANCH_CHECKS_LISTED_MAX = 10;
/** Projects a failed check's webhook looks at per repository for a matching Automation. */
// ponytail: an Automation in a repository's 101st linked project reads nothing; page the links if a repository is linked that widely.
export const BRANCH_CHECKS_LINKS_READ = 100;

// Pull request watch (docs/specs/pull-request-watch.md).
/** Check events in this window become one evaluation: one read and at most one message. */
export const WATCH_EVALUATION_DELAY_MS = 45_000;
/** A workflow run is re-run until GitHub's `run_attempt` reaches this, per head commit (pull-request-watch.md#re-running-failed-checks-slice-6). */
export const RERUN_ATTEMPTS_MAX = 3;
/** An evaluation still unfinished this long after its time died; the next event replaces it. */
export const WATCH_EVALUATION_STALE_MS = 5 * 60_000;
/** Watches one PR takes, so an event reaches every one in a transaction. */
export const WATCHES_PER_PULL_REQUEST_MAX = 50;
/** Messages in a row with only comments before the watch ends: a reply loop with a review bot. */
export const WATCH_COMMENT_ONLY_WAKES_MAX = 10;
/** A comment read re-reads this far back, deduplicated by ID: a comment may land in a second already read, or after its endpoint was read. */
export const WATCH_COMMENT_OVERLAP_MS = 2 * 60_000;
/** The cron reads comments only this often: webhooks report them, and the cron only covers missed ones. */
export const WATCH_IDLE_COMMENTS_MS = 30 * 60_000;
/** How often the cron looks for idle watches: missed webhooks, base-branch pushes. */
export const WATCH_IDLE_CRON_MINUTES = 1;
/** A watch is idle after this long with no finished evaluation. With the cron's minute and a mergeability recheck, news is read within 10 minutes. */
export const WATCH_IDLE_MS = 8 * 60_000;
/** A head with no checks for this long is news: its agent may wait for checks that never come. */
export const WATCH_NO_CHECKS_MS = 15 * 60_000;

export type GithubAppConfig = {
  appId: string;
  slug: string;
  privateKey: string;
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
  /** The App bot's GitHub user id (`GITHUB_APP_BOT_USER_ID`), for commit authorship; optional. */
  botUserId?: string;
};

/** The deployment's GitHub App, or null when any credential is missing. */
export function readGithubAppConfig(): GithubAppConfig | null {
  const appId = env.GITHUB_APP_ID?.trim();
  const slug = env.GITHUB_APP_SLUG?.trim();
  const privateKey = env.GITHUB_APP_PRIVATE_KEY?.trim();
  const clientId = env.GITHUB_APP_CLIENT_ID?.trim();
  const clientSecret = env.GITHUB_APP_CLIENT_SECRET?.trim();
  const webhookSecret = env.GITHUB_APP_WEBHOOK_SECRET?.trim();
  if (!appId || !slug || !privateKey || !clientId || !clientSecret || !webhookSecret) {
    return null;
  }
  if (!privateKey.includes("BEGIN PRIVATE KEY")) {
    console.warn("GITHUB_APP_PRIVATE_KEY must be PKCS#8 (BEGIN PRIVATE KEY); see the GitHub integration deployment guide");
    return null;
  }
  const botUserId = env.GITHUB_APP_BOT_USER_ID?.trim() || undefined;
  if (botUserId && !/^\d+$/.test(botUserId)) console.warn("GITHUB_APP_BOT_USER_ID must be the bot's numeric GitHub user id; see the GitHub integration deployment guide");
  return { appId, slug, privateKey, clientId, clientSecret, webhookSecret, ...(botUserId && /^\d+$/.test(botUserId) && { botUserId }) };
}

export function githubCallbackUrl(): string {
  return `${getAppUrlBase()}${GITHUB_CALLBACK_PATH}`;
}

export function githubInstallUrl(config: GithubAppConfig): string {
  return `${GITHUB_WEB_URL}/apps/${encodeURIComponent(config.slug)}/installations/new`;
}

export function githubAuthorizeUrl(config: GithubAppConfig, state: string): string {
  const query = new URLSearchParams({ client_id: config.clientId, redirect_uri: githubCallbackUrl(), state });
  return `${GITHUB_WEB_URL}/login/oauth/authorize?${query}`;
}

export { BACK_LINK_LABEL_NAME } from "../../../lib/contracts/github";
