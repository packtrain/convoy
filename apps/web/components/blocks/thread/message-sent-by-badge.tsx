"use client";

import { CalendarClock, CornerDownLeft, Github, ServerCrash, TimerReset, type LucideIcon } from "lucide-react";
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

/** On a run another thread's agent stopped (OS-2875): optimistic like the badge above. */
export function StoppedByThreadLink({ threadId, organizationSlug, projectAlias }: MessageSentByBadgeProps) {
  return (
    <AppLink
      href={appRoute.projectThreadDetail(organizationSlug, projectAlias, String(threadId))}
      // Padding gives a 24px hit target; no-underline hover, since text-foreground reads black on the red card.
      className="-my-1 inline-block cursor-pointer py-1 underline underline-offset-2 hover:no-underline"
    >
      Open that thread
    </AppLink>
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

/** A sender that is not a thread: Convoy itself, so the badge names it instead of linking. */
export type AutomatedSenderKind = Exclude<CliMessageSentBy["kind"], "thread">;

/** Pull request watch (docs/specs/pull-request-watch.md); continuations (docs/specs/scheduled-thread-messages.md). */
export const AUTOMATED_SENDERS = {
  pullRequestWatch: { Icon: Github, label: "GitHub", title: "Sent by Convoy's watch on this thread's pull request" },
  usageLimit: { Icon: TimerReset, label: "Usage limit", title: "Scheduled by Convoy to continue after the usage limit resets" },
  apiError: { Icon: ServerCrash, label: "API error", title: "Scheduled by Convoy to continue after an API error" },
} satisfies Record<AutomatedSenderKind, { Icon: LucideIcon; label: string; title: string }>;

export function AutomatedSenderBadge({ kind }: { kind: AutomatedSenderKind }) {
  const { Icon, label, title } = AUTOMATED_SENDERS[kind];
  return (
    <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground" title={title}>
      <Icon className="size-3.5" />
      {label}
    </span>
  );
}

export function automatedSenderKind(sentBy: CliMessageSentBy | undefined): AutomatedSenderKind | undefined {
  return sentBy && sentBy.kind !== "thread" ? sentBy.kind : undefined;
}
