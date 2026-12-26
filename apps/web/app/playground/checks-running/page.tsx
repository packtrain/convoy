"use client";

import type { ComponentProps, ReactNode } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import { ThreadListItem } from "@/components/blocks/thread/thread-list-item";
import { ThreadStatusIndicator, ThreadUnreadIndicator, ThreadWatchIndicator } from "@/components/blocks/thread/thread-status-indicator";
import { Spinner } from "@/components/custom/spinner";
import { getThreadDisplayStatus } from "@/lib/threads/display-status";

type Chat = ComponentProps<typeof ThreadListItem>["chat"];

const now = Date.now();
const base: Chat = {
  _id: "thread_checks" as Id<"cliThreads">,
  title: "Allow scheduling thread messages in the future",
  status: "completed",
  cliType: "claude-code",
  hasUnread: false,
  requiresAttention: false,
  pullRequestChecksRunning: false,
  lastActivityAt: now - 60_000,
};

// Before the eye, a settled thread with running checks rendered exactly like a live run.
const ROWS: { label: string; today: Chat; next: Chat }[] = [
  {
    label: "Agent idle, watched PR's CI running",
    today: { ...base, status: "streaming" },
    next: { ...base, pullRequestWatched: true, pullRequestChecksRunning: true },
  },
  {
    label: "Same, with unread activity",
    today: { ...base, status: "streaming", hasUnread: true },
    next: { ...base, pullRequestWatched: true, pullRequestChecksRunning: true, hasUnread: true },
  },
  {
    label: "Agent working while checks run",
    today: { ...base, status: "streaming" },
    next: { ...base, status: "streaming", pullRequestWatched: true, pullRequestChecksRunning: true },
  },
  {
    label: "Still watching, no check running",
    today: base,
    next: { ...base, pullRequestWatched: true },
  },
  {
    label: "Still watching, with unread activity",
    today: { ...base, hasUnread: true },
    next: { ...base, pullRequestWatched: true, hasUnread: true },
  },
  {
    label: "Not watching (unchanged)",
    today: base,
    next: base,
  },
];

function Column({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="min-w-0 flex-1 space-y-2">
      <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</div>
      {children}
    </div>
  );
}

function Row({ chat, compact }: { chat: Chat; compact: boolean }) {
  return (
    <ThreadListItem chat={chat} isActive={false} compactLayout={compact} organizationSlug="contoso" projectAlias="OS" showActions={false} />
  );
}

function Tab({ chat }: { chat: Chat }) {
  return (
    <div className="inline-flex items-center gap-2 border-b-2 border-foreground px-3 py-2 text-sm">
      <ThreadStatusIndicator status={getThreadDisplayStatus(chat)} isUnread={chat.hasUnread} watch={chat} resting="blank" className="flex size-3.5 items-center justify-center" />
      <span className="truncate">#13 {chat.title}</span>
    </div>
  );
}

// Copy of Watch Tower's internal `StatusIndicator` markup: the module exports only through its index.
function WatchTowerRow({ chat }: { chat: Chat }) {
  const display = getThreadDisplayStatus(chat);
  return (
    <div className="grid grid-cols-[1fr_auto] items-center gap-4 rounded-md border px-3 py-2 text-sm">
      <span className="flex min-w-0 items-center gap-1.5">
        <ThreadWatchIndicator watch={chat} />
        <ThreadUnreadIndicator isUnread={chat.hasUnread} />
        <span className="truncate">{chat.title}</span>
      </span>
      <span className="inline-flex items-center gap-2 text-xs text-foreground">
        {display === "checks_running" ? (
          "Checks running"
        ) : display === "streaming" ? (
          <>
            <Spinner className="size-3 text-info" />
            Working
          </>
        ) : (
          "Needs review"
        )}
      </span>
    </div>
  );
}

const SURFACES: { name: string; render: (chat: Chat) => ReactNode }[] = [
  { name: "Thread list, full row", render: (chat) => <Row chat={chat} compact={false} /> },
  { name: "Thread list, compact row", render: (chat) => <Row chat={chat} compact /> },
  { name: "Group tab", render: (chat) => <Tab chat={chat} /> },
  { name: "Watch Tower row", render: (chat) => <WatchTowerRow chat={chat} /> },
];

export default function ChecksRunningPlayground() {
  return (
    <main className="mx-auto max-w-5xl space-y-10 p-8">
      <header className="space-y-1">
        <h1 className="text-xl font-semibold">Checks running</h1>
        <p className="text-sm text-muted-foreground">
          The eye stays visible while the thread watches a PR. It turns blue while checks run.
          The spinner shows when the agent is working.
        </p>
      </header>
      {SURFACES.map((surface) => (
        <section key={surface.name} className="space-y-4">
          <h2 className="text-sm font-semibold">{surface.name}</h2>
          {ROWS.map((row) => (
            <div key={row.label} className="space-y-2">
              <div className="text-xs text-muted-foreground">{row.label}</div>
              <div className="flex gap-6">
                <Column title="Before">{surface.render(row.today)}</Column>
                <Column title="Now">{surface.render(row.next)}</Column>
              </div>
            </div>
          ))}
        </section>
      ))}
    </main>
  );
}
