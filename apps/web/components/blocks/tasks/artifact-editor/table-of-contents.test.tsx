/**
 * @vitest-environment jsdom
 */
import { describe, expect, test } from "vitest";
import { render } from "@testing-library/react";
import { TableOfContents } from "./table-of-contents";
import type { TocHeading } from "./toc-headings";

const longTitle =
  "G6. New default conflicts with the existing resolution chain — decide each piece";

const headings: TocHeading[] = [
  { id: "g6", title: longTitle, depth: 2 },
];

describe("TableOfContents", () => {
  // OS-1168: long titles must ellipsize inside the panel instead of painting
  // over the editor content. `truncate` only works if every ancestor in the
  // grid/flex chain allows shrinking below content size (min-w-0).
  test("long heading titles are constrained to the panel width", () => {
    const { getByText } = render(
      <TableOfContents headings={headings} title="Plan" activeHeadingId={null} onSelect={() => {}} />
    );

    const span = getByText(longTitle);
    expect(span.className).toContain("truncate");
    expect(span.className).toContain("min-w-0");

    const listItem = span.closest("li");
    expect(listItem?.className).toContain("min-w-0");

    // Hovering a truncated item reveals the full title via the native tooltip.
    expect(span.closest("button")?.title).toBe(longTitle);
  });
});
