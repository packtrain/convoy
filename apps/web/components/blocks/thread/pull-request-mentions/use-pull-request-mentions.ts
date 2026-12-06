"use client";

import { useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { matchesPullRequestQuery, type PullRequestMention } from "@/lib/threads/pull-request-mentions";

export interface PullRequestMentionItem extends PullRequestMention {
  id: string;
  title: string;
  state: Doc<"integrationPullRequests">["state"];
  draft: boolean;
}

export type PullRequestMentions = ReturnType<typeof usePullRequestMentions>;

/** The menu reads one page; older PRs come with the GitHub search fallback (OS-2770). */
const MENU_PAGE_SIZE = 30;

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
  const all = useMemo(() => {
    const byId = new Map(repos.map((repo) => [repo.repositoryId, repo]));
    return (list?.page ?? []).flatMap((pr): PullRequestMentionItem[] => {
      const repo = byId.get(pr.repositoryId);
      return repo ? [{ id: pr._id, owner: repo.owner, name: repo.name, number: pr.number, title: pr.title, state: pr.state, draft: pr.draft }] : [];
    });
  }, [list, repos]);
  const items = useMemo(() => (query === null ? [] : all.filter((pr) => matchesPullRequestQuery(pr, query))), [all, query]);
  // No connected repository, or none with an open PR: `#` stays plain text.
  return useMemo(() => ({ items, repos, projectId, isAvailable: all.length > 0, setQuery }), [all.length, items, repos, projectId]);
}
