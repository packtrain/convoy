/**
 * @vitest-environment jsdom
 */

import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import { ArtifactDocEditor } from "./index";

const mocks = vi.hoisted(() => ({ collaborativeDoc: vi.fn() }));

vi.mock("convex/react", () => ({ useMutation: () => vi.fn() }));
vi.mock("@/hooks/browser/use-mobile", () => ({ useIsMobile: () => false }));
// No live doc to join: the editor renders the read copy, read-only.
vi.mock("@/components/blocks/collaboration", () => ({
  CollaborativeDoc: (props: { readOnly: boolean; children: (synced: null) => ReactNode }) => {
    mocks.collaborativeDoc(props);
    return <>{props.children(null)}</>;
  },
}));

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(cleanup);

describe("ArtifactDocEditor", () => {
  test("shows the read copy, hands its editor to the host, with a table of contents from its non-empty headings, and leaves Download to the stored string", async () => {
    const markdownRef = { current: null as (() => string) | null };
    const onEditor = vi.fn();
    render(
      <ArtifactDocEditor
        artifactId={"artifact_1" as Id<"taskArtifacts">}
        content={"# Goals\n\nShip it.\n\n## \n\n## Steps\n\n- one"}
        title="Plan"
        readOnly
        fullWidth={false}
        scrollContainerRef={{ current: null }}
        markdownRef={markdownRef}
        onEditor={onEditor}
      />
    );

    const editor = await screen.findByRole("textbox", { name: "Artifact editor" });
    expect(editor.getAttribute("contenteditable")).toBe("false");
    expect(within(editor).getByText("Ship it.")).toBeDefined();
    expect(mocks.collaborativeDoc).toHaveBeenCalledWith(expect.objectContaining({ readOnly: true }));

    const toc = await screen.findByRole("navigation", { name: "Plan" });
    expect(within(toc).getAllByRole("button").map((button) => button.textContent)).toEqual(["Goals", "Steps"]);
    // The blank heading has no entry and no id, so "Steps" still points at its own heading.
    await waitFor(() => expect(document.getElementById("mdx-heading-steps")?.textContent).toBe("Steps"));
    expect(document.getElementById("mdx-heading-goals")?.textContent).toBe("Goals");
    // The read copy's editor still reaches the host, so comment highlights work read-only.
    expect(onEditor).toHaveBeenCalledWith(expect.objectContaining({ isEditable: false }));
    // No live doc: Download falls back to the stored string, not a re-serialized read copy.
    expect(markdownRef.current).toBeNull();
  });
});
