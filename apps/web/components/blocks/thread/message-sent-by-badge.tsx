"use client";

import { CalendarClock, CornerDownLeft, Github, TimerReset } from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
import type { CliMessageSentBy } from "@/convex/lib/contracts/validators";
import { AppLink } from "@/lib/navigation/app-link";
import { appRoute } from "@/lib/navigation/routes";

const LABEL = "Sent by another thread's agent. Click to open";

interface MessageSentByBadgeProps {
  /** The thread whose agent posted this message (`sentBy.threadId`). */
  threadId: Id<"cliThreads">;
  organizationSlug: string;
  projectAlias: string;
}

/**
 * "Another agent sent this" (OS-1631). The link is optimistic — a deleted sender
 * lands on the thread route's own not-found, which beats a read per message.
 * `sentBy` is same-project by construction, so the current slugs address it.
 */
export function MessageSentByBadge({
  threadId,
  organizationSlug,
  projectAlias,
}: MessageSentByBadgeProps) {
  return (
    <AppLink
      href={appRoute.projectThreadDetail(organizationSlug, projectAlias, String(threadId))}
      // Negative margin keeps the icon-only hit target comfortable without
      // growing the footer row.
      className="-m-1 flex cursor-pointer items-center p-1 text-muted-foreground hover:text-foreground"
      aria-label={LABEL}
      title={LABEL}
    >
      <CornerDownLeft className="size-3.5" />
    </AppLink>
  );
}

/** A Pull request watch sent this message (docs/specs/pull-request-watch.md). */
export function MessageFromGithubBadge() {
  return (
    <span
      className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground"
      title="Sent by Convoy's watch on this thread's pull request"
    >
      <Github className="size-3.5" />
      GitHub
    </span>
  );
}

const SCHEDULED_LABEL = "Scheduled by this thread's agent";

/** The thread's own agent scheduled this wake-up (docs/specs/scheduled-thread-messages.md): no link to where you already are. */
export function MessageScheduledBySelfBadge() {
  return (
    <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground" title={SCHEDULED_LABEL}>
      <CalendarClock className="size-3.5" />
      Scheduled
    </span>
  );
}

/** Convoy scheduled this continuation after a run stopped at a usage limit (OS-2662). */
export function MessageUsageLimitBadge() {
  return (
    <span
      className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground"
      title="Scheduled by Convoy to continue after the usage limit resets"
    >
      <TimerReset className="size-3.5" />
      Usage limit
    </span>
  );
}

/** A sender that is not a thread: Convoy itself, so the badge names it instead of linking. */
export type AutomatedSenderKind = Exclude<CliMessageSentBy["kind"], "thread">;

const AUTOMATED_SENDER_BADGES = {
  pullRequestWatch: MessageFromGithubBadge,
  usageLimit: MessageUsageLimitBadge,
} satisfies Record<AutomatedSenderKind, () => React.ReactElement>;

export function AutomatedSenderBadge({ kind }: { kind: AutomatedSenderKind }) {
  const Badge = AUTOMATED_SENDER_BADGES[kind];
  return <Badge />;
}

export function automatedSenderKind(sentBy: CliMessageSentBy | undefined): AutomatedSenderKind | undefined {
  return sentBy && sentBy.kind !== "thread" ? sentBy.kind : undefined;
}
