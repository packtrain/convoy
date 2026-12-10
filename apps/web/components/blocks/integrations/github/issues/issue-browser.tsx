"use client";

import { usePaginatedQuery } from "convex/react";
import { ArrowLeft } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { ThreadsLoadMoreButton } from "@/components/blocks/thread/threads-load-more-button";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatRelativeTime } from "@/lib/format-relative-time";
import { AppLink, type RouteTarget } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { repositoryName } from "../pull-request-browser";
import type { IntegrationStatus } from "../use-integration-status";
import { PAGE_SIZE, useClosedHistory } from "../use-pull-request-list";

type Connection = IntegrationStatus["connections"][number];


function BrowserFrame({ backHref, children }: { backHref?: RouteTarget; children: React.ReactNode }) {
  return (
    <aside aria-label="Issue browser" className="hidden w-80 shrink-0 flex-col border-r md:flex">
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

/** The reader's left pane: the Issues page's open issues, in its repository filter, with the open issue highlighted. */
export function IssueBrowser({
  projectId,
  active,
  repositoryId,
  tab,
  current,
  hrefFor,
  backHref,
}: {
  projectId: Id<"projects">;
  active: Connection[];
  /** The Issues page's repository filter and tab. */
  repositoryId: string | undefined;
  tab: "open" | "closed";
  current: { repositoryId: string; number: number };
  hrefFor: (repositoryId: string, number: number) => RouteTarget;
  backHref: RouteTarget;
}) {
  const filtered = active.find((connection) => connection.repositoryId === repositoryId);
  const list = usePaginatedQuery(api.integrations.github.issues.list, { projectId, tab, repositoryId: filtered?.repositoryId }, { initialNumItems: PAGE_SIZE });
  const { results, status } = list;
  // The list's Closed history paging, so Load more here imports older pages too.
  const history = useClosedHistory(list, {
    projectId,
    repositoryId: filtered?.repositoryId,
    closed: tab === "closed",
    histories: (filtered ? [filtered] : active).map((connection) => ({
      repositoryId: connection.repositoryId,
      history: connection.repository.issues.history,
      failed: connection.repository.syncStatus === "error",
    })),
    loadHistory: api.integrations.github.issues.loadHistory,
    key: `${tab}:${filtered?.repositoryId ?? ""}`,
  });
  const names = new Map(active.map((connection) => [connection.repositoryId as string, repositoryName(connection)]));
  return (
    <BrowserFrame backHref={backHref}>
      {status === "LoadingFirstPage" ? (
        <RowsSkeleton />
      ) : (
        <div className="px-2 pt-2">
          {results.map((issue) => {
            const selected = issue.repositoryId === current.repositoryId && issue.number === current.number;
            return (
              <div
                key={issue._id}
                className={cn(
                  "relative mb-1 rounded-lg bg-muted/50 transition-colors hover:bg-muted",
                  selected && "bg-primary/10 ring-1 ring-primary/20 ring-inset hover:bg-primary/10"
                )}
              >
                <div className="px-3 py-2.5">
                  <div className="flex min-w-0 items-center gap-2">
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
          })}
          {history.hasMore ? <ThreadsLoadMoreButton isLoadingMore={history.isLoadingMore} onClick={history.loadMore} /> : null}
          {results.length || history.importing ? null : <p className="p-3 text-sm text-muted-foreground">{tab === "open" ? "No open issues" : "No closed issues"}</p>}
        </div>
      )}
    </BrowserFrame>
  );
}
