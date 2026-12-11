import type { FunctionReturnType } from "convex/server";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { UserRound } from "lucide-react";
import { formatCompactRelativeTime } from "@/lib/format-relative-time";
import {
  AgentThreadWorkBadges,
  AgentThreadWorkOverlay,
  AgentThreadWorkPopover,
  type AgentThreadWorkRun,
} from "@/components/blocks/tasks/agent-thread-work/agent-thread-work-cell";
import { ISSUE_THREADS_MAX, toAttachedIssue, type AttachedIssue } from "@/convex/lib/contracts/github";
import { THREAD_STATUS_META } from "@/lib/threads/status-meta";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Checkbox } from "@/components/ui/checkbox";
import { AppLink, useRouteParams, type RouteTarget } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { TrackedRef, type TrackedTaskRef } from "./import-dialog";
import { IssueStateIcon } from "./issue-overview";
import { LinkedPullRequestLink, rowLinkedPullRequest } from "./linked-pull-requests";
import type { IssueSearchHit } from "./use-issue-search";

const LABELS_SHOWN = 3;
/** "2h ago"; the row has room for little more. */
const updatedAgo = (at: number) => {
  const ago = formatCompactRelativeTime(at);
  return ago === "now" ? "just now" : `${ago} ago`;
};

export type IssueSummary = FunctionReturnType<typeof api.integrations.github.issues.list>["page"][number];
/** Title, then one muted line of ref, age and labels; runs, PR and assignees on the right (docs/specs/github-issues.md#page). */
export function IssueRow({
  projectId,
  canUseThreads,
  issue,
  repository,
  showRepository,
  href,
  selectionDisabled = false,
  selected,
  onSelectedChange,
  task,
  threadHref,
}: {
  projectId: Id<"projects">;
  /** Runs badges open the Runs popover; without it they only show. */
  canUseThreads: boolean;
  /** A search hit may be an issue Convoy never stored. */
  issue: IssueSummary | IssueSearchHit;
  /** `owner/name`. */
  repository: string;
  /** The project has several repositories, so the ref names this one. */
  showRepository: boolean;
  href: RouteTarget;
  selectionDisabled?: boolean;
  /** Stored rows only: search hits take no bulk actions. */
  selected?: boolean;
  onSelectedChange?: (selected: boolean) => void;
  task?: TrackedTaskRef;
  /** The Runs popover's new-thread composer, with this issue attached. */
  threadHref?: RouteTarget;
}) {
  const { organizationSlug, projectAlias } = useRouteParams<{ organizationSlug: string; projectAlias: string }>();
  // Search hits carry no links; a stored row shows its newest open PR.
  const pullRequest = "linkedPullRequests" in issue ? rowLinkedPullRequest(issue.linkedPullRequests) : undefined;
  const hiddenLabels = issue.labels.slice(LABELS_SHOWN).map((label) => label.name);
  return (
    // The title link covers the row, leaving the checkbox clickable on top.
    <div className={cn("group/issue-row relative flex items-center gap-3 p-4 transition-colors first:rounded-t-lg last:rounded-b-lg hover:bg-muted/50", selected && "bg-accent/60")}>
      {/* On the title line. A selectable row swaps the glyph for its checkbox on hover, focus or selection; touch always shows it. */}
      <span className="relative z-10 mt-0.5 grid size-4 shrink-0 place-items-center self-start">
        <IssueStateIcon
          state={issue.state}
          className={cn(
            "col-start-1 row-start-1",
            onSelectedChange && "group-hover/issue-row:invisible group-focus-within/issue-row:invisible pointer-coarse:invisible",
            onSelectedChange && selected && "invisible"
          )}
        />
        {onSelectedChange ? (
          <Checkbox
            className={cn(
              "col-start-1 row-start-1 opacity-0 group-hover/issue-row:opacity-100 group-focus-within/issue-row:opacity-100 pointer-coarse:opacity-100",
              selected && "opacity-100"
            )}
            aria-label={`Select issue #${issue.number}`}
            disabled={selectionDisabled}
            checked={selected}
            onCheckedChange={(checked) => onSelectedChange(checked === true)}
          />
        ) : null}
      </span>
      <span className="min-w-0 flex-1 space-y-1">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <AppLink
            href={href}
            title={issue.title}
            // Two lines on a phone, where the right side leaves the title little room.
            className="line-clamp-2 min-w-0 break-words text-sm font-medium sm:block sm:truncate after:absolute after:inset-0 after:rounded-[inherit] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
          >
            {issue.title}
          </AppLink>
          {task ? <TrackedRef task={task} /> : null}
        </span>
        <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <span className="min-w-0 truncate">
            {showRepository ? repository.slice(repository.indexOf("/") + 1) : ""}#{issue.number} · {updatedAgo(issue.providerUpdatedAt)}
          </span>
          {issue.labels.length ? (
            <>
              <span aria-hidden className="shrink-0 text-muted-foreground/40">
                |
              </span>
              {/* A label that doesn't fit wraps out of sight. */}
              <span className="flex h-4 min-w-0 flex-wrap items-center gap-x-2.5 overflow-hidden">
                {issue.labels.slice(0, LABELS_SHOWN).map((label) => (
                  <span key={label.name} className="flex max-w-32 items-center gap-1">
                    <span className="size-2 shrink-0 rounded-full bg-muted-foreground" style={label.color ? { backgroundColor: `#${label.color}` } : undefined} />
                    <span className="truncate">{label.name}</span>
                  </span>
                ))}
                {hiddenLabels.length ? (
                  <span title={hiddenLabels.join(", ")} aria-label={`${hiddenLabels.length} more: ${hiddenLabels.join(", ")}`}>
                    +{hiddenLabels.length}
                  </span>
                ) : null}
              </span>
            </>
          ) : null}
        </span>
      </span>
      {/* Packed against the edge; the assignee placeholder keeps the PR and runs in place. */}
      <span className="flex shrink-0 items-center gap-3">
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
          <span className="hidden shrink-0 -space-x-1.5 sm:flex" title={`Assigned to ${issue.assignees.map((person) => person.login).join(", ")}`}>
            {issue.assignees.slice(0, 3).map((person) => (
              <Avatar key={person.login} className="size-6 ring-2 ring-background">
                <AvatarImage src={person.avatarUrl ?? undefined} alt={person.login} />
                <AvatarFallback className="text-[10px]">{person.login.slice(0, 2).toUpperCase()}</AvatarFallback>
              </Avatar>
            ))}
          </span>
        ) : (
          <span title="No assignees" className="hidden size-6 shrink-0 items-center justify-center rounded-full border border-dashed border-muted-foreground/40 text-muted-foreground/60 sm:flex">
            <UserRound aria-hidden className="size-3.5" />
          </span>
        )}
      </span>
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
