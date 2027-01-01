"use client";

import { useConvex, useQuery } from "convex/react";
import { BellOff, BellRing, CalendarClock, CornerDownLeft, Github, ServerCrash, ShieldCheck, TimerReset, Zap, type LucideIcon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { CliMessageSentBy } from "@/convex/lib/contracts/validators";
import { AppLink } from "@/lib/navigation/app-link";
import { useCachedRead, useTranscriptReadCache } from "@/components/blocks/thread/transcript-read-cache-context";
import { appRoute } from "@/lib/navigation/routes";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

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
  automation: { Icon: Zap, label: "Automation", title: "Sent by an automation" },
  connectorApproval: { Icon: ShieldCheck, label: "Approval", title: "Sent by Convoy when you decided on a change this thread's agent asked for" },
  threadSubscription: { Icon: BellRing, label: "Subscription", title: "Sent by Convoy: a thread this one subscribed to changed status" },
} satisfies Record<AutomatedSenderKind, { Icon: LucideIcon; label: string; title: string }>;

/** A sender that is not a thread, as the message stores it. */
export type AutomatedSentBy = Exclude<CliMessageSentBy, { kind: "thread" }>;

/** The project of the thread, which is also the Automation's. */
interface AutomationPageSlugs {
  organizationSlug?: string;
  projectAlias?: string;
}

/** An Automation's badge links its name to its page, or reads "Automation" once it is deleted (docs/specs/automations.md#the-first-message). */
export function AutomatedSenderBadge({
  sentBy,
  onUnsubscribe,
  ...slugs
}: AutomationPageSlugs & { sentBy: AutomatedSentBy; onUnsubscribe?: (threadId: Id<"cliThreads">) => void }) {
  if (sentBy.kind === "automation") return <AutomationSenderBadge automationId={sentBy.automationId} {...slugs} />;
  if (sentBy.kind === "threadSubscription" && onUnsubscribe) {
    return <ThreadSubscriptionMenu threadId={sentBy.threadId} onUnsubscribe={onUnsubscribe} />;
  }
  const { Icon, label, title } = AUTOMATED_SENDERS[sentBy.kind];
  return (
    <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground" title={title}>
      <Icon className="size-3.5" />
      {label}
    </span>
  );
}

function AutomationSenderBadge({ automationId, organizationSlug, projectAlias }: AutomationPageSlugs & { automationId: Id<"automations"> }) {
  // In a thread view the name is one read per view, so a row the live window
  // remounts reads nothing (OS-3176); elsewhere the badge stays subscribed.
  const convex = useConvex();
  const cache = useTranscriptReadCache();
  const live = useQuery(api.automations.core.getName, cache ? "skip" : { automationId });
  const once = useCachedRead(cache, cache ? `automation-name:${automationId}` : null, () =>
    convex.query(api.automations.core.getName, { automationId })
  );
  const name = cache ? once : live;
  const { Icon, label, title } = AUTOMATED_SENDERS.automation;
  const className = "-m-1 flex min-w-0 shrink items-center gap-1 p-1 text-xs text-muted-foreground";
  const content = (
    <>
      <Icon className="size-3.5 shrink-0" />
      <span className="truncate">{name ?? label}</span>
    </>
  );
  if (!name || !organizationSlug || !projectAlias) {
    return <span className={className} title={name ? `Sent by the automation ${name}` : title}>{content}</span>;
  }
  return (
    <AppLink
      href={appRoute.projectAutomationDetail(organizationSlug, projectAlias, automationId)}
      className={`${className} cursor-pointer hover:text-foreground`}
      title={`Sent by the automation ${name}`}
    >
      {content}
    </AppLink>
  );
}

/** A subscription message's badge in its subscriber's own transcript (docs/specs/thread-subscriptions.md#the-message-badge). */
function ThreadSubscriptionMenu({ threadId, onUnsubscribe }: { threadId: Id<"cliThreads">; onUnsubscribe: (threadId: Id<"cliThreads">) => void }) {
  const { Icon, label, title } = AUTOMATED_SENDERS.threadSubscription;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        type="button"
        className="-m-1 flex shrink-0 cursor-pointer items-center gap-1 rounded-sm p-1 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        title={title}
        aria-label={`${label}: ${title}`}
      >
        <Icon className="size-3.5" />
        {label}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem className="whitespace-nowrap" onClick={() => onUnsubscribe(threadId)}>
          <BellOff className="size-4" />
          Unsubscribe
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function automatedSender(sentBy: CliMessageSentBy | undefined): AutomatedSentBy | undefined {
  return sentBy && sentBy.kind !== "thread" ? sentBy : undefined;
}
