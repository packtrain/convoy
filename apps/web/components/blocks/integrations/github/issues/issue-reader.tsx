"use client";

import { useEffect, useRef, useState } from "react";
import { useAction, useQuery } from "convex/react";
import { ArrowUpRight, ChevronRight, CircleDot, RefreshCw, RotateCcw } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { EmptyState } from "@/components/custom/empty-state";
import { Button } from "@/components/ui/button";
import { getErrorMessage } from "@/lib/errors";
import { AppLink, appRoute } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { useGithubCommenting, type CommentsChange } from "../pull-request-comments";
import type { IntegrationStatus } from "../use-integration-status";
import { IssueOverviewPane, IssueStateIcon, type IssueOverview, type IssueOverviewState, type IssueView } from "./issue-overview";
import { IssueReaderSkeleton } from "./issue-reader-skeleton";
import { IssueStateActions } from "./issue-state-actions";

type Held = { request: number; state: IssueOverviewState; /** The last loaded copy, kept through a failed Refresh. */ issue: IssueView | null };
type CommentsUpdate = Parameters<CommentsChange>[0];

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
}: {
  projectId: Id<"projects">;
  repositoryId: string;
  number: number;
  status: IntegrationStatus | null;
  organizationSlug: string;
  projectAlias: string;
}) {
  const result = useQuery(api.integrations.github.issues.get, { projectId, repositoryId, number });
  const readOverview = useAction(api.integrations.github.issues.readOverview);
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
  const issue = result?.issue ?? (readable ? (held?.issue ?? null) : null);
  // Every comment write GitHub answered, replayed over a read that may have started before it landed.
  const writes = useRef<CommentsUpdate[]>([]);
  const load = () => setRequest((value) => value + 1);
  const selfHref = appRoute.projectIssue(organizationSlug, projectAlias, repositoryId, number);
  const listHref = appRoute.projectIssues(organizationSlug, projectAlias);
  const commenting = useGithubCommenting({
    projectId,
    repositoryId,
    number,
    organizationSlug,
    archived: false,
    returnTo: selfHref,
    // GitHub's answer to a write patches the held Overview, so it updates without another read.
    onCommentsChange: (change) => {
      writes.current.push(change);
      setHeld((previous) =>
        previous?.state.kind === "loaded"
          ? { ...previous, state: { kind: "loaded", overview: { ...previous.state.overview, comments: change(previous.state.overview.comments) } } }
          : previous
      );
    },
  });

  useEffect(() => {
    if (!readable) return;
    let live = true;
    const from = writes.current.length;
    readOverview({ projectId, repositoryId, number }).then(
      (answer: IssueOverview) => {
        if (!live) return;
        const overview = { ...answer, comments: writes.current.slice(from).reduce((comments, write) => write(comments), answer.comments) };
        setHeld({ request, state: { kind: "loaded", overview }, issue: overview.issue });
      },
      (error: unknown) =>
        live &&
        setHeld((previous) => ({ request, state: { kind: "error", message: getErrorMessage(error, "Could not load the issue") }, issue: previous?.issue ?? null }))
    );
    return () => {
      live = false;
    };
  }, [number, projectId, readOverview, readable, repositoryId, request]);

  if (result === null || (!issue && state.kind === "error")) {
    return (
      <EmptyState
        fill
        icon={CircleDot}
        title="This issue isn't available"
        description={result === null ? "The project's GitHub connection was removed, or you no longer have access." : state.kind === "error" ? state.message : ""}
        action={
          result === null ? null : (
            <Button variant="outline" onClick={load}>
              <RotateCcw />
              Retry
            </Button>
          )
        }
      />
    );
  }
  if (!issue) return <IssueReaderSkeleton />;

  const repository = status?.connections.find((connection) => connection.repositoryId === repositoryId)?.repository;
  const githubUrl = repository ? `${repository.htmlUrl}/issues/${number}` : null;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* A breadcrumb, as in Linear: the title shows once, in the page. */}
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
            <IssueStateIcon state={issue.state} className="size-3.5" />#{number}
          </span>
        </nav>
        <IssueStateActions target={{ projectId, repositoryId, number }} issue={issue} commenting={commenting} />
        <Button variant="ghost" size="icon-sm" aria-label="Refresh from GitHub" title="Refresh from GitHub" disabled={state.kind === "loading"} onClick={load}>
          <RefreshCw className={cn(state.kind === "loading" && "animate-spin")} />
        </Button>
        {githubUrl ? (
          <Button variant="ghost" size="icon-sm" aria-label="Open on GitHub" title="Open on GitHub" asChild>
            <a href={githubUrl} target="_blank" rel="noreferrer">
              <ArrowUpRight />
            </a>
          </Button>
        ) : null}
      </header>
      {commenting.connect.dialog}
      <div className="@container min-h-0 flex-1 overflow-auto">
        <IssueOverviewPane
          issue={issue}
          state={state}
          onRetry={load}
          commenting={commenting}
          repositoryId={repositoryId}
          organizationSlug={organizationSlug}
          projectAlias={projectAlias}
          returnTo={selfHref}
        />
      </div>
    </div>
  );
}
