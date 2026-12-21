"use client";

import { useMemo } from "react";
import {
  extractLatestAskUserQuestionResponses,
  isAskUserQuestionResponseText,
  type AskUserQuestionResponseMap,
} from "@/lib/ai-tools/ask-user-question";

/** Submitted AskUserQuestion answers; keyed by their texts so streamed chunks keep its identity (OS-3175). */
export function useAskUserQuestionResponses(
  envelopes: ReadonlyArray<{ _id: string; role: "user" | "assistant" }>,
  userTextById: ReadonlyMap<string, string>
): AskUserQuestionResponseMap {
  const responseKey = JSON.stringify(
    envelopes.flatMap((message) => {
      const text = message.role === "user" ? userTextById.get(message._id) : undefined;
      return text !== undefined && isAskUserQuestionResponseText(text) ? [text] : [];
    })
  );
  return useMemo(
    () =>
      extractLatestAskUserQuestionResponses(
        (JSON.parse(responseKey) as string[]).map((textContent) => ({ role: "user" as const, textContent }))
      ),
    [responseKey]
  );
}
