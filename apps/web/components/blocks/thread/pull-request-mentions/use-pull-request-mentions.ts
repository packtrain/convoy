"use client";

import { useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { usePullRequestSearch } from "@/components/blocks/integrations";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { matchesPullRequestQuery, type PullRequestMention } from "@/lib/threads/pull-request-mentions";

export interface PullRequestMentionItem extends PullRequestMention {
  id: string;
  repositoryId: Id<"integrationRepositories">;
  title: string;
  state: Doc<"integrationPullRequests">["state"];
  draft: boolean;
  /** Stored open PR, or a live GitHub search hit listed under "GitHub" (OS-2770). */
  source: "stored" | "github";
}

export type PullRequestMentions = ReturnType<typeof usePullRequestMentions>;

/** The menu reads one page; older PRs come with the GitHub search fallback. */
const MENU_PAGE_SIZE = 30;
/** Fewer stored hits than this for a text query searches GitHub. */
const ENOUGH_LOCAL_HITS = 5;

/**
 * The project's open PRs for the composer's `#` menu, subscribed only while the
 * composer reports a `#` query. `repos` (shared with PullRequestLink) rebuilds pills from text.
 */
export function usePullRequestMentions(projectId: Id<"projects"> | undefined, organizationId: Id<"organizations">) {
  const [query, setQuery] = useState<string | null>(null);
  const targets = useQuery(api.integrations.github.core.listLinkTargets, projectId ? { organizationId } : "skip");
  const list = useQuery(
    api.integrations.github.pullRequests.list,
    projectId && query !== null
      ? { projectId, tab: "open", sort: "updated", order: "desc", paginationOpts: { numItems: MENU_PAGE_SIZE, cursor: null } }
      : "skip"
  );
  const repos = useMemo(() => targets ?? [], [targets]);
  const byId = useMemo(() => new Map(repos.map((repo) => [repo.repositoryId, repo])), [repos]);
  const all = useMemo(
    () =>
      (list?.page ?? []).flatMap((pr): PullRequestMentionItem[] => {
        const repo = byId.get(pr.repositoryId);
        return repo ? [{ id: pr._id, repositoryId: pr.repositoryId, owner: repo.owner, name: repo.name, number: pr.number, title: pr.title, state: pr.state, draft: pr.draft, source: "stored" }] : [];
      }),
    [list, byId]
  );
  // An exact number leads, so Enter on `#1` picks #1 over #12.
  const local = useMemo(
    () =>
      query === null
        ? []
        : all.filter((pr) => matchesPullRequestQuery(pr, query)).sort((a, b) => Number(String(b.number) === query) - Number(String(a.number) === query)),
    [all, query]
  );
  // Search only a text query, once the stored page has loaded and gives too few hits.
  const searchQuery = query && list && repos.length > 0 && !/^\d+$/.test(query) && local.length < ENOUGH_LOCAL_HITS ? query : "";
  const search = usePullRequestSearch(projectId, searchQuery, { sort: "updated", order: "desc" });
  // The menu reads page 1 only, so while loading the hits are the last query's or none.
  const settled = search.active && !search.loading;
  const githubItems = useMemo(() => {
    if (!settled) return [];
    const listed = new Set(local.map((pr) => `${pr.repositoryId}#${pr.number}`));
    return search.results.flatMap((hit): PullRequestMentionItem[] => {
      const repo = byId.get(hit.repositoryId);
      const id = `${hit.repositoryId}#${hit.number}`;
      return repo && !listed.has(id) ? [{ id, repositoryId: hit.repositoryId, owner: repo.owner, name: repo.name, number: hit.number, title: hit.title, state: hit.state, draft: hit.draft, source: "github" }] : [];
    });
  }, [settled, search.results, local, byId]);
  const items = useMemo(() => [...local, ...githubItems], [local, githubItems]);
  const failure = settled ? (search.error ?? search.failures[0]?.message ?? null) : null;
  /** One muted row under the results: the search is pending or failed. */
  const note = search.active && search.loading ? "Searching GitHub…" : failure;
  // Open with rows, a failure, or a pending search over stored PRs; a `#hashtag` that matches nothing stays plain text.
  const isAvailable = items.length > 0 || failure !== null || (all.length > 0 && note !== null);
  return useMemo(() => ({ items, note, repos, projectId, isAvailable, setQuery }), [items, note, repos, projectId, isAvailable]);
}
