/**
 * @vitest-environment jsdom
 */
import { describe, expect, test } from "vitest";
import { renderHook } from "@testing-library/react";
import { formatAskUserQuestionResponse } from "@/lib/ai-tools/ask-user-question";
import { useAskUserQuestionResponses } from "@/lib/threads/hooks/use-ask-user-question-responses";

// New file: ask-user-question.test.ts covers the pure parser; identity across renders needs a hook.
const answer = formatAskUserQuestionResponse({
  toolName: "AskUserQuestion",
  toolCallId: "toolu_1",
  submittedAt: 1,
  answers: [{ questionIndex: 0, question: "Q", multiSelect: false, selectedOptionLabels: ["Yes"] }],
});
const envelopes = [
  { _id: "u1", role: "user" as const },
  { _id: "a1", role: "assistant" as const },
];

describe("useAskUserQuestionResponses", () => {
  // A new map per streamed chunk re-rendered every completed reply (OS-3175).
  test("keeps the map's identity when only the text maps are rebuilt", () => {
    const { result, rerender } = renderHook(
      ({ texts }) => useAskUserQuestionResponses(envelopes, texts),
      { initialProps: { texts: new Map([["u1", answer]]) } }
    );
    const first = result.current;
    expect(first.toolu_1?.answers[0]?.selectedOptionLabels).toEqual(["Yes"]);

    rerender({ texts: new Map([["u1", answer]]) });

    expect(result.current).toBe(first);
  });

  test("returns a new map when a response arrives", () => {
    const { result, rerender } = renderHook(
      ({ texts }) => useAskUserQuestionResponses(envelopes, texts),
      { initialProps: { texts: new Map([["u1", "plain"]]) } }
    );
    expect(result.current).toEqual({});

    rerender({ texts: new Map([["u1", answer]]) });

    expect(Object.keys(result.current)).toEqual(["toolu_1"]);
  });
});
