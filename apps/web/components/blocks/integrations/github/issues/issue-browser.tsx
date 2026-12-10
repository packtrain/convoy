"use client";

import { useState, type ReactNode } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import type { IssueState } from "@/convex/lib/contracts/github";
import { ThreadCollapsibleSection } from "@/components/blocks/thread/thread-list-sections";
import { ThreadsLoadMoreButton } from "@/components/blocks/thread/threads-load-more-button";
import { Button } from "@/components/ui/button";
import {
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import type { RouteTarget } from "@/lib/navigation";
import { BrowserFilterMenu, BrowserPane, BrowserRow, BrowserRowsSkeleton, SortAndRepositoryItems } from "../browser-pane";
import { repositoryName } from "../pull-request-browser";
import type { IntegrationStatus } from "../use-integration-status";
import { coverageNotice } from "../use-pull-request-list";
import { IssueLabelFilterItems } from "./issue-labels";
import { IssueStateIcon } from "./issue-overview";
import { INVOLVES, issueLabelOptions, useIssueList, useIssueResults, type IssueFilters, type LabelOption } from "./use-issue-list";

type Connection = IntegrationStatus["connections"][number];
type Row = { repositoryId: string; number: number; title: string; state: IssueState; providerUpdatedAt: number };
type RenderRow = (issue: Row, withState: boolean) => ReactNode;

const PANE = { noun: "Issues", widthStorageKey: "github:issue-browser-width", className: "@3xl/issues:flex" } as const;
const RowsSkeleton = () => <BrowserRowsSkeleton compact label="Loading issues" />;

export function IssueBrowserSkeleton() {
  return (
    <BrowserPane {...PANE}>
      <RowsSkeleton />
    </BrowserPane>
  );
}

/** The reader's left pane, laid out as the PR browser's: Open, then a collapsed Closed, or live search results; filtered like the Issues page. */
export function IssueBrowser({
  projectId,
  active,
  you,
  filters,
  onFiltersChange,
  query,
  onQueryChange,
  current,
  hrefFor,
  backHref,
}: {
  projectId: Id<"projects">;
  active: Connection[];
  /** The Linked GitHub user ID behind Involves. */
  you: number | undefined;
  /** The Issues page's filters and search; the pane ignores its tab. */
  filters: IssueFilters;
  onFiltersChange: (change: Partial<IssueFilters>) => void;
  query: string;
  onQueryChange: (query: string) => void;
  current: { repositoryId: string; number: number };
  hrefFor: (repositoryId: string, number: number) => RouteTarget;
  backHref: RouteTarget;
}) {
  const { repository, scope, resolved, narrowed, list, search, searchNotices: notices } = useIssueResults(
    projectId,
    active,
    { ...filters, tab: "open" },
    query,
    you
  );
  const names = new Map(active.map((connection) => [connection.repositoryId as string, repositoryName(connection)]));
  const selectedLabels = filters.labels ?? [];
  const labelOptions = issueLabelOptions(selectedLabels, search.active ? search.results : list.results);
  // A pick reloads the rows the options come from, so the open menu keeps the items it opened with.
  const [frozenLabels, setFrozenLabels] = useState<LabelOption[] | null>(null);
  const row: RenderRow = (issue, withState) => (
    <BrowserRow
      key={`${issue.repositoryId}#${issue.number}`}
      href={hrefFor(issue.repositoryId, issue.number)}
      selected={issue.repositoryId === current.repositoryId && issue.number === current.number}
      number={issue.number}
      title={issue.title}
      updatedAt={issue.providerUpdatedAt}
      icon={withState ? <IssueStateIcon state={issue.state} /> : null}
      tooltip={active.length > 1 ? names.get(issue.repositoryId) : undefined}
    />
  );

  return (
    <BrowserPane
      {...PANE}
      backHref={backHref}
      search={{ query, onChange: onQueryChange }}
      filterMenu={
        <BrowserFilterMenu
          noun="issues"
          filtered={narrowed || filters.sort !== "updated" || filters.order !== "desc"}
          onOpenChange={(open) => setFrozenLabels(open ? labelOptions : null)}
        >
          <SortAndRepositoryItems filters={filters} onFiltersChange={onFiltersChange} active={active} repositoryId={repository?.repositoryId} />
          {you !== undefined ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs text-muted-foreground">Involves</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={filters.involves ?? "all"}
                onValueChange={(value) => onFiltersChange({ involves: value === "author" || value === "assignee" ? value : undefined })}
              >
                {(Object.keys(INVOLVES) as (keyof typeof INVOLVES)[]).map((key) => (
                  <DropdownMenuRadioItem key={key} value={key}>
                    {INVOLVES[key]}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>{selectedLabels.length ? `Labels: ${selectedLabels.length}` : "Labels"}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-80 w-max max-w-64 overflow-y-auto">
              <IssueLabelFilterItems options={frozenLabels ?? labelOptions} selected={selectedLabels} onChange={(labels) => onFiltersChange({ labels })} />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </BrowserFilterMenu>
      }
    >
      {search.active ? (
        <>
          {notices.map((notice) => (
            <p key={notice} role="status" className="border-b px-3 py-2 text-xs text-muted-foreground">
              {notice}
            </p>
          ))}
          {/* States mix in search results. */}
          {search.loading && !search.results.length ? <RowsSkeleton /> : search.results.map((issue) => row(issue, true))}
          {search.retryable ? (
            <div className="flex items-center gap-2 p-3 text-sm text-destructive">
              <span className="flex-1">{search.error ?? "Some repositories weren't searched."}</span>
              <Button variant="outline" size="sm" disabled={search.loading} onClick={search.loadMore}>
                Retry
              </Button>
            </div>
          ) : search.hasMore ? (
            <ThreadsLoadMoreButton isLoadingMore={search.loading} onClick={search.loadMore} />
          ) : null}
          {!search.loading && !search.retryable && !search.results.length ? <p className="p-3 text-sm text-muted-foreground">No matching issues</p> : null}
        </>
      ) : (
        <>
          {list.status === "LoadingFirstPage" ? (
            <RowsSkeleton />
          ) : (
            <ThreadCollapsibleSection label="Open" storageKey="github:issue-browser-section:Open" compactLayout>
              {list.results.map((issue) => row(issue, false))}
              {list.hasMore ? <ThreadsLoadMoreButton isLoadingMore={list.isLoadingMore} onClick={list.loadMore} /> : null}
              {list.results.length ? null : <EmptyLine status={list.status} narrowed={narrowed} tab="open" />}
            </ThreadCollapsibleSection>
          )}
          {/* Collapsed by default like the PR browser's Closed; mounted only while open, so it reads nothing until then. */}
          <ThreadCollapsibleSection label="Closed" storageKey="github:issue-browser-section:Closed" defaultCollapsed compactLayout>
            <ClosedIssues projectId={projectId} filters={{ ...resolved, tab: "closed" }} scope={scope} narrowed={narrowed} renderRow={row} />
          </ThreadCollapsibleSection>
        </>
      )}
    </BrowserPane>
  );
}

/** Closed's stored rows, paging history in as the Closed tab does. */
function ClosedIssues({
  projectId,
  filters,
  scope,
  narrowed,
  renderRow,
}: {
  projectId: Id<"projects">;
  filters: IssueFilters;
  scope: Connection[];
  narrowed: boolean;
  renderRow: RenderRow;
}) {
  const list = useIssueList(projectId, filters, scope);
  if (list.status === "LoadingFirstPage" || (list.importing && !list.results.length)) return <RowsSkeleton />;
  const notice = coverageNotice(list.coveredSince, filters, "issues");
  return (
    <>
      {notice ? <p className="px-3 py-2 text-xs text-muted-foreground">{notice}</p> : null}
      {list.results.map((issue) => renderRow(issue, true))}
      {list.hasMore ? <ThreadsLoadMoreButton isLoadingMore={list.isLoadingMore} onClick={list.loadMore} /> : null}
      {list.results.length ? null : <EmptyLine status={list.status} narrowed={narrowed} tab="closed" />}
    </>
  );
}

function EmptyLine({ status, narrowed, tab }: { status: string; narrowed: boolean; tab: "open" | "closed" }) {
  return (
    <p className="p-3 text-sm text-muted-foreground">
      {/* A filtered page stops at its row cap, so an empty one only means no match so far. */}
      {status === "CanLoadMore" || status === "LoadingMore" ? "No matches in the newest issues" : narrowed ? `No ${tab} issues match these filters` : `No ${tab} issues`}
    </p>
  );
}
