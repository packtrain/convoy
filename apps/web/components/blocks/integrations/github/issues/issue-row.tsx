import type { FunctionReturnType } from "convex/server";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { ListChecks } from "lucide-react";
import { formatCompactRelativeTime } from "@/lib/format-relative-time";
import {
  AgentThreadWorkBadges,
  AgentThreadWorkOverlay,
  AgentThreadWorkPopover,
  type AgentThreadWorkRun,
} from "@/components/blocks/tasks/agent-thread-work/agent-thread-work-cell";
import { ISSUE_THREADS_MAX, toAttachedIssue, type AttachedIssue } from "@/convex/lib/contracts/github";
import { THREAD_STATUS_META } from "@/lib/threads/status-meta";
import { TaskLabelChip } from "@/components/blocks/tasks/task-label-picker";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { AppLink, useRouteParams, type RouteTarget } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { StartThreadButton } from "../start-thread-button";
import { IssueTasksMenu, TrackedRef, type TaskAction, type TrackedTaskRef } from "./import-dialog";
import { IssueStateIcon } from "./issue-overview";
import { LinkedPullRequestLink, rowLinkedPullRequest } from "./linked-pull-requests";
import type { IssueSearchHit } from "./use-issue-search";

const LABELS_SHOWN = 3;
/** The row width at which each chip shows, and the matching "+N" for the labels left over. */
const CHIP_SHOWN = ["@xl/issue-row:inline-flex", "@2xl/issue-row:inline-flex", "@3xl/issue-row:inline-flex"] as const;
const MORE_SHOWN = ["@xl/issue-row:inline @2xl/issue-row:hidden", "@2xl/issue-row:inline @3xl/issue-row:hidden", "@3xl/issue-row:inline"] as const;
/** "2h ago", short enough to keep beside the labels. */
const updatedAgo = (at: number) => {
  const ago = formatCompactRelativeTime(at);
  return ago === "now" ? "just now" : `${ago} ago`;
};

export type IssueSummary = FunctionReturnType<typeof api.integrations.github.issues.list>["page"][number];
/** Two lines of GitHub's data, assignees on the right; the title link opens the reader (docs/specs/github-issues.md#page). */
export function IssueRow({
  projectId,
  canUseThreads,
  issue,
  repository,
  href,
  selectionDisabled = false,
  selected,
  onSelectedChange,
  task,
  onTaskAction,
  threadHref,
}: {
  projectId: Id<"projects">;
  /** Runs badges open the Runs popover; without it they only show. */
  canUseThreads: boolean;
  /** A search hit may be an issue Convoy never stored. */
  issue: IssueSummary | IssueSearchHit;
  /** `owner/name`. */
  repository: string;
  href: RouteTarget;
  selectionDisabled?: boolean;
  /** Stored rows only: search hits take no bulk actions. */
  selected?: boolean;
  onSelectedChange?: (selected: boolean) => void;
  task?: TrackedTaskRef;
  /** Shows the Tasks menu. */
  onTaskAction?: (action: TaskAction) => void;
  /** Shows Start thread: the new-thread composer with this issue attached. */
  threadHref?: RouteTarget;
}) {
  const { organizationSlug, projectAlias } = useRouteParams<{ organizationSlug: string; projectAlias: string }>();
  // Search hits carry no links; a stored row shows its newest open PR.
  const pullRequest = "linkedPullRequests" in issue ? rowLinkedPullRequest(issue.linkedPullRequests) : undefined;
  return (
    // The title link covers the row, leaving the checkbox clickable on top.
    <div className={cn("@container/issue-row relative flex items-center gap-3 p-4 transition-colors first:rounded-t-lg last:rounded-b-lg hover:bg-muted/50", selected && "bg-accent/60")}>
      {onSelectedChange ? (
        <Checkbox
          className="relative z-10 mt-0.5 self-start"
          aria-label={`Select issue #${issue.number}`}
          disabled={selectionDisabled}
          checked={selected}
          onCheckedChange={(checked) => onSelectedChange(checked === true)}
        />
      ) : null}
      <span className="min-w-0 flex-1 space-y-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <IssueStateIcon state={issue.state} className="self-start mt-0.5 sm:self-auto sm:mt-0" />
          <span className="flex min-w-0 items-baseline gap-1.5">
            <AppLink
              href={href}
              title={issue.title}
              // Two lines on a phone, where the actions leave the title little room.
              className="line-clamp-2 min-w-0 break-words text-sm font-medium sm:block sm:truncate after:absolute after:inset-0 after:rounded-[inherit] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
            >
              {issue.title}
            </AppLink>
            {task ? <TrackedRef task={task} /> : null}
          </span>
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          {/* Gives way first (repository, then author), down to room for the number, time and comments; then the labels do. */}
          <span className="flex min-w-72 shrink-[100] items-center gap-1 overflow-hidden">
            <span className="min-w-16 truncate">{repository}</span>
            <span className="shrink-0 whitespace-nowrap">#{issue.number}</span>
            <span className="shrink-0 whitespace-nowrap">· updated {updatedAgo(issue.providerUpdatedAt)}</span>
            <span className="min-w-0 truncate">· {issue.author}</span>
            {issue.commentCount ? (
              <span className="shrink-0 whitespace-nowrap">
                · {issue.commentCount} {issue.commentCount === 1 ? "comment" : "comments"}
              </span>
            ) : null}
          </span>
          {/* Whole chips, more as the row widens; "+N" names the rest at each step. */}
          {issue.labels.length ? (
            <span className="flex min-w-0 items-center gap-1 overflow-hidden">
              {issue.labels.slice(0, LABELS_SHOWN).map((label, at) => (
                <TaskLabelChip
                  key={label.name}
                  className={cn("hidden max-w-32 shrink-0", CHIP_SHOWN[at])}
                  label={{ name: label.name, color: label.color ? `#${label.color}` : undefined }}
                />
              ))}
              {CHIP_SHOWN.map((_, at) => {
                const rest = issue.labels.slice(at + 1);
                return rest.length ? (
                  <span
                    key={at}
                    title={rest.map((label) => label.name).join(", ")}
                    aria-label={`${rest.length} more: ${rest.map((label) => label.name).join(", ")}`}
                    className={cn("hidden shrink-0 rounded-md border px-1.5 py-0.5 text-xs font-medium", MORE_SHOWN[at])}
                  >
                    +{rest.length}
                  </span>
                ) : null;
              })}
            </span>
          ) : null}
        </span>
      </span>
      <IssueRunsBadges projectId={projectId} repository={repository} number={issue.number} threadHref={threadHref} canUseThreads={canUseThreads} />
      {pullRequest && "repositoryId" in issue ? (
        <LinkedPullRequestLink
          organizationSlug={organizationSlug}
          projectAlias={projectAlias}
          repositoryId={issue.repositoryId}
          pullRequest={pullRequest}
          className="relative z-10 hidden shrink-0 text-muted-foreground hover:text-foreground sm:flex"
        />
      ) : null}
      {issue.assignees.length ? (
        <span className="hidden shrink-0 -space-x-1 sm:flex" title={issue.assignees.map((person) => person.login).join(", ")}>
          {issue.assignees.slice(0, 3).map((person) => (
            <Avatar key={person.login} className="size-5 ring-1 ring-background">
              <AvatarImage src={person.avatarUrl ?? undefined} alt={person.login} />
              <AvatarFallback className="text-[10px]">{person.login.slice(0, 2).toUpperCase()}</AvatarFallback>
            </Avatar>
          ))}
        </span>
      ) : null}
      {threadHref ? <StartThreadButton href={threadHref} className="relative z-10 text-muted-foreground max-sm:hidden" /> : null}
      {onTaskAction ? (
        <IssueTasksMenu
          task={task}
          onPick={onTaskAction}
          trigger={
            <Button variant="ghost" size="icon-sm" aria-label="Tasks" title="Tasks" className="relative z-10 shrink-0 text-muted-foreground">
              <ListChecks />
            </Button>
          }
        />
      ) : null}
    </div>
  );
}

/**
 * The task table's Runs badges for the threads attached to this issue; each row subscribes for its own
 * (docs/specs/github-issues.md#storage). With threads access they open the Runs popover.
 */
function IssueRunsBadges({
  projectId,
  repository,
  number,
  threadHref,
  canUseThreads,
}: {
  projectId: Id<"projects">;
  repository: string;
  number: number;
  threadHref?: RouteTarget;
  canUseThreads: boolean;
}) {
  const [owner, name] = repository.split("/");
  const threads = useQuery(api.integrations.github.issues.threads, owner && name ? { projectId, owner, name, number } : "skip");
  if (!threads?.length) return null;
  const count = `${threads.length}${threads.length >= ISSUE_THREADS_MAX ? "+" : ""} ${threads.length === 1 ? "thread" : "threads"}`;
  const statuses = [...new Set(threads.map((thread) => THREAD_STATUS_META[thread.status].label))].join(", ");
  const label = `${count}: ${statuses}`;
  const badges = <AgentThreadWorkBadges entries={threads} />;
  if (!canUseThreads || !threadHref) {
    // Clicks fall through to the row link, which opens the reader.
    return (
      <span role="img" aria-label={label} className="pointer-events-none shrink-0">
        {badges}
      </span>
    );
  }
  const issue = toAttachedIssue({ owner, name, number });
  return (
    <AgentThreadWorkPopover
      label={label}
      description="View this issue's threads or start a new one."
      triggerClassName="relative z-10 flex shrink-0 cursor-pointer items-center rounded-full outline-none focus-visible:ring-1 focus-visible:ring-ring"
      trigger={badges}
      overlay={(className) => <IssueRunsOverlay projectId={projectId} issue={issue} entries={threads} newThreadHref={threadHref} className={className} />}
    />
  );
}

/** The Runs popover for an issue: the viewer's own threads to open; teammates' are info rows. */
function IssueRunsOverlay({
  projectId,
  issue,
  entries,
  newThreadHref,
  className,
}: {
  projectId: Id<"projects">;
  issue: AttachedIssue;
  entries: AgentThreadWorkRun[];
  newThreadHref: RouteTarget;
  className?: string;
}) {
  const { organizationSlug, projectAlias } = useRouteParams<{ organizationSlug: string; projectAlias: string }>();
  const threads = useQuery(api.cli.threads.lists.listByAttachedIssue, { projectId, owner: issue.owner, name: issue.name, number: issue.number });
  return (
    <AgentThreadWorkOverlay
      projectId={projectId}
      organizationSlug={organizationSlug}
      projectAlias={projectAlias}
      threads={threads?.filter((thread) => thread.ownerName === undefined)}
      entries={entries}
      composerSubject={{ issue }}
      newThreadHref={newThreadHref}
      className={className}
    />
  );
}
