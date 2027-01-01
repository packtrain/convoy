"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ThreadComposerDraft } from "@/lib/threads/draft-storage";
import type { ThreadComposerSubmitMessage } from "../thread-composer";
import { buildThreadDraftKey, useThreadDraft } from "../thread-draft-provider";

export type InlineFork = FunctionReturnType<typeof api.cli.threads.lists.listInlineForks>[number];

type Submit = (message: ThreadComposerSubmitMessage) => Promise<void>;
export type WrapSubmit = (submit: Submit) => Submit;
/** `isSending`: an earlier composer of this fork still has a send in flight. */
export type RenderFork = (forkId: Id<"cliThreads">, wrapSubmit: WrapSubmit, isSending: boolean) => ReactNode;

interface InlineForks {
  threadId: Id<"cliThreads">;
  byReply: ReadonlyMap<string, InlineFork>;
  /** The reply whose fork, or unsent draft, is expanded: one at a time. */
  openReplyId: string | null;
  open: (replyId: string) => void;
  close: () => void;
  canCreate: boolean;
  renderFork: RenderFork;
}

const InlineForksContext = createContext<InlineForks | null>(null);

/** Replies whose card has a send in flight. Module state: collapsing unmounts the card, switching tabs the provider. */
const sendingReplyIds = new Set<string>();
const sendingListeners = new Set<() => void>();

export async function trackSend(replyId: string, send: () => Promise<void>): Promise<void> {
  sendingReplyIds.add(replyId);
  sendingListeners.forEach((listener) => listener());
  try {
    await send();
  } finally {
    sendingReplyIds.delete(replyId);
    sendingListeners.forEach((listener) => listener());
  }
}

function subscribeToSends(listener: () => void) {
  sendingListeners.add(listener);
  return () => void sendingListeners.delete(listener);
}

export const useIsSending = (replyId: string) =>
  useSyncExternalStore(subscribeToSends, () => sendingReplyIds.has(replyId), () => false);

/** The host thread's forks; null on rows of another thread (fork history, a fork's own replies). */
export function useInlineForks(threadId: Id<"cliThreads"> | undefined): InlineForks | null {
  const forks = useContext(InlineForksContext);
  return forks && forks.threadId === threadId ? forks : null;
}

/** The button or marker that opens a reply's fork; only one of them is mounted. */
export const inlineForkTriggerId = (replyId: string) => `inline-fork-${replyId}`;

/** The draft of a fork not created yet. */
export const inlineForkDraftKey = (replyId: string) => buildThreadDraftKey(`inline-fork:${replyId}`);

export function hasDraftContent(draft: ThreadComposerDraft | undefined): boolean {
  return Boolean(draft?.text.trim() || draft?.attachments?.uploaded?.length || draft?.attachments?.annotated?.length);
}

/** A reply's two drafts: of a fork not created yet, and of the fork. A composer of the fork mounts unlocked once `isReady`. */
export function useForkDrafts(replyId: string, fork: InlineFork | undefined): { hasForkDraft: boolean; isReady: boolean } {
  const newDraft = useThreadDraft(inlineForkDraftKey(replyId));
  const forkDraft = useThreadDraft(fork ? buildThreadDraftKey(fork.threadId) : inlineForkDraftKey(replyId));

  // The fork was created elsewhere while this draft was unsent: its text moves to the fork's composer.
  const isSending = useIsSending(replyId);
  const movesDraft = fork !== undefined && !isSending && hasDraftContent(newDraft.draft) && !hasDraftContent(forkDraft.draft);
  useEffect(() => {
    if (!movesDraft || !newDraft.draft) return;
    const { text, composerContent, attachments } = newDraft.draft;
    forkDraft.setDraft({ text, composerContent, attachments });
    newDraft.clearDraft();
  }, [forkDraft, movesDraft, newDraft]);

  return { hasForkDraft: hasDraftContent(forkDraft.draft), isReady: !isSending && !movesDraft };
}

interface InlineForksProviderProps extends Pick<InlineForks, "threadId" | "canCreate" | "renderFork"> {
  /** The reply whose fork the Side chats panel shows: its card stays collapsed, and opening it leaves the panel. */
  panelReplyId?: string | null;
  onLeavePanel?: () => void;
  children: ReactNode;
}

/** Holds a thread's Inline forks and which one is open. Spec: docs/specs/cli-thread-fork.md#inline-forks. */
export function InlineForksProvider({
  threadId,
  canCreate,
  renderFork,
  panelReplyId = null,
  onLeavePanel,
  children,
}: InlineForksProviderProps) {
  const forks = useQuery(api.cli.threads.lists.listInlineForks, { threadId });
  const [openReplyId, setOpenReplyId] = useState<string | null>(null);
  if (openReplyId !== null && openReplyId === panelReplyId) setOpenReplyId(null);
  const open = useCallback(
    (replyId: string) => {
      setOpenReplyId(replyId);
      if (replyId === panelReplyId) onLeavePanel?.();
    },
    [onLeavePanel, panelReplyId]
  );
  const close = useCallback(() => {
    setOpenReplyId(null);
    // The trigger may mount with this update.
    requestAnimationFrame(() => {
      if (openReplyId) document.getElementById(inlineForkTriggerId(openReplyId))?.focus({ preventScroll: true });
    });
  }, [openReplyId]);
  const byReply = useMemo(() => new Map((forks ?? []).map((fork) => [String(fork.replyId), fork])), [forks]);
  const value = useMemo<InlineForks>(
    // Until the forks load, no reply is known to be free.
    () => ({ threadId, byReply, openReplyId, open, close, canCreate: canCreate && forks !== undefined, renderFork }),
    [threadId, byReply, openReplyId, open, close, canCreate, forks, renderFork]
  );
  return <InlineForksContext.Provider value={value}>{children}</InlineForksContext.Provider>;
}
