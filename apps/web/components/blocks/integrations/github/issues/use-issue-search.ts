"use client";

import { useAction } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useGithubSearch } from "../use-github-search";

type IssueSearchAction = typeof api.integrations.github.issues.search;
export type IssueSearchHit = FunctionReturnType<IssueSearchAction>["issues"][number];

/** Live GitHub issue search in every state (`useGithubSearch`); nothing is stored (docs/specs/github-issues.md#storage). */
export function useIssueSearch(
  projectId: Id<"projects"> | undefined,
  query: string,
  {
    repositoryId,
    sort,
    order,
    involves,
    labels,
    viewer,
  }: Omit<FunctionArgs<IssueSearchAction>, "projectId" | "query" | "page"> & {
    /** The Linked GitHub user ID behind Involves; another one starts the search over. */
    viewer?: number;
  }
) {
  const search = useAction(api.integrations.github.issues.search);
  return useGithubSearch({
    request: (base) => search({ ...base, repositoryId, sort, order, involves, labels }),
    hitsOf: (page) => page.issues,
    projectId,
    query,
    sort,
    order,
    filtersKey: JSON.stringify([repositoryId, sort, order, involves, labels, involves ? viewer : null]),
  });
}
