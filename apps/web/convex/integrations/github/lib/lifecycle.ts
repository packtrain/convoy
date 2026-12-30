import type { Doc, Id } from "../../../_generated/dataModel";
import type { MutationCtx } from "../../../_generated/server";
import { internal } from "../../../_generated/api";
import { BACK_LINK_LABEL_NAME, TRIGGER_EVENT_FRESH_MS, WATCH_EVALUATION_DELAY_MS, WATCH_EVALUATION_STALE_MS } from "./constants";
import type { AppEvent } from "../../../lib/contracts/appEvents";
import { getStalestOpenPullRequest } from "./integrationPullRequestsRepo";
import { HISTORIES, findRepositoryByIdentity, getRepositoryById, historyFloor, listHistoryFloor, updateRepositorySync, type HistoryKind } from "./integrationRepositoriesRepo";
import { setLinkedPullRequest, setTrackedTask } from "./integrationIssuesRepo";
import { listLinksForPullRequest } from "./integrationIssuePullRequestsRepo";
import { isSameLinkedPullRequest, toLinkedPullRequest, type IssueState, type LinkedPullRequest, type NormalizedIssue, type NormalizedPullRequest } from "../../../lib/contracts/github";
import { deleteTrackedIssue, getTrackedIssue, insertTrackedIssue, listTrackedIssuesForTask } from "./integrationTrackedIssuesRepo";
import { deactivateRepositoryLink, getActiveRepositoryLinkForRepository } from "./integrationRepositoryLinksRepo";
import { getThreadById, setThreadPullRequestWatch } from "../../../cli/threads/lib/cliThreadsRepo";
import { deleteWatch, listWatchesForProjectRepository, patchWatch } from "./integrationPullRequestWatchesRepo";

/** A reconciliation pass reads PRs updated since this far before its start time, for clock skew between GitHub and Convoy. */
export const RECONCILE_MARGIN_MS = 5 * 60_000;

/**
 * The Trigger event this write is, if any (docs/specs/automations.md#github-transitions): opened when first stored
 * open and not a draft, or a stored draft marked ready; merged or closed when a stored open row becomes so, unless
 * it closed as a draft. Only a fresh one.
 */
export function pullRequestEvent(
  write: { id: Id<"integrationPullRequests">; previous: LinkedPullRequest | null },
  incoming: NormalizedPullRequest,
  projectId: Id<"projects">,
  now: number
): AppEvent | null {
  const { previous } = write;
  const subject = { kind: "pull_request" as const, id: write.id };
  if (incoming.state === "open") {
    if (incoming.draft) return null;
    // A draft marked ready opened when it was last updated.
    const openedAt = previous === null ? incoming.providerCreatedAt : previous.state === "open" && previous.draft ? incoming.providerUpdatedAt : null;
    if (openedAt === null || now - openedAt > TRIGGER_EVENT_FRESH_MS) return null;
    return { type: "pull_request.opened", projectId, subject, key: `pull_request.opened:${write.id}`, payload: {} };
  }
  // GitHub never merges a draft, and one closed as a draft never opened; a row first seen finished is no event either.
  if (previous?.state !== "open" || incoming.draft || now - incoming.providerUpdatedAt > TRIGGER_EVENT_FRESH_MS) return null;
  return { type: incoming.state === "merged" ? "pull_request.merged" : "pull_request.closed", projectId, subject, payload: {} };
}

/**
 * The Trigger events this issue write is (docs/specs/automations.md#github-transitions): opened when first stored
 * open, closed when a stored open row closes, and labeled once per label a stored row gained. Only fresh ones.
 */
export function issueEvents(
  write: { id: Id<"integrationIssues">; previousState: IssueState | null; previousLabels: readonly string[] },
  incoming: NormalizedIssue,
  projectId: Id<"projects">,
  now: number
): AppEvent[] {
  const subject = { kind: "issue" as const, id: write.id };
  if (write.previousState === null) {
    const fresh = incoming.state === "open" && now - incoming.providerCreatedAt <= TRIGGER_EVENT_FRESH_MS;
    return fresh ? [{ type: "issue.opened", projectId, subject, key: `issue.opened:${write.id}`, payload: {} }] : [];
  }
  if (now - incoming.providerUpdatedAt > TRIGGER_EVENT_FRESH_MS) return [];
  const labeled = labeledEvents(write.id, write.previousLabels, incoming.labels, projectId);
  const closed: AppEvent[] = write.previousState === "open" && incoming.state !== "open" ? [{ type: "issue.closed", projectId, subject, payload: {} }] : [];
  return [...labeled, ...closed];
}

/** One `issue.labeled` per label the sync's last read lacked. The back-link label is Convoy's own and emits none. */
function labeledEvents(id: Id<"integrationIssues">, previousLabels: readonly string[], labels: readonly { name: string }[], projectId: Id<"projects">): AppEvent[] {
  const had = new Set([...previousLabels, BACK_LINK_LABEL_NAME].map((name) => name.toLowerCase()));
  return labels
    .filter((label) => !had.has(label.name.toLowerCase()))
    .map((label) => ({ type: "issue.labeled", projectId, subject: { kind: "issue", id }, payload: { label: label.name } }));
}

/**
 * Start a reconciliation pass under `link`: PRs changed since the last pass,
 * then every open PR. A new pass supersedes a running one.
 */
export async function startReconcile(
  ctx: MutationCtx,
  repository: Doc<"integrationRepositories">,
  link: Doc<"integrationRepositoryLinks">
): Promise<void> {
  const startedAt = Date.now();
  // Never reconciled: a close of any stored open PR updated it after its stored time, so start at the stalest.
  const since =
    (repository.reconciledAt ?? (await getStalestOpenPullRequest(ctx, repository._id))?.providerUpdatedAt ?? startedAt) -
    RECONCILE_MARGIN_MS;
  await updateRepositorySync(ctx, repository._id, { reconcileStartedAt: startedAt });
  await ctx.scheduler.runAfter(0, internal.integrations.github.sync.syncRepository, {
    repositoryId: repository._id,
    repositoryLinkId: link._id,
    generation: link.generation,
    target: { kind: "reconcile", phase: "changed", page: 1, since, startedAt },
  });
}

/** A history request older than this died without releasing itself; the next one replaces it. */
const HISTORY_REQUEST_STALE_MS = 15 * 60 * 1000;

/**
 * Import closed history: the newest page of every repository in scope that
 * has none, and with `more`, the next page of those holding the list back.
 * One page per repository per call; a page already on its way is not asked for again.
 */
export async function requestHistory(
  ctx: MutationCtx,
  scoped: { link: Doc<"integrationRepositoryLinks">; repository: Doc<"integrationRepositories"> }[],
  kind: HistoryKind,
  more: boolean
): Promise<void> {
  const floor = listHistoryFloor(scoped.map(({ repository }) => repository), kind);
  const now = Date.now();
  for (const { link, repository } of scoped) {
    const own = historyFloor(repository, kind);
    const wanted = own === Infinity || (more && own === floor && own !== -Infinity);
    const request = HISTORIES[kind].request(repository);
    const pending = request !== undefined && now - request.requestedAt < HISTORY_REQUEST_STALE_MS;
    if (!wanted || pending) continue;
    const page = HISTORIES[kind].progress(repository)?.nextPage ?? 1;
    await updateRepositorySync(ctx, repository._id, HISTORIES[kind].setRequest({ page, requestedAt: now }));
    await ctx.scheduler.runAfter(0, internal.integrations.github.sync.syncRepository, {
      repositoryId: repository._id,
      repositoryLinkId: link._id,
      generation: link.generation,
      target: { kind, page, requestedAt: now },
    });
  }
}

/** Hide the link's content, obsolete its jobs, and schedule the retention purge. */
export async function disconnectLink(ctx: MutationCtx, link: Doc<"integrationRepositoryLinks">, error?: string) {
  const { generation, deleteAfter } = await deactivateRepositoryLink(ctx, link, error);
  for (const watch of await listWatchesForProjectRepository(ctx, link.projectId, link.repositoryId)) await endWatch(ctx, watch);
  await ctx.scheduler.runAt(deleteAfter, internal.integrations.github.core.purge, { repositoryLinkId: link._id, generation });
  // An unfinished import dies with this link's generation; another project's link resumes it.
  const repository = await getRepositoryById(ctx, link.repositoryId);
  const heir = await getActiveRepositoryLinkForRepository(ctx, link.repositoryId);
  if (repository?.importPage !== undefined && heir) {
    await ctx.scheduler.runAfter(0, internal.integrations.github.sync.syncRepository, {
      repositoryId: repository._id,
      repositoryLinkId: heir._id,
      generation: heir.generation,
      target: { kind: "import", page: repository.importPage },
    });
  }
}

/** Ends a watch; its thread no longer shows as watched, or counts as Running for the PR's checks. */
export async function endWatch(ctx: MutationCtx, watch: Doc<"integrationPullRequestWatches">): Promise<void> {
  await deleteWatch(ctx, watch._id);
  const thread = await getThreadById(ctx, watch.threadId);
  if (thread) await setThreadPullRequestWatch(ctx, thread, null);
}

/** A push: the new head's checks are about to run, so the threads count as Running until an evaluation reads them. */
export async function markWatchesPushed(ctx: MutationCtx, watches: Doc<"integrationPullRequestWatches">[]): Promise<void> {
  for (const watch of watches) {
    const thread = await getThreadById(ctx, watch.threadId);
    if (thread) await setThreadPullRequestWatch(ctx, thread, { checksRunning: true });
  }
}

/** Schedule the watch's one evaluation at `at`; `at` is its token, so an earlier one still running is dropped. `idle` is the cron's. */
export async function scheduleWatchEvaluation(
  ctx: MutationCtx,
  watchId: Id<"integrationPullRequestWatches">,
  at: number,
  idle?: true
): Promise<void> {
  await patchWatch(ctx, watchId, { evaluateAt: at, eventDuringRead: undefined });
  await ctx.scheduler.runAt(at, internal.integrations.github.pullRequestWatches.evaluate, { watchId, evaluateAt: at, idle });
}

/**
 * Schedule an evaluation of each watch, unless one is on its way: an event
 * while it waits is covered by its read, and one during its read gets a follow-up.
 */
export async function scheduleWatchEvaluations(ctx: MutationCtx, watches: Doc<"integrationPullRequestWatches">[]): Promise<void> {
  const now = Date.now();
  const seen = new Set<string>();
  for (const watch of watches) {
    if (seen.has(watch._id)) continue;
    seen.add(watch._id);
    if (watch.evaluateAt !== undefined && watch.evaluateAt > now - WATCH_EVALUATION_STALE_MS) {
      if (watch.evaluateAt <= now && !watch.eventDuringRead) await patchWatch(ctx, watch._id, { eventDuringRead: true });
      continue;
    }
    await scheduleWatchEvaluation(ctx, watch._id, now + WATCH_EVALUATION_DELAY_MS);
  }
}

/** Links an issue to a task, on the stored row too; one task per issue per project, so a second link throws (docs/specs/github-issues.md#tracked-issues). */
export async function trackIssue(
  ctx: MutationCtx,
  repository: Doc<"integrationRepositories">,
  link: { projectId: Id<"projects">; number: number; title: string; url: string },
  task: { taskId: Id<"tasks">; refNumber: number }
): Promise<void> {
  const { organizationId, provider, host, providerRepositoryId, owner, name } = repository;
  if (await getTrackedIssue(ctx, link.projectId, repository, link.number)) throw new Error("The workspace already tracks this issue");
  await insertTrackedIssue(ctx, { organizationId, provider, host, providerRepositoryId, ...link, repository: `${owner}/${name}`, taskId: task.taskId });
  await setTrackedTask(ctx, repository._id, link.number, task.taskId, { projectId: link.projectId, taskId: task.taskId, refNumber: task.refNumber });
}

/** Unlinks one Tracked issue, on its stored row too when the repository still has one. */
export async function untrackIssue(ctx: MutationCtx, repository: Doc<"integrationRepositories"> | null, tracked: Doc<"integrationTrackedIssues">): Promise<void> {
  await deleteTrackedIssue(ctx, tracked._id);
  if (repository) await setTrackedTask(ctx, repository._id, tracked.number, tracked.taskId, null);
}

/** Unlinks every issue the task tracks, on their stored rows too. */
export async function untrackTask(ctx: MutationCtx, taskId: Id<"tasks">): Promise<void> {
  for (const tracked of await listTrackedIssuesForTask(ctx, taskId)) await untrackIssue(ctx, await findRepositoryByIdentity(ctx, tracked), tracked);
}

/**
 * A PR sync write updates the snapshot on the issue rows it's linked to, when its title or state changed,
 * or it was stored for the first time (a link can come first, from GitHub's copy).
 */
export async function refreshLinkedIssues(
  ctx: MutationCtx,
  repositoryId: Id<"integrationRepositories">,
  previous: LinkedPullRequest | null,
  pullRequest: NormalizedPullRequest
): Promise<void> {
  const current = toLinkedPullRequest(pullRequest);
  if (previous && isSameLinkedPullRequest(previous, current)) return;
  for (const link of await listLinksForPullRequest(ctx, repositoryId, current.number)) {
    await setLinkedPullRequest(ctx, repositoryId, link.issueNumber, current);
  }
}
