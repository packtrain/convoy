"use client";

import { CornerDownRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Id } from "@/convex/_generated/dataModel";
import { useThreadDraft } from "../thread-draft-provider";
import { hasDraftContent, inlineForkDraftKey, inlineForkTriggerId, useInlineForks } from "./inline-forks-provider";

/** "Fork inline" in a reply's footer; gone once the reply has a fork or its draft is open. */
export function InlineForkButton({ threadId, replyId }: { threadId: Id<"cliThreads"> | undefined; replyId: string }) {
  const forks = useInlineForks(threadId);
  if (!forks?.canCreate || forks.byReply.has(replyId) || forks.openReplyId === replyId) return null;
  return <OpenDraftButton replyId={replyId} onOpen={forks.open} />;
}

function OpenDraftButton({ replyId, onOpen }: { replyId: string; onOpen: (replyId: string) => void }) {
  const { draft } = useThreadDraft(inlineForkDraftKey(replyId));
  const hasDraft = hasDraftContent(draft);
  const label = hasDraft ? "Resume draft" : "Fork inline";
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      id={inlineForkTriggerId(replyId)}
      title={label}
      className="cursor-pointer text-muted-foreground hover:bg-transparent hover:text-foreground"
      onClick={() => onOpen(replyId)}
    >
      <CornerDownRight className="size-3.5" />
      {/* On a phone the footer has no room for the label; a draft keeps it. */}
      <span className={hasDraft ? undefined : "@max-sm:sr-only"}>{label}</span>
    </Button>
  );
}
