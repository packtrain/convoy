"use client";

import { useRef, useState } from "react";
import { useQuery } from "convex/react";
import { ArrowDownWideNarrow, ArrowUpNarrowWide, ChevronDown, CircleDot, Github, SquarePlus } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { SettingsCatalogListFrame } from "@/components/blocks/settings-catalog/settings-catalog-list-frame";
import { NoAccess } from "@/components/blocks/no-access";
import { EmptyState } from "@/components/custom/empty-state";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { SearchInput } from "@/components/custom/search-input";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppConvexAuth } from "@/lib/auth/hooks";
import { useProjectPermissions } from "@/lib/authz/use-project-permissions";
import { AppLink, appRoute, useNavigation, useRouteParams, type RouteTarget } from "@/lib/navigation";
import { useCurrentOrgProject } from "@/lib/routing/current-org-project-context";
import { repositoryName } from "../pull-request-browser";
import { resolveRepository, syncErrorText, useIntegrationStatus, type IntegrationStatus } from "../use-integration-status";
import { attachedIssueName, IMPORT_MAX_ISSUES, ISSUE_FILTER_MAX_LABELS } from "@/convex/lib/contracts/github";
import { useLinkedGithubAccounts } from "../linked-github-account";
import { coverageNotice } from "../use-pull-request-list";
import { IssueBrowser, IssueBrowserSkeleton } from "./issue-browser";
import { IssueReader } from "./issue-reader";
import { IssueReaderSkeleton } from "./issue-reader-skeleton";
import { ImportIssuesDialog, LinkTaskDialog, type ImportTarget, type TaskAction, type TrackedTaskRef } from "./import-dialog";
import { IssueRow, type IssueSummary } from "./issue-row";
import { CloseSelectedIssues, useIssueBatch } from "./issue-state-actions";
import { DEFAULT_ISSUE_FILTERS, useIssueResults, type IssueFilters } from "./use-issue-list";
import type { useIssueSearch } from "./use-issue-search";

type Connection = IntegrationStatus["connections"][number];

const TABS = ["open", "closed"] as const;
type Tab = (typeof TABS)[number];

/** The project's GitHub issues, or the reader when `?repo=&issue=` name one (docs/specs/github-issues.md). The tab, filters and search survive opening one. */
export function IssuesPage() {
  const { organizationSlug, projectAlias } = useRouteParams<{ organizationSlug: string; projectAlias: string }>();
  const { organizationId } = useCurrentOrgProject();
  const { isAuthenticated } = useAppConvexAuth();
  const project = useQuery(api.projects.core.getByAlias, isAuthenticated ? { organizationId, alias: projectAlias } : "skip");
  const status = useIntegrationStatus(project?._id);
  const [filters, setFilters] = useState<IssueFilters>(DEFAULT_ISSUE_FILTERS);
  const onFiltersChange = (change: Partial<IssueFilters>) => setFilters((current) => ({ ...current, ...change }));
  // Live GitHub search, shared by the list and the reader pane.
  const [query, setQuery] = useState("");
  const accounts = useLinkedGithubAccounts();
  const you = accounts?.organizations.find((organization) => organization.organizationId === organizationId)?.account?.githubUserId;
  // Disconnecting clears an active Involves filter.
  if (accounts !== undefined && you === undefined && filters.involves) {
    setFilters((current) => ({ ...current, involves: undefined }));
  }
  const params = new URLSearchParams(useNavigation().location.search);
  const readerRepositoryId = resolveRepository(params.get("repo"), status);
  const number = Number(params.get("issue"));

  if (project === null) {
    return <NoAccess organizationSlug={organizationSlug} message="You don't have access to this project." />;
  }
  const active = status?.connections.filter((connection) => connection.status === "active") ?? [];
  const integrationHref = appRoute.projectGithubIntegration(organizationSlug, projectAlias);
  const issueHref = (repository: string, issue: number) => appRoute.projectIssue(organizationSlug, projectAlias, repository, issue);
  const listHref = appRoute.projectIssues(organizationSlug, projectAlias);

  if (readerRepositoryId && Number.isInteger(number) && number > 0) {
    return (
      // The browser pane shows only beside a reader column wide enough to read in.
      <main className="@container/issues flex h-svh min-h-0 flex-col bg-background text-foreground md:flex-row">
        {!project || status === undefined ? (
          <>
            <IssueBrowserSkeleton />
            <IssueReaderSkeleton />
          </>
        ) : (
          <>
            {status && active.length ? (
              <IssueBrowser
                projectId={project._id}
                active={active}
                you={you}
                filters={filters}
                query={query}
                onQueryChange={setQuery}
                current={{ repositoryId: readerRepositoryId, number }}
                hrefFor={issueHref}
                backHref={listHref}
              />
            ) : null}
            <IssueReader
              key={`${readerRepositoryId}#${number}`}
              projectId={project._id}
              repositoryId={readerRepositoryId}
              number={number}
              status={status}
              organizationSlug={organizationSlug}
              projectAlias={projectAlias}
            />
          </>
        )}
      </main>
    );
  }

  return (
    <main className="flex min-h-screen flex-col bg-background text-foreground">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
        <h1 className="min-w-0 flex-1 truncate text-sm font-medium">Issues</h1>
        {status?.canManage && active.length ? (
          <Button variant="outline" size="sm" asChild>
            <AppLink href={integrationHref}>Manage repositories</AppLink>
          </Button>
        ) : null}
      </header>
      <div className="flex flex-1 flex-col overflow-y-auto">
        <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-5 px-5 py-6 md:px-8">
          {project === undefined || status === undefined ? (
            <ListSkeleton toolbar />
          ) : status && active.length ? (
            <IssueList
              projectId={project._id}
              organizationSlug={organizationSlug}
              projectAlias={projectAlias}
              active={active}
              you={you}
              filters={filters}
              onFiltersChange={onFiltersChange}
              query={query}
              onQueryChange={setQuery}
              hrefFor={issueHref}
            />
          ) : (
            <EmptyState
              fill
              icon={Github}
              title="No connected repositories"
              description={
                status?.canManage
                  ? "Connect GitHub repositories to browse their issues here."
                  : "A project admin can connect GitHub repositories in Integrations settings."
              }
              action={
                status?.canManage ? (
                  <Button variant="secondary" asChild>
                    <AppLink href={integrationHref}>Open Integrations</AppLink>
                  </Button>
                ) : null
              }
            />
          )}
        </div>
      </div>
    </main>
  );
}

const INVOLVES = { all: "Everyone", author: "Opened by you", assignee: "Assigned to you" } as const;

function IssueList({
  projectId,
  organizationSlug,
  projectAlias,
  active,
  you,
  filters,
  onFiltersChange,
  query,
  onQueryChange,
  hrefFor,
}: {
  projectId: Id<"projects">;
  organizationSlug: string;
  projectAlias: string;
  active: Connection[];
  /** The Linked GitHub user ID; the Involves filter shows only with one. */
  you: number | undefined;
  filters: IssueFilters;
  onFiltersChange: (change: Partial<IssueFilters>) => void;
  query: string;
  onQueryChange: (query: string) => void;
  hrefFor: (repositoryId: string, number: number) => RouteTarget;
}) {
  const { repository: filtered, scope, resolved, tab, narrowed, list, search, searchNotices: notices } = useIssueResults(projectId, active, filters, query, you);
  const listKey = JSON.stringify(resolved);
  const { results, status } = list;
  const names = new Map(active.map((connection) => [connection.repositoryId as string, repositoryName(connection)]));
  const threadHrefFor = (repositoryId: string, number: number) => {
    const repository = active.find((connection) => connection.repositoryId === repositoryId)?.repository;
    return repository
      ? appRoute.projectThreadsWithPreselection(organizationSlug, projectAlias, { attachedIssue: attachedIssueName({ owner: repository.owner, name: repository.name, number }) })
      : undefined;
  };
  const failed = scope.filter((connection) => connection.repository.syncStatus === "error");
  // With nothing stored and every repository failing, the empty state carries the error instead.
  const allFailed = failed.length > 0 && failed.length === scope.length && results.length === 0 && status !== "LoadingFirstPage";
  const selectedLabels = filters.labels ?? [];
  // Partial counts mislead, so a backfilling repository hides them, and the counts ignore Involves and labels.
  // Stored closed issues are GitHub's total only once every history page is in.
  const counting = scope.some((connection) => connection.repository.issues.counting) || Boolean(filters.involves || selectedLabels.length);
  const counts: Record<Tab, number | null> = {
    open: scope.reduce((sum, connection) => sum + connection.repository.issues.openCount, 0),
    closed: scope.every((connection) => connection.repository.issues.history.complete)
      ? scope.reduce((sum, connection) => sum + connection.repository.issues.closedCount, 0)
      : null,
  };
  const notice = search.active ? null : coverageNotice(list.coveredSince, filters, "issues");
  // ponytail: the label menu offers the shown rows' labels (and the picked ones); list the repositories' labels from GitHub if that falls short.
  const labelOptions = [
    ...new Map([
      ...selectedLabels.map((name) => [name.toLowerCase(), { name, color: "" }] as const),
      ...(search.active ? search.results : results).flatMap((issue) => issue.labels.map((label) => [label.name.toLowerCase(), label] as const)),
    ]).values(),
  ].sort((a, b) => a.name.localeCompare(b.name));
  const hasLabel = (name: string) => selectedLabels.some((picked) => picked.toLowerCase() === name.toLowerCase());
  const labelsFull = selectedLabels.length >= ISSUE_FILTER_MAX_LABELS;
  const labelsText = selectedLabels.length === 1 ? `Label: ${selectedLabels[0]}` : selectedLabels.length ? `Labels: ${selectedLabels.length}` : "All labels";
  const sortField = filters.sort === "created" ? "created on" : "last updated";
  const sortOrder = filters.order === "desc" ? "Newest" : "Oldest";
  // A pick reloads the list the options come from, so the open menu keeps the items it opened with.
  const [frozenLabels, setFrozenLabels] = useState<typeof labelOptions | null>(null);
  const SortIcon = filters.order === "desc" ? ArrowDownWideNarrow : ArrowUpNarrowWide;
  // The empty states' Clear buttons unmount once used, so focus goes to the search box.
  const searchRef = useRef<HTMLInputElement>(null);
  const clearSearch = () => {
    onQueryChange("");
    searchRef.current?.focus();
  };
  // Changing the tab or a filter clears the selection, and an issue that leaves the list leaves it.
  const [selection, setSelection] = useState<{ key: string; ids: Id<"integrationIssues">[] }>({ key: listKey, ids: [] });
  const selectedIds = selection.key === listKey ? selection.ids.filter((id) => results.some((issue) => issue._id === id)) : [];
  const select = (ids: Id<"integrationIssues">[]) => setSelection({ key: listKey, ids });
  const batch = useIssueBatch(projectId);
  const busy = batch.running !== null;
  // The Import popup's issues; a bulk import clears the selection once it lands.
  const [importing, setImporting] = useState<{ issues: ImportTarget[]; bulk: boolean } | null>(null);
  const { canCreateTask, canUseThreads } = useProjectPermissions(projectId);
  const [linking, setLinking] = useState<ImportTarget | null>(null);
  const taskAction = (issue: ImportTarget) => {
    const target = { repositoryId: issue.repositoryId, number: issue.number };
    const run: Record<TaskAction, () => void> = { import: () => setImporting({ issues: [target], bulk: false }), link: () => setLinking(target) };
    return canCreateTask ? (action: TaskAction) => run[action]() : undefined;
  };
  const taskRef = (issue: { trackedTask?: IssueSummary["trackedTask"] }): TrackedTaskRef | undefined => {
    if (!issue.trackedTask) return undefined;
    const refId = `${projectAlias}-${issue.trackedTask.refNumber}`;
    return { taskId: issue.trackedTask.taskId, refId, href: appRoute.task(organizationSlug, refId) };
  };

  return (
    <>
      {failed.length && !allFailed ? (
        <div role="status" className="rounded-lg bg-muted px-4 py-3 text-sm">
          {failed.map((connection) => (
            <p key={connection.repositoryLinkId}>
              {repositoryName(connection)}: {syncErrorText(connection.repository)}. Showing the last successful update.
            </p>
          ))}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        {/* Searching spans every state, so it deselects the tabs; picking one clears the search. */}
        <div className="flex gap-1" role="group" aria-label="Issue state">
          {TABS.map((name) => (
            <Button
              key={name}
              size="sm"
              variant={tab === name && !search.active ? "secondary" : "ghost"}
              aria-pressed={tab === name && !search.active}
              onClick={() => {
                onQueryChange("");
                onFiltersChange({ tab: name });
              }}
            >
              {name === "open" ? "Open" : "Closed"}
              {counting || counts[name] === null ? null : <span className="text-xs tabular-nums text-muted-foreground">{counts[name]}</span>}
            </Button>
          ))}
        </div>
        <div className="flex w-full flex-wrap items-center gap-2">
          <SearchInput
            ref={searchRef}
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="Search issues"
            aria-label="Search issues"
            showClearButton={query !== ""}
            onClear={() => onQueryChange("")}
            className="min-w-56 flex-1"
          />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="settings" aria-label={`Filter by repository, ${filtered ? repositoryName(filtered) : "All repositories"}`}>
                {filtered ? repositoryName(filtered) : "All repositories"}
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-max">
              <DropdownMenuRadioGroup value={filtered?.repositoryId ?? "all"} onValueChange={(value) => onFiltersChange({ repositoryId: value === "all" ? undefined : value })}>
                <DropdownMenuRadioItem value="all">All repositories</DropdownMenuRadioItem>
                {active.map((connection) => (
                  <DropdownMenuRadioItem key={connection.repositoryId} value={connection.repositoryId}>
                    {repositoryName(connection)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          {you !== undefined ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="settings" aria-label={`Filter by involvement, ${INVOLVES[filters.involves ?? "all"]}`}>
                  Involves: {INVOLVES[filters.involves ?? "all"]}
                  <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-max">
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
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          <DropdownMenu onOpenChange={(open) => setFrozenLabels(open ? labelOptions : null)}>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="settings" aria-label={`Filter by label, ${labelsText}`}>
                {labelsText}
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-h-80 w-max max-w-64">
              {labelsFull ? <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Up to {ISSUE_FILTER_MAX_LABELS} labels</DropdownMenuLabel> : null}
              {(frozenLabels ?? labelOptions).length ? (
                (frozenLabels ?? labelOptions).map((label) => (
                  <DropdownMenuCheckboxItem
                    key={label.name.toLowerCase()}
                    checked={hasLabel(label.name)}
                    disabled={labelsFull && !hasLabel(label.name)}
                    // Picking several stays in the menu, as they narrow together.
                    onSelect={(event) => event.preventDefault()}
                    onCheckedChange={(checked) => {
                      const next = checked ? [...selectedLabels, label.name] : selectedLabels.filter((name) => name.toLowerCase() !== label.name.toLowerCase());
                      onFiltersChange({ labels: next.length ? next : undefined });
                    }}
                  >
                    <span className="size-2.5 shrink-0 rounded-full bg-muted-foreground" style={label.color ? { backgroundColor: `#${label.color}` } : undefined} />
                    <span className="truncate">{label.name}</span>
                  </DropdownMenuCheckboxItem>
                ))
              ) : (
                <p className="px-2 py-1.5 text-sm text-muted-foreground">No labels on these issues</p>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="settings" aria-label={`Sort issues, ${sortField}, ${sortOrder.toLowerCase()} first`}>
                <SortIcon />
                {filters.sort === "created" ? "Created" : "Updated"} · {sortOrder}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuLabel>Sort by</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={filters.sort} onValueChange={(value) => onFiltersChange({ sort: value === "created" ? "created" : "updated" })}>
                <DropdownMenuRadioItem value="created">Created on</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="updated">Last updated</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Order</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={filters.order} onValueChange={(value) => onFiltersChange({ order: value === "asc" ? "asc" : "desc" })}>
                <DropdownMenuRadioItem value="asc">
                  <ArrowUpNarrowWide />
                  Oldest
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="desc">
                  <ArrowDownWideNarrow />
                  Newest
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {search.active ? (
        <SearchResults
          projectId={projectId}
          canUseThreads={canUseThreads}
          search={search}
          names={names}
          hrefFor={hrefFor}
          threadHrefFor={threadHrefFor}
          notices={notices}
          onTaskAction={taskAction}
          onClear={clearSearch}
        />
      ) : status === "LoadingFirstPage" ? (
        <ListSkeleton />
      ) : results.length ? (
        <SettingsCatalogListFrame>
          <ListHeader rows={results} selectedIds={selectedIds} onSelectionChange={select} busy={busy}>
            {canCreateTask ? (
              <Button
                variant="outline"
                size="sm"
                // One import posts its back-links a second apart, so it stays small.
                disabled={busy || selectedIds.length > IMPORT_MAX_ISSUES}
                title={selectedIds.length > IMPORT_MAX_ISSUES ? `Import up to ${IMPORT_MAX_ISSUES} issues at a time` : undefined}
                onClick={() =>
                  setImporting({ issues: results.flatMap((issue) => (selectedIds.includes(issue._id) ? [{ repositoryId: issue.repositoryId, number: issue.number }] : [])), bulk: true })
                }
              >
                <SquarePlus />
                Import as tasks
              </Button>
            ) : null}
            {tab === "open" ? (
              <CloseSelectedIssues
                projectId={projectId}
                organizationSlug={organizationSlug}
                returnTo={appRoute.projectIssues(organizationSlug, projectAlias)}
                selected={results.filter((issue) => selectedIds.includes(issue._id))}
                running={batch.running}
                onConfirm={(state) => {
                  const targets = results.flatMap((issue) => (selectedIds.includes(issue._id) ? [{ _id: issue._id, repositoryId: issue.repositoryId, number: issue.number }] : []));
                  // The failed issues stay selected, for a retry.
                  void batch.run(state, targets).then((failed) => select(failed.map((issue) => issue._id)));
                }}
              />
            ) : null}
          </ListHeader>
          {notice ? <p className="p-4 text-sm text-muted-foreground">{notice}</p> : null}
          {results.map((issue) => (
            <IssueRow
              key={issue._id}
              projectId={projectId}
              canUseThreads={canUseThreads}
              issue={issue}
              repository={names.get(issue.repositoryId) ?? ""}
              href={hrefFor(issue.repositoryId, issue.number)}
              selectionDisabled={busy}
              selected={selectedIds.includes(issue._id)}
              onSelectedChange={(checked) => select(checked ? [...selectedIds, issue._id] : selectedIds.filter((id) => id !== issue._id))}
              task={taskRef(issue)}
              onTaskAction={taskAction(issue)}
              threadHref={threadHrefFor(issue.repositoryId, issue.number)}
            />
          ))}
        </SettingsCatalogListFrame>
      ) : allFailed ? (
        <EmptyState icon={CircleDot} title="Couldn't import issues" description={`${syncErrorText(failed[0].repository)}. A project admin can retry it in Integrations settings.`} />
      ) : tab === "open" && scope.some((connection) => !connection.repository.issuesImported) ? (
        <EmptyState icon={CircleDot} title="Importing issues…" description="They appear here as they arrive." />
      ) : status === "CanLoadMore" || status === "LoadingMore" ? (
        // A filtered page stops at its row cap, so an empty one only means no match in the rows read so far.
        <EmptyState icon={CircleDot} title="No matches in the newest issues" description="Load more to look further back." />
      ) : tab === "closed" && (list.importing || list.isLoadingMore) ? (
        <EmptyState icon={CircleDot} title="Importing closed issues…" description="They appear here as they arrive." />
      ) : (
        <EmptyState
          icon={CircleDot}
          title={narrowed ? `No ${tab} issues match these filters` : tab === "open" ? "No open issues" : "No closed issues"}
          description={
            narrowed ? "Clear the filters to see every issue." : tab === "open" ? "Open issues from the connected repositories show up here." : "Closed issues from the connected repositories show up here."
          }
          action={
            narrowed ? (
              <Button
                variant="secondary"
                onClick={() => {
                  onFiltersChange({ repositoryId: undefined, involves: undefined, labels: undefined });
                  searchRef.current?.focus();
                }}
              >
                Clear filters
              </Button>
            ) : null
          }
        />
      )}
      <ImportIssuesDialog
        projectId={projectId}
        issues={importing?.issues ?? null}
        onClose={() => setImporting(null)}
        onImported={() => importing?.bulk && select([])}
      />
      <LinkTaskDialog projectId={projectId} organizationSlug={organizationSlug} issue={linking} onClose={() => setLinking(null)} />
      {list.hasMore && !search.active ? (
        <Button variant="outline" size="sm" className="self-start" disabled={list.isLoadingMore} onClick={list.loadMore}>
          {list.isLoadingMore ? "Loading…" : "Load more"}
        </Button>
      ) : null}
    </>
  );
}

/** Live results: temporary rows in every state, with GitHub's partial and failed answers named. */
function SearchResults({
  projectId,
  canUseThreads,
  search,
  names,
  hrefFor,
  threadHrefFor,
  notices,
  onTaskAction,
  onClear,
}: {
  projectId: Id<"projects">;
  canUseThreads: boolean;
  onClear: () => void;
  search: ReturnType<typeof useIssueSearch>;
  names: Map<string, string>;
  hrefFor: (repositoryId: string, number: number) => RouteTarget;
  threadHrefFor: (repositoryId: string, number: number) => RouteTarget | undefined;
  notices: string[];
  /** A hit carries no task: an import or link skips one the project tracks and says so. */
  onTaskAction: (issue: ImportTarget) => ((action: TaskAction) => void) | undefined;
}) {
  return (
    <>
      {notices.length ? (
        <div role="status" className="rounded-lg bg-muted px-4 py-3 text-sm">
          {notices.map((notice) => (
            <p key={notice}>{notice}</p>
          ))}
        </div>
      ) : null}
      {search.loading && !search.results.length ? (
        <ListSkeleton />
      ) : search.results.length ? (
        <SettingsCatalogListFrame>
          {search.results.map((issue) => (
            <IssueRow
              key={`${issue.repositoryId}#${issue.number}`}
              projectId={projectId}
              canUseThreads={canUseThreads}
              issue={issue}
              repository={names.get(issue.repositoryId) ?? ""}
              href={hrefFor(issue.repositoryId, issue.number)}
              onTaskAction={onTaskAction(issue)}
              threadHref={threadHrefFor(issue.repositoryId, issue.number)}
            />
          ))}
        </SettingsCatalogListFrame>
      ) : search.retryable ? null : (
        <EmptyState
          icon={CircleDot}
          title="No matching issues"
          description="GitHub found nothing for this search in the connected repositories."
          action={
            <Button variant="secondary" onClick={onClear}>
              Clear search
            </Button>
          }
        />
      )}
      {search.retryable ? (
        <div className="flex items-center gap-3 text-sm text-destructive">
          <span>{search.error ?? "Some repositories weren't searched."}</span>
          <Button variant="outline" size="sm" disabled={search.loading} onClick={search.loadMore}>
            Retry
          </Button>
        </div>
      ) : search.hasMore ? (
        <Button variant="outline" size="sm" className="self-start" disabled={search.loading} onClick={search.loadMore}>
          {search.loading ? "Loading…" : "Load more"}
        </Button>
      ) : null}
    </>
  );
}

/** Always shown, like the PR list's bulk bar: the count, then the selection's actions and Clear. */
function ListHeader({
  rows,
  selectedIds,
  onSelectionChange,
  busy,
  children,
}: {
  rows: IssueSummary[];
  selectedIds: Id<"integrationIssues">[];
  onSelectionChange: (ids: Id<"integrationIssues">[]) => void;
  /** A batch is writing, so the selection holds still. */
  busy: boolean;
  /** Actions on the selection. */
  children?: React.ReactNode;
}) {
  const count = selectedIds.length;
  return (
    <div className="flex min-h-12 flex-wrap items-center gap-3 rounded-t-lg bg-muted/40 px-4 py-2">
      <Checkbox
        aria-label="Select all visible issues"
        disabled={busy}
        checked={count === rows.length ? true : count ? "indeterminate" : false}
        onCheckedChange={(checked) => onSelectionChange(checked === true ? rows.map((issue) => issue._id) : [])}
      />
      <span className="text-xs font-medium">
        {count ? `${count} of ${rows.length} selected` : `${rows.length} ${rows.length === 1 ? "issue" : "issues"}`}
      </span>
      {count ? (
        <div className="ml-auto flex items-center gap-2">
          {children}
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => onSelectionChange([])}>
            Clear
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** The list's shape: the tabs, search and filters (until they render), then the framed header and two-line rows. */
function ListSkeleton({ toolbar = false }: { toolbar?: boolean }) {
  return (
    <div className="flex flex-col gap-5" aria-label="Loading issues">
      {toolbar ? (
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex gap-1">
            <Skeleton className="h-8 w-20" />
            <Skeleton className="h-8 w-20" />
          </div>
          <div className="flex w-full items-center gap-2">
            <Skeleton className="h-8 min-w-56 flex-1" />
            <Skeleton className="h-8 w-32" />
            <Skeleton className="h-8 w-36" />
            <Skeleton className="h-8 w-24" />
            <Skeleton className="h-8 w-24" />
          </div>
        </div>
      ) : null}
      <SettingsCatalogListFrame>
        <div className="flex min-h-12 items-center gap-3 px-4 py-2">
          <Skeleton className="size-4" />
          <Skeleton className="h-3 w-16" />
        </div>
        {Array.from({ length: 4 }).map((_, index) => (
          <div key={index} className="flex items-center gap-3 p-4">
            <Skeleton className="size-4 self-start" />
            <div className="flex-1 space-y-1">
              <div className="flex h-5 items-center">
                <Skeleton className="h-3.5 w-2/5" />
              </div>
              <div className="flex h-4 items-center">
                <Skeleton className="h-3 w-3/5" />
              </div>
            </div>
          </div>
        ))}
      </SettingsCatalogListFrame>
    </div>
  );
}
