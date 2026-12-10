"use client";

import { ArrowLeft } from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
import type { IssueState } from "@/convex/lib/contracts/github";
import { DropdownSearchInput } from "@/components/custom/dropdown-search-input";
import { ThreadsLoadMoreButton } from "@/components/blocks/thread/threads-load-more-button";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatRelativeTime } from "@/lib/format-relative-time";
import { AppLink, type RouteTarget } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { repositoryName } from "../pull-request-browser";
import type { IntegrationStatus } from "../use-integration-status";
import { IssueStateIcon } from "./issue-overview";
import { useIssueResults, type IssueFilters } from "./use-issue-list";

type Connection = IntegrationStatus["connections"][number];


function BrowserFrame({
  backHref,
  query,
  onQueryChange,
  children,
}: {
  backHref?: RouteTarget;
  /** The page's live search; the skeleton has none yet. */
  query?: string;
  onQueryChange?: (query: string) => void;
  children: React.ReactNode;
}) {
  return (
    <aside aria-label="Issue browser" className="hidden w-80 shrink-0 flex-col border-r @3xl/issues:flex">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-3">
        {backHref ? (
          <Button variant="ghost" size="icon-sm" aria-label="Back to issues" title="Back to issues" asChild>
            <AppLink href={backHref}>
              <ArrowLeft />
            </AppLink>
          </Button>
        ) : (
          <Skeleton className="size-7" />
        )}
        <span className="flex-1 text-sm font-medium">Issues</span>
      </header>
      {/* h-[41px] with its border matches the PR browser's search row. */}
      <div className="flex h-[41px] shrink-0 items-center border-b px-1 [&_[data-slot=dropdown-search-input-wrapper]]:w-full [&_[data-slot=dropdown-search-input-wrapper]]:p-0">
        {onQueryChange ? (
          <DropdownSearchInput
            aria-label="Search issues"
            placeholder="Search issues…"
            value={query ?? ""}
            onChange={(event) => onQueryChange(event.target.value)}
            showClearButton={Boolean(query)}
            onClear={() => onQueryChange("")}
          />
        ) : (
          <Skeleton className="mx-2 h-6 flex-1" />
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </aside>
  );
}

/** Card rows shaped like the browser's, while the list loads. */
function RowsSkeleton() {
  return (
    <div className="px-2 pt-2" aria-label="Loading issues">
      {[0, 1, 2, 3].map((index) => (
        <div key={index} className="mb-1 rounded-lg bg-muted/50 px-3 py-2.5">
          <div className="flex h-5 items-center gap-2">
            <Skeleton className="h-3 w-7" />
            <Skeleton className="h-3.5 flex-1" />
            <Skeleton className="h-3 w-10" />
          </div>
          <div className="mt-1.5 flex h-4 items-center">
            <Skeleton className="h-3 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function IssueBrowserSkeleton() {
  return (
    <BrowserFrame>
      <RowsSkeleton />
    </BrowserFrame>
  );
}

/** The reader's left pane: the Issues page's list in its tab and filters, or its live search results, with the open issue highlighted. */
export function IssueBrowser({
  projectId,
  active,
  you,
  filters,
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
  /** The Issues page's tab, filters and search. */
  filters: IssueFilters;
  query: string;
  onQueryChange: (query: string) => void;
  current: { repositoryId: string; number: number };
  hrefFor: (repositoryId: string, number: number) => RouteTarget;
  backHref: RouteTarget;
}) {
  // The list's Closed history paging, so Load more here imports older pages too.
  const { tab, narrowed, list, search, searchNotices: notices } = useIssueResults(projectId, active, filters, query, you);
  const names = new Map(active.map((connection) => [connection.repositoryId as string, repositoryName(connection)]));
  const row = (issue: { repositoryId: string; number: number; title: string; state: IssueState; providerUpdatedAt: number }) => {
    const selected = issue.repositoryId === current.repositoryId && issue.number === current.number;
    return (
      <div
        key={`${issue.repositoryId}#${issue.number}`}
        className={cn(
          "relative mb-1 rounded-lg bg-muted/50 transition-colors hover:bg-muted",
          selected && "bg-primary/10 ring-1 ring-primary/20 ring-inset hover:bg-primary/10"
        )}
      >
        <div className="px-3 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            {/* States mix in search results and on Closed. */}
            {search.active || tab === "closed" ? <IssueStateIcon state={issue.state} /> : null}
            <span className="shrink-0 font-mono text-xs font-medium text-muted-foreground">#{issue.number}</span>
            <AppLink
              href={hrefFor(issue.repositoryId, issue.number)}
              aria-current={selected ? "page" : undefined}
              title={issue.title}
              className="min-w-0 flex-1 truncate text-sm leading-5 font-medium after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring"
            >
              {issue.title}
            </AppLink>
            <span className="shrink-0 text-xs text-muted-foreground/70">{formatRelativeTime(issue.providerUpdatedAt)}</span>
          </div>
          {active.length > 1 ? <div className="mt-1.5 truncate text-xs text-muted-foreground/70">{names.get(issue.repositoryId)}</div> : null}
        </div>
      </div>
    );
  };
  return (
    <BrowserFrame backHref={backHref} query={query} onQueryChange={onQueryChange}>
      {search.active ? (
        <>
          {notices.map((notice) => (
            <p key={notice} role="status" className="border-b px-3 py-2 text-xs text-muted-foreground">
              {notice}
            </p>
          ))}
          {search.loading && !search.results.length ? <RowsSkeleton /> : <div className="px-2 pt-2">{search.results.map(row)}</div>}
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
      ) : list.status === "LoadingFirstPage" ? (
        <RowsSkeleton />
      ) : (
        <div className="px-2 pt-2">
          {list.results.map(row)}
          {list.hasMore ? <ThreadsLoadMoreButton isLoadingMore={list.isLoadingMore} onClick={list.loadMore} /> : null}
          {list.results.length || (tab === "closed" && list.importing) ? null : (
            <p className="p-3 text-sm text-muted-foreground">
              {/* A filtered page stops at its row cap, so an empty one only means no match so far. */}
              {list.status === "CanLoadMore" || list.status === "LoadingMore"
                ? "No matches in the newest issues"
                : narrowed
                  ? "No issues match the page's filters"
                  : tab === "open"
                    ? "No open issues"
                    : "No closed issues"}
            </p>
          )}
        </div>
      )}
    </BrowserFrame>
  );
}
