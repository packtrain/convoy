import { useEffect, useRef, useState } from "react";
import { useMutation, usePaginatedQuery, type UsePaginatedQueryResult } from "convex/react";
import { format } from "date-fns";
import type { FunctionArgs } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { MERGE_STATUS_LEASE_MS, MERGE_STATUS_REQUEST_MAX } from "@/convex/lib/contracts/github";
import type { PullRequestSummary } from "./types";
import type { IntegrationStatus } from "./use-integration-status";

type ListOptions = Omit<FunctionArgs<typeof api.integrations.github.pullRequests.list>, "projectId" | "paginationOpts">;
type Connection = IntegrationStatus["connections"][number];
type History = Connection["repository"]["history"];

export const PAGE_SIZE = 30;

/**
 * Newest-updated order shows a true prefix of closed history; any other
 * order shows only the imported window, so say how far back it reaches.
 */
export function coverageNotice(
  coveredSince: number | null,
  { sort, order }: Pick<ListOptions, "sort" | "order">,
  noun: "pull requests" | "issues" = "pull requests"
): string | null {
  if (coveredSince === null || (sort === "updated" && order === "desc")) return null;
  return `Showing closed ${noun} updated since ${format(coveredSince, "MMM d, yyyy")}. Load more to go further back.`;
}

/** Stored PRs for one tab, with Closed's history paging. */
export function usePullRequestList(projectId: Id<"projects">, options: ListOptions, scope: Connection[]) {
  const list = usePaginatedQuery(api.integrations.github.pullRequests.list, { projectId, ...options }, { initialNumItems: PAGE_SIZE });
  const paging = useClosedHistory(list, {
    projectId,
    repositoryId: options.repositoryId,
    closed: options.tab === "closed",
    histories: scope.map((connection) => ({ repositoryId: connection.repositoryId, history: connection.repository.history, failed: connection.repository.syncStatus === "error" })),
    loadHistory: api.integrations.github.pullRequests.loadHistory,
    key: JSON.stringify(options),
    // A You filter's page can end short at its row cap, so chasing 30 matches could read the whole history.
    filtered: Boolean(options.author || options.assignee),
  });
  return { results: list.results, status: list.status, ...paging };
}

/**
 * A stored list's Closed tab imports history: the newest page when shown, and
 * the next one when Load more runs past the stored rows. Shared by PRs and issues.
 */
export function useClosedHistory(
  { results, status, loadMore }: Pick<UsePaginatedQueryResult<unknown>, "results" | "status" | "loadMore">,
  {
    projectId,
    repositoryId,
    closed,
    histories,
    loadHistory,
    key,
    filtered = false,
  }: {
    projectId: Id<"projects">;
    repositoryId: string | undefined;
    closed: boolean;
    /** One per repository in scope. */
    histories: { repositoryId: string; history: History; failed: boolean }[];
    loadHistory: typeof api.integrations.github.pullRequests.loadHistory | typeof api.integrations.github.issues.loadHistory;
    /** Changes with the list's arguments, resetting how many rows the member asked for. */
    key: string;
    filtered?: boolean;
  }
) {
  const requestHistory = useMutation(loadHistory);
  const complete = histories.every(({ history }) => history.complete);
  const importing = histories.some(({ history }) => history.loading);
  // Rows updated before the least-covered repository's bound wait for Load more, as in the list query.
  const bounds = histories.filter(({ history }) => !history.complete).map(({ history }) => history.coveredThrough);
  const coveredSince = closed && bounds.length && bounds.every((bound) => bound !== undefined) ? Math.max(...bounds) : null;
  // A repository connected while Closed is shown needs its first page too.
  const scopeKey = histories.map((entry) => entry.repositoryId).join();
  // Rows the member asked to see; reset when the list changes.
  const [wanted, setWanted] = useState({ key, rows: 0 });
  const target = wanted.key === key ? wanted.rows : 0;

  useEffect(() => {
    if (closed) void requestHistory({ projectId, repositoryId, more: false });
  }, [closed, requestHistory, projectId, repositoryId, scopeKey]);
  // A filtered list reads one page per click, matches or not; this is the click it last read for.
  const pagedFor = useRef<typeof wanted | null>(null);
  // A history page lands as more stored rows past the last loaded page; page them in.
  useEffect(() => {
    if (status !== "CanLoadMore" || results.length >= target) return;
    if (filtered) {
      if (pagedFor.current === wanted) return;
      pagedFor.current = wanted;
    }
    loadMore(PAGE_SIZE);
  }, [filtered, loadMore, results.length, status, target, wanted]);

  const exhausted = status === "Exhausted";
  return {
    /** History has a page Convoy has not imported, so the list has a Load more even with every stored row in. */
    hasMore: status === "CanLoadMore" || (closed && exhausted && !complete),
    isLoadingMore: status === "LoadingMore" || (results.length < target && importing),
    /** Closed history is on its way, so an empty Closed list is not yet empty. */
    importing: closed && (importing || histories.some(({ history, failed }) => !history.started && !failed)),
    /** Closed shows only rows updated since this until every history page is in; null once it reaches the start. */
    coveredSince,
    loadMore: () => {
      if (filtered && status === "CanLoadMore") return loadMore(PAGE_SIZE);
      setWanted({ key, rows: results.length + (filtered ? 1 : PAGE_SIZE) });
      if (closed && exhausted && !complete) void requestHistory({ projectId, repositoryId, more: true });
    },
  };
}

/**
 * Asks for the merge status of the loaded open rows that are missing or expired, in batches, and
 * wakes for the next one due. The server skips rows another viewer just asked for.
 */
export function useMergeStatusRefresh(projectId: Id<"projects">, rows: PullRequestSummary[]) {
  const request = useMutation(api.integrations.github.mergeStatuses.request);
  // When this viewer last asked for each row and for which due time, so a read in flight isn't asked for again.
  const asked = useRef(new Map<string, { at: number; dueAt: number }>());
  const [wake, setWake] = useState(0);
  useEffect(() => {
    const now = Date.now();
    const nextAsk = ({ _id, mergeStatusDueAt: dueAt }: PullRequestSummary) => {
      if (dueAt === undefined) return Infinity;
      const last = asked.current.get(_id);
      // A stored read moves the due time, so the next ask needn't wait out the lease.
      return last?.dueAt === dueAt ? Math.max(dueAt, last.at + MERGE_STATUS_LEASE_MS) : dueAt;
    };
    const due = rows.filter((row) => nextAsk(row) <= now);
    for (const row of due) asked.current.set(row._id, { at: now, dueAt: row.mergeStatusDueAt! });
    for (let index = 0; index < due.length; index += MERGE_STATUS_REQUEST_MAX) {
      // A failed ask is asked again once its lease runs out.
      void request({ projectId, pullRequestIds: due.slice(index, index + MERGE_STATUS_REQUEST_MAX).map((row) => row._id) }).catch(() => undefined);
    }
    const next = Math.min(...rows.map(nextAsk));
    if (next === Infinity) return;
    const timer = setTimeout(() => setWake((count) => count + 1), Math.max(next - now, 1000));
    return () => clearTimeout(timer);
  }, [projectId, request, rows, wake]);
}
