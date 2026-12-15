/**
 * @vitest-environment jsdom
 */
import { act, fireEvent, render } from "@testing-library/react";
import { createRef } from "react";
import { expect, test, vi } from "vitest";

import { InlineTableOfContents } from "./inline-table-of-contents";
import type { TocHeading } from "./toc-headings";

vi.mock("./use-table-of-contents", () => ({
  TOP_OFFSET: 96,
  useTableOfContents: () => ({
    scrollToHeading: vi.fn(),
    visibleActiveHeadingId: "heading-1",
  }),
}));

function renderRail(headingCount: number) {
  const editorRootRef = createRef<HTMLElement>();
  editorRootRef.current = document.createElement("div");

  const headings: TocHeading[] = Array.from({ length: headingCount }, (_, index) => ({
    depth: index % 2 === 0 ? 2 : 3,
    id: `heading-${index + 1}`,
    title: `Heading ${index + 1}`,
  }));

  const { container } = render(
    <InlineTableOfContents editorRootRef={editorRootRef} headings={headings} />
  );

  return container.querySelector<HTMLElement>('[aria-hidden="true"]');
}

test("draws one marker per heading so the rail maps the whole document", () => {
  const rail = renderRail(36);

  expect(rail?.children).toHaveLength(36);
});

test("tightens the marker gap instead of overflowing when headings pile up", () => {
  const shortDocGap = renderRail(6)?.style.gap;
  const longDocGap = renderRail(36)?.style.gap;

  expect(Number.parseFloat(shortDocGap ?? "")).toBeGreaterThan(
    Number.parseFloat(longDocGap ?? "")
  );
});

test("keeps the rail in view with CSS sticky rather than scroll-driven repositioning", () => {
  const rail = renderRail(4);
  expect(rail?.closest(".sticky")).not.toBeNull();
});

test("shows the title on one truncated line", () => {
  const editorRootRef = createRef<HTMLElement>();
  editorRootRef.current = document.createElement("div");

  const { getByText } = render(
    <InlineTableOfContents
      editorRootRef={editorRootRef}
      headings={[{ depth: 1, id: "heading-1", title: "Heading 1" }]}
      title="A very long artifact title"
    />
  );

  expect(getByText("A very long artifact title").className).toContain("truncate");
});

test("one Tab stop: a trigger opens the flyout, the closed flyout is inert, and Escape closes it and returns focus", () => {
  const editorRootRef = createRef<HTMLElement>();
  editorRootRef.current = document.createElement("div");
  const { getByRole } = render(
    <InlineTableOfContents
      editorRootRef={editorRootRef}
      headings={[{ depth: 2, id: "heading-1", title: "Heading 1" }]}
      title="Plan"
      onPinnedChange={vi.fn()}
    />
  );
  const flyout = getByRole("navigation", { name: "Plan" });
  const trigger = getByRole("button", { name: "Table of contents" });

  expect(flyout.hasAttribute("inert")).toBe(true);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(trigger);
  expect(flyout.hasAttribute("inert")).toBe(false);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");

  const pin = getByRole("button", { name: "Pin table of contents" });
  act(() => pin.focus());
  // Claimed, so the task panel's Escape doesn't close the panel too.
  expect(fireEvent.keyDown(pin, { key: "Escape" })).toBe(false);
  expect(flyout.className).toContain("opacity-0");
  expect(flyout.hasAttribute("inert")).toBe(true);
  expect(document.activeElement).toBe(trigger);

  // Opened by hover while focus is elsewhere (the editor): Escape still closes it.
  fireEvent.mouseEnter(trigger.parentElement!);
  expect(flyout.className).toContain("opacity-100");
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(flyout.className).toContain("opacity-0");
});

test("a pointer leaving the flyout keeps it open while keyboard focus is inside it", () => {
  const editorRootRef = createRef<HTMLElement>();
  editorRootRef.current = document.createElement("div");
  const { getByRole } = render(
    <InlineTableOfContents
      editorRootRef={editorRootRef}
      headings={[{ depth: 2, id: "heading-1", title: "Heading 1" }]}
      title="Plan"
      onPinnedChange={vi.fn()}
    />
  );
  const flyout = getByRole("navigation", { name: "Plan" });
  const wrapper = getByRole("button", { name: "Table of contents" }).parentElement!;

  fireEvent.mouseEnter(wrapper);
  act(() => getByRole("button", { name: "Pin table of contents" }).focus());
  fireEvent.mouseLeave(wrapper);
  expect(flyout.className).toContain("opacity-100");
  expect(flyout.hasAttribute("inert")).toBe(false);
});
