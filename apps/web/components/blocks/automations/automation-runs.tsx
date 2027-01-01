"use client";

import { usePaginatedQuery } from "convex/react";
import { AlertTriangle, CircleCheck, CircleSlash, CircleX, Clock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/convex/_generated/api";
import type { AutomationRunReturn } from "@/convex/automations/lib/validators";
import { formatRelativeTime } from "@/lib/format-relative-time";
import { AppLink, appRoute, type RouteTarget } from "@/lib/navigation";
import { missingText } from "./automation-catalog";

const PAGE_SIZE = 10;

const OUTCOME_LOOK: Record<"ran" | "pending" | "queued" | NonNullable<AutomationRunReturn["reason"]>, { icon: typeof CircleCheck; className: string }> = {
  pending: { icon: Clock, className: "text-muted-foreground" },
  precheck: { icon: CircleSlash, className: "text-muted-foreground" },
  precheck_failed: { icon: CircleX, className: "text-destructive" },
  ran: { icon: CircleCheck, className: "text-muted-foreground" },
  queued: { icon: Clock, className: "text-muted-foreground" },
  failed: { icon: CircleX, className: "text-destructive" },
  unavailable: { icon: AlertTriangle, className: "text-warning" },
  run_limit: { icon: CircleSlash, className: "text-muted-foreground" },
  round_limit: { icon: CircleSlash, className: "text-muted-foreground" },
  has_task: { icon: CircleSlash, className: "text-muted-foreground" },
};

/** What a run did, or why it was skipped (docs/specs/automations.md#automation-runs). It names who the run ran as. */
function outcomeText(run: AutomationRunReturn): string {
  if (run.outcome === "ran") return "Ran";
  if (run.outcome === "queued") return "Queued: waiting for the automation space";
  if (run.outcome === "pending") return "Precheck pending";
  if (run.reason === "precheck") return `Skipped: ${run.error ?? "Precheck returned exit 1"}`;
  if (run.reason === "precheck_failed") return `Precheck failed: ${run.error ?? "the check did not finish"}`;
  if (run.reason === "unavailable") return run.missing ? `Skipped: ${missingText(run.missing, run.actingUserName)}` : "Skipped";
  if (run.reason === "run_limit") return "Skipped: Runs per hour reached, so the automation paused";
  if (run.reason === "round_limit") return "Skipped: round limit reached";
  if (run.reason === "has_task") return "Skipped: this item already has its task";
  return `Failed: ${run.error ?? "the run did not finish"}`;
}

/** A pull request or issue opens in Convoy, a commit on GitHub. A task run links its task beside it; a row from before OS-3107 stays text. */
function aboutLink(about: AutomationRunReturn["about"], organizationSlug: string, projectAlias: string): { href: RouteTarget | string; external: boolean } | null {
  switch (about.kind) {
    case "pull_request":
      return about.repositoryId && about.number !== undefined ? { href: appRoute.projectPullRequest(organizationSlug, projectAlias, about.repositoryId, about.number), external: false } : null;
    case "issue":
      return about.repositoryId && about.number !== undefined ? { href: appRoute.projectIssue(organizationSlug, projectAlias, about.repositoryId, about.number), external: false } : null;
    case "commit":
      return about.repository ? { href: `https://github.com/${about.repository}/commit/${about.sha}`, external: true } : null;
    case "connection_event":
      return about.url ? { href: about.url, external: true } : null;
    case "task":
      return null;
  }
}

/** The Automation's runs, newest first, a page at a time, with the task a run made. A thread link shows only for the viewer's own threads. */
export function AutomationRuns({
  automationId,
  organizationSlug,
  projectAlias,
}: {
  automationId: string;
  organizationSlug: string;
  projectAlias: string;
}) {
  const { results, status, loadMore } = usePaginatedQuery(api.automations.core.runs, { automationId }, { initialNumItems: PAGE_SIZE });
  if (status === "LoadingFirstPage") return <AutomationRunsSkeleton />;
  if (results.length === 0) return <p className="text-sm text-muted-foreground">No runs yet. A run shows here each time the trigger fires.</p>;
  return (
    <div className="space-y-2">
      <ul className="divide-y rounded-md border text-sm">
        {results.map((run) => {
          // A failure reads red, a skip that needs a fix amber, a limit skip muted, as GitHub Actions marks runs.
          const look = OUTCOME_LOOK[run.outcome === "skipped" ? (run.reason ?? "failed") : run.outcome];
          const about = aboutLink(run.about, organizationSlug, projectAlias);
          return (
            <li key={run._id} className="flex items-start gap-3 px-3 py-2.5">
              <look.icon className={`mt-0.5 size-4 shrink-0 ${look.className}`} aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <div className="truncate">
                  {about ? (
                    <AppLink href={about.href} {...(about.external ? { target: "_blank", rel: "noopener noreferrer" } : {})} className="hover:underline hover:underline-offset-4">
                      {run.aboutLabel}
                    </AppLink>
                  ) : (
                    run.aboutLabel
                  )}
                </div>
                <div className="wrap-anywhere text-xs text-muted-foreground">{outcomeText(run)}</div>
                {run.exitCode !== undefined && <div className="text-xs text-muted-foreground">Exit {run.exitCode}</div>}
              </div>
              <div className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
                {run.taskRef ? (
                  <AppLink href={appRoute.task(organizationSlug, run.taskRef)} className="underline underline-offset-4 hover:text-foreground">
                    {run.taskRef}
                  </AppLink>
                ) : null}
                {run.threadId ? (
                  <AppLink href={appRoute.projectThreadDetail(organizationSlug, projectAlias, run.threadId)} className="underline underline-offset-4 hover:text-foreground">
                    Open thread
                  </AppLink>
                ) : null}
                <span>{formatRelativeTime(run.at)}</span>
              </div>
            </li>
          );
        })}
      </ul>
      {status === "CanLoadMore" || status === "LoadingMore" ? (
        <Button type="button" variant="outline" size="sm" disabled={status === "LoadingMore"} onClick={() => loadMore(PAGE_SIZE)}>
          Load more
        </Button>
      ) : null}
    </div>
  );
}

/** The list's shape: two-line rows with the icon and the time, at their real padding (AGENTS.md rule 18). */
export function AutomationRunsSkeleton() {
  return (
    <ul className="divide-y rounded-md border" aria-label="Loading runs">
      {Array.from({ length: 3 }).map((_, index) => (
        <li key={index} className="flex items-start gap-3 px-3 py-2.5">
          <Skeleton className="mt-0.5 size-4 rounded-full" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <Skeleton className="h-4 w-64 max-w-full rounded-sm" />
            <Skeleton className="h-3 w-24 rounded-sm" />
          </div>
          <Skeleton className="h-3 w-12 rounded-sm" />
        </li>
      ))}
    </ul>
  );
}
