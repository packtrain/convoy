"use client";

import { Fragment, useEffect, useId, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { GitBranch } from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
import { ThreadCollapsibleSection } from "@/components/blocks/thread/thread-list-sections";
import { ThreadsLoadMoreButton } from "@/components/blocks/thread/threads-load-more-button";
import { Button } from "@/components/ui/button";
import { DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { useMediaQuery } from "@/hooks/browser/use-media-query";
import { formatRelativeTime } from "@/lib/format-relative-time";
import { useUserPreferences } from "@/lib/preferences/use-user-preferences";
import type { RouteTarget } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { BrowserFilterMenu, BrowserPane, BrowserRow, BrowserRowLink, BrowserRowNumber, BrowserRowsSkeleton, SortAndRepositoryItems } from "./browser-pane";
import { MergeStatusIcon } from "./pull-request-merge-status";
import { StackBadge } from "./pull-request-stack";
import { PullRequestStateIcon } from "./pull-request-state-icon";
import type { PullRequestSummary } from "./types";
import type { IntegrationStatus } from "./use-integration-status";
import { coverageNotice, useMergeStatusRefresh, usePullRequestList } from "./use-pull-request-list";
import { searchNotices } from "./use-github-search";
import { usePullRequestSearch, type PullRequestSearchHit } from "./use-pull-request-search";

type Connection = IntegrationStatus["connections"][number];

export type BrowserFilters = {
  repositoryId?: string;
  sort: "updated" | "created";
  order: "asc" | "desc";
  /** The You filters, offered only with a Linked GitHub account. */
  author?: "me";
  assignee?: "me";
  /** Searches GitHub live across all states. */
  query: string;
};

const WIDTH_STORAGE_KEY = "github:pr-browser-width";

export const repositoryName = (connection: Connection) => `${connection.repository.owner}/${connection.repository.name}`;

export const PEOPLE_FILTERS = [
  { key: "author", label: "Author", all: "All authors" },
  { key: "assignee", label: "Assignee", all: "All assignees" },
] as const;

/**
 * The reader's left pane: open PRs and drafts, then a collapsed Closed
 * section that imports history as it pages, or live search results while
 * searching. Filtered like the list, with the open PR highlighted.
 */
export function PullRequestBrowser({
  projectId,
  active,
  you,
  filters,
  onFiltersChange,
  current,
  hrefFor,
  backHref,
}: {
  projectId: Id<"projects">;
  active: Connection[];
  /** The Linked GitHub user ID; the You filters show only with one. */
  you: number | undefined;
  filters: BrowserFilters;
  onFiltersChange: (change: Partial<BrowserFilters>) => void;
  current: { repositoryId: string; number: number };
  hrefFor: (repositoryId: string, number: number) => RouteTarget;
  backHref: RouteTarget;
}) {
  const compactId = useId();
  const { pullRequestCompactLayout: compact, setPullRequestCompactLayout: setCompact } = useUserPreferences();
  const repository = active.find((connection) => connection.repositoryId === filters.repositoryId);
  const scope = repository ? [repository] : active;
  const options = { sort: filters.sort, order: filters.order, repositoryId: repository?.repositoryId, author: filters.author, assignee: filters.assignee };
  const search = usePullRequestSearch(projectId, filters.query, { ...options, viewer: you });
  const filtered = Boolean(repository || filters.author || filters.assignee) || filters.sort !== "updated" || filters.order !== "desc";
  const row = (pr: PullRequestSummary | PullRequestSearchHit, rowCompact: boolean) => (
    <PullRequestRow
      key={`${pr.repositoryId}#${pr.number}`}
      pr={pr}
      compact={rowCompact}
      selected={pr.repositoryId === current.repositoryId && pr.number === current.number}
      repository={active.length > 1 ? repositoryNames(active).get(pr.repositoryId) : undefined}
      projectId={projectId}
      hrefFor={hrefFor}
    />
  );

  return (
    <BrowserPane
      noun="Pull requests"
      widthStorageKey={WIDTH_STORAGE_KEY}
      className="md:flex"
      backHref={backHref}
      search={{ query: filters.query, onChange: (query) => onFiltersChange({ query }) }}
      filterMenu={
        <BrowserFilterMenu noun="pull requests" filtered={filtered}>
          <div className="flex items-center justify-between px-2 py-1.5 text-sm">
            <label htmlFor={compactId} className="cursor-pointer">
              Compact layout
            </label>
            <Switch id={compactId} size="sm" checked={compact} onCheckedChange={setCompact} />
          </div>
          <DropdownMenuSeparator />
          <SortAndRepositoryItems filters={filters} onFiltersChange={onFiltersChange} active={active} repositoryId={repository?.repositoryId} />
          {you !== undefined
            ? PEOPLE_FILTERS.map(({ key, label, all }) => (
                <Fragment key={key}>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="text-xs text-muted-foreground">{label}</DropdownMenuLabel>
                  <DropdownMenuRadioGroup
                    value={filters[key] ?? "all"}
                    onValueChange={(value) => onFiltersChange({ [key]: value === "me" ? "me" : undefined })}
                  >
                    <DropdownMenuRadioItem value="all">{all}</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="me">You</DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </Fragment>
              ))
            : null}
        </BrowserFilterMenu>
      }
    >
      {search.active ? (
        <SearchResults search={search} renderRow={row} />
      ) : (
        <>
          <OpenPullRequests projectId={projectId} options={options} scope={scope} compact={compact} renderRow={row} />
          {/* Closed is a put-away pile like the thread list's Done: collapsed, compact, paged on its own. */}
          <ThreadCollapsibleSection label="Closed" storageKey="github:pr-browser-section:Closed" defaultCollapsed compactLayout={compact}>
            <ClosedPullRequests projectId={projectId} options={options} scope={scope} renderRow={row} />
          </ThreadCollapsibleSection>
        </>
      )}
    </BrowserPane>
  );
}

type RenderRow = (pr: PullRequestSummary | PullRequestSearchHit, compact: boolean) => ReactNode;
type ListScope = { projectId: Id<"projects">; options: Omit<BrowserFilters, "query">; scope: Connection[] };

const repositoryNames = (active: Connection[]) => new Map(active.map((connection) => [connection.repositoryId, repositoryName(connection)]));

const RowsSkeleton = ({ compact }: { compact: boolean }) => <BrowserRowsSkeleton compact={compact} label="Loading pull requests" />;

/** The pane's outline while the project and its connections load. */
export function PullRequestBrowserSkeleton() {
  const { pullRequestCompactLayout: compact } = useUserPreferences();
  return (
    <BrowserPane noun="Pull requests" widthStorageKey={WIDTH_STORAGE_KEY} className="md:flex">
      <RowsSkeleton compact={compact} />
    </BrowserPane>
  );
}

function OpenPullRequests({ projectId, options, scope, compact, renderRow }: ListScope & { compact: boolean; renderRow: RenderRow }) {
  const list = usePullRequestList(projectId, { tab: "open", ...options }, scope);
  const groups = [
    { label: "Open", rows: list.results.filter((pr) => !pr.draft) },
    { label: "Drafts", rows: list.results.filter((pr) => pr.draft) },
  ];
  // Only rows someone can see ask for their merge status: the pane shows from md up, and a collapsed group unmounts.
  const paneShown = useMediaQuery("(min-width: 48rem)");
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set());
  useMergeStatusRefresh(projectId, paneShown ? groups.filter((group) => openGroups.has(group.label)).flatMap((group) => group.rows) : []);
  if (list.status === "LoadingFirstPage") return <RowsSkeleton compact={compact} />;
  return (
    <>
      {groups
        .filter((group) => group.rows.length)
        .map((group) => (
          <ThreadCollapsibleSection key={group.label} label={group.label} storageKey={`github:pr-browser-section:${group.label}`} compactLayout={compact}>
            <GroupShown label={group.label} onChange={setOpenGroups} />
            <div className={compact ? undefined : "px-2"}>{group.rows.map((pr) => renderRow(pr, compact))}</div>
          </ThreadCollapsibleSection>
        ))}
      {list.hasMore ? <ThreadsLoadMoreButton isLoadingMore={list.isLoadingMore} onClick={list.loadMore} /> : null}
      {list.results.length ? null : <p className="p-3 text-sm text-muted-foreground">No open pull requests</p>}
    </>
  );
}

/** Mounted inside a group's section, so the group counts as open only while its rows are. */
function GroupShown({ label, onChange }: { label: string; onChange: Dispatch<SetStateAction<ReadonlySet<string>>> }) {
  useEffect(() => {
    onChange((open) => new Set(open).add(label));
    return () => onChange((open) => new Set([...open].filter((shown) => shown !== label)));
  }, [label, onChange]);
  return null;
}

/** Mounted only while the section is open, so a collapsed Closed reads and imports nothing. */
function ClosedPullRequests({ projectId, options, scope, renderRow }: ListScope & { renderRow: RenderRow }) {
  const list = usePullRequestList(projectId, { tab: "closed", ...options }, scope);
  if (list.status === "LoadingFirstPage" || (list.importing && !list.results.length)) return <RowsSkeleton compact />;
  const notice = coverageNotice(list.coveredSince, options);
  return (
    <>
      {notice ? <p className="px-3 py-2 text-xs text-muted-foreground">{notice}</p> : null}
      {list.results.map((pr) => renderRow(pr, true))}
      {list.hasMore ? <ThreadsLoadMoreButton isLoadingMore={list.isLoadingMore} onClick={list.loadMore} /> : null}
      {list.results.length || list.hasMore ? null : <p className="p-3 text-sm text-muted-foreground">No closed pull requests</p>}
    </>
  );
}

function SearchResults({ search, renderRow }: { search: ReturnType<typeof usePullRequestSearch>; renderRow: RenderRow }) {
  const notices = searchNotices(search);
  return (
    <>
      {notices.map((notice) => (
        <p key={notice} role="status" className="border-b px-3 py-2 text-xs text-muted-foreground">
          {notice}
        </p>
      ))}
      {search.loading && !search.results.length ? <RowsSkeleton compact /> : search.results.map((pr) => renderRow(pr, true))}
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
      {!search.loading && !search.retryable && !search.results.length ? (
        <p className="p-3 text-sm text-muted-foreground">No matching pull requests</p>
      ) : null}
    </>
  );
}

/**
 * A PR drawn like a thread card, or flat on one line like a compact thread
 * row. Compact rows carry the state icon, since Closed and search results mix states.
 */
function PullRequestRow({
  pr,
  compact,
  selected,
  repository,
  projectId,
  hrefFor,
}: {
  pr: PullRequestSummary | PullRequestSearchHit;
  compact: boolean;
  selected: boolean;
  /** Shown when more than one repository is connected. */
  repository: string | undefined;
  projectId: Id<"projects">;
  hrefFor: (repositoryId: string, number: number) => RouteTarget;
}) {
  const stored = "headRef" in pr ? pr : null;
  const href = hrefFor(pr.repositoryId, pr.number);
  const badges = stored ? (
    <>
      <StackBadge pr={stored} projectId={projectId} hrefFor={(layer) => hrefFor(pr.repositoryId, layer)} />
      {stored.state === "open" ? <MergeStatusIcon pr={stored} /> : null}
    </>
  ) : null;
  if (compact) {
    return (
      <BrowserRow
        href={href}
        selected={selected}
        number={pr.number}
        title={pr.title}
        updatedAt={pr.providerUpdatedAt}
        icon={pr.state === "open" && stored ? null : <PullRequestStateIcon pr={pr} className="size-3.5" />}
        badges={badges}
        tooltip={[repository, stored?.headRef].filter(Boolean).join(" · ")}
      />
    );
  }
  return (
    // Thread-card layout; the title link covers the row, leaving the stack badge clickable on top.
    <div
      data-browser-row
      className={cn(
        "relative mb-1 rounded-lg bg-muted/50 transition-colors hover:bg-muted",
        selected && "bg-primary/10 ring-1 ring-primary/20 ring-inset hover:bg-primary/10"
      )}
    >
      <div className="px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <BrowserRowNumber number={pr.number} />
          <BrowserRowLink href={href} selected={selected} title={pr.title} rounded />
          <span className="shrink-0 text-xs text-muted-foreground/70">{formatRelativeTime(pr.providerUpdatedAt)}</span>
        </div>
        <div className="mt-1.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground/70">
          {repository ? <span className="max-w-[40%] shrink-0 truncate">{repository}</span> : null}
          {stored ? (
            <span className="flex min-w-0 flex-1 items-center gap-1" title={`Branch: ${stored.headRef}`}>
              <GitBranch className="size-3.5 shrink-0" />
              <span className="truncate font-mono">{stored.headRef}</span>
            </span>
          ) : null}
          {badges}
        </div>
      </div>
    </div>
  );
}
