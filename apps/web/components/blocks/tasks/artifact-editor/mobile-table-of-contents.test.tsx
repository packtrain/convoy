/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import { MobileTableOfContents } from "./mobile-table-of-contents";

vi.mock("@/components/ui/drawer", () => import("@/test-utils/mocks/drawer"));

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

describe("MobileTableOfContents", () => {
  afterEach(() => {
    cleanup();
    window.history.replaceState(null, "", "/");
  });

  test("opens headings in a bottom drawer; a pick scrolls to it, sets the hash and closes", () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const editorRootRef = createRef<HTMLDivElement>();

    render(
      <div ref={editorRootRef}>
        <div className="tiptap">
          <h1>Plan</h1>
          <h2>Steps</h2>
        </div>
        <MobileTableOfContents
          editorRootRef={editorRootRef}
          headings={[
            { depth: 1, id: "mdx-heading-plan", title: "Plan" },
            { depth: 2, id: "mdx-heading-steps", title: "Steps" },
          ]}
        />
      </div>
    );

    const trigger = screen.getByRole("button", { name: "Open table of contents" });
    expect(trigger.className).toContain("md:hidden");

    fireEvent.click(trigger);

    expect(screen.getByTestId("artifact-toc-drawer")).toBeDefined();
    expect(screen.getByTestId("drawer-root").getAttribute("data-direction")).toBe("bottom");

    scrollTo.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Steps" }));

    expect(scrollTo).toHaveBeenCalled();
    expect(window.location.hash).toBe("#mdx-heading-steps");
    expect(screen.queryByTestId("artifact-toc-drawer")).toBeNull();
  });

  // Not the drawer test: this one needs the drawer to stay closed.
  test("a heading link in the URL lands while the drawer is closed", async () => {
    window.history.replaceState(null, "", "/#mdx-heading-steps");
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const editorRootRef = createRef<HTMLDivElement>();

    render(
      <div ref={editorRootRef}>
        <div className="tiptap">
          <h1>Plan</h1>
          <h2>Steps</h2>
        </div>
        <MobileTableOfContents
          editorRootRef={editorRootRef}
          headings={[
            { depth: 1, id: "mdx-heading-plan", title: "Plan" },
            { depth: 2, id: "mdx-heading-steps", title: "Steps" },
          ]}
        />
      </div>
    );

    await waitFor(() => expect(document.getElementById("mdx-heading-steps")?.textContent).toBe("Steps"));
    expect(scrollTo).toHaveBeenCalled();
    expect(screen.queryByTestId("artifact-toc-drawer")).toBeNull();
  });

  test("does not render a trigger without headings", () => {
    render(<MobileTableOfContents editorRootRef={createRef<HTMLDivElement>()} headings={[]} />);

    expect(screen.queryByRole("button", { name: "Open table of contents" })).toBeNull();
  });
});
