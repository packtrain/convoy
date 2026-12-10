"use client";

import { useRef, useState, type ReactNode } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ChevronDown, CircleCheck, CircleDot, CircleSlash, GitCommitHorizontal, Link2, Milestone, Pencil, Plus, RotateCcw, Tag, Unlink, UserMinus, UserPlus, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { TimelineSources } from "@/convex/tasks/lib/timeline/validators";
import type { AttachedIssue, LinkedPullRequest } from "@/convex/lib/contracts/github";
import type { TimelineComposerMode } from "@/components/blocks/tasks/task-timeline";
import { TaskThreadComposer } from "@/components/blocks/tasks/task-thread-composer";
import { EmptyValue } from "@/components/blocks/tasks/task-table/badges";
import { TaskLabelChip } from "@/components/blocks/tasks/task-label-picker";
import { TaskTitleEditor } from "@/components/blocks/tasks/task-title-editor";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { badgeVariants } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useProjectPermissions } from "@/lib/authz/use-project-permissions";
import { showConvexErrorToast } from "@/lib/errors";
import { AppLink, type RouteTarget } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { GithubMarkdown } from "../github-markdown";
import { AssigneesButton } from "../pull-request-assignees";
import { MarkdownEditor, mentionCandidates, PullRequestActivityComposer, type GithubCommenting } from "../pull-request-comments";
import { ActivityRowsSkeleton, ActivitySection, commentEntries, Property, SummaryItem, type ActivityEntry } from "../pull-request-overview";
import { writeBlocker } from "../pull-request-state-actions";
import { AttachedThreadsComposeButton, AttachedThreadsProperty, toTimelineThreadRow } from "../pull-request-threads";
import { IssueLabelsButton } from "./issue-labels";
import { LinkedPullRequestLink, newestLinkedPullRequests } from "./linked-pull-requests";
import { ImportIssuesDialog, IssueTasksMenu, LinkTaskDialog, type TaskAction, type TrackedTaskRef } from "./import-dialog";
import { DescriptionSkeleton } from "./issue-reader-skeleton";

export type IssueOverview = FunctionReturnType<typeof api.integrations.github.issues.readOverview>;
/** What the reader shows: the stored row, or GitHub's live copy of one Convoy never stored. */
export type IssueView = IssueOverview["issue"];
type IssueEvent = IssueOverview["events"][number];
export type IssueOverviewState = { kind: "loading" } | { kind: "loaded"; overview: IssueOverview } | { kind: "error"; message: string };
/** Applies GitHub's answer to a write to the held Overview. */
export type OverviewChange = (update: (overview: IssueOverview) => IssueOverview) => void;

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

/** The title, edited in place; it shows the saved text until GitHub answers. */
function IssueTitle({ issue, blocker, onSave }: { issue: IssueView; blocker: string | null; onSave: (title: string) => Promise<void> }) {
  const [saving, setSaving] = useState<string | null>(null);
  return (
    <h2 className="flex min-w-0 items-baseline gap-2 text-xl font-semibold">
      <TaskTitleEditor
        ariaLabel="Issue title"
        placeholder="Issue title"
        value={saving ?? issue.title}
        // One save at a time, so answers land in order.
        readOnly={blocker !== null || saving !== null}
        title={blocker ?? undefined}
        onCommit={(title) => {
          setSaving(title);
          onSave(title)
            .catch(() => undefined)
            .finally(() => setSaving(null));
        }}
        // No height cap: a narrow column wraps the title onto many lines.
        className="max-h-none min-h-0 w-auto min-w-0 leading-7"
      />
      <span className="shrink-0 font-normal text-muted-foreground">#{issue.number}</span>
    </h2>
  );
}

const byTeammates = (count: number) => (count === 1 ? "1 thread by a teammate" : `${count} threads by teammates`);

const labelChips = (issue: IssueView) =>
  issue.labels.map((label) => <TaskLabelChip key={label.name} label={{ name: label.name, color: label.color ? `#${label.color}` : undefined }} />);

/** Description and Activity in the main column, properties beside it (docs/specs/github-issues.md#reader). */
export function IssueOverviewPane({
  issue,
  state,
  onRetry,
  onOverviewChange,
  commenting,
  repositoryId,
  organizationSlug,
  projectAlias,
  returnTo,
  task,
  attachedIssue,
  linkedPullRequests,
}: {
  issue: IssueView;
  state: IssueOverviewState;
  onRetry: () => void;
  onOverviewChange: OverviewChange;
  commenting: GithubCommenting;
  repositoryId: string;
  organizationSlug: string;
  projectAlias: string;
  /** The reader, so Connect comes back to it. */
  returnTo: RouteTarget;
  /** The project's Tracked issue task. */
  task: TrackedTaskRef | undefined;
  /** Null when the repository is not connected here: no Threads or thread composer. */
  attachedIssue: AttachedIssue | null;
  /** From the stored row; an issue Convoy never stored has none. */
  linkedPullRequests: LinkedPullRequest[] | undefined;
}) {
  const pullRequests = newestLinkedPullRequests(linkedPullRequests);
  const linkTo = { organizationSlug, projectAlias, repositoryId };
  const [picked, setPicked] = useState<TaskAction | null>(null);
  const { canCreateTask } = useProjectPermissions(commenting.projectId);
  // Without TASK_CREATE there is nothing to add.
  const tasksMenu = (trigger: ReactNode) => (canCreateTask ? <IssueTasksMenu task={task} onPick={setPicked} trigger={trigger} /> : <EmptyValue />);
  const unlinkIssue = useMutation(api.integrations.github.trackedIssues.unlink);
  const [unlinking, setUnlinking] = useState(false);
  // Names the task shown, so a stale click can't drop a newer link.
  const unlink = ({ taskId, refId }: TrackedTaskRef) => {
    setUnlinking(true);
    unlinkIssue({ projectId: commenting.projectId, repositoryId, number: issue.number, taskId })
      .then(
        () => toast.success(`Unlinked #${issue.number} from ${refId}`, { description: "The “Tracked in Convoy” comment stays on GitHub." }),
        (error: unknown) => showConvexErrorToast(error, "Could not unlink the task")
      )
      .finally(() => setUnlinking(false));
  };
  const overview = state.kind === "loaded" ? state.overview : null;
  const editIssue = useAction(api.integrations.github.issues.update);
  // The body as editing began; set, the editor stays mounted through a Refresh.
  const [editingBody, setEditingBody] = useState<string | null>(null);
  const target = { projectId: commenting.projectId, repositoryId, number: issue.number };
  const { account, role } = commenting;
  // The author edits their own issue's title and body; anyone else needs write access. Labels and assignees need triage.
  const editBlocker = writeBlocker(account, account && issue.authorId === account.githubUserId ? null : role, "write");
  const triageBlocker = writeBlocker(account, role, "triage");
  // Without an active Linked GitHub account, every edit opens the connect popup, as Close issue does.
  const connectFirst = commenting.connect.needed ? commenting.connect.prompt : undefined;
  const patchIssue = (fields: Partial<IssueView>) => onOverviewChange((held) => ({ ...held, issue: { ...held.issue, ...fields } }));
  // Only the written field takes the answer: another save may have changed the other since.
  const edit = (fields: { title: string } | { body: string }) =>
    editIssue({ ...target, ...fields }).then(
      ({ title, body }) => onOverviewChange((held) => ("title" in fields ? { ...held, issue: { ...held.issue, title } } : { ...held, body })),
      (error: unknown) => {
        showConvexErrorToast(error, "title" in fields ? "Could not rename the issue" : "Could not save the description");
        throw error;
      }
    );
  // The viewer's own and shared threads on this issue (docs/specs/github-issues.md#attached-issues).
  const threads = useQuery(
    api.cli.threads.lists.listByAttachedIssue,
    attachedIssue ? { projectId: commenting.projectId, owner: attachedIssue.owner, name: attachedIssue.name, number: attachedIssue.number } : "skip"
  );
  // Every member's threads, as the list's runs badge counts them; the reader can open only the ones above.
  const everyone = useQuery(
    api.integrations.github.issues.threads,
    attachedIssue ? { projectId: commenting.projectId, owner: attachedIssue.owner, name: attachedIssue.name, number: attachedIssue.number } : "skip"
  );
  const teammates = threads && everyone ? everyone.filter((row) => !threads.some((thread) => thread._id === row.threadId)).length : 0;
  // The summary counts by owner: a teammate's shared thread is listed above but isn't yours.
  const yours = threads?.filter((thread) => thread.ownerName === undefined).length ?? 0;
  const byOthers = Math.max(everyone?.length ?? 0, threads?.length ?? 0) - yours;
  const composerRef = useRef<HTMLDivElement>(null);
  // Threads first, as on a PR; "Add comment..." swaps in the GitHub comment.
  const [mode, setMode] = useState<TimelineComposerMode>("thread");
  const [focusKey, setFocusKey] = useState(0);
  const [threadOpen, setThreadOpen] = useState(false);
  const compose = () => {
    setFocusKey((key) => key + 1);
    setMode("thread");
    composerRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  };
  const composer = (
    <div ref={composerRef}>
      <PullRequestActivityComposer
        commenting={commenting}
        mode={mode}
        onModeChange={setMode}
        threadOpen={threadOpen}
        returnTo={returnTo}
        draftKey={`convoy:github:issue-comment-draft:${organizationSlug}:${projectAlias}:${repositoryId}:${issue.number}`}
        mentions={mentionCandidates({ assignees: issue.assignees, comments: overview?.comments ?? [] }, issue.author)}
        threadComposer={
          attachedIssue ? (
            <TaskThreadComposer
              projectId={commenting.projectId}
              organizationSlug={organizationSlug}
              projectAlias={projectAlias}
              issue={attachedIssue}
              focusRequestKey={focusKey}
              composerContainerClassName="p-0"
              collapsible
              onOpenChange={setThreadOpen}
            />
          ) : undefined
        }
      />
    </div>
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
          ...(sources.threads && attachedIssue
            ? (threads ?? []).map((thread) => ({ kind: "thread" as const, key: `thread:${thread._id}`, at: thread.createdAt, thread: toTimelineThreadRow(thread) }))
            : []),
        ]
      : [];

  return (
    <div className="mx-auto grid w-full max-w-6xl gap-12 px-4 pt-4 pb-6 @xl:px-8 @xl:pt-12 @4xl:grid-cols-[minmax(0,1fr)_16rem]">
      <div className="min-w-0">
        {/* Too narrow for the properties column: Status moves beside the title and the rest into the summary row. */}
        <div className="flex flex-col items-start gap-2 @md:flex-row @md:justify-between @md:gap-3">
          <IssueTitle issue={issue} blocker={editBlocker} onSave={(title) => edit({ title })} />
          <StatusValue state={issue.state} chip />
        </div>
        <section aria-label="Issue summary" className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs empty:hidden @4xl:hidden">
          <SummaryItem label="Task">
            {task ? (
              <AppLink href={task.href} className="font-mono text-foreground hover:underline">
                {task.refId}
              </AppLink>
            ) : (
              tasksMenu(
                <button type="button" className="flex cursor-pointer items-center gap-0.5 hover:text-foreground">
                  Add
                  <ChevronDown className="size-3" />
                </button>
              )
            )}
          </SummaryItem>
          {yours || byOthers ? (
            <SummaryItem label="Threads">{[yours ? `${yours} yours` : null, byOthers ? byTeammates(byOthers) : null].filter(Boolean).join(", ")}</SummaryItem>
          ) : null}
          {pullRequests.length ? (
            <SummaryItem label="Pull requests">
              {pullRequests.map((pr) => (
                <LinkedPullRequestLink key={pr.number} {...linkTo} pullRequest={pr} className="inline-flex text-foreground hover:underline" />
              ))}
            </SummaryItem>
          ) : null}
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
        <section aria-label="Description" className={cn("group/description relative mt-6", QUIET_HEADINGS)}>
          {state.kind === "loading" && editingBody === null ? <DescriptionSkeleton /> : null}
          {state.kind === "error" ? (
            <div className="flex items-center gap-3 rounded-lg border bg-card edge-quiet px-3 py-2 text-sm text-destructive">
              <span className="flex-1">{state.message}</span>
              <Button variant="outline" size="sm" onClick={onRetry}>
                <RotateCcw />
                Retry
              </Button>
            </div>
          ) : null}
          {editingBody !== null ? (
            <MarkdownEditor label="Edit description" initial={editingBody} allowEmpty onSave={(body) => edit({ body })} onDone={() => setEditingBody(null)} />
          ) : null}
          {overview && editingBody === null ? (
            <>
              {/* The span holds the reason: a disabled button takes no pointer events. */}
              <span
                title={connectFirst ? undefined : (editBlocker ?? undefined)}
                className="absolute top-0 right-0 opacity-0 transition-opacity group-hover/description:opacity-100 has-[:focus-visible]:opacity-100"
              >
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Edit description"
                  title={editBlocker && !connectFirst ? undefined : "Edit description"}
                  disabled={editBlocker !== null && !connectFirst}
                  onClick={() => (connectFirst ? connectFirst() : setEditingBody(overview.body))}
                  className="size-7 text-muted-foreground [&_svg]:size-3.5"
                >
                  <Pencil />
                </Button>
              </span>
              <div className="pr-8">
                {overview.body.trim() ? <GithubMarkdown>{overview.body}</GithubMarkdown> : <p className="text-sm text-muted-foreground">No description.</p>}
              </div>
            </>
          ) : null}
        </section>
        {/* Always mounted, so a Refresh never discards the composer's draft or files. */}
        <ActivitySection
          build={build}
          hasThreadSource={attachedIssue !== null}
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
        {attachedIssue ? (
          <Property label="Threads" action={<AttachedThreadsComposeButton onClick={compose} />}>
            {teammates && !threads?.length ? (
              <span className="flex h-7 items-center text-muted-foreground">{byTeammates(teammates)}</span>
            ) : (
              <>
                <AttachedThreadsProperty threads={threads} organizationSlug={organizationSlug} projectAlias={projectAlias} />
                {teammates ? <p className="mt-1 text-xs text-muted-foreground">+{byTeammates(teammates)}</p> : null}
              </>
            )}
          </Property>
        ) : null}
        <Property
          label="Task"
          action={
            task
              ? canCreateTask && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Unlink ${task.refId}`}
                    title={`Unlink ${task.refId}`}
                    disabled={unlinking}
                    onClick={() => unlink(task)}
                    className="-my-1.5 size-7 text-muted-foreground [&_svg]:size-3.5"
                  >
                    <Unlink />
                  </Button>
                )
              : tasksMenu(
                  <Button variant="ghost" size="icon-sm" aria-label="Add task" title="Add task" className="-my-1.5 size-7 text-muted-foreground [&_svg]:size-3.5">
                    <Plus />
                  </Button>
                )
          }
        >
          {task ? (
            <AppLink href={task.href} title={`Tracked as ${task.refId}`} className="flex h-5 items-center font-mono text-xs hover:underline">
              {task.refId}
            </AppLink>
          ) : (
            <span className="flex h-5 items-center">
              <EmptyValue />
            </span>
          )}
        </Property>
        <Property label="Pull requests">
          {pullRequests.length ? (
            <ul className="space-y-1.5">
              {pullRequests.map((pr) => (
                <li key={pr.number}>
                  <LinkedPullRequestLink {...linkTo} pullRequest={pr} withTitle className="gap-1.5 hover:underline" />
                </li>
              ))}
            </ul>
          ) : (
            <span className="flex h-5 items-center">
              <EmptyValue />
            </span>
          )}
        </Property>
        <Property
          label="Assignees"
          action={
            <AssigneesButton
              projectId={commenting.projectId}
              repositoryId={repositoryId}
              number={issue.number}
              kind="issue"
              assignees={issue.assignees}
              blocker={connectFirst ? null : triageBlocker}
              onConnect={connectFirst}
              onChange={(assignees) => patchIssue({ assignees })}
            />
          }
        >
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
        <Property label="Labels" action={<IssueLabelsButton target={target} labels={issue.labels} blocker={connectFirst ? null : triageBlocker} onConnect={connectFirst} onChange={(labels) => patchIssue({ labels })} />}>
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
      <ImportIssuesDialog projectId={commenting.projectId} issues={picked === "import" ? [{ repositoryId, number: issue.number }] : null} onClose={() => setPicked(null)} />
      <LinkTaskDialog
        projectId={commenting.projectId}
        organizationSlug={organizationSlug}
        issue={picked === "link" ? { repositoryId, number: issue.number } : null}
        onClose={() => setPicked(null)}
      />
    </div>
  );
}
