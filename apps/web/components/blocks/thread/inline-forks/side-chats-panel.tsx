"use client";

import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatAbsoluteTime, formatRelativeTime } from "@/lib/format-relative-time";
import { InlineForkBody, InlineForkStatus } from "./inline-fork-slot";
import { useForkDrafts, type InlineFork, type RenderFork } from "./inline-forks-provider";

interface SideChatsPanelProps {
  /** Undefined while they load. */
  forks: readonly InlineFork[] | undefined;
  /** The reply whose side chat shows instead of the list. */
  openReplyId: string | null;
  onOpenReplyIdChange: (replyId: string | null) => void;
  readOnly: boolean;
  renderFork: RenderFork;
}

const BACK_ID = "side-chats-back";
const rowId = (replyId: string) => `side-chat-${replyId}`;
/** The control mounts with the update that asks for the focus. */
const focusNext = (id: string) => requestAnimationFrame(() => document.getElementById(id)?.focus());

/** Every side chat of a thread, or the open one. Spec: docs/specs/cli-thread-fork.md#the-side-chats-panel. */
export function SideChatsPanel({ forks, openReplyId, onOpenReplyIdChange, readOnly, renderFork }: SideChatsPanelProps) {
  if (!forks) return <SideChatsSkeleton />;
  const open = forks.find((fork) => fork.replyId === openReplyId);
  if (open) {
    return (
      <OpenSideChat
        key={open.replyId}
        fork={open}
        renderFork={renderFork}
        onBack={() => {
          onOpenReplyIdChange(null);
          focusNext(rowId(open.replyId));
        }}
      />
    );
  }
  return (
    <ul aria-label="Side chats" className="h-full min-h-0 divide-y divide-border overflow-y-auto">
      {forks.map((fork) => (
        <SideChatRow
          key={fork.replyId}
          fork={fork}
          readOnly={readOnly}
          onOpen={() => {
            onOpenReplyIdChange(fork.replyId);
            focusNext(BACK_ID);
          }}
        />
      ))}
    </ul>
  );
}

function SideChatRow({ fork, readOnly, onOpen }: { fork: InlineFork; readOnly: boolean; onOpen: () => void }) {
  const { hasForkDraft } = useForkDrafts(fork.replyId, fork);
  return (
    <li>
      <button
        type="button"
        id={rowId(fork.replyId)}
        title={fork.title}
        onClick={onOpen}
        className="flex w-full cursor-pointer items-start gap-3 px-4 py-2.5 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="line-clamp-2 [overflow-wrap:anywhere]">{fork.title}</span>
          <time dateTime={new Date(fork.createdAt).toISOString()} title={formatAbsoluteTime(fork.createdAt)} className="self-start text-xs text-muted-foreground">
            {formatRelativeTime(fork.createdAt)}
          </time>
        </span>
        <span className="flex h-5 shrink-0 items-center gap-2 text-xs empty:hidden">
          <InlineForkStatus fork={fork} hasDraft={!readOnly && hasForkDraft} />
        </span>
      </button>
    </li>
  );
}

function OpenSideChat({ fork, renderFork, onBack }: { fork: InlineFork; renderFork: RenderFork; onBack: () => void }) {
  const { isReady } = useForkDrafts(fork.replyId, fork);
  return (
    <section aria-label={`Side chat: ${fork.title}`} className="flex h-full min-h-0 flex-col">
      {/* The Changes toolbar's height. */}
      <div className="flex h-[41px] shrink-0 items-center gap-1 border-b border-border bg-card px-2">
        <Button type="button" variant="ghost" size="icon-sm" id={BACK_ID} aria-label="Back to side chats" title="Back to side chats" className="cursor-pointer" onClick={onBack}>
          <ArrowLeft />
        </Button>
        <h2 title={fork.title} className="min-w-0 truncate text-sm font-medium">{fork.title}</h2>
      </div>
      <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)_auto]">
        <InlineForkBody replyId={fork.replyId} fork={fork} renderFork={renderFork} isReady={isReady} />
      </div>
    </section>
  );
}

function SideChatsSkeleton() {
  return (
    <div aria-hidden className="divide-y divide-border">
      {["w-3/4", "w-1/2", "w-2/3"].map((width) => (
        <div key={width} className="flex h-[58px] flex-col justify-center gap-2 px-4">
          <Skeleton className={`h-4 ${width}`} />
          <Skeleton className="h-3 w-12" />
        </div>
      ))}
    </div>
  );
}
