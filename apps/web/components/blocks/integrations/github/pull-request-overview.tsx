"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatDistanceToNow } from "date-fns";
import {
  Check,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CircleX,
  GitCommitHorizontal,
  GitPullRequest,
  Layers,
  MessageSquare,
  RotateCcw,
  X,
} from "lucide-react";
import { PullRequestChecksCard, TaskEvidenceCard } from "@/components/blocks/checks";
import { EmptyValue } from "@/components/blocks/tasks/task-table/badges";
import { TaskRefWithType } from "@/components/blocks/tasks/task-ref-with-type";
import { COMPOSER_OPEN_HIDES_HEADER_CLASS, TimelineHeader, TimelineThreadRowCard, type TimelineComposerMode } from "@/components/blocks/tasks/task-timeline";
import { TaskThreadComposer } from "@/components/blocks/tasks/task-thread-composer";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge, badgeVariants } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import type { Id } from "@/convex/_generated/dataModel";
import type { AttachedPullRequest } from "@/convex/lib/contracts/github";
import type { TimelineSources } from "@/convex/tasks/lib/timeline/validators";
import type { TaskSummary } from "@/convex/lib/contracts/taskSummaries";
import { AppLink, appRoute, type RouteTarget } from "@/lib/navigation";
import type { TimelineSortDirection, TimelineThreadRow } from "@/lib/tasks/timeline/rows";
import { cn } from "@/lib/utils";
import { checksRollup, GithubCheckList, ROLLUP_ICONS } from "./github-checks";
import { GithubMarkdown } from "./github-markdown";
import {
  ActivityComment,
  PullRequestActivityComposer,
  mentionCandidates,
  type GithubCommenting,
  type QuoteLine,
} from "./pull-request-comments";
import { AssigneesButton } from "./pull-request-assignees";
import { ReviewersButton } from "./pull-request-review";
import { reviewerStates, type ReviewerState } from "./pull-request-merge-status";
import { layerBelow, StackMap } from "./pull-request-stack";
import { PullRequestStatusSelect, writeBlocker } from "./pull-request-state-actions";
import { PullRequestFixButton, AttachedThreadsComposeButton, AttachedThreadsProperty, toTimelineThreadRow, usePullRequestThreads } from "./pull-request-threads";
import type { PullRequestOverview, PullRequestSummary, PullRequestView, ReferencedTask } from "./types";

const ago = (at: number) => formatDistanceToNow(at, { addSuffix: true });

export type OverviewState = { kind: "loading" } | { kind: "loaded"; overview: PullRequestOverview } | { kind: "error"; message: string };

/** A card whose header unfolds what it hides, with a chevron showing the state. */
function FoldCard({
  icon,
  title,
  subtitle,
  label,
  open,
  onToggle,
  action,
  children,
}: {
  icon: ReactNode;
  title: ReactNode;
  subtitle: ReactNode;
  /** What unfolding shows; omit when nothing is hidden. */
  label?: string;
  open: boolean;
  onToggle: () => void;
  /** Sits above the header's fold button, e.g. Fix. */
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="overflow-hidden rounded-lg border bg-card edge-quiet">
      <div className="relative flex items-center gap-3 p-3 pr-10">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted">{icon}</div>
        <div className="flex min-w-0 flex-col">
          <span className="text-sm font-medium tabular-nums">{title}</span>
          <span className="truncate text-xs text-muted-foreground">{subtitle}</span>
        </div>
        {action ? <div className="relative z-10 ml-auto shrink-0">{action}</div> : null}
        {label ? (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            aria-label={open ? `Hide ${label}` : `Show ${label}`}
            className="absolute inset-0 cursor-pointer rounded-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <ChevronRight
              className={cn(
                "absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground transition-transform",
                open && "rotate-90"
              )}
            />
          </button>
        ) : null}
      </div>
      {children}
    </div>
  );
}

/** A FoldCard's outline while its data loads. */
function CardSkeleton({ label }: { label: string }) {
  return (
    <div aria-label={label} className="flex items-center gap-3 rounded-lg border bg-card edge-quiet p-3">
      <Skeleton className="size-9 shrink-0 rounded-lg" />
      <div className="flex flex-col">
        <span className="flex h-5 items-center">
          <Skeleton className="h-3.5 w-28" />
        </span>
        <span className="flex h-4 items-center">
          <Skeleton className="h-3 w-56" />
        </span>
      </div>
    </div>
  );
}

/** A rule sets Activity off from the cards above it. */
const ACTIVITY_SECTION_CLASS = "mt-10 border-t border-border/50 pt-4";

/** Activity's header, composer, a comment row, and an activity rail while the overview loads. */
export function ActivitySkeleton({ composer }: { composer?: ReactNode }) {
  return (
    <section aria-label="Loading activity" className={ACTIVITY_SECTION_CLASS}>
      <div className="flex items-center justify-between py-2">
        <h3 className="text-sm font-medium text-foreground">Activity</h3>
        <Skeleton className="size-7 rounded-md" />
      </div>
      {composer}
      <ActivityRowsSkeleton />
    </section>
  );
}

/** A comment row and an activity rail, standing in for the stream. */
export function ActivityRowsSkeleton() {
  return (
    <div>
      <div className="space-y-2 py-3 pl-1">
        <div className="flex h-5 items-center gap-2">
          <Skeleton className="size-5 shrink-0 rounded-full" />
          <Skeleton className="h-3.5 w-40" />
        </div>
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/5" />
      </div>
      {/* The rail pulses with the circles and sits between them, not behind (pulsing is translucent). */}
      <div className="py-2.5">
        <div className="flex h-5 items-center gap-2 pl-1">
          <Skeleton className="size-5 rounded-full" />
          <Skeleton className="h-3.5 w-64" />
        </div>
        <Skeleton className="ml-[13.5px] h-3 w-px rounded-none" />
        <div className="flex h-5 items-center gap-2 pl-1">
          <Skeleton className="size-5 rounded-full" />
          <Skeleton className="h-3.5 w-72" />
        </div>
      </div>
    </div>
  );
}

/** A one-line property value while the overview loads. */
export const PropertySkeleton = () => <Skeleton className="h-4 w-32" aria-label="Loading" />;

function CommitsCard({ overview }: { overview: PullRequestOverview }) {
  const [open, setOpen] = useState(false);
  const latest = overview.commits.at(-1);
  return (
    <FoldCard
      icon={<GitCommitHorizontal className="size-4.5" />}
      title={`Commits: ${overview.commitCount}`}
      subtitle={latest ? `Latest: ${latest.message} · ${ago(latest.committedAt)}` : "No commits"}
      label={overview.commits.length ? "commits" : undefined}
      open={open}
      onToggle={() => setOpen(!open)}
    >
      {open ? (
        <ol className="divide-y border-t">
          {overview.commits.map((commit) => (
            <li key={commit.sha} className="flex min-w-0 items-center gap-3 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate" title={commit.message}>
                {commit.message}
              </span>
              <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">{commit.author}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{ago(commit.committedAt)}</span>
              <a
                href={commit.url}
                target="_blank"
                rel="noreferrer"
                title="Open commit on GitHub"
                className="shrink-0 font-mono text-xs text-muted-foreground hover:text-foreground hover:underline"
              >
                {commit.sha.slice(0, 7)}
              </a>
            </li>
          ))}
        </ol>
      ) : null}
    </FoldCard>
  );
}

/** Only failing and pending rows until the header unfolds the passed ones. Convoy's own runs show in the Pull request checks card. */
function GithubChecksCard({ overview, onFix }: { overview: PullRequestOverview; onFix?: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const checks = overview.checks.filter((check) => !check.fromConvoy);
  const rollup = checksRollup(checks);
  const failed = checks.filter((check) => check.state === "failure");
  const rows = open ? checks : checks.filter((check) => check.state !== "success");
  return (
    <FoldCard
      icon={ROLLUP_ICONS[rollup.state]}
      title={`GitHub checks: ${rollup.passed}/${checks.length}`}
      subtitle={rollup.body}
      label={rollup.passed ? `${rollup.passed} passed checks` : undefined}
      open={open}
      onToggle={() => setOpen(!open)}
      action={
        onFix && failed.length ? (
          <Button size="xs" variant="ghost" onClick={() => onFix(bulletList("Fix the failing GitHub checks:", failed.map((check) => [check.name, check.summary])))}>
            Fix
          </Button>
        ) : null
      }
    >
      {rows.length ? <GithubCheckList checks={rows} className="rounded-none border-0 border-t text-sm" /> : null}
    </FoldCard>
  );
}

const REVIEWER_LABELS: Record<ReviewerState, string> = {
  approved: "Approved",
  changes_requested: "Changes requested",
  commented: "Commented",
  requested: "Requested",
};

const REVIEW_TEXT: Record<Exclude<PullRequestOverview["reviews"][number]["state"], "dismissed">, { text: string; icon: ReactNode }> = {
  approved: { text: "approved these changes", icon: <Check className="size-3.5 text-success" /> },
  changes_requested: { text: "requested changes", icon: <X className="size-3.5 text-destructive" /> },
  commented: { text: "reviewed", icon: <MessageSquare className="size-3.5" /> },
};

export type ActivityEntry =
  | { kind: "activity"; key: string; at: number; icon: ReactNode; text: ReactNode }
  | { kind: "thread"; key: string; at: number; thread: TimelineThreadRow }
  /** An issue comment, or a review with a body (`action` says what the review did). */
  | {
      kind: "comment";
      key: string;
      at: number;
      author: string;
      authorAvatarUrl: string | null;
      body: string;
      url: string;
      action?: string;
      /** An inline review comment's file and quoted lines. */
      quote?: { path: string; line: number | null; lines: QuoteLine[] };
      /** The viewer's own conversation comment, which they may edit and delete. */
      ownId?: number;
    };

/** Conversation comments as entries, the viewer's own marked for Edit and Delete. */
export function commentEntries(comments: PullRequestOverview["comments"], commenting: GithubCommenting | undefined): ActivityEntry[] {
  return comments.map((comment) => ({
    kind: "comment" as const,
    key: `comment:${comment.id}`,
    ...comment,
    at: comment.createdAt,
    ownId: comment.authorId !== null && comment.authorId === commenting?.viewerId && !commenting.noAccess ? comment.id : undefined,
  }));
}

/** The task timeline's header over GitHub's conversation; `build` lists the entries of the sources shown. */
export function ActivitySection({
  build,
  hasThreadSource,
  composer,
  commenting,
  organizationSlug,
  projectAlias,
  subject,
  placeholder,
}: {
  build: (sources: TimelineSources) => ActivityEntry[];
  hasThreadSource: boolean;
  /** At the newest end: below the stream reading oldest first, above it newest first. */
  composer?: ReactNode;
  commenting?: GithubCommenting;
  organizationSlug: string;
  projectAlias: string;
  /** "pull request" or "issue", named when every source is hidden. */
  subject: string;
  /** Shown instead of the stream while it loads or after it failed; the header and composer stay mounted. */
  placeholder?: ReactNode;
}) {
  const [sources, setSources] = useState<TimelineSources>({ comments: true, threads: true, activity: true });
  const [sort, setSort] = useState<TimelineSortDirection>("desc");
  const entries = build(sources).sort((a, b) => (sort === "asc" ? a.at - b.at : b.at - a.at));

  // Consecutive activity rows share one rail, as in the task timeline.
  const blocks: ActivityEntry[][] = [];
  for (const entry of entries) {
    const last = blocks.at(-1);
    if (entry.kind === "activity" && last?.[0].kind === "activity") last.push(entry);
    else blocks.push([entry]);
  }

  return (
    <section aria-label="Activity" className={cn("group/activity flex flex-col", ACTIVITY_SECTION_CLASS)}>
      {/* Reading newest first, the open thread composer's tray rises over this header, so it fades rather than poke out above it. */}
      <div className={cn("-mx-4", sort === "desc" && COMPOSER_OPEN_HIDES_HEADER_CLASS)}>
        <TimelineHeader
          sources={sources}
          sortDirection={sort}
          onToggleSource={(source, enabled) => setSources({ ...sources, [source]: enabled })}
          onSortDirectionChange={setSort}
          hasThreadSource={hasThreadSource}
        />
      </div>
      {/* One place in the tree, moved by `order`, so switching the sort never remounts the composer's draft and files. */}
      <div className={sort === "asc" ? "order-last" : undefined}>{composer}</div>
      <div>
        {placeholder !== undefined ? placeholder : null}
        {placeholder === undefined && !sources.activity && !sources.comments && !(hasThreadSource && sources.threads) ? (
          <p className="py-4 text-sm text-muted-foreground">Every source is hidden. Turn one on to see this {subject}&apos;s activity.</p>
        ) : null}
        {(placeholder === undefined ? blocks : []).map((block) => {
          const first = block[0];
          if (first.kind === "thread") {
            return <TimelineThreadRowCard key={first.key} thread={first.thread} organizationSlug={organizationSlug} projectAlias={projectAlias} />;
          }
          if (first.kind === "comment") {
            const { ownId } = first;
            return (
              <ActivityComment
                key={first.key}
                comment={first}
                own={
                  ownId !== undefined && commenting
                    ? { onSave: (body) => commenting.edit(ownId, body), onDelete: () => commenting.remove(ownId) }
                    : undefined
                }
              />
            );
          }
          return (
            <div key={first.key} className="relative py-1 pl-8">
              <span aria-hidden className="absolute top-4 bottom-4 left-[13px] w-px bg-border/60" />
              {block.map((entry) =>
                entry.kind === "activity" ? (
                  <div key={entry.key} className="flex items-start gap-2 py-1.5">
                    <span className="absolute left-1 flex size-5 items-center justify-center bg-background text-muted-foreground">
                      {entry.icon}
                    </span>
                    <p className="text-sm leading-5 text-muted-foreground">
                      {entry.text}
                      <span className="text-xs whitespace-nowrap"> · {ago(entry.at)}</span>
                    </p>
                  </div>
                ) : null
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** The PR's commits, reviews, comments, and threads in Activity. */
function Activity({
  pr,
  overview,
  threads,
  composer,
  commenting,
  organizationSlug,
  projectAlias,
}: {
  pr: PullRequestView;
  overview: PullRequestOverview;
  /** Absent without a connected repository: no Threads source, no composer. */
  threads?: TimelineThreadRow[];
  composer?: ReactNode;
  commenting?: GithubCommenting;
  organizationSlug: string;
  projectAlias: string;
}) {
  const build = (sources: TimelineSources): ActivityEntry[] => [
    ...(sources.activity
      ? [
          {
            kind: "activity" as const,
            key: "opened",
            at: pr.providerCreatedAt,
            icon: <GitPullRequest className="size-3.5 text-success" />,
            text: `${pr.author} opened this pull request`,
          },
          ...overview.commits.map((commit) => ({
            kind: "activity" as const,
            key: `commit:${commit.sha}`,
            at: commit.committedAt,
            icon: <GitCommitHorizontal className="size-3.5" />,
            text: (
              <>
                {commit.author} committed <span className="text-foreground">{commit.message}</span>
              </>
            ),
          })),
          ...overview.reviews.flatMap((review): ActivityEntry[] => {
            if (review.state === "dismissed") return [];
            const { icon, text } = REVIEW_TEXT[review.state];
            const key = `review:${review.id}`;
            return review.body.trim()
              ? [
                  {
                    kind: "comment",
                    key,
                    at: review.submittedAt,
                    author: review.author,
                    authorAvatarUrl: review.authorAvatarUrl,
                    body: review.body,
                    url: review.url,
                    action: text,
                  },
                ]
              : [{ kind: "activity", key, at: review.submittedAt, icon, text: `${review.author} ${text}` }];
          }),
        ]
      : []),
    ...(sources.comments
      ? [
          ...commentEntries(overview.comments, commenting),
          ...overview.reviewComments.map(({ path, line, quote, ...comment }) => ({
            kind: "comment" as const,
            key: `review-comment:${comment.id}`,
            ...comment,
            at: comment.createdAt,
            action: "commented",
            quote: { path, line, lines: quote },
          })),
        ]
      : []),
    ...(sources.threads && threads
      ? threads.map((thread) => ({ kind: "thread" as const, key: `thread:${thread.threadId}`, at: thread.createdAt, thread }))
      : []),
  ];
  return (
    <ActivitySection
      build={build}
      hasThreadSource={threads !== undefined}
      composer={composer}
      commenting={commenting}
      organizationSlug={organizationSlug}
      projectAlias={projectAlias}
      subject="pull request"
    />
  );
}

/** A Fix draft: the ask, then one "- name: note" line per failed row. */
function bulletList(heading: string, rows: [string, string | undefined][]) {
  return [heading, ...rows.map(([name, note]) => (note ? `- ${name}: ${note}` : `- ${name}`))].join("\n");
}

/** A sidebar value under its label; below a 48rem container it is a row with task detail's label column. */
export function Property({ label, action, children }: { label: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-start gap-4 @3xl:block @3xl:space-y-2">
      <h3 className="flex h-7 w-28 shrink-0 items-center justify-between text-sm text-muted-foreground @3xl:h-5 @3xl:w-auto">
        {label}
        {action}
      </h3>
      <div className="flex min-h-7 min-w-0 flex-1 flex-col justify-center @3xl:block @3xl:min-h-0">{children}</div>
    </div>
  );
}

/** A Tasks property value: each task's type icon, ref and name, a skeleton while undefined, else the empty value. */
export function TaskSummaryLinks({ tasks, organizationSlug }: { tasks: TaskSummary[] | undefined; organizationSlug: string }) {
  if (!tasks?.length) return <span className="flex h-7 items-center">{tasks ? <EmptyValue /> : <PropertySkeleton />}</span>;
  return tasks.map((task) => (
    <AppLink
      key={task._id}
      href={appRoute.task(organizationSlug, task.refId)}
      title={`${task.refId} ${task.name}`}
      className="-mx-1.5 flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 hover:bg-muted/50"
    >
      <TaskRefWithType refId={task.refId} taskType={task.taskType} refInteractive={false} className="gap-1" refClassName="text-xs text-muted-foreground" />
      <span className="min-w-0 truncate font-medium">{task.name}</span>
    </AppLink>
  ));
}

/** One labelled value in the narrow-pane summary row. */
export function SummaryItem({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
      <span className="text-muted-foreground">{label}</span>
      {children}
    </span>
  );
}

/** The Overview's outline before the PR itself has loaded: title, meta, description, cards, properties. */
export function PullRequestOverviewSkeleton() {
  return (
    <div className="mx-auto grid w-full max-w-6xl gap-12 px-4 pt-4 pb-6 @xl:px-8 @xl:pt-12 @4xl:grid-cols-[minmax(0,1fr)_16rem]">
      <div className="min-w-0">
        <div className="flex h-7 items-center justify-between gap-3">
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-7 w-20 rounded-md @4xl:hidden" />
        </div>
        <div className="mt-2 flex h-4 items-center">
          <Skeleton className="h-3 w-1/3" />
        </div>
        <div className="mt-3 flex h-5.5 items-center gap-4 @4xl:hidden">
          <Skeleton className="h-3 w-32" />
          <Skeleton className="h-3 w-24" />
        </div>
        <div className="mt-8 space-y-2">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-4/5" />
        </div>
        <div className="mt-8 space-y-3">
          <CardSkeleton label="Loading checks" />
          <CardSkeleton label="Loading commits" />
        </div>
        <ActivitySkeleton />
      </div>
      <div className="hidden space-y-6 @4xl:block">
        {["Status", "Tasks", "Reviewers"].map((label) => (
          <Property key={label} label={label}>
            <PropertySkeleton />
          </Property>
        ))}
      </div>
    </div>
  );
}

/** Overview: description and cards in the main column, properties beside it (docs/specs/github-integration.md → PR reader). */
/** The draft behind the Conflicts card's Fix and Merge status's Resolve locally. */
export function resolveConflictsPrompt(pr: PullRequestView, layers: PullRequestSummary[]) {
  const below = layerBelow(layers, pr.number);
  return `Rebase #${pr.number} on ${below ? `#${below.number}` : pr.baseRef}, resolve the conflicts, and push.`;
}

export function PullRequestOverviewTab({
  pr,
  summary,
  state,
  onRetry,
  tasks,
  layers,
  hrefFor,
  organizationSlug,
  projectId,
  projectAlias,
  pullRequest,
  repositoryId,
  commenting,
  seed,
  onSeed,
  onAssigneesChange,
  onRequestedReviewersChange,
}: {
  pr: PullRequestView;
  summary: PullRequestView;
  state: OverviewState;
  onRetry: () => void;
  tasks: ReferencedTask[] | undefined;
  layers: PullRequestSummary[];
  hrefFor: (number: number) => RouteTarget;
  organizationSlug: string;
  projectId: Id<"projects">;
  projectAlias: string;
  /** Null when the repository is not connected here: no Threads, composer, or Fix. */
  pullRequest: AttachedPullRequest | null;
  repositoryId: string;
  commenting: GithubCommenting;
  /** The reader holds Fix's one-shot draft, so the header can set it from another tab. */
  seed: string | undefined;
  onSeed: (text: string | undefined) => void;
  onAssigneesChange: (assignees: PullRequestOverview["assignees"]) => void;
  onRequestedReviewersChange: (requested: string[]) => void;
}) {
  const overview = state.kind === "loaded" ? state.overview : null;
  const threads = usePullRequestThreads(projectId, pullRequest);
  const composerRef = useRef<HTMLDivElement>(null);
  // Threads first, as in the task sidebar; "Add comment..." swaps in the GitHub comment.
  const [mode, setMode] = useState<TimelineComposerMode>("thread");
  const [focusKey, setFocusKey] = useState(0);
  const reveal = () => {
    setMode("thread");
    composerRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  };
  const compose = () => {
    setFocusKey((key) => key + 1);
    reveal();
  };
  // Fix drafts a thread in Activity's composer; the member edits and sends it.
  const canFix = pullRequest !== null;
  const [threadOpen, setThreadOpen] = useState(false);
  const composer = pullRequest
    ? (
        <div ref={composerRef}>
          <PullRequestActivityComposer
            commenting={commenting}
            mode={mode}
            onModeChange={setMode}
            threadOpen={threadOpen}
            returnTo={hrefFor(pr.number)}
            draftKey={`convoy:github:comment-draft:${organizationSlug}:${projectAlias}:${repositoryId}:${pr.number}`}
            mentions={mentionCandidates(overview, pr.author)}
            threadComposer={
              <TaskThreadComposer
                projectId={projectId}
                organizationSlug={organizationSlug}
                projectAlias={projectAlias}
                pullRequest={pullRequest}
                seed={seed}
                onSeeded={() => onSeed(undefined)}
                focusRequestKey={focusKey}
                composerContainerClassName="p-0"
                collapsible
                onOpenChange={setThreadOpen}
              />
            }
          />
        </div>
      )
    : undefined;
  const fix = onSeed;
  // A new draft, from Fix here or the header, brings up the thread composer.
  if (seed !== undefined && mode !== "thread") setMode("thread");
  useEffect(() => {
    if (seed !== undefined) composerRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [seed]);
  const reviewers = overview ? reviewerStates(overview, pr.author) : state.kind === "loading" ? undefined : [];
  const below = layerBelow(layers, pr.number);
  const baseName = below ? `#${below.number}` : pr.baseRef;
  const status = (className: string) => (
    <PullRequestStatusSelect projectId={projectId} repositoryId={repositoryId} pr={pr} commenting={commenting} className={className} />
  );
  const branchStatus = !overview ? null : overview.mergeable === "conflicting" ? (
    <span className="flex min-w-0 items-center gap-2">
      <CircleX className="size-4 shrink-0 text-destructive" />
      <span className="truncate">Conflicts with {baseName}</span>
    </span>
  ) : overview.behindBy === null ? (
    <span className="flex items-center gap-2 text-muted-foreground">
      <CircleDashed className="size-4" />
      Couldn&apos;t compare with {overview.baseRef}
    </span>
  ) : overview.behindBy ? (
    <span className="flex items-center gap-2">
      <CircleDashed className="size-4 text-muted-foreground" />
      Behind {overview.baseRef}
    </span>
  ) : (
    <span className="flex items-center gap-2">
      <CircleCheck className="size-4 text-success" />
      Up to date with {overview.baseRef}
    </span>
  );
  return (
    <div className="mx-auto grid w-full max-w-6xl gap-12 px-4 pt-4 pb-6 @xl:px-8 @xl:pt-12 @4xl:grid-cols-[minmax(0,1fr)_16rem]">
      <div className="min-w-0">
        {/* Too narrow for the properties column: Status, the branch state, and the rest move into the header. */}
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-xl font-semibold">
            {pr.title} <span className="font-normal text-muted-foreground">#{pr.number}</span>
          </h2>
          {status(cn(badgeVariants({ variant: "outline" }), "h-7 shrink-0 cursor-pointer gap-1.5 px-2.5 text-sm hover:bg-accent @4xl:hidden"))}
        </div>
        <p className="mt-2 flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">{pr.author}</span>
          <span>·</span>
          <span className="font-mono">{pr.baseRef}</span>
          <span>←</span>
          <span className="min-w-0 truncate font-mono">{pr.headRef}</span>
          <span>·</span>
          <time dateTime={new Date(pr.providerCreatedAt).toISOString()} title={new Date(pr.providerCreatedAt).toLocaleString()} className="shrink-0">
            opened {ago(pr.providerCreatedAt)}
          </time>
          {branchStatus ? <span className="flex min-w-0 items-center gap-1.5 [&_svg]:size-3.5 @4xl:hidden"><span>·</span>{branchStatus}</span> : null}
        </p>
        <section aria-label="Pull request summary" className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs empty:hidden @4xl:hidden">
          {tasks?.length ? (
            <SummaryItem label="Tasks">
              {tasks.map((task) => (
                <AppLink key={task._id} href={appRoute.task(organizationSlug, task.refId)} title={`${task.refId} ${task.name}`} className="rounded-sm hover:text-foreground">
                  <TaskRefWithType refId={task.refId} taskType={task.taskType} refInteractive={false} className="gap-1" refClassName="text-xs" />
                </AppLink>
              ))}
            </SummaryItem>
          ) : null}
          {summary.stack && layers.length ? (
            <SummaryItem label="Stack">
              <Popover>
                <PopoverTrigger className="flex items-center gap-1 rounded-sm text-foreground hover:underline">
                  <Layers className="size-3.5 text-muted-foreground" />
                  {layers.length} PRs
                </PopoverTrigger>
                <PopoverContent align="start" className="w-72 p-1">
                  <StackMap layers={layers} current={pr.number} hrefFor={hrefFor} />
                </PopoverContent>
              </Popover>
            </SummaryItem>
          ) : null}
          {reviewers?.length ? (
            <SummaryItem label="Reviewers">
              {reviewers.map((reviewer) => (
                <span key={reviewer.login} className="text-foreground">
                  {reviewer.login} <span className="text-muted-foreground">{REVIEWER_LABELS[reviewer.state]}</span>
                </span>
              ))}
            </SummaryItem>
          ) : null}
          {overview?.assignees.length ? (
            <SummaryItem label="Assignees">
              {overview.assignees.map((assignee) => (
                <span key={assignee.login} className="text-foreground">
                  {assignee.login}
                </span>
              ))}
            </SummaryItem>
          ) : null}
          {pr.labels.map((label) => (
            <Badge key={label} variant="outline">
              {label}
            </Badge>
          ))}
          {overview?.milestone ? (
            <SummaryItem label="Milestone">
              <a href={overview.milestone.url} target="_blank" rel="noreferrer" className="text-foreground hover:underline">
                {overview.milestone.title}
              </a>
            </SummaryItem>
          ) : null}
        </section>
        <section aria-label="Description" className="mt-8">
          {pr.description.trim() ? (
            <GithubMarkdown>{pr.description}</GithubMarkdown>
          ) : (
            <p className="text-sm text-muted-foreground">No description.</p>
          )}
        </section>
        <div className="mt-8 space-y-3">
          {pullRequest ? (
            <section aria-label="Pull request checks" className="empty:hidden">
              <PullRequestChecksCard
                projectId={projectId}
                organizationSlug={organizationSlug}
                projectAlias={projectAlias}
                pullRequest={pullRequest}
                onFix={(failed) => fix(bulletList("Fix the failed pull request checks:", failed.map((row) => [row.label, row.note])))}
              />
            </section>
          ) : null}
          {/* After Pull request checks: these stand in for the GitHub cards below it. */}
          {state.kind === "loading" ? (
            <>
              <CardSkeleton label="Loading checks" />
              <CardSkeleton label="Loading commits" />
            </>
          ) : null}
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
            <>
              {overview.mergeable === "conflicting" ? (
                <section aria-label="Conflicts" className="flex items-center gap-3 rounded-lg border bg-card edge-quiet p-3">
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted">
                    <CircleX className="size-4.5 text-destructive" />
                  </div>
                  <div className="flex min-w-0 flex-col">
                    <span className="text-sm font-medium">Conflicts with {baseName}</span>
                    <span className="truncate text-xs text-muted-foreground">Resolve them before this can merge.</span>
                  </div>
                  {canFix ? (
                    <div className="ml-auto shrink-0">
                      <PullRequestFixButton threads={threads} prompt={resolveConflictsPrompt(pr, layers)} onDraft={fix} />
                    </div>
                  ) : null}
                  <Button size="xs" variant="ghost" className={cn("shrink-0", !canFix && "ml-auto")} asChild>
                    <a href={`${overview.htmlUrl}/conflicts`} target="_blank" rel="noreferrer">
                      Resolve on GitHub
                    </a>
                  </Button>
                </section>
              ) : null}
              <section aria-label="GitHub checks">
                <GithubChecksCard overview={overview} onFix={canFix ? fix : undefined} />
              </section>
            </>
          ) : null}
          {tasks?.map((task) => (
            <section key={task._id} aria-label={`${task.refId} evidence`}>
              <TaskEvidenceCard
                taskId={task._id}
                // A referenced task may live in another project; its threads do too.
                projectRoute={{ organizationSlug, projectAlias: task.refId.slice(0, task.refId.lastIndexOf("-")) }}
                title={
                  <>
                    <AppLink
                      href={appRoute.task(organizationSlug, task.refId)}
                      className="underline-offset-2 hover:underline"
                    >
                      {task.refId}
                    </AppLink>{" "}
                    task checks
                  </>
                }
                onFix={canFix ? (failed) => fix(bulletList(`Fix the failed ${task.refId} task checks:`, failed.map((row) => [row.label, row.note]))) : undefined}
              />
            </section>
          ))}
          {overview ? (
            <section aria-label="Commits">
              <CommitsCard overview={overview} />
            </section>
          ) : null}
        </div>
        {overview ? (
          <Activity
            pr={pr}
            overview={overview}
            organizationSlug={organizationSlug}
            projectAlias={projectAlias}
            threads={pullRequest ? (threads ?? []).map(toTimelineThreadRow) : undefined}
            composer={composer}
            commenting={commenting}
          />
        ) : state.kind === "loading" ? (
          // Evidence's Fix and the Threads "+" need the composer before GitHub's overview arrives.
          <ActivitySkeleton composer={composer} />
        ) : (
          composer
        )}
      </div>
      <aside aria-label="Pull request properties" className="hidden space-y-6 text-sm @4xl:block">
        <Property label="Status">
          {status("flex cursor-pointer items-center gap-2 hover:opacity-80 disabled:cursor-default")}
        </Property>
        {pullRequest ? (
          <Property label="Threads" action={<AttachedThreadsComposeButton onClick={compose} />}>
            <AttachedThreadsProperty threads={threads} organizationSlug={organizationSlug} projectAlias={projectAlias} />
          </Property>
        ) : null}
        <Property label="Tasks">
          <TaskSummaryLinks tasks={tasks} organizationSlug={organizationSlug} />
        </Property>
        {summary.stack && layers.length ? (
          <Property label="Stack">
            <StackMap layers={layers} current={pr.number} hrefFor={hrefFor} />
          </Property>
        ) : null}
        <Property
          label="Reviewers"
          action={
            overview && pullRequest ? (
              <ReviewersButton
                projectId={projectId}
                repositoryId={repositoryId}
                number={pr.number}
                author={pr.author}
                requested={overview.requestedReviewers}
                blocker={writeBlocker(commenting.account, commenting.role, "triage")}
                onChange={onRequestedReviewersChange}
              />
            ) : null
          }
        >
          {reviewers?.length ? (
            reviewers.map((reviewer) => (
              <span key={reviewer.login} className="flex items-center gap-2">
                {reviewer.login}
                <span className="ml-auto text-xs text-muted-foreground">{REVIEWER_LABELS[reviewer.state]}</span>
              </span>
            ))
          ) : (
            <span className="flex h-5 items-center">{reviewers ? <EmptyValue /> : <PropertySkeleton />}</span>
          )}
        </Property>
        {overview ? (
          <Property
            label="Assignees"
            action={
              pullRequest ? (
                <AssigneesButton
                  projectId={projectId}
                  repositoryId={repositoryId}
                  number={pr.number}
                  assignees={overview.assignees}
                  blocker={writeBlocker(commenting.account, commenting.role, "triage")}
                  onChange={onAssigneesChange}
                />
              ) : null
            }
          >
            {overview.assignees.length ? (
              overview.assignees.map((assignee) => (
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
        ) : null}
        {pr.labels.length ? (
          <Property label="Labels">
            <div className="flex flex-wrap gap-1">
              {pr.labels.map((label) => (
                <Badge key={label} variant="outline">
                  {label}
                </Badge>
              ))}
            </div>
          </Property>
        ) : null}
        {overview?.milestone ? (
          <Property label="Milestone">
            <a href={overview.milestone.url} target="_blank" rel="noreferrer" className="hover:underline">
              {overview.milestone.title}
            </a>
          </Property>
        ) : null}
        <Property label="Branch">
          {below ? (
            <AppLink href={hrefFor(below.number)} className="-mx-1.5 flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-muted/50">
              <Layers className="size-4 text-muted-foreground" />
              Based on #{below.number}
            </AppLink>
          ) : null}
          {branchStatus ?? (state.kind === "loading" ? (
            <span className="flex h-5 items-center">
              <PropertySkeleton />
            </span>
          ) : (
            <EmptyValue />
          ))}
        </Property>
      </aside>
    </div>
  );
}
