"use client";

import type { ReactNode } from "react";
import type { FunctionReturnType } from "convex/server";
import { CircleCheck, CircleDot, CircleSlash, GitCommitHorizontal, Link2, Milestone, Pencil, RotateCcw, Tag, UserMinus, UserPlus, type LucideIcon } from "lucide-react";
import type { api } from "@/convex/_generated/api";
import type { TimelineSources } from "@/convex/tasks/lib/timeline/validators";
import { EmptyValue } from "@/components/blocks/tasks/task-table/badges";
import { TaskLabelChip } from "@/components/blocks/tasks/task-label-picker";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { badgeVariants } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { RouteTarget } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { GithubMarkdown } from "../github-markdown";
import { mentionCandidates, PullRequestActivityComposer, type GithubCommenting } from "../pull-request-comments";
import { ActivityRowsSkeleton, ActivitySection, commentEntries, Property, SummaryItem, type ActivityEntry } from "../pull-request-overview";
import { DescriptionSkeleton } from "./issue-reader-skeleton";

export type IssueOverview = FunctionReturnType<typeof api.integrations.github.issues.readOverview>;
/** What the reader shows: the stored row, or GitHub's live copy of one Convoy never stored. */
export type IssueView = IssueOverview["issue"];
type IssueEvent = IssueOverview["events"][number];
export type IssueOverviewState = { kind: "loading" } | { kind: "loaded"; overview: IssueOverview } | { kind: "error"; message: string };

/** The playground mockup's glyphs: open green, completed violet, not planned grey. */
const ISSUE_STATES: Record<IssueView["state"], { icon: LucideIcon; className: string; label: string }> = {
  open: { icon: CircleDot, className: "text-success", label: "Open" },
  completed: { icon: CircleCheck, className: "text-violet-600 dark:text-violet-400", label: "Closed as completed" },
  not_planned: { icon: CircleSlash, className: "text-muted-foreground", label: "Closed as not planned" },
};

export function IssueStateIcon({ state, className }: { state: IssueView["state"]; className?: string }) {
  const { icon: Icon, className: color, label } = ISSUE_STATES[state];
  return <Icon className={cn("size-4 shrink-0", color, className)} aria-label={label} role="img" />;
}

function Subject({ event }: { event: IssueEvent }) {
  return event.url ? (
    <a href={event.url} target="_blank" rel="noreferrer" className="text-foreground hover:underline">
      {event.subject}
    </a>
  ) : (
    <span className="text-foreground">{event.subject}</span>
  );
}

const ICON = "size-3.5";
/** Each timeline kind's rail icon and sentence. */
const EVENTS: Record<IssueEvent["kind"], { icon: (event: IssueEvent) => ReactNode; text: (event: IssueEvent) => ReactNode }> = {
  labeled: { icon: () => <Tag className={ICON} />, text: (event) => `${event.actor} added the ${event.subject} label` },
  unlabeled: { icon: () => <Tag className={ICON} />, text: (event) => `${event.actor} removed the ${event.subject} label` },
  assigned: {
    icon: () => <UserPlus className={ICON} />,
    text: (event) => (event.actor === event.subject ? `${event.actor} self-assigned this` : `${event.actor} assigned ${event.subject}`),
  },
  unassigned: {
    icon: () => <UserMinus className={ICON} />,
    text: (event) => (event.actor === event.subject ? `${event.actor} removed their assignment` : `${event.actor} unassigned ${event.subject}`),
  },
  milestoned: { icon: () => <Milestone className={ICON} />, text: (event) => `${event.actor} added this to the ${event.subject} milestone` },
  demilestoned: { icon: () => <Milestone className={ICON} />, text: (event) => `${event.actor} removed this from the ${event.subject} milestone` },
  renamed: {
    icon: () => <Pencil className={ICON} />,
    text: (event) => (
      <>
        {event.actor} changed the title to <Subject event={event} />
      </>
    ),
  },
  closed: {
    icon: (event) => <IssueStateIcon state={event.reason ?? "completed"} className={ICON} />,
    text: (event) => `${event.actor} closed this as ${event.reason === "not_planned" ? "not planned" : "completed"}`,
  },
  reopened: { icon: () => <IssueStateIcon state="open" className={ICON} />, text: (event) => `${event.actor} reopened this` },
  "cross-referenced": {
    icon: () => <Link2 className={ICON} />,
    text: (event) => (
      <>
        {event.actor} mentioned this in <Subject event={event} />
      </>
    ),
  },
  referenced: {
    icon: () => <GitCommitHorizontal className={ICON} />,
    text: (event) => (
      <>
        {event.actor} referenced this in commit <Subject event={event} />
      </>
    ),
  },
};

const LoadingRows = () => (
  <div aria-label="Loading activity">
    <ActivityRowsSkeleton />
  </div>
);

/** GitHub's markdown headings sit near the title's size; here they drop to body size so the title stays the one big line. */
const QUIET_HEADINGS =
  "[&_:is(h1,h2,h3,h4,h5,h6)]:mt-5! [&_:is(h1,h2,h3,h4,h5,h6)]:mb-1.5! [&_:is(h1,h2,h3,h4,h5,h6)]:text-sm! [&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold!";

function StatusValue({ state, chip = false }: { state: IssueView["state"]; chip?: boolean }) {
  return (
    <span
      className={cn(
        "flex items-center gap-2",
        chip && cn(badgeVariants({ variant: "outline" }), "h-7 shrink-0 gap-1.5 px-2.5 text-sm @4xl:hidden")
      )}
    >
      <IssueStateIcon state={state} className={chip ? "size-3.5" : undefined} />
      {ISSUE_STATES[state].label}
    </span>
  );
}

const labelChips = (issue: IssueView) =>
  issue.labels.map((label) => <TaskLabelChip key={label.name} label={{ name: label.name, color: label.color ? `#${label.color}` : undefined }} />);

/** Description and Activity in the main column, read-only properties beside it (docs/specs/github-issues.md#reader). */
export function IssueOverviewPane({
  issue,
  state,
  onRetry,
  commenting,
  repositoryId,
  organizationSlug,
  projectAlias,
  returnTo,
}: {
  issue: IssueView;
  state: IssueOverviewState;
  onRetry: () => void;
  commenting: GithubCommenting;
  repositoryId: string;
  organizationSlug: string;
  projectAlias: string;
  /** The reader, so Connect comes back to it. */
  returnTo: RouteTarget;
}) {
  const overview = state.kind === "loaded" ? state.overview : null;
  const composer = (
    <PullRequestActivityComposer
      commenting={commenting}
      returnTo={returnTo}
      draftKey={`convoy:github:issue-comment-draft:${organizationSlug}:${projectAlias}:${repositoryId}:${issue.number}`}
      mentions={mentionCandidates({ assignees: issue.assignees, comments: overview?.comments ?? [] }, issue.author)}
    />
  );
  const build = (sources: TimelineSources): ActivityEntry[] =>
    overview
      ? [
          ...(sources.activity
            ? [
                { kind: "activity" as const, key: "opened", at: issue.providerCreatedAt, icon: <IssueStateIcon state="open" className={ICON} />, text: `${issue.author} opened this issue` },
                ...overview.events.map((event) => ({ kind: "activity" as const, key: `event:${event.id}`, at: event.at, icon: EVENTS[event.kind].icon(event), text: EVENTS[event.kind].text(event) })),
              ]
            : []),
          ...(sources.comments ? commentEntries(overview.comments, commenting) : []),
        ]
      : [];

  return (
    <div className="mx-auto grid w-full max-w-6xl gap-12 px-4 pt-4 pb-6 @xl:px-8 @xl:pt-12 @4xl:grid-cols-[minmax(0,1fr)_16rem]">
      <div className="min-w-0">
        {/* Too narrow for the properties column: Status moves beside the title and the rest into the summary row. */}
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-xl font-semibold">
            {issue.title} <span className="font-normal text-muted-foreground">#{issue.number}</span>
          </h2>
          <StatusValue state={issue.state} chip />
        </div>
        <section aria-label="Issue summary" className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs empty:hidden @4xl:hidden">
          {issue.assignees.length ? <SummaryItem label="Assignees">{issue.assignees.map(({ login }) => login).join(", ")}</SummaryItem> : null}
          {issue.labels.length ? <SummaryItem label="Labels">{labelChips(issue)}</SummaryItem> : null}
          {overview?.milestone ? (
            <SummaryItem label="Milestone">
              <a href={overview.milestone.url} target="_blank" rel="noreferrer" className="text-foreground hover:underline">
                {overview.milestone.title}
              </a>
            </SummaryItem>
          ) : null}
        </section>
        <section aria-label="Description" className={cn("mt-6", QUIET_HEADINGS)}>
          {state.kind === "loading" ? <DescriptionSkeleton /> : null}
          {state.kind === "error" ? (
            <div className="flex items-center gap-3 rounded-lg border bg-card edge-quiet px-3 py-2 text-sm text-destructive">
              <span className="flex-1">{state.message}</span>
              <Button variant="outline" size="sm" onClick={onRetry}>
                <RotateCcw />
                Retry
              </Button>
            </div>
          ) : null}
          {overview ? (
            overview.body.trim() ? (
              <GithubMarkdown>{overview.body}</GithubMarkdown>
            ) : (
              <p className="text-sm text-muted-foreground">No description.</p>
            )
          ) : null}
        </section>
        {/* Always mounted, so a Refresh never discards the composer's draft or files. */}
        <ActivitySection
          build={build}
          hasThreadSource={false}
          composer={composer}
          commenting={commenting}
          organizationSlug={organizationSlug}
          projectAlias={projectAlias}
          subject="issue"
          placeholder={overview ? undefined : state.kind === "loading" ? <LoadingRows /> : null}
        />
      </div>
      <aside aria-label="Issue properties" className="hidden space-y-6 text-sm @4xl:block">
        <Property label="Status">
          <StatusValue state={issue.state} />
        </Property>
        <Property label="Assignees">
          {issue.assignees.length ? (
            issue.assignees.map((assignee) => (
              <span key={assignee.login} className="flex items-center gap-2">
                <Avatar className="size-5">
                  <AvatarImage src={assignee.avatarUrl ?? undefined} />
                  <AvatarFallback className="text-[10px]">{assignee.login.slice(0, 2).toUpperCase()}</AvatarFallback>
                </Avatar>
                {assignee.login}
              </span>
            ))
          ) : (
            <span className="flex h-5 items-center">
              <EmptyValue />
            </span>
          )}
        </Property>
        <Property label="Labels">
          {issue.labels.length ? (
            <div className="flex flex-wrap gap-1">{labelChips(issue)}</div>
          ) : (
            <span className="flex h-5 items-center">
              <EmptyValue />
            </span>
          )}
        </Property>
        {overview?.milestone ? (
          <Property label="Milestone">
            <a href={overview.milestone.url} target="_blank" rel="noreferrer" className="hover:underline">
              {overview.milestone.title}
            </a>
          </Property>
        ) : null}
      </aside>
    </div>
  );
}
