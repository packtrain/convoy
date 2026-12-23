"use client";

import { Check, Circle, Eye } from "lucide-react";
import { Spinner } from "@/components/custom/spinner";
import type { ThreadDisplayStatus } from "@/lib/threads/types";
import { isContainerThread } from "@/lib/threads/containers";
import { cn } from "@/lib/utils";
import type { ThreadListItemData } from "./thread-list-item";

export type ThreadWatch = Pick<ThreadListItemData, "kind" | "pullRequestWatched" | "pullRequestChecksRunning" | "isDone">;

export function ThreadWatchIndicator({ watch, isUnread }: { watch: ThreadWatch; isUnread?: boolean }) {
  if (!watch.pullRequestWatched || watch.isDone) return null;

  const subject = isContainerThread(watch) ? "A child thread is watching a PR" : "Watching PR";
  const label = watch.pullRequestChecksRunning ? `${subject} · Checks running` : subject;
  return (
    <span className="relative inline-flex shrink-0">
      <span
        role="img"
        title={label}
        aria-label={label}
        className={cn("pointer-events-auto", watch.pullRequestChecksRunning ? "text-info" : "text-muted-foreground")}
      >
        <Eye aria-hidden className="size-3" />
      </span>
      {isUnread && (
        <span title="Unread" className="absolute -right-1 -top-1">
          <Circle className="size-1.5 fill-info text-info" />
        </span>
      )}
    </span>
  );
}

interface ThreadStatusProps {
  status: ThreadDisplayStatus;
  isUnread?: boolean;
  isDone?: boolean;
  watch?: ThreadWatch;
  resting?: "placeholder" | "blank";
  showDoneCheck?: boolean;
  className?: string;
}

/** Watch state is independent of the agent's status (docs/specs/pull-request-watch.md). */
export function ThreadStatusIndicator({ watch, ...props }: ThreadStatusProps) {
  if (!watch?.pullRequestWatched || watch.isDone || props.isDone) {
    return <StatusGlyph {...props} />;
  }

  const active = props.status !== "completed" && props.status !== "checks_running";
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1", props.className, active && "w-auto")}>
      <ThreadWatchIndicator watch={watch} isUnread={props.isUnread} />
      {active && <StatusGlyph status={props.status} />}
    </span>
  );
}

function StatusGlyph({
  status,
  isUnread = false,
  isDone = false,
  resting = "placeholder",
  showDoneCheck = false,
  className,
}: ThreadStatusProps) {
  if (status === "streaming" || status === "pending") {
    return (
      <span title={status === "pending" ? "Pending" : "Streaming response"} className={className}>
        <Spinner className="size-3" />
      </span>
    );
  }

  if (status === "waiting_input") {
    return <Dot title="Awaiting input" color="text-warning fill-warning" animate className={className} />;
  }

  if (status === "failed") {
    return <Dot title="Error" color="text-destructive fill-destructive" className={className} />;
  }

  // Done outranks unread: a thread the user finished with is finished even if
  // its last activity was never opened.
  if (showDoneCheck && isDone) {
    return (
      <span title="Done" className={cn("text-muted-foreground", className)}>
        <Check className="size-3.5" />
      </span>
    );
  }

  if (isUnread) {
    return <ThreadUnreadIndicator isUnread className={className} />;
  }

  if (resting === "blank") {
    return <span className={cn("shrink-0", className)} aria-hidden="true" />;
  }

  return <Dot title="Read" color="text-transparent fill-transparent" className={className} />;
}

/** Unread activity independent of the thread's running or attention status. */
export function ThreadUnreadIndicator({ isUnread, className }: {
  isUnread: boolean;
  className?: string;
}) {
  return isUnread ? <Dot title="Unread" color="text-info fill-info" className={className} /> : null;
}

function Dot({
  title,
  color,
  animate = false,
  className,
}: {
  title: string;
  color: string;
  animate?: boolean;
  className?: string;
}) {
  return (
    <span title={title} className={className}>
      <Circle className={cn("size-2", color, animate && "animate-pulse")} />
    </span>
  );
}
