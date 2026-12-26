// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ApplyChangesToolPayload } from "@/lib/ai-tools/apply-changes-tool";
import { ApplyChangesToolPart } from "./apply-changes-tool-part";

vi.mock("@pierre/diffs/react", () => ({ PatchDiff: () => null }));
afterEach(cleanup);

// lib/ai-tools/apply-changes-tool.test.ts covers the payload; whether a row opens needs the component.
describe("ApplyChangesToolPart", () => {
  test("a row opens only when it holds more than its title: a diff, or several files", () => {
    const opens = (...diffs: string[]) =>
      (["input-available", "output-error", "output-available"] as ApplyChangesToolPayload["state"][]).map((state) => {
        cleanup();
        render(<ApplyChangesToolPart payload={{ toolName: "Apply changes", toolCallId: "c", state, changes: diffs.map((diff, index) => ({ path: `/w/${index}.md`, diff })) }} />);
        expect(screen.getByText(diffs.length > 1 ? "Apply changes to 2 files" : "Apply changes to 0.md")).toBeTruthy();
        return screen.queryByRole("button") !== null;
      });
    expect(opens("")).toEqual([false, false, false]);
    expect(opens("@@ -1 +1 @@\n-a\n+b")).toEqual([true, true, true]);
    expect(opens("", "")).toEqual([true, true, true]);
  });
});
