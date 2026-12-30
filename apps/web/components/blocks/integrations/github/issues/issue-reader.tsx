"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useAction, useQuery } from "convex/react";
import { ArrowUpRight, ChevronRight, CircleDot, RefreshCw, RotateCcw } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { errors } from "@/convex/integrations/github/errors";
import { toAttachedIssue } from "@/convex/lib/contracts/github";
import type { Id } from "@/convex/_generated/dataModel";
import { EmptyState } from "@/components/custom/empty-state";
import { Button } from "@/components/ui/button";
import { getErrorMessage } from "@/lib/errors";
import { AppLink, appRoute, useNavigation, type RouteTarget } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { GithubReferencesContext } from "../github-markdown";
import { useGithubCommenting } from "../pull-request-comments";
import type { IntegrationStatus } from "../use-integration-status";
import { IssueOverviewPane, IssueStateIcon, type IssueOverview, type IssueOverviewState, type IssueView, type OverviewChange } from "./issue-overview";
import { IssueReaderSkeleton } from "./issue-reader-skeleton";
import { IssueStateActions } from "./issue-state-actions";

type Held = { request: number; state: IssueOverviewState; /** The last loaded copy, kept through a failed Refresh. */ last: IssueOverview | null };
type OverviewUpdate = Parameters<OverviewChange>[0];

/**
 * One issue: the live stored row, plus GitHub's body, comments, and events read
 * once and held until Refresh. An issue Convoy never stored shows GitHub's live copy.
 */
export function IssueReader({
  projectId,
  repositoryId,
  number,
  status,
  organizationSlug,
  projectAlias,
  listHref,
}: {
  projectId: Id<"projects">;
  repositoryId: string;
  number: number;
  status: IntegrationStatus | null;
  organizationSlug: string;
  projectAlias: string;
  /** The list this was opened from, as deep as it was. */
  listHref: RouteTarget;
}) {
  const result = useQuery(api.integrations.github.issues.get, { projectId, repositoryId, number });
  const readOverview = useAction(api.integrations.github.issues.readOverview);
  const navigation = useNavigation();
  // GitHub numbers issues and PRs together, so a `#n` link may land on a PR.
  const openPullRequest = useEffectEvent(() => navigation.replace(appRoute.projectPullRequest(organizationSlug, projectAlias, repositoryId, number)));
  const readable = Boolean(result);
  // Bumped by Refresh/Retry; a held result for an older request reads as loading.
  const [request, setRequest] = useState(0);
  const [held, setHeld] = useState<Held | null>(null);
  if (!readable && held) {
    // Access lost: drop what GitHub returned.
    setHeld(null);
  }
  const state: IssueOverviewState = readable && held?.request === request ? held.state : { kind: "loading" };
  // The held copy stays put through a Refresh, and through one that fails.
  const issue: IssueView | null = result?.issue ?? (readable ? (held?.last?.issue ?? null) : null);
  // Every write GitHub answered, replayed over a read that may have started before it landed.
  const writes = useRef<OverviewUpdate[]>([]);
  // GitHub's answer to a write patches the held Overview, so it updates without another read.
  const onOverviewChange: OverviewChange = (update) => {
    writes.current.push(update);
    // A failed Refresh keeps the last copy on screen, so it takes the answer too.
    setHeld((previous) => {
      if (!previous?.last) return previous;
      const last = update(previous.last);
      return { ...previous, last, state: previous.state.kind === "loaded" ? { kind: "loaded", overview: last } : previous.state };
    });
  };
  const load = () => setRequest((value) => value + 1);
  const selfHref = appRoute.projectIssue(organizationSlug, projectAlias, repositoryId, number);
  const commenting = useGithubCommenting({
    projectId,
    repositoryId,
    number,
    organizationSlug,
    archived: false,
    returnTo: selfHref,
    onCommentsChange: (change) => onOverviewChange((overview) => ({ ...overview, comments: change(overview.comments) })),
  });

  useEffect(() => {
    if (!readable) return;
    let live = true;
    const from = writes.current.length;
    readOverview({ projectId, repositoryId, number }).then(
      (answer: IssueOverview) => {
        if (!live) return;
        const overview = writes.current.slice(from).reduce((held, write) => write(held), answer);
        setHeld({ request, state: { kind: "loaded", overview }, last: overview });
      },
      (error: unknown) => {
        if (!live) return;
        const message = getErrorMessage(error, "Could not load the issue");
        if (message === errors.ISSUE_IS_PULL_REQUEST) return openPullRequest();
        setHeld((previous) => ({ request, state: { kind: "error", message }, last: previous?.last ?? null }));
      }
    );
    return () => {
      live = false;
    };
  }, [number, projectId, readOverview, readable, repositoryId, request]);

  const repository = status?.connections.find((connection) => connection.repositoryId === repositoryId)?.repository;
  const githubUrl = repository ? `${repository.htmlUrl}/issues/${number}` : null;
  const unavailable = result === null || (!issue && state.kind === "error");
  if (!issue && !unavailable) return <IssueReaderSkeleton />;

  // A breadcrumb, as in Linear: the title shows once, in the page. It stays when the issue can't be read.
  const header = (
    <header className="@container/issue-header flex h-14 shrink-0 items-center gap-3 border-b px-4">
      <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
        <AppLink href={listHref} className="shrink-0 text-muted-foreground hover:text-foreground">
          Issues
        </AppLink>
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
        {repository ? (
          <>
            <span className="hidden min-w-0 truncate text-muted-foreground @md/issue-header:inline">
              {repository.owner}/{repository.name}
            </span>
            <ChevronRight className="hidden size-3.5 shrink-0 text-muted-foreground @md/issue-header:block" />
          </>
        ) : null}
        <span aria-current="page" className="flex shrink-0 items-center gap-1.5 font-medium">
          {issue ? <IssueStateIcon state={issue.state} className="size-3.5" /> : null}#{number}
        </span>
      </nav>
      {issue ? (
        <>
          <IssueStateActions target={{ projectId, repositoryId, number }} issue={issue} commenting={commenting} />
          <Button variant="ghost" size="icon-sm" aria-label="Refresh from GitHub" title="Refresh from GitHub" disabled={state.kind === "loading"} onClick={load}>
            <RefreshCw className={cn(state.kind === "loading" && "animate-spin")} />
          </Button>
        </>
      ) : null}
      {githubUrl ? (
        <Button variant="ghost" size="icon-sm" aria-label="Open on GitHub" title="Open on GitHub" asChild>
          <a href={githubUrl} target="_blank" rel="noreferrer">
            <ArrowUpRight />
          </a>
        </Button>
      ) : null}
    </header>
  );

  if (!issue) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {header}
        <EmptyState
          fill
          icon={CircleDot}
          title="This issue isn't available"
          description={result === null ? "The workspace's GitHub connection was removed, or you no longer have access." : state.kind === "error" ? state.message : ""}
          action={
            <div className="flex gap-2">
              {result === null ? null : (
                <Button variant="outline" onClick={load}>
                  <RotateCcw />
                  Retry
                </Button>
              )}
              <Button variant="ghost" asChild>
                <AppLink href={listHref}>Back to issues</AppLink>
              </Button>
            </div>
          }
        />
      </div>
    );
  }

  const trackedRefId = result?.trackedTask ? `${projectAlias}-${result.trackedTask.refNumber}` : null;
  const trackedRef = result?.trackedTask && trackedRefId ? { taskId: result.trackedTask.taskId, refId: trackedRefId, href: appRoute.task(organizationSlug, trackedRefId) } : undefined;

  return (
    <GithubReferencesContext.Provider value={{ organizationSlug, projectAlias, repositoryId }}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {header}
        {commenting.connect.dialog}
        <div className="@container min-h-0 flex-1 overflow-auto">
          <IssueOverviewPane
            issue={issue}
            state={state}
            onRetry={load}
            onOverviewChange={onOverviewChange}
            commenting={commenting}
            repositoryId={repositoryId}
            organizationSlug={organizationSlug}
            projectAlias={projectAlias}
            returnTo={selfHref}
            task={trackedRef}
            attachedIssue={repository ? toAttachedIssue({ owner: repository.owner, name: repository.name, number }) : null}
            linkedPullRequests={result?.issue?.linkedPullRequests}
          />
        </div>
      </div>
    </GithubReferencesContext.Provider>
  );
}
