import { startTransition, useEffect, useState } from "react";
import type { TextUIPart } from "ai";
import { MessageResponse } from "@/components/ai-elements/message";
import { TaskLinkHandlersContext, type TaskLinkHandlers } from "@/components/blocks/task-links";
import { isPreparingPrint } from "./components/offscreen-rows";

interface TextPartProps extends TaskLinkHandlers {
  part: TextUIPart;
  isStreaming?: boolean;
}

/** Max markdown upgrades flushed per animation frame so thread open stays under 50 ms (OS-3193). */
const MAX_UPGRADES_PER_FRAME = 2;
const upgradeQueue: Array<() => void> = [];
let scheduledFrame: number | null = null;

function flushUpgradeQueue() {
  scheduledFrame = null;
  let count = 0;
  // LIFO: newest (bottom-most) messages are closest to the viewport and upgrade first.
  while (upgradeQueue.length > 0 && count < MAX_UPGRADES_PER_FRAME) {
    const upgrade = upgradeQueue.pop()!;
    startTransition(upgrade);
    count += 1;
  }
  if (upgradeQueue.length > 0) {
    scheduledFrame = requestAnimationFrame(flushUpgradeQueue);
  }
}

function enqueueUpgrade(upgrade: () => void): () => void {
  upgradeQueue.push(upgrade);
  if (scheduledFrame === null) {
    scheduledFrame = requestAnimationFrame(flushUpgradeQueue);
  }
  return () => {
    const index = upgradeQueue.indexOf(upgrade);
    if (index >= 0) {
      upgradeQueue.splice(index, 1);
    }
    if (upgradeQueue.length === 0 && scheduledFrame !== null) {
      cancelAnimationFrame(scheduledFrame);
      scheduledFrame = null;
    }
  };
}

export function TextPart({ part, isStreaming, onOpenTask, onOpenArtifact, onOpenPullRequest }: TextPartProps) {
  // Print clones copy DOM synchronously and streaming replies need live markdown at once.
  const [ready, setReady] = useState(() => isPreparingPrint() || Boolean(isStreaming));

  useEffect(() => {
    if (ready) {
      return;
    }
    return enqueueUpgrade(() => setReady(true));
  }, [ready]);

  if (!ready) {
    // Off screen, skip laying out text that is about to be replaced (OS-3192).
    return (
      <div className="whitespace-pre-wrap text-sm [content-visibility:auto] [contain-intrinsic-size:auto_200px]">
        {part.text}
      </div>
    );
  }

  return (
    <TaskLinkHandlersContext.Provider value={{ onOpenTask, onOpenArtifact, onOpenPullRequest }}>
      <MessageResponse isAnimating={isStreaming}>{part.text}</MessageResponse>
    </TaskLinkHandlersContext.Provider>
  );
}
