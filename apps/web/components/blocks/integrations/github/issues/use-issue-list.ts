"use client";

import { usePaginatedQuery } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { IntegrationStatus } from "../use-integration-status";
import { PAGE_SIZE, useClosedHistory } from "../use-pull-request-list";
import { UNSEARCHABLE_LABEL } from "@/convex/lib/contracts/github";
import { searchNotices } from "../use-github-search";
import { useIssueSearch } from "./use-issue-search";

type Connection = IntegrationStatus["connections"][number];

/** The Issues page's filters, kept while the reader is open; the browser pane lists with them too. */
export type IssueFilters = Omit<FunctionArgs<typeof api.integrations.github.issues.list>, "projectId" | "paginationOpts">;

export const DEFAULT_ISSUE_FILTERS: IssueFilters = { tab: "open", sort: "updated", order: "desc" };

/** The Involves filter's choices. */
export const INVOLVES = { all: "Everyone", author: "Opened by you", assignee: "Assigned to you" } as const;

export type LabelOption = { name: string; color: string };

/** The labels menu's choices: the picked ones and the shown rows' labels, by name. */
// ponytail: only the shown rows' labels; list the repositories' labels from GitHub if that falls short.
export function issueLabelOptions(selected: string[], rows: { labels: LabelOption[] }[]): LabelOption[] {
  return [
    ...new Map([
      ...selected.map((name) => [name.toLowerCase(), { name, color: "" }] as const),
      ...rows.flatMap((issue) => issue.labels.map((label) => [label.name.toLowerCase(), label] as const)),
    ]).values(),
  ].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * What the list and the reader's pane show for the page's filters: the stored tab and the live search.
 * A repository filter naming one disconnected meanwhile falls back to all.
 */
export function useIssueResults(projectId: Id<"projects">, active: Connection[], filters: IssueFilters, query: string, you: number | undefined, pages = 1) {
  const repository = active.find((connection) => connection.repositoryId === filters.repositoryId);
  const scope = repository ? [repository] : active;
  const resolved = { ...filters, repositoryId: repository?.repositoryId };
  const { tab, ...searchFilters } = resolved;
  const list = useIssueList(projectId, resolved, scope, pages);
  const search = useIssueSearch(projectId, query, { ...searchFilters, viewer: you });
  return {
    repository,
    scope,
    /** The filters as applied, the key a selection belongs to. */
    resolved,
    tab,
    /** Repository, Involves or labels narrow what's listed. */
    narrowed: Boolean(repository || filters.involves || filters.labels?.length),
    list,
    search,
    /** What the search's answer says, and each picked label it had to leave out. */
    searchNotices: [
      ...searchNotices(search),
      ...(filters.labels ?? []).filter((name) => UNSEARCHABLE_LABEL.test(name)).map((name) => `Search can't filter by the label ${name}, so it's left out.`),
    ],
  };
}

/**
 * Stored issues for one tab and filter set, with Closed's history paging. `scope` is the connections the filter covers.
 * `pages` sizes the first page only, so a restored `?page=` loads that deep at once.
 */
export function useIssueList(projectId: Id<"projects">, filters: IssueFilters, scope: Connection[], pages = 1) {
  const list = usePaginatedQuery(api.integrations.github.issues.list, { projectId, ...filters }, { initialNumItems: PAGE_SIZE * pages });
  const paging = useClosedHistory(list, {
    projectId,
    repositoryId: filters.repositoryId,
    closed: filters.tab === "closed",
    histories: scope.map((connection) => ({
      repositoryId: connection.repositoryId,
      history: connection.repository.issues.history,
      failed: connection.repository.syncStatus === "error",
    })),
    loadHistory: api.integrations.github.issues.loadHistory,
    key: JSON.stringify(filters),
    // A filtered page can end short at its row cap, so chasing 30 matches could read the whole history.
    // Closed by created time reads past rows below the history floor the same way.
    filtered: Boolean(filters.involves || filters.labels?.length) || (filters.tab === "closed" && filters.sort === "created"),
  });
  return { results: list.results, status: list.status, ...paging };
}
