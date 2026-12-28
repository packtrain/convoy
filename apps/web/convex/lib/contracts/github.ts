import { v, type Infer } from "convex/values";

// Schema-mirror validators for the GitHub integration (docs/specs/github-integration.md).

export const repositoryLinkStatusValidator = v.union(v.literal("active"), v.literal("disconnected"));
export type RepositoryLinkStatus = Infer<typeof repositoryLinkStatusValidator>;

/** Marks a Connect GitHub OAuth state, so the shared callback page can tell it from a repository setup's. */
export const ACCOUNT_STATE_PREFIX = "account.";

/** `reconnect`: GitHub refused the tokens or revoked the authorization; writes wait for Reconnect GitHub. */
export const linkedAccountStatusValidator = v.union(v.literal("active"), v.literal("reconnect"));
export type LinkedAccountStatus = Infer<typeof linkedAccountStatusValidator>;

export const repositorySyncStatusValidator = v.union(v.literal("importing"), v.literal("synced"), v.literal("error"));
export type RepositorySyncStatus = Infer<typeof repositorySyncStatusValidator>;

/** One App installation in one project. `retained`: every repository is disconnected, but its data isn't deleted yet. */
export const installationHealthValidator = v.union(
  v.literal("connected"),
  v.literal("importing"),
  v.literal("failed"),
  v.literal("unavailable"),
  v.literal("retained")
);
export type InstallationHealth = Infer<typeof installationHealthValidator>;

/** `active` holds the sync status of each connected repository; `configured` is whether the deployment has a GitHub App. */
export function toInstallationHealth(active: RepositorySyncStatus[], configured: boolean): InstallationHealth {
  if (!active.length) return "retained";
  if (!configured) return "unavailable";
  if (active.includes("error")) return "failed";
  return active.includes("importing") ? "importing" : "connected";
}

export const pullRequestStateValidator = v.union(v.literal("open"), v.literal("closed"), v.literal("merged"));
export type PullRequestState = Infer<typeof pullRequestStateValidator>;

/** GitHub's REST `stack` on a PR: a Layer at `position` (1 is the bottom) of `size`. */
export const pullRequestStackValidator = v.object({
  id: v.number(),
  number: v.number(),
  size: v.number(),
  position: v.number(),
});
export type PullRequestStack = Infer<typeof pullRequestStackValidator>;

/** GitHub's `mergeable`: unknown while it recomputes after a push. */
export const mergeableValidator = v.union(v.literal("clean"), v.literal("conflicting"), v.literal("unknown"));
/** GitHub's merge state when the base branch's rules block the merge: unmet requirements, or a branch that must be up to date. */
export const mergeBlockValidator = v.union(v.literal("blocked"), v.literal("behind"), v.null());

/** The sidebar's merge status, read in batches by `mergeStatuses.fetch` (docs/specs/github-integration.md#merge-status-in-the-sidebar). */
export const mergeStatusValidator = v.object({
  /** The stored row's revision when read; another revision makes it superseded. */
  headSha: v.string(),
  baseSha: v.string(),
  /** When the read started, so an event during the read leaves it stale. */
  checkedAt: v.number(),
  mergeable: mergeableValidator,
  mergeBlock: mergeBlockValidator,
  /** The head commit's check rollup; null without checks. */
  checks: v.union(v.literal("success"), v.literal("failure"), v.literal("pending"), v.null()),
  review: v.union(v.literal("approved"), v.literal("changes_requested"), v.literal("review_required"), v.null()),
  /** GitHub gave no answer for this PR; every signal reads unknown. */
  failed: v.optional(v.literal(true)),
  /** GitHub's `isDraft`, which may be ahead of the stored row's `draft`. */
  draft: v.optional(v.literal(true)),
  /** Reads in a row that left it unsettled (failed or mergeability unknown), for the retry backoff. */
  retries: v.optional(v.number()),
});
export type MergeStatus = Infer<typeof mergeStatusValidator>;

/** A claimed read holds this long before another viewer may ask again: past GitHub's timeouts for a token and a query. */
export const MERGE_STATUS_LEASE_MS = 45_000;
/** Rows one request may ask about; the browser sends its rows in chunks of this. */
export const MERGE_STATUS_REQUEST_MAX = 100;

/** Normalized PR metadata as fetched from the provider; the stored row adds identity and syncedAt. */
export const normalizedPullRequestValidator = v.object({
  providerPullRequestId: v.number(),
  number: v.number(),
  title: v.string(),
  description: v.string(),
  author: v.string(),
  /** GitHub user IDs, which the You filters match; rows stored before slice 6.2 lack them until their next sync. A deleted author has none. */
  authorId: v.optional(v.number()),
  state: pullRequestStateValidator,
  draft: v.boolean(),
  labels: v.array(v.string()),
  /** Assignee logins; rows stored before slice 7 lack them until their next sync. */
  assignees: v.optional(v.array(v.string())),
  assigneeIds: v.optional(v.array(v.number())),
  headRef: v.string(),
  baseRef: v.string(),
  headSha: v.string(),
  baseSha: v.string(),
  providerCreatedAt: v.number(),
  providerUpdatedAt: v.number(),
  stack: v.optional(pullRequestStackValidator),
  archived: v.optional(v.literal(true)),
  /** Only a single-PR read reports mergeability; undefined there means GitHub is still computing it. */
  conflicts: v.optional(v.boolean()),
  /** GitHub's `author_association` at the last read, for the Automations author rule; older rows lack it. */
  authorAssociation: v.optional(v.string()),
  /** GitHub's `user.type` is `Bot`: an installed App opened it. */
  authorIsBot: v.optional(v.literal(true)),
  /** The head branch lives in another repository, so the remote has no copy of it. */
  fromFork: v.optional(v.literal(true)),
});
export type NormalizedPullRequest = Infer<typeof normalizedPullRequestValidator>;

/** A resolved or outdated review thread, which the Guide prompt lists so a Guide doesn't raise it again. */
export const settledReviewThreadValidator = v.object({
  path: v.string(),
  line: v.union(v.number(), v.null()),
  resolved: v.boolean(),
  outdated: v.boolean(),
  author: v.string(),
  body: v.string(),
});
export type SettledReviewThread = Infer<typeof settledReviewThreadValidator>;

/** The label a back-link adds to a Tracked issue; adding it sets off no "Label added to an issue" (docs/specs/automations.md#github-transitions). */
export const BACK_LINK_LABEL_NAME = "convoy";

const TRUSTED_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

/** The repository's people and its installed Apps: who may set off an agent (docs/specs/automations.md#rules-every-event-passes). */
export function isTrustedAuthor(author: { association: string | undefined; isBot: boolean }): boolean {
  return TRUSTED_ASSOCIATIONS.has(author.association ?? "") || author.isBot;
}

/** A GitHub person who is, or can be, assigned to a PR or issue. */
export const assigneeValidator = v.object({ login: v.string(), avatarUrl: v.union(v.string(), v.null()) });
export type Assignee = Infer<typeof assigneeValidator>;

/** An issue's state with GitHub's close reason folded in (docs/specs/github-issues.md#storage). */
export const issueStateValidator = v.union(v.literal("open"), v.literal("completed"), v.literal("not_planned"));
export type IssueState = Infer<typeof issueStateValidator>;

/** Labels an issue filter may name: GitHub ANDs them, so more rarely match anything. */
export const ISSUE_FILTER_MAX_LABELS = 10;
/** Issues one Import as task call takes. */
export const IMPORT_MAX_ISSUES = 10;
/** Threads one issue's runs badges read; at the cap the row says "100+". */
export const ISSUE_THREADS_MAX = 100;
/** A label name search can't quote; the search leaves it out and says so. */
export const UNSEARCHABLE_LABEL = /["\\]/;

/** Issue list metadata as fetched from GitHub; the stored row adds repositoryId and syncedAt. */
export const normalizedIssueValidator = v.object({
  number: v.number(),
  title: v.string(),
  state: issueStateValidator,
  author: v.string(),
  /** GitHub user IDs, which the Involves filter matches; a deleted author has none. */
  authorId: v.optional(v.number()),
  assigneeIds: v.array(v.number()),
  /** GitHub's order; `color` is hex without `#`. */
  labels: v.array(v.object({ name: v.string(), color: v.string() })),
  assignees: v.array(assigneeValidator),
  commentCount: v.number(),
  providerCreatedAt: v.number(),
  providerUpdatedAt: v.number(),
  /** GitHub's `author_association` at the last read, for the Automations author rule; older rows lack it. */
  authorAssociation: v.optional(v.string()),
  /** GitHub's `user.type` is `Bot`: an installed App opened it. */
  authorIsBot: v.optional(v.literal(true)),
});
export type NormalizedIssue = Infer<typeof normalizedIssueValidator>;

/** A Tracked issue's task in one project, on the stored issue row so the list shows its ref with no extra read. */
export const trackedTaskValidator = v.object({ projectId: v.id("projects"), taskId: v.id("tasks"), refNumber: v.number() });
export type TrackedTask = Infer<typeof trackedTaskValidator>;

/** A PR an agent linked to an issue (`convoy issues link-pr`), snapshotted on the issue row and kept by PR sync. */
export const linkedPullRequestValidator = v.object({ number: v.number(), title: v.string(), state: pullRequestStateValidator, draft: v.boolean() });
export type LinkedPullRequest = Infer<typeof linkedPullRequestValidator>;
/** PRs one issue lists, and issues one PR may be linked to. */
export const LINKED_PULL_REQUESTS_MAX = 10;
export const LINKED_ISSUES_MAX = 50;

export function toLinkedPullRequest({ number, title, state, draft }: LinkedPullRequest): LinkedPullRequest {
  return { number, title, state, draft };
}

export function isSameLinkedPullRequest(a: LinkedPullRequest, b: LinkedPullRequest): boolean {
  return a.number === b.number && a.title === b.title && a.state === b.state && a.draft === b.draft;
}

/** A PR attached to a CLI thread or message, by name; title and state resolve live. */
export const attachedPullRequestValidator = v.object({
  owner: v.string(),
  name: v.string(),
  number: v.number(),
  /** `owner/name#number`, lowercased: the thread index key. */
  ref: v.string(),
});
export type AttachedPullRequest = Infer<typeof attachedPullRequestValidator>;

/** Marks a Pull request checks run (OS-2400): the head its results belong to. */
export const pullRequestChecksRunValidator = v.object({ headSha: v.string() });

const GITHUB_PULL_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#]|$)/i;
const GITHUB_REF = /^([\w.-]+)\/([\w.-]+)#(\d+)$/;

type PullRequestName = Pick<AttachedPullRequest, "owner" | "name" | "number">;

export function toAttachedPullRequest({ owner, name, number }: PullRequestName): AttachedPullRequest {
  return { owner, name, number, ref: attachedPullRequestName({ owner, name, number }).toLowerCase() };
}

/** `owner/name#number`, as people write it. */
export function attachedPullRequestName(pr: PullRequestName): string {
  return `${pr.owner}/${pr.name}#${pr.number}`;
}

/** GitHub matches owners and repository names case-insensitively. */
export function isSameRepository(a: { owner: string; name: string }, b: { owner: string; name: string }): boolean {
  return a.owner.toLowerCase() === b.owner.toLowerCase() && a.name.toLowerCase() === b.name.toLowerCase();
}

function parseGithubRef(input: string, url: RegExp): AttachedPullRequest | null {
  const match = url.exec(input.trim()) ?? GITHUB_REF.exec(input.trim());
  if (!match) return null;
  const [, owner, name, digits] = match;
  const number = Number(digits);
  if (!Number.isSafeInteger(number) || number < 1) return null;
  return toAttachedPullRequest({ owner, name, number });
}

/** A github.com PR URL or `owner/name#number` as an Attached pull request; null for anything else. */
export function parseAttachedPullRequest(input: string): AttachedPullRequest | null {
  return parseGithubRef(input, GITHUB_PULL_URL);
}

export function attachedPullRequestUrl(pr: PullRequestName): string {
  return `https://github.com/${pr.owner}/${pr.name}/pull/${pr.number}`;
}

/** An Issue attached to a CLI thread or message (docs/specs/github-issues.md#attached-issues); same shape as a PR's. */
export const attachedIssueValidator = attachedPullRequestValidator;
export type AttachedIssue = AttachedPullRequest;
export const toAttachedIssue = toAttachedPullRequest;
export const attachedIssueName = attachedPullRequestName;

const GITHUB_ISSUE_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/issues\/(\d+)(?:[/?#]|$)/i;

/** A github.com issue URL or `owner/name#number` as an Attached issue; null for anything else. */
export function parseAttachedIssue(input: string): AttachedIssue | null {
  return parseGithubRef(input, GITHUB_ISSUE_URL);
}

export function attachedIssueUrl(issue: PullRequestName): string {
  return `https://github.com/${issue.owner}/${issue.name}/issues/${issue.number}`;
}

// --- Guides (docs/specs/github-integration.md → Guides) ---

export const guideAttentionKindValidator = v.union(
  v.literal("tradeoff"),
  v.literal("contract"),
  v.literal("product"),
  v.literal("risk"),
  v.literal("accessibility")
);
export type GuideAttentionKind = Infer<typeof guideAttentionKindValidator>;
/** Every attention kind, for messages and checks on what the agent sent. */
export const GUIDE_ATTENTION_KINDS = Object.keys({
  tradeoff: true,
  contract: true,
  product: true,
  risk: true,
  accessibility: true,
} satisfies Record<GuideAttentionKind, true>) as GuideAttentionKind[];

/** Limits Convoy enforces on submit; the prompt states them. */
export const GUIDE_MAX_STEPS = 8;
export const GUIDE_MAX_QUESTIONS = 2;
/** A project's Guide prompt, in characters. */
export const GUIDE_PROMPT_MAX = 8000;

/** How a Follow-up guide's step relates to its base; a Removed step is kept by title only (OS-2417). */
export const guideStepChangeValidator = v.union(v.literal("unchanged"), v.literal("updated"), v.literal("new"));

/** A stored step: each file carries its blob at the Guide's head, filled in by Convoy on submit. */
export const guideStepValidator = v.object({
  title: v.string(),
  explanation: v.string(),
  attention: v.optional(v.object({ kind: guideAttentionKindValidator, note: v.string() })),
  files: v.array(v.object({ path: v.string(), note: v.optional(v.string()), sha: v.optional(v.string()) })),
  questions: v.array(v.string()),
  /** Set on a Follow-up guide's steps only; `whatChanged` on Updated ones. */
  change: v.optional(guideStepChangeValidator),
  whatChanged: v.optional(v.string()),
});
export type GuideStep = Infer<typeof guideStepValidator>;

/** A Follow-up guide's step counts, for its bar. */
export const guideChangesValidator = v.object({ unchanged: v.number(), updated: v.number(), added: v.number(), removed: v.number() });
export type GuideChanges = Infer<typeof guideChangesValidator>;

export const guideStatusValidator = v.union(v.literal("writing"), v.literal("ready"), v.literal("failed"));
export type GuideStatus = Infer<typeof guideStatusValidator>;
