"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import { useDebounce } from "@/hooks/react/use-debounce";
import { getErrorMessage } from "@/lib/errors";

const DEBOUNCE_MS = 300;

type SearchPage = { hasMore: boolean; incomplete: boolean; omittedRepositories: number; failures: { repositories: string[]; message: string }[] };
type SearchHit = { repositoryId: string; number: number; providerCreatedAt: number; providerUpdatedAt: number };
type SearchRequest<Page> = (base: { projectId: Id<"projects">; query: string; page: number }) => Promise<Page>;

/** Live GitHub search, one-shot per page and never stored; shared by PRs and issues. */
export function useGithubSearch<Page extends SearchPage, Hit extends SearchHit>({
  request,
  hitsOf,
  projectId,
  query,
  sort,
  order,
  filtersKey,
}: {
  /** Calls the search action with `base` and the caller's own filters. */
  request: SearchRequest<Page>;
  hitsOf: (page: Page) => Hit[];
  projectId: Id<"projects"> | undefined;
  query: string;
  sort: "updated" | "created";
  order: "asc" | "desc";
  /** Every filter `request` adds, serialized; another one starts the search over. */
  filtersKey: string;
}) {
  const trimmed = query.trim();
  const debounced = useDebounce(trimmed, DEBOUNCE_MS);
  const key = JSON.stringify([projectId, debounced, filtersKey]);
  // `filtersKey` names what `request` sends, so the effect re-runs on the key, not on the callback.
  const latest = useRef(request);
  useLayoutEffect(() => {
    latest.current = request;
  });
  // One state per search, so coming back to a query starts it over. `attempt` makes Retry of
  // the same page a new request; `settled` is the attempt answered last.
  const [state, setState] = useState<SearchState<Page>>(() => freshSearch(key));
  const current = state.key === key ? state : freshSearch<Page>(key);
  const { page, attempt } = current;

  useEffect(() => {
    if (!debounced || !projectId) return;
    let live = true;
    const settle = (change: (previous: SearchState<Page>) => Partial<SearchState<Page>>) =>
      live &&
      setState((previous) => {
        const base = previous.key === key ? previous : freshSearch<Page>(key);
        return { ...base, ...change(base), settled: attempt };
      });
    latest.current({ projectId, query: debounced, page }).then(
      (result) => settle((base) => ({ pages: [...base.pages.slice(0, page - 1), result], error: null })),
      (error: unknown) => settle(() => ({ error: getErrorMessage(error, "Search failed") }))
    );
    return () => {
      live = false;
    };
  }, [attempt, debounced, key, page, projectId]);

  const loaded = current.pages;
  // GitHub's pages can shift between requests, so a hit may come back twice. Each page merges
  // several requests, so later pages can hold newer hits: sort everything loaded.
  const seen = new Set<string>();
  const field = sort === "created" ? "providerCreatedAt" : "providerUpdatedAt";
  const results = loaded
    .flatMap((result) => hitsOf(result))
    .filter((hit) => {
      const id = `${hit.repositoryId}#${hit.number}`;
      return !seen.has(id) && Boolean(seen.add(id));
    })
    .sort((a, b) => (order === "desc" ? b[field] - a[field] : a[field] - b[field]));
  const last = loaded.at(-1);
  const failures = last?.failures ?? [];
  // A page where a repository failed is asked for again rather than passed.
  const retryable = current.error !== null || failures.length > 0;
  return {
    active: trimmed !== "",
    /** The typed query or the last request has no answer yet. */
    loading: trimmed !== "" && (trimmed !== debounced || current.settled !== attempt),
    results,
    hasMore: !retryable && last?.hasMore === true,
    incomplete: loaded.some((result) => result.incomplete),
    omittedRepositories: last?.omittedRepositories ?? 0,
    failures,
    error: current.error,
    /** The request or a repository in it failed; `loadMore` asks for that page again. */
    retryable,
    loadMore: () => setState({ ...current, page: retryable ? page : loaded.length + 1, attempt: attempt + 1 }),
  };
}

/** What a search's partial or failed answer says, one line each. */
export function searchNotices(search: Pick<ReturnType<typeof useGithubSearch>, "failures" | "omittedRepositories" | "incomplete">): string[] {
  return [
    ...search.failures.map((failure) => `${failure.repositories.join(", ")}: ${failure.message}`),
    ...(search.omittedRepositories ? [`${search.omittedRepositories} more repositories weren't searched. Filter by repository to search them.`] : []),
    ...(search.incomplete ? ["GitHub returned partial results. Filter by repository or add words to narrow the search."] : []),
  ];
}

type SearchState<Page> = { key: string; page: number; attempt: number; pages: Page[]; error: string | null; settled: number | null };

function freshSearch<Page>(key: string): SearchState<Page> {
  return { key, page: 1, attempt: 0, pages: [], error: null, settled: null };
}
