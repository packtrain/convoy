"use client";

import { useAction } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useGithubSearch } from "./use-github-search";

type PullRequestSearchAction = typeof api.integrations.github.pullRequests.search;
export type PullRequestSearchHit = FunctionReturnType<PullRequestSearchAction>["pullRequests"][number];

/** Live GitHub PR search (`useGithubSearch`). */
export function usePullRequestSearch(
  projectId: Id<"projects"> | undefined,
  query: string,
  {
    repositoryId,
    sort,
    order,
    author,
    assignee,
    viewer,
  }: Omit<FunctionArgs<PullRequestSearchAction>, "projectId" | "query" | "page"> & {
    /** The Linked GitHub user ID behind You; another one starts the search over. */
    viewer?: number;
  }
) {
  const search = useAction(api.integrations.github.pullRequests.search);
  return useGithubSearch({
    request: (base) => search({ ...base, repositoryId, sort, order, author, assignee }),
    hitsOf: (page) => page.pullRequests,
    projectId,
    query,
    sort,
    order,
    filtersKey: JSON.stringify([repositoryId, sort, order, author, assignee, author || assignee ? viewer : null]),
  });
}
