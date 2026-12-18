"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ChevronDown, Plus } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { AttachedPullRequest } from "@/convex/lib/contracts/github";
import { EmptyValue } from "@/components/blocks/tasks/task-table/badges";
import { TaskRefWithType } from "@/components/blocks/tasks/task-ref-with-type";
import { ThreadListItem } from "@/components/blocks/thread/thread-list-item";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { renderCliIcon } from "@/lib/cli-runtime-ui/registry";
import { showConvexErrorToast } from "@/lib/errors";
import { formatCompactRelativeTime } from "@/lib/format-relative-time";
import { Skeleton } from "@/components/ui/skeleton";
import type { TimelineThreadRow } from "@/lib/tasks/timeline/rows";
import { getThreadDisplayStatus } from "@/lib/threads/display-status";

export type PullRequestThread = FunctionReturnType<typeof api.cli.threads.lists.listByAttachedPullRequest>[number];

/** The viewer's own and shared threads whose Attached pull request is this PR; undefined while loading. */
export function usePullRequestThreads(projectId: Id<"projects">, pullRequest: AttachedPullRequest | null) {
  return useQuery(
    api.cli.threads.lists.listByAttachedPullRequest,
    pullRequest ? { projectId, owner: pullRequest.owner, name: pullRequest.name, number: pullRequest.number } : "skip"
  );
}

/** Activity's thread card row; a teammate's thread carries their name. */
export function toTimelineThreadRow(thread: PullRequestThread): TimelineThreadRow {
  return {
    threadId: thread._id,
    title: thread.title,
    status: getThreadDisplayStatus(thread),
    cliType: thread.cliType,
    createdAt: thread.createdAt,
    lastActivityAt: thread.lastActivityAt,
    userName: thread.ownerName,
    hasUnread: thread.hasUnread,
    isDone: thread.isDone,
    isOwn: thread.ownerName === undefined,
    isWorkflowRun: thread.workflowRunId !== undefined && thread.parentThreadId === undefined,
  };
}

/**
 * Fix drafts `prompt` in the composer; its chevron sends it to one of the viewer's own attached threads,
 * since `send` needs ownership and rejects containers.
 */
export function PullRequestFixButton({
  threads,
  prompt,
  onDraft,
  label = "Fix",
  outline = false,
}: {
  threads: PullRequestThread[] | undefined;
  prompt: string;
  onDraft: (prompt: string) => void;
  label?: string;
  /** Merge status's outlined `sm` buttons; the cards use ghost `xs`. */
  outline?: boolean;
}) {
  const send = useMutation(api.cli.messages.send);
  const targets = (threads ?? []).filter((thread) => thread.ownerName === undefined && thread.kind === undefined);
  const variant = outline ? "outline" : "ghost";
  const fix = (
    <Button size={outline ? "sm" : "xs"} variant={variant} onClick={() => onDraft(prompt)}>
      {label}
    </Button>
  );
  if (!targets.length) return fix;
  return (
    <ButtonGroup>
      {fix}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size={outline ? "icon-sm" : "icon-xs"} variant={variant} aria-label="Send to a thread" title="Send to a thread">
            <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-96 max-w-[calc(100vw-2rem)]">
          {targets.map((thread) => (
            <DropdownMenuItem
              key={thread._id}
              onSelect={() =>
                send({ threadId: thread._id, content: prompt })
                  .then(() => toast.success(`Sent to ${thread.title || "New thread"}`))
                  .catch((error) => showConvexErrorToast(error, "Failed to send to the thread"))
              }
            >
              {/* Laid out like a sidebar thread row, from fields the subscription already carries. */}
              {thread.associatedTask ? (
                <TaskRefWithType
                  refId={thread.associatedTask.refId}
                  taskType={thread.associatedTask.taskType}
                  refInteractive={false}
                  className="shrink-0 gap-1.5"
                  refClassName="text-xs font-medium text-muted-foreground"
                />
              ) : null}
              <span className="min-w-0 flex-1 truncate">{thread.title || "New thread"}</span>
              <span className="shrink-0 text-xs text-muted-foreground/70">{formatCompactRelativeTime(thread.lastActivityAt)}</span>
              {renderCliIcon(thread.cliType, "size-3.5 shrink-0 text-muted-foreground")}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  );
}

/** The Threads label's "+": opens Activity's thread composer. */
export function AttachedThreadsComposeButton({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="ghost" size="icon-sm" onClick={onClick} aria-label="Start a thread" title="Start a thread" className="-my-1.5 size-7">
      <Plus className="size-3.5" />
    </Button>
  );
}

/** The Overview's Threads property, as on the task sidebar. */
export function AttachedThreadsProperty({
  threads,
  organizationSlug,
  projectAlias,
}: {
  threads: PullRequestThread[] | undefined;
  organizationSlug: string;
  projectAlias: string;
}) {
  if (!threads?.length) {
    return <span className="flex h-7 items-center">{threads ? <EmptyValue /> : <Skeleton className="h-4 w-32" aria-label="Loading" />}</span>;
  }
  return (
    <div className="flex flex-col gap-0.5">
      {threads.map((thread) => (
        <ThreadListItem
          key={thread._id}
          chat={thread}
          isActive={false}
          compactLayout
          organizationSlug={organizationSlug}
          projectAlias={projectAlias}
          showAssociatedTask={false}
          showActions={false}
          showStatusIndicator={false}
          rowClassName="border-b-0 bg-transparent rounded-sm hover:bg-muted dark:hover:bg-muted/50 -ml-1.5"
          innerClassName="px-1.5 py-1"
        />
      ))}
    </div>
  );
}
