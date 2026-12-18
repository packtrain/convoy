import { describe, expect, test } from "vitest";

import { tocHeadingsFromTitles } from "./toc-headings";

describe("tocHeadingsFromTitles", () => {
  test("gives each heading a slug id, numbering repeats and skipping empty titles", () => {
    expect(
      tocHeadingsFromTitles([
        { depth: 1, title: "Overview" },
        { depth: 2, title: "  " },
        { depth: 2, title: "Using  `code` & Links" },
        { depth: 3, title: "Using code & links" },
        { depth: 4, title: "Café!" },
        { depth: 2, title: "???" },
      ])
    ).toEqual([
      { id: "mdx-heading-overview", depth: 1, title: "Overview" },
      { id: "mdx-heading-using-code-links", depth: 2, title: "Using `code` & Links" },
      { id: "mdx-heading-using-code-links-2", depth: 3, title: "Using code & links" },
      { id: "mdx-heading-cafe", depth: 4, title: "Café!" },
      { id: "mdx-heading-heading", depth: 2, title: "???" },
    ]);
  });

  // Links shared from MDXEditor slugged the Markdown title with `*_~` removed.
  test("keeps the MDXEditor ids for titles with underscores, asterisks or tildes", () => {
    expect(
      tocHeadingsFromTitles([
        { depth: 2, title: "foo_bar" },
        { depth: 2, title: "Set user_id" },
        { depth: 2, title: "foo_bar" },
        { depth: 2, title: "a*b ~c~" },
      ]).map((heading) => heading.id)
    ).toEqual(["mdx-heading-foobar", "mdx-heading-set-userid", "mdx-heading-foobar-2", "mdx-heading-ab-c"]);
  });

  test("a numbered title never takes the id a repeat already got", () => {
    const ids = (titles: string[]) => tocHeadingsFromTitles(titles.map((title) => ({ depth: 2, title }))).map((heading) => heading.id);
    expect(ids(["Plan", "Plan", "Plan 2"])).toEqual(["mdx-heading-plan", "mdx-heading-plan-2", "mdx-heading-plan-2-2"]);
    expect(ids(["Plan", "Plan 2", "Plan"])).toEqual(["mdx-heading-plan", "mdx-heading-plan-2", "mdx-heading-plan-3"]);
  });
});
