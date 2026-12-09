"use client";

import { useState } from "react";
import { usePaginatedQuery, useQuery } from "convex/react";
import { ChevronDown, CircleDot, Github } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { SettingsCatalogListFrame } from "@/components/blocks/settings-catalog/settings-catalog-list-frame";
import { NoAccess } from "@/components/blocks/no-access";
import { EmptyState } from "@/components/custom/empty-state";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppConvexAuth } from "@/lib/auth/hooks";
import { AppLink, appRoute, useNavigation, useRouteParams, type RouteTarget } from "@/lib/navigation";
import { useCurrentOrgProject } from "@/lib/routing/current-org-project-context";
import { repositoryName } from "../pull-request-browser";
import { resolveRepository, syncErrorText, useIntegrationStatus, type IntegrationStatus } from "../use-integration-status";
import { IssueBrowser, IssueBrowserSkeleton } from "./issue-browser";
import { IssueReader } from "./issue-reader";
import { IssueReaderSkeleton } from "./issue-reader-skeleton";
import { IssueRow, type IssueSummary } from "./issue-row";

type Connection = IntegrationStatus["connections"][number];

const PAGE_SIZE = 30;

/** The project's open GitHub issues, or the reader when `?repo=&issue=` name one (docs/specs/github-issues.md). The filter survives opening one. */
export function IssuesPage() {
  const { organizationSlug, projectAlias } = useRouteParams<{ organizationSlug: string; projectAlias: string }>();
  const { organizationId } = useCurrentOrgProject();
  const { isAuthenticated } = useAppConvexAuth();
  const project = useQuery(api.projects.core.getByAlias, isAuthenticated ? { organizationId, alias: projectAlias } : "skip");
  const status = useIntegrationStatus(project?._id);
  const [repositoryId, setRepositoryId] = useState<string | undefined>(undefined);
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
      <main className="flex h-svh min-h-0 flex-col bg-background text-foreground md:flex-row">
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
                repositoryId={repositoryId}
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
            <IssueList projectId={project._id} active={active} repositoryId={repositoryId} onRepositoryChange={setRepositoryId} hrefFor={issueHref} />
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

function IssueList({
  projectId,
  active,
  repositoryId,
  onRepositoryChange,
  hrefFor,
}: {
  projectId: Id<"projects">;
  active: Connection[];
  repositoryId: string | undefined;
  onRepositoryChange: (repositoryId: string | undefined) => void;
  hrefFor: (repositoryId: string, number: number) => RouteTarget;
}) {
  // A filter naming a repository that was disconnected meanwhile falls back to all.
  const filtered = active.find((connection) => connection.repositoryId === repositoryId);
  const scope = filtered ? [filtered] : active;
  const { results, status, loadMore } = usePaginatedQuery(
    api.integrations.github.issues.list,
    { projectId, repositoryId: filtered?.repositoryId },
    { initialNumItems: PAGE_SIZE }
  );
  const names = new Map(active.map((connection) => [connection.repositoryId as string, repositoryName(connection)]));
  const failed = scope.filter((connection) => connection.repository.syncStatus === "error");
  // With nothing stored and every repository failing, the empty state carries the error instead.
  const allFailed = failed.length > 0 && failed.length === scope.length && results.length === 0 && status !== "LoadingFirstPage";
  // Changing the repository filter clears the selection, and an issue that leaves the list leaves it.
  const [selection, setSelection] = useState<{ scope: string | undefined; ids: Id<"integrationIssues">[] }>({ scope: repositoryId, ids: [] });
  const selectedIds = selection.scope === repositoryId ? selection.ids.filter((id) => results.some((issue) => issue._id === id)) : [];
  const select = (ids: Id<"integrationIssues">[]) => setSelection({ scope: repositoryId, ids });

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
      <div className="flex flex-wrap items-center gap-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="settings" aria-label="Filter by repository">
              {filtered ? repositoryName(filtered) : "All repositories"}
              <ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-max">
            <DropdownMenuRadioGroup value={filtered?.repositoryId ?? "all"} onValueChange={(value) => onRepositoryChange(value === "all" ? undefined : value)}>
              <DropdownMenuRadioItem value="all">All repositories</DropdownMenuRadioItem>
              {active.map((connection) => (
                <DropdownMenuRadioItem key={connection.repositoryId} value={connection.repositoryId}>
                  {repositoryName(connection)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {status === "LoadingFirstPage" ? (
        <ListSkeleton />
      ) : results.length ? (
        <SettingsCatalogListFrame>
          <ListHeader rows={results} selectedIds={selectedIds} onSelectionChange={select} />
          {results.map((issue) => (
            <IssueRow
              key={issue._id}
              issue={issue}
              repository={names.get(issue.repositoryId) ?? ""}
              href={hrefFor(issue.repositoryId, issue.number)}
              selected={selectedIds.includes(issue._id)}
              onSelectedChange={(checked) => select(checked ? [...selectedIds, issue._id] : selectedIds.filter((id) => id !== issue._id))}
            />
          ))}
        </SettingsCatalogListFrame>
      ) : allFailed ? (
        <EmptyState icon={CircleDot} title="Couldn't import issues" description={`${syncErrorText(failed[0].repository)}. A project admin can retry it in Integrations settings.`} />
      ) : scope.some((connection) => !connection.repository.issuesImported) ? (
        <EmptyState icon={CircleDot} title="Importing issues…" description="They appear here as they arrive." />
      ) : (
        <EmptyState
          icon={CircleDot}
          title="No open issues"
          description="Open issues from the connected repositories show up here."
          action={
            filtered ? (
              <Button variant="secondary" onClick={() => onRepositoryChange(undefined)}>
                Clear filters
              </Button>
            ) : null
          }
        />
      )}
      {status === "CanLoadMore" || status === "LoadingMore" ? (
        <Button variant="outline" size="sm" className="self-start" disabled={status === "LoadingMore"} onClick={() => loadMore(PAGE_SIZE)}>
          {status === "LoadingMore" ? "Loading…" : "Load more"}
        </Button>
      ) : null}
    </>
  );
}

/** Always shown, like the PR list's bulk bar; actions arrive in later slices. */
function ListHeader({
  rows,
  selectedIds,
  onSelectionChange,
}: {
  rows: IssueSummary[];
  selectedIds: Id<"integrationIssues">[];
  onSelectionChange: (ids: Id<"integrationIssues">[]) => void;
}) {
  const count = selectedIds.length;
  return (
    <div className="flex min-h-12 flex-wrap items-center gap-3 rounded-t-lg bg-muted/40 px-4 py-2">
      <Checkbox
        aria-label="Select all visible issues"
        checked={count === rows.length ? true : count ? "indeterminate" : false}
        onCheckedChange={(checked) => onSelectionChange(checked === true ? rows.map((issue) => issue._id) : [])}
      />
      <span className="text-xs font-medium">
        {count ? `${count} of ${rows.length} selected` : `${rows.length} ${rows.length === 1 ? "issue" : "issues"}`}
      </span>
      {count ? (
        <Button variant="ghost" size="sm" className="ml-auto" onClick={() => onSelectionChange([])}>
          Clear
        </Button>
      ) : null}
    </div>
  );
}

/** The list's shape: the filter (until it renders), then the framed header and two-line rows. */
function ListSkeleton({ toolbar = false }: { toolbar?: boolean }) {
  return (
    <div className="flex flex-col gap-5" aria-label="Loading issues">
      {toolbar ? <Skeleton className="h-8 w-36" /> : null}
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
