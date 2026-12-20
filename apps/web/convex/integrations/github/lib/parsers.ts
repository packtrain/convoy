import { isTrustedAuthor, type MergeStatus, type NormalizedIssue, type NormalizedPullRequest, type PullRequestStack } from "../../../lib/contracts/github";
import { GithubError } from "./github";
import {
  ISSUE_EVENT_KINDS,
  type IssueEvent,
  type IssueOverview,
  type Mergeability,
  type PullRequestComment,
  type PullRequestOverview,
  type PullRequestReview,
  type PullRequestReviewComment,
  type PullRequestSearchHit,
} from "./validators";

/** Diff budget per request: provider file entries past these limits come back without patches. */
export const DIFF_MAX_FILES = 100;
export const DIFF_MAX_PATCH_BYTES = 1024 * 1024;

// Narrowing for provider JSON: never trust the response shape blindly.

export function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new GithubError(null, "Unexpected response from GitHub");
  }
  return value as Record<string, unknown>;
}

export function str(value: unknown): string {
  if (typeof value !== "string") throw new GithubError(null, "Unexpected response from GitHub");
  return value;
}

export function num(value: unknown): number {
  if (typeof value !== "number") throw new GithubError(null, "Unexpected response from GitHub");
  return value;
}

export function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new GithubError(null, "Unexpected response from GitHub");
  return value;
}

export function normalizePullRequest(raw: unknown): NormalizedPullRequest {
  const pr = record(raw);
  const head = record(pr.head);
  const base = record(pr.base);
  return {
    providerPullRequestId: num(pr.id),
    number: num(pr.number),
    title: str(pr.title),
    description: typeof pr.body === "string" ? pr.body : "",
    author: pr.user ? str(record(pr.user).login) : "ghost",
    authorId: userId(pr.user),
    state: pr.merged_at ? "merged" : str(pr.state) === "open" ? "open" : "closed",
    draft: pr.draft === true,
    labels: list(pr.labels ?? []).map((label) => str(record(label).name)),
    assignees: list(pr.assignees ?? []).map(login),
    assigneeIds: list(pr.assignees ?? []).flatMap((user) => userId(user) ?? []),
    headRef: str(head.ref),
    baseRef: str(base.ref),
    headSha: str(head.sha),
    baseSha: str(base.sha),
    providerCreatedAt: Date.parse(str(pr.created_at)),
    providerUpdatedAt: Date.parse(str(pr.updated_at)),
    // Always set, so a patch clears a stack the PR left or an archive that was undone.
    stack: parseStack(pr.stack),
    archived: pr.archived === true ? true : undefined,
    conflicts: typeof pr.mergeable === "boolean" ? !pr.mergeable : undefined,
    authorAssociation: typeof pr.author_association === "string" ? pr.author_association : undefined,
    authorIsBot: pr.user && record(pr.user).type === "Bot" ? true : undefined,
    fromFork: isFork(head, base) ? true : undefined,
  };
}

/** GitHub sends a null head repository for a deleted fork; its branch is not on the remote either. */
function isFork(head: Record<string, unknown>, base: Record<string, unknown>): boolean {
  if (typeof base.repo !== "object" || base.repo === null || head.repo === undefined) return false;
  return head.repo === null || record(head.repo).id !== record(base.repo).id;
}

/** One of GitHub's labels; `color` is hex without `#`. */
export function normalizeLabel(raw: unknown): NormalizedIssue["labels"][number] {
  const label = record(raw);
  return { name: str(label.name), color: text(label.color) };
}

/**
 * An imported issue's task type and tags: the first label, in GitHub's order, matching a type's name or key
 * ignoring case sets the type; every label becomes a tag (docs/specs/github-issues.md#import-as-task).
 */
export function issueTaskFields(labels: { name: string }[], types: readonly { key: string; name: string }[]): { taskTypeKey?: string; tags: string[] } {
  const byName = new Map(types.flatMap((type) => [[type.key.toLowerCase(), type.key] as const, [type.name.toLowerCase(), type.key] as const]));
  const taskTypeKey = labels.map((label) => byName.get(label.name.toLowerCase())).find((key) => key !== undefined);
  return { ...(taskTypeKey ? { taskTypeKey } : {}), tags: labels.map((label) => label.name) };
}

/** Fenced blocks and inline code spans, where GitHub shows `<!-- -->` as text. */
const MARKDOWN_CODE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]+`)/;
const HTML_COMMENT = /<!--[\s\S]*?-->/g;

/**
 * An issue body without its hidden HTML comments (template hints), which a task description would show.
 * ponytail: skips fences and inline code only; an indented code block's comment is dropped too.
 */
export function stripHiddenComments(markdown: string): string {
  return markdown
    .split(MARKDOWN_CODE)
    .map((part, at) => (at % 2 === 1 ? part : part.replace(HTML_COMMENT, "")))
    .join("")
    .trim();
}

/** A REST or webhook issue; null for a PR, which GitHub lists as an issue with `pull_request`. */
export function normalizeIssue(raw: unknown): NormalizedIssue | null {
  const issue = record(raw);
  if (issue.pull_request !== undefined) return null;
  const reason = issue.state_reason;
  return {
    number: num(issue.number),
    title: str(issue.title),
    state: str(issue.state) === "open" ? "open" : reason === "not_planned" || reason === "duplicate" ? "not_planned" : "completed",
    author: issue.user ? str(record(issue.user).login) : "ghost",
    authorId: userId(issue.user),
    assigneeIds: list(issue.assignees ?? []).flatMap((user) => userId(user) ?? []),
    labels: list(issue.labels ?? []).map(normalizeLabel),
    assignees: list(issue.assignees ?? []).map((user) => ({ login: login(user), avatarUrl: avatarUrl(user) })),
    commentCount: typeof issue.comments === "number" ? issue.comments : 0,
    providerCreatedAt: Date.parse(str(issue.created_at)),
    providerUpdatedAt: Date.parse(str(issue.updated_at)),
    ...(typeof issue.author_association === "string" ? { authorAssociation: issue.author_association } : {}),
    ...(issue.user && record(issue.user).type === "Bot" ? { authorIsBot: true as const } : {}),
  };
}

/** The lowercased `owner/name` a search hit names (`repository_url` ends in `/repos/<owner>/<name>`). */
export function searchHitRepository(raw: unknown): string {
  return str(record(raw).repository_url).split("/repos/").pop()?.toLowerCase() ?? "";
}

export function normalizeSearchHit(raw: unknown): Omit<PullRequestSearchHit, "repositoryId"> {
  const item = record(raw);
  return {
    number: num(item.number),
    title: str(item.title),
    author: item.user ? str(record(item.user).login) : "ghost",
    state: item.pull_request && record(item.pull_request).merged_at ? "merged" : str(item.state) === "open" ? "open" : "closed",
    draft: item.draft === true,
    labels: list(item.labels ?? []).map((label) => str(record(label).name)),
    providerCreatedAt: Date.parse(str(item.created_at)),
    providerUpdatedAt: Date.parse(str(item.updated_at)),
  };
}

/** Lenient: a stack shape this parser doesn't know reads as no stack rather than failing the sync. */
function parseStack(value: unknown): PullRequestStack | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { id, number, size, position } = value as Record<string, unknown>;
  const fields = [id, number, size, position];
  return fields.every((field) => typeof field === "number")
    ? { id: id as number, number: number as number, size: size as number, position: position as number }
    : undefined;
}

type DiffFileStatus = "added" | "removed" | "modified" | "renamed";

/** GitHub's other statuses (copied, changed, unchanged, and any new one) read as modified. */
function diffFileStatus(status: string): DiffFileStatus {
  return status === "added" || status === "removed" || status === "renamed" ? status : "modified";
}

/** Normalize provider file entries, dropping patches past the byte budget. */
export function normalizeDiffFiles(rawFiles: unknown[]) {
  let bytes = 0;
  let omitted = false;
  const files = rawFiles.map((raw) => {
    const file = record(raw);
    let patch = typeof file.patch === "string" ? file.patch : undefined;
    if (patch !== undefined) {
      bytes += new TextEncoder().encode(patch).byteLength;
      if (bytes > DIFF_MAX_PATCH_BYTES) {
        patch = undefined;
        omitted = true;
      }
    }
    return {
      path: str(file.filename),
      previousPath: typeof file.previous_filename === "string" ? file.previous_filename : undefined,
      status: diffFileStatus(str(file.status)),
      additions: num(file.additions),
      deletions: num(file.deletions),
      /** The blob at this revision: Reviewed marks key on it. */
      sha: typeof file.sha === "string" ? file.sha : undefined,
      patch,
    };
  });
  return { files, omitted };
}


// --- Overview ---

const login = (user: unknown) => (typeof user === "object" && user !== null && typeof (user as { login?: unknown }).login === "string" ? (user as { login: string }).login : "ghost");
export const userId = (user: unknown) => (typeof user === "object" && user !== null && typeof (user as { id?: unknown }).id === "number" ? (user as { id: number }).id : undefined);
const text = (value: unknown) => (typeof value === "string" ? value : "");
/** GitHub's `in_progress`-style enum as a label: `In Progress`. */
const label = (value: unknown) => text(value).replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
const avatarUrl = (user: unknown) => text(record(user ?? {}).avatar_url) || null;

type CheckState = PullRequestOverview["checks"][number]["state"];
const PASSING_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);

export function checkRunState(run: Record<string, unknown>): CheckState {
  if (run.status !== "completed") return "pending";
  return PASSING_CONCLUSIONS.has(text(run.conclusion)) ? "success" : "failure";
}

export function statusState(state: string): CheckState {
  return state === "success" ? "success" : state === "pending" ? "pending" : "failure";
}

const REVIEW_STATES: Record<string, PullRequestOverview["reviews"][number]["state"]> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes_requested",
  COMMENTED: "commented",
  DISMISSED: "dismissed",
};

type QuoteLine = PullRequestOverview["reviewComments"][number]["quote"][number];
const QUOTE_KINDS: Record<string, QuoteLine["kind"]> = { "+": "add", "-": "del", " ": "context" };

/** The last `count` lines of a review comment's diff hunk, which GitHub ends at the commented line, numbered on `side`. */
function quoteLines(hunk: string, side: "old" | "new", count: number): QuoteLine[] {
  const [header = "", ...body] = hunk.split("\n");
  const start = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(header);
  if (!start) return [];
  let [old, next] = [Number(start[1]), Number(start[2])];
  const lines = body.flatMap((raw): QuoteLine[] => {
    const kind = QUOTE_KINDS[raw[0]];
    if (!kind) return [];
    const number = kind === "add" ? (side === "new" ? next : null) : kind === "del" ? (side === "old" ? old : null) : side === "old" ? old : next;
    if (kind !== "add") old++;
    if (kind !== "del") next++;
    return [{ kind, number, text: raw.slice(1) }];
  });
  return lines.slice(-Math.max(1, count));
}

/** An issue comment on the PR's conversation. */
export function normalizeComment(value: unknown): PullRequestComment {
  const comment = record(value);
  const userId = comment.user ? record(comment.user).id : null;
  return {
    id: num(comment.id),
    author: login(comment.user),
    authorId: typeof userId === "number" ? userId : null,
    authorAvatarUrl: avatarUrl(comment.user),
    body: text(comment.body),
    createdAt: Date.parse(str(comment.created_at)),
    url: text(comment.html_url),
  };
}

/** The people (logins) and teams (names) a PR's review is requested from. */
export function requestedReviewers(pr: Record<string, unknown>): { users: string[]; teams: string[] } {
  return {
    users: list(pr.requested_reviewers ?? []).map(login),
    teams: list(pr.requested_teams ?? []).map((team) => text(record(team).name) || text(record(team).slug)),
  };
}

/** A submitted review, or null for a pending one: the reviewer's unsubmitted draft, which GitHub never shows to others. */
export function normalizeReview(value: unknown): PullRequestReview | null {
  const review = record(value);
  const state = REVIEW_STATES[text(review.state)];
  if (!state) return null;
  return {
    id: num(review.id),
    author: login(review.user),
    authorAvatarUrl: avatarUrl(review.user),
    state,
    submittedAt: Date.parse(text(review.submitted_at)) || 0,
    body: text(review.body),
    url: text(review.html_url),
  };
}

/** An inline review comment; GitHub nulls `line` once the head moves past it, which makes it outdated. */
export function normalizeReviewComment(value: unknown): PullRequestReviewComment {
  const comment = record(value);
  const line = [comment.line, comment.original_line].find((candidate) => typeof candidate === "number");
  const start = [comment.start_line, comment.original_start_line].find((candidate) => typeof candidate === "number");
  const count = typeof line === "number" && typeof start === "number" ? line - start + 1 : 1;
  const side = comment.side === "LEFT" ? "LEFT" : "RIGHT";
  return {
    id: num(comment.id),
    author: login(comment.user),
    authorAvatarUrl: avatarUrl(comment.user),
    body: text(comment.body),
    createdAt: Date.parse(str(comment.created_at)),
    url: text(comment.html_url),
    path: str(comment.path),
    line: typeof line === "number" ? line : null,
    side,
    outdated: typeof comment.line !== "number",
    quote: quoteLines(text(comment.diff_hunk), side === "LEFT" ? "old" : "new", count),
  };
}

/** The Guide prompt quotes each thread's first comment, cut to this many characters. */
const SETTLED_BODY_LENGTH = 500;

/**
 * An Automation's Guide read: the head GitHub has and the settled review threads whose first comment is from the
 * repository's people or an App, so a stranger's text never reaches an unattended run (docs/specs/automations.md#generate-a-pr-guide).
 */
export function trustedReviewThreads(node: unknown): { headSha: string; settled: PullRequestOverview["settledThreads"] } {
  const pullRequest = record(node);
  const threads = list(record(pullRequest.reviewThreads ?? { nodes: [] }).nodes ?? []).filter((value) => {
    const first = record(list(record(record(value).comments ?? { nodes: [] }).nodes ?? [])[0] ?? {});
    // A deleted account has no author, and a thread may come without its first comment: neither is trusted.
    const author = first.author;
    if (typeof author !== "object" || author === null) return false;
    const association = typeof first.authorAssociation === "string" ? first.authorAssociation : undefined;
    return isTrustedAuthor({ association, isBot: (author as Record<string, unknown>).__typename === "Bot" });
  });
  return { headSha: str(pullRequest.headRefOid), settled: settledThreads({ reviewThreads: { nodes: threads } }) };
}

/** Resolved or outdated review threads, from GraphQL's `reviewThreads`; anything else in the list is dropped. */
function settledThreads(node: unknown): PullRequestOverview["settledThreads"] {
  if (node === null) return [];
  const threads = record(record(node).reviewThreads ?? { nodes: [] }).nodes;
  return list(threads ?? []).flatMap((value) => {
    const thread = record(value);
    const resolved = thread.isResolved === true;
    const outdated = thread.isOutdated === true;
    if (!resolved && !outdated) return [];
    const first = record(list(record(thread.comments ?? { nodes: [] }).nodes ?? [])[0] ?? {});
    const line = [thread.line, thread.originalLine].find((candidate) => typeof candidate === "number");
    return [
      {
        path: text(thread.path),
        line: typeof line === "number" ? line : null,
        resolved,
        outdated,
        author: login(first.author),
        body: text(first.body).slice(0, SETTLED_BODY_LENGTH),
      },
    ];
  });
}

function mergeSettings(repository: Record<string, unknown>): PullRequestOverview["mergeSettings"] {
  const methods = (["merge", "squash", "rebase"] as const).filter(
    (method) => repository[{ merge: "mergeCommitAllowed", squash: "squashMergeAllowed", rebase: "rebaseMergeAllowed" }[method]] === true
  );
  return { methods, deleteBranchOnMerge: repository.deleteBranchOnMerge === true, autoMergeAllowed: repository.autoMergeAllowed === true };
}

/** A single-PR read's `auto_merge`; a method GitHub adds later reads as a merge commit. */
export function normalizeAutoMerge(pr: Record<string, unknown>): PullRequestOverview["autoMerge"] {
  if (typeof pr.auto_merge !== "object" || pr.auto_merge === null) return null;
  const { merge_method: method, enabled_by: enabledBy } = record(pr.auto_merge);
  return { method: method === "squash" || method === "rebase" ? method : "merge", enabledBy: login(enabledBy) };
}

/** A single-PR read's `mergeable`, `mergeable_state`, and `rebaseable`. */
export function normalizeMergeability(pr: Record<string, unknown>): Mergeability {
  return {
    mergeable: pr.mergeable === true ? "clean" : pr.mergeable === false ? "conflicting" : "unknown",
    mergeBlock: pr.mergeable_state === "blocked" || pr.mergeable_state === "behind" ? pr.mergeable_state : null,
    rebaseConflicts: pr.rebaseable === false,
  };
}

// GraphQL's enums as the merge status stores them; any other value reads unknown or null.
const GRAPHQL_MERGEABLE: Record<string, MergeStatus["mergeable"]> = { MERGEABLE: "clean", CONFLICTING: "conflicting" };
/** Every `mergeStateStatus` GitHub documents, and the block each means; any other state is unsettled. */
const GRAPHQL_MERGE_BLOCK: Record<string, MergeStatus["mergeBlock"]> = {
  BEHIND: "behind",
  BLOCKED: "blocked",
  CLEAN: null,
  DIRTY: null,
  DRAFT: null,
  HAS_HOOKS: null,
  UNSTABLE: null,
};
const GRAPHQL_CHECKS: Record<string, MergeStatus["checks"]> = { SUCCESS: "success", FAILURE: "failure", ERROR: "failure", PENDING: "pending", EXPECTED: "pending" };
const GRAPHQL_REVIEW: Record<string, MergeStatus["review"]> = { APPROVED: "approved", CHANGES_REQUESTED: "changes_requested", REVIEW_REQUIRED: "review_required" };

/** The batched GraphQL read's PR (`mergeStatuses.fetch`): its head and merge signals; null when GitHub answered nothing for it. */
export function normalizeMergeStatusNode(
  node: unknown
): (Pick<MergeStatus, "mergeable" | "mergeBlock" | "checks" | "review"> & { headSha: string; draft: boolean }) | null {
  if (node === null || node === undefined) return null;
  const pr = record(node);
  // Every PR has a head commit; without one the checks can't be known.
  const [head] = list(record(pr.commits).nodes);
  const rollup = record(record(head).commit).statusCheckRollup;
  const state = String(pr.mergeStateStatus);
  const settled = Object.hasOwn(GRAPHQL_MERGE_BLOCK, state);
  const mergeable = GRAPHQL_MERGEABLE[String(pr.mergeable)];
  // An unknown rollup state is still a check that hasn't passed.
  const checks = rollup ? (GRAPHQL_CHECKS[String(record(rollup).state)] ?? "pending") : null;
  return {
    headSha: str(pr.headRefOid),
    // A known conflict stands; otherwise an unsettled merge state (UNKNOWN, missing, or new) leaves mergeability unknown.
    mergeable: mergeable === "conflicting" ? mergeable : settled ? (mergeable ?? "unknown") : "unknown",
    mergeBlock: GRAPHQL_MERGE_BLOCK[state] ?? null,
    // UNSTABLE is a non-passing commit status; when the rollup doesn't say which, the checks haven't passed.
    checks: state === "UNSTABLE" && (checks === "success" || checks === null) ? "pending" : checks,
    draft: pr.isDraft === true,
    review: GRAPHQL_REVIEW[String(pr.reviewDecision)] ?? null,
  };
}

/** The check names a base branch requires: branch protection's and every ruleset's. */
export function normalizeRequiredChecks(branch: unknown, rules: unknown): string[] {
  const protection = record(record(record(branch).protection ?? {}).required_status_checks ?? {});
  const fromProtection = [...list(protection.contexts ?? []).map(str), ...list(protection.checks ?? []).map((check) => str(record(check).context))];
  const fromRulesets = list(rules ?? [])
    .map(record)
    .filter((rule) => rule.type === "required_status_checks")
    .flatMap((rule) => list(record(rule.parameters).required_status_checks ?? []).map((check) => str(record(check).context)));
  return [...new Set([...fromProtection, ...fromRulesets])];
}

/** A check's or author's name as Convoy passes it on: the PR's author may write it (a fork's workflow). */
export const NAME_MAX = 100;
const URL_MAX = 500;

/** One line of plain text from GitHub, at most `max` characters. */
export function oneLine(text: string, max: number): string {
  const flat = text.replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** A check's identity: its name, or for a long one a prefix and the name's hash, so the row stays small. */
async function checkKey(name: string): Promise<string> {
  if (name.length <= NAME_MAX) return name;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(name)));
  return `${name.slice(0, 40)}#${Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** A link only when it is one: a status's `target_url` is free text. */
export function httpUrl(url: string | null): string | null {
  return url && url.length <= URL_MAX && /^https?:\/\/\S+$/.test(url) ? url : null;
}

/** A head's checks as Convoy passes them to an agent: Convoy's own left out, `key` stable across reads, `name` one line, `url` only a link. */
export async function toCheckLines(checks: PullRequestOverview["checks"]): Promise<{ key: string; name: string; state: CheckState; url: string | null }[]> {
  return Promise.all(checks.filter((check) => !check.fromConvoy).map(async ({ name, state, url }) => ({ key: await checkKey(name), name: oneLine(name, NAME_MAX), state, url: httpUrl(url) })));
}

/** A head's check runs and commit statuses as one list. `appId` marks Convoy's own runs. */
export function normalizeChecks(appId: string, checkRuns: unknown, status: unknown): PullRequestOverview["checks"] {
  const runs = list(record(checkRuns).check_runs ?? []).map((value) => {
    const run = record(value);
    const output = typeof run.output === "object" && run.output !== null ? (run.output as Record<string, unknown>) : {};
    return {
      id: `run:${num(run.id)}`,
      name: str(run.name),
      state: checkRunState(run),
      summary: text(output.title) || label(run.conclusion) || label(run.status),
      url: text(run.html_url) || text(run.details_url) || null,
      fromConvoy: String(record(run.app ?? {}).id) === appId,
    };
  });
  const statuses = list(record(status).statuses ?? []).map((value) => {
    const entry = record(value);
    return {
      id: `status:${num(entry.id)}`,
      name: str(entry.context),
      state: statusState(str(entry.state)),
      summary: text(entry.description),
      url: text(entry.target_url) || null,
      fromConvoy: false,
    };
  });
  return [...runs, ...statuses];
}

/** GitHub's PR, commits, reviews, comments, check runs, combined status, and compare, narrowed for the Overview. `appId` marks Convoy's own runs. */
export function normalizeOverview(appId: string, raw: {
  pr: unknown;
  commits: unknown;
  reviews: unknown;
  comments: unknown;
  reviewComments: unknown;
  checkRuns: unknown;
  status: unknown;
  compare: unknown;
  /** GraphQL's PullRequest node with its `repository` and `reviewThreads`; null when unread. */
  node: unknown;
}): PullRequestOverview {
  const pr = record(raw.pr);
  return {
    headSha: str(record(pr.head).sha),
    baseRef: str(record(pr.base).ref),
    htmlUrl: str(pr.html_url),
    ...normalizeMergeability(pr),
    behindBy: raw.compare === null ? null : num(record(raw.compare).behind_by),
    mergeSettings: raw.node === null ? null : mergeSettings(record(record(raw.node).repository)),
    autoMerge: normalizeAutoMerge(pr),
    commitCount: typeof pr.commits === "number" ? pr.commits : list(raw.commits).length,
    commits: list(raw.commits).map((value) => {
      const commit = record(value);
      const detail = record(commit.commit);
      const author = typeof detail.author === "object" && detail.author !== null ? (detail.author as Record<string, unknown>) : {};
      return {
        sha: str(commit.sha),
        message: str(detail.message).split("\n")[0],
        author: commit.author ? login(commit.author) : text(author.name) || "unknown",
        committedAt: Date.parse(text(author.date)) || 0,
        url: text(commit.html_url),
      };
    }),
    checks: normalizeChecks(appId, raw.checkRuns, raw.status),
    // A pending review is the reviewer's unsubmitted draft; GitHub never shows it to others.
    reviews: list(raw.reviews).flatMap((value) => normalizeReview(value) ?? []),
    requestedReviewers: requestedReviewers(pr).users,
    requestedTeams: requestedReviewers(pr).teams,
    comments: list(raw.comments).map(normalizeComment),
    reviewComments: list(raw.reviewComments).map(normalizeReviewComment),
    settledThreads: settledThreads(raw.node),
    assignees: list(pr.assignees ?? []).map((user) => ({ login: login(user), avatarUrl: avatarUrl(user) })),
    milestone: pr.milestone ? { title: str(record(pr.milestone).title), url: text(record(pr.milestone).html_url) } : null,
  };
}

// --- Issue reader ---

/** A commit's API URL as its github.com page. */
function commitPage(apiUrl: string): string | null {
  const match = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/commits\/(\w+)$/.exec(apiUrl);
  return match ? `https://github.com/${match[1]}/commit/${match[2]}` : null;
}

/** An object field, or an empty one: timeline items are read leniently, so one odd item never fails the read. */
const field = (value: unknown, key: string): Record<string, unknown> => {
  const inner = typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
  return typeof inner === "object" && inner !== null ? (inner as Record<string, unknown>) : {};
};

type EventSubject = (item: Record<string, unknown>) => Pick<IssueEvent, "subject" | "url" | "reason">;
const labelName: EventSubject = (item) => ({ subject: text(field(item, "label").name), url: null });
const assigneeLogin: EventSubject = (item) => ({ subject: login(item.assignee), url: null });
const milestoneTitle: EventSubject = (item) => ({ subject: text(field(item, "milestone").title), url: null });

/** What each kind's `subject` and `url` hold. */
const EVENT_SUBJECTS: Record<IssueEvent["kind"], EventSubject> = {
  labeled: labelName,
  unlabeled: labelName,
  assigned: assigneeLogin,
  unassigned: assigneeLogin,
  milestoned: milestoneTitle,
  demilestoned: milestoneTitle,
  renamed: (item) => ({ subject: text(field(item, "rename").to), url: null }),
  closed: (item) => ({ subject: "", url: null, reason: item.state_reason === "not_planned" || item.state_reason === "duplicate" ? "not_planned" : "completed" }),
  reopened: () => ({ subject: "", url: null }),
  "cross-referenced": (item) => {
    const source = field(field(item, "source"), "issue");
    return { subject: `${text(source.title)} #${typeof source.number === "number" ? source.number : ""}`, url: text(source.html_url) || null };
  },
  referenced: (item) => ({ subject: text(item.commit_id).slice(0, 7), url: commitPage(text(item.commit_url)) }),
};

/** GitHub's issue and its timeline, whose `commented` items are the comments, narrowed for the reader; null when the number is a PR. */
export function normalizeIssueOverview(raw: { issue: unknown; timeline: unknown }): IssueOverview | null {
  const issue = normalizeIssue(raw.issue);
  if (!issue) return null;
  const detail = record(raw.issue);
  const items = list(raw.timeline).map(record);
  const events = items.flatMap((item, index): IssueEvent[] => {
    const kind = text(item.event);
    if (!ISSUE_EVENT_KINDS.has(kind)) return [];
    const known = kind as IssueEvent["kind"];
    // Cross-references carry no id.
    const id = typeof item.id === "number" || typeof item.id === "string" ? `${item.id}` : `${known}:${index}`;
    return [{ id, kind: known, actor: login(item.actor), at: Date.parse(text(item.created_at)) || 0, ...EVENT_SUBJECTS[known](item) }];
  });
  return {
    issue,
    body: text(detail.body),
    milestone: detail.milestone ? { title: str(record(detail.milestone).title), url: text(record(detail.milestone).html_url) } : null,
    comments: items.filter((item) => item.event === "commented").map(normalizeComment),
    events,
  };
}
