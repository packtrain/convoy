"use client";

import { cachedRead, settledRead, useTranscriptReadCache } from "@/components/blocks/thread/transcript-read-cache-context";
import { useEffect, useState, type ComponentProps } from "react";
import { useConvex } from "convex/react";
import { GitBranch } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { CliThreadForkedFrom } from "@/convex/lib/contracts/validators";
import { AppLink, appRoute } from "@/lib/navigation";
import { useForkPrefix, type ForkPrefixSegment } from "@/lib/threads/hooks/use-fork-prefix";
import { forkDividerAnchor } from "@/lib/threads/message-rows";
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker";
import { ThreadMessageList, type ThreadDetailTaskLink } from "./thread-message-list";

type ListProps = ComponentProps<typeof ThreadMessageList>;

interface ForkProps extends Pick<ListProps, "onOpenArtifact" | "onOpenPullRequest" | "onOpenTaskRef" | "onOpenTaskInSidebar" | "onOpenDiffFile" | "projectId"> {
  forkedFrom: CliThreadForkedFrom;
  organizationSlug: string;
  projectAlias: string;
  taskLinkHref: (task: ThreadDetailTaskLink) => string;
  /** Forks the ancestor at that run; absent for read-only viewers. */
  onBranchFromHere?: (messageId: Id<"cliMessages">) => void;
  onBranchIntoTab?: (messageId: Id<"cliMessages">) => void;
}

type ParentSummary = { title: string; threadId: Id<"cliThreads"> };

/**
 * One-shot read of the parent: `undefined` while loading, `null` when gone or not viewable. Skipped when the title is known.
 * An Inline fork is read inside its own parent, so a fork of one names and links that thread.
 */
function useParentThread(threadId: Id<"cliThreads">, knownTitle?: string): ParentSummary | null | undefined {
  const convex = useConvex();
  // A divider the live window remounts reuses the parent it read (OS-3176).
  const cache = useTranscriptReadCache();
  const cacheKey = `parent-thread:${threadId}`;
  const [parent, setParent] = useState<ParentSummary | null | undefined>(() =>
    settledRead<ParentSummary | null>(cache, cacheKey)
  );
  useEffect(() => {
    if (knownTitle !== undefined || parent !== undefined) {
      return;
    }
    let cancelled = false;
    const read = async (): Promise<ParentSummary | null> => {
      const source = await convex.query(api.cli.threads.core.get, { threadId });
      const row = source?.inlineForkOf ? await convex.query(api.cli.threads.core.get, { threadId: source.inlineForkOf }) : source;
      return row ? { title: row.title, threadId: row._id } : null;
    };
    (cache ? cachedRead(cache, cacheKey, read) : read())
      .then((summary) => {
        if (!cancelled) setParent(summary);
      })
      .catch(() => {
        if (!cancelled) setParent(null);
      });
    return () => {
      cancelled = true;
    };
  }, [cache, cacheKey, convex, knownTitle, parent, threadId]);
  return knownTitle !== undefined ? { title: knownTitle, threadId } : parent;
}

/**
 * "Forked from <parent>" on the same separator line a context-compaction
 * notice uses (OS-1397). The host list places it below the copied run via
 * `forkDividerAnchor`. Spec: cli-thread-fork.md → Thread view.
 */
export function ThreadForkDivider({
  forkedFrom,
  organizationSlug,
  projectAlias,
  parentTitle,
}: Pick<ForkProps, "forkedFrom" | "organizationSlug" | "projectAlias"> & { parentTitle?: string }) {
  const parent = useParentThread(forkedFrom.threadId, parentTitle);
  return (
    <Marker variant="separator" className="my-2 text-xs">
      <MarkerIcon>
        <GitBranch />
      </MarkerIcon>
      <MarkerContent>
        {parent === null ? (
          "Forked from a deleted thread"
        ) : (
          <>
            Forked from{" "}
            <AppLink href={appRoute.projectThreadDetail(organizationSlug, projectAlias, String(parent?.threadId ?? forkedFrom.threadId))}>
              {parent?.title ?? "…"}
            </AppLink>
          </>
        )}
      </MarkerContent>
    </Marker>
  );
}

/**
 * The ancestors' messages before the copied run, read once and rendered above
 * the fork's transcript, read-only. One list per ancestor, oldest first; only
 * the oldest carries the "Show more" cut, which pages that ancestor and then
 * walks to the next one. Spec: cli-thread-fork.md → Earlier parent messages.
 */
export function ThreadForkHistory({ forkedFrom, organizationSlug, projectAlias, projectId, taskLinkHref, onBranchFromHere, onBranchIntoTab, ...openHandlers }: ForkProps) {
  const prefix = useForkPrefix({ forkedFrom });

  if (prefix.status === "unavailable") {
    return <p className="py-3 text-center text-sm text-muted-foreground">The original thread is no longer available.</p>;
  }
  if (prefix.status === "loaded" && !prefix.hasOlder && prefix.segments.every((segment) => segment.messages.length === 0)) {
    return null;
  }
  // While loading, one empty list shows the placeholder.
  const segments: ForkPrefixSegment[] = prefix.segments.length > 0 ? prefix.segments : [{ forkedFrom, title: "", isInlineFork: false, messages: [] }];
  return (
    <>
      {segments.map((segment, index) => (
        <ThreadMessageList
          key={segment.forkedFrom.threadId}
          embedded
          isThreadProcessing={false}
          isQueueHeld={false}
          isSubmitting={false}
          showOlderMessagesCut={index === 0 && prefix.hasOlder}
          showOlderMessagesPlaceholder={index === 0 && prefix.isLoadingOlder}
          showOlderMessagesStalled={index === 0 && prefix.isOlderStalled}
          isLoadingMessages={prefix.status === "loading"}
          visibleMessages={segment.messages}
          userTextById={prefix.userTextById}
          userMessageResponseMap={prefix.userMessageResponseMap}
          askUserQuestionResponses={prefix.askUserQuestionResponses}
          getSteeredUserMessage={prefix.getSteeredUserMessage}
          renderStateByMessageId={prefix.renderStateByMessageId}
          organizationSlug={organizationSlug}
          projectAlias={projectAlias}
          projectId={projectId}
          onShowOlderMessages={prefix.loadOlder}
          onBranchFromHere={onBranchFromHere}
          onBranchIntoTab={onBranchIntoTab}
          taskLinkHref={taskLinkHref}
          {...openHandlers}
          transcriptDivider={
            segment.parentForkedFrom
              ? {
                  afterMessageId: forkDividerAnchor(segment.messages, segment.parentForkedFrom.runId),
                  node: (
                    <ThreadForkDivider
                      forkedFrom={segment.parentForkedFrom}
                      organizationSlug={organizationSlug}
                      projectAlias={projectAlias}
                      parentTitle={segments[index - 1]?.isInlineFork ? undefined : segments[index - 1]?.title}
                    />
                  ),
                }
              : undefined
          }
        />
      ))}
    </>
  );
}
