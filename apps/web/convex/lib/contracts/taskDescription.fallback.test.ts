import { describe, expect, test, vi } from "vitest";

vi.mock("@/lib/tasks/task-description-markdown", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tasks/task-description-markdown")>()),
  parseTaskDescriptionMarkdown: () => {
    throw new Error("forced parse failure");
  },
}));

import { normalizeTaskDescription } from "./taskDescription";

describe("taskDescription fallback", () => {
  test("warns and falls back to plain-text doc when markdown parse throws", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const input = "**markdown** that triggers parser failure";

    const result = normalizeTaskDescription(input);
    expect(typeof result).toBe("string");

    const doc = JSON.parse(String(result)) as {
      type?: string;
      content?: Array<{
        type?: string;
        content?: Array<{ type?: string; text?: string }>;
      }>;
    };
    expect(doc.type).toBe("doc");
    expect(doc.content?.[0]?.type).toBe("paragraph");
    expect(doc.content?.[0]?.content?.[0]?.text).toBe(input);
    expect(warnSpy).toHaveBeenCalledWith(
      "[tasks] Failed to parse markdown task description; falling back to plain-text doc.",
      expect.any(Error)
    );

    warnSpy.mockRestore();
  });
});
