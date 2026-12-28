/**
 * @vitest-environment jsdom
 */
import { createElement } from "react";
import { beforeAll, describe, expect, onTestFinished, test, vi } from "vitest";
import { fireEvent, render as renderReact, screen, waitFor } from "@testing-library/react";
import { DOMSerializer } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { artifactContentCodec } from "@/convex/lib/contracts/taskDescription";
import { ArtifactReadOnlyDoc } from "@/components/blocks/artifacts/artifact-editor";
import type { Id } from "@/convex/_generated/dataModel";
import type { ArtifactVersion } from "@/convex/artifacts/lib/validators";
import { ArtifactVersionCompareView } from "./artifact-version-compare-view";
import { CHANGE_ATTR, diffDecorations, diffDocs, versionDiffExtension, versionDiffPlugin } from "./version-diff";

const versions = vi.hoisted(() => ({ contents: {} as Record<string, string> }));
const client = { query: async (_query: unknown, { versionId }: { versionId: string }) => ({ content: versions.contents[versionId] }) };
vi.mock("convex/react", () => ({ useMutation: () => vi.fn(), useConvex: () => client }));
vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: "light" }) }));
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

const codec = artifactContentCodec();
const doc = (markdown: string) => codec.schema.nodeFromJSON(codec.parse(markdown));

/** The older and newer text of each region, and whether it stayed inline. */
const describeDiff = (older: string, newer: string, maxCells?: number) => {
  const a = doc(older);
  const b = doc(newer);
  return diffDocs(a, b, maxCells).map((region) => ({
    deleted: a.textBetween(region.fromA, region.toA, "¶"),
    inserted: b.textBetween(region.fromB, region.toB, "¶"),
    inline: region.inline,
  }));
};

/** The newer doc drawn with its comparison, as the read-only view shows it. */
const render = (older: string, newer: string) => {
  const a = doc(older);
  const b = doc(newer);
  const decorations = diffDecorations(a, b, diffDocs(a, b), DOMSerializer.fromSchema(codec.schema));
  const view = new EditorView(document.createElement("div"), {
    state: EditorState.create({ doc: b }),
    decorations: () => decorations,
    editable: () => false,
  });
  return view.dom;
};

describe("version diff", () => {
  test("identical content has no changes, however its Markdown is spelled", () => {
    expect(describeDiff("# Plan\n\nSame text.", "# Plan\n\nSame text.")).toEqual([]);
    expect(describeDiff("Plan\n===\n\n*a* __b__\n\n* x\n* y", "# Plan\n\n_a_ **b**\n\n- x\n- y")).toEqual([]);
  });

  test("a heading typo highlights only the changed letters; an emoji or an accent changes whole", () => {
    expect(describeDiff("# Quarterly Sales Reposrt", "# Quarterly Sales Report")).toEqual([{ deleted: "s", inserted: "", inline: true }]);
    // Digits inside a table cell too.
    const table = (q3: string) => `| Region | Q3 |\n| --- | --- |\n| Europe | ${q3} |`;
    expect(describeDiff(table("$1,010,000"), table("$1,150,000"))).toEqual([{ deleted: "01", inserted: "15", inline: true }]);
    expect(describeDiff("Launch 😀 today", "Launch 😁 today")).toEqual([{ deleted: "😀", inserted: "😁", inline: true }]);
    expect(describeDiff("Owner 👩‍💻 here", "Owner 👨‍💻 here")).toEqual([{ deleted: "👩‍💻", inserted: "👨‍💻", inline: true }]);
    expect(render("Launch 😀 today", "Launch 😁 today").textContent).toBe("Launch Deleted: 😀Inserted: 😁 today");
  });

  test("a formatting-only change still counts: bold, a heading's level, a link's target", () => {
    expect(describeDiff("the Q4 forecast projects", "the **Q4 forecast** projects")).toEqual([
      { deleted: "Q4 forecast", inserted: "Q4 forecast", inline: true },
    ]);
    expect(describeDiff("## Plan\n\nText.", "### Plan\n\nText.")).toEqual([{ deleted: "Plan", inserted: "Plan", inline: false }]);
    expect(describeDiff("See [docs](https://old.example) now", "See [docs](https://new.example) now")).toEqual([
      { deleted: "docs", inserted: "docs", inline: true },
    ]);
    // Both targets show on hover.
    const dom = render("See [docs](https://old.example) now", "See [docs](https://new.example) now");
    expect(dom.querySelector("del a")?.getAttribute("title")).toBe("https://old.example");
    expect(dom.querySelector('[title="https://new.example"]')?.textContent).toBe("docs");
    // Also when the block changes whole, as with a new heading level.
    const heading = render("## [docs](https://old.test)", "### [docs](https://new.test)");
    expect(heading.querySelector('[data-diff="deleted"] a')?.getAttribute("title")).toBe("https://old.test");
    expect(heading.querySelector('[title="https://new.test"]')?.textContent).toBe("docs");
    // A link's own title shows too, so a title-only edit can be told apart.
    const titled = render('[guide](https://docs.test "V1")', '[guide](https://docs.test "V2")');
    expect(titled.querySelector("del a")?.getAttribute("title")).toBe("https://docs.test (V1)");
    // The innermost title is the one under the pointer.
    const ins = titled.querySelector("ins")!;
    expect((ins.querySelector("[title]") ?? ins.closest("[title]"))?.getAttribute("title")).toBe("https://docs.test (V2)");
  });

  test("added and removed blocks show whole, an edit beside them stays exact, and nested items and rows change alone", () => {
    expect(describeDiff("# Title\n\nFirst para.\n\nSecond para.", "# Title\n\nFirst paragraph.\n\nNew one.\n\nSecond para.")).toEqual([
      { deleted: "", inserted: "graph", inline: true },
      { deleted: "", inserted: "New one.", inline: false },
    ]);
    expect(describeDiff("# Title\n\nGone.\n\nKept.", "# Title\n\nKept.")).toEqual([{ deleted: "Gone.", inserted: "", inline: false }]);

    // A paragraph added in front of an edited one, or removed from there, never takes the edited one's place.
    const rollout = "## Rollout\n\nWe will ship the feature to internal users first and watch the error rate.\n\nThen the beta cohort gets it.";
    const withMigration =
      "## Rollout\n\nThe migration must finish before any of this starts, so check the dashboard.\n\nWe will ship the feature to internal users first and watch the error rates closely.\n\nThen the beta cohort gets it.";
    const migration = "The migration must finish before any of this starts, so check the dashboard.";
    expect(describeDiff(rollout, withMigration)).toEqual([
      { deleted: "", inserted: migration, inline: false },
      { deleted: "", inserted: "s closely", inline: true },
    ]);
    expect(describeDiff(withMigration, rollout)).toEqual([
      { deleted: migration, inserted: "", inline: false },
      { deleted: "s closely", inserted: "", inline: true },
    ]);
    // Even when the new neighbor is alike too: the closer match wins.
    const friday = "The production rollout starts on Friday.";
    const withMonday = "The production rollout starts on Monday for the beta group.\n\nThe production rollout starts on Saturday.";
    expect(describeDiff(friday, withMonday)).toEqual([
      { deleted: "", inserted: "The production rollout starts on Monday for the beta group.", inline: false },
      { deleted: "Fri", inserted: "Satur", inline: true },
    ]);
    expect(describeDiff(withMonday, friday)).toEqual([
      { deleted: "The production rollout starts on Monday for the beta group.", inserted: "", inline: false },
      { deleted: "Satur", inserted: "Fri", inline: true },
    ]);
    // The same count on each side doesn't mean edits in place: one paragraph replaced another next to the edit.
    expect(describeDiff(`${friday}\n\nGone paragraph between two kept ones.\n\nKept.`, `${withMonday}\n\nKept.`)).toEqual([
      { deleted: "", inserted: "The production rollout starts on Monday for the beta group.", inline: false },
      { deleted: "Fri", inserted: "Satur", inline: true },
      { deleted: "Gone paragraph between two kept ones.", inserted: "", inline: false },
    ]);

    // A new list item shows alone, nested or not; an edit inside one stays exact.
    expect(describeDiff("- one\n- two", "- one\n- two\n- three")).toEqual([{ deleted: "", inserted: "three", inline: false }]);
    expect(describeDiff("- one\n  - sub\n- two", "- one\n  - sub\n  - new sub\n- two")).toEqual([{ deleted: "", inserted: "new sub", inline: false }]);
    expect(describeDiff("- one\n- two", "- one\n- too")).toEqual([{ deleted: "w", inserted: "o", inline: true }]);
    // A checked task: its old and new item, not the whole list.
    expect(describeDiff("- [ ] ship\n- [ ] test", "- [ ] ship\n- [x] test")).toEqual([{ deleted: "test", inserted: "test", inline: false }]);
    // A list rewritten through, with nothing kept, shows the old and new list.
    expect(describeDiff("- alpha", "- something else\n- entirely")).toEqual([{ deleted: "alpha", inserted: "something else¶entirely", inline: false }]);
    // Of two equal rows, one shows deleted and the other stays unmarked; edited cells stay exact.
    const sales = (rows: string[]) => ["| Region | Q3 |", "| --- | --- |", ...rows.map((row) => `| ${row} |`)].join("\n");
    expect(describeDiff(sales(["Europe | $1,010,000", "Asia | $870,000", "Asia | $870,000", "Latin America | $365,000"]), sales(["Europe | $1,150,000", "Asia | $870,000", "Latin America | $365,000"]))).toEqual([
      { deleted: "01", inserted: "15", inline: true },
      { deleted: "Asia¶$870,000", inserted: "", inline: false },
    ]);
    // A code block changes by line: old lines, then new ones.
    const code = (...lines: string[]) => `\`\`\`js\n${lines.join("\n")}\n\`\`\``;
    expect(describeDiff(code("const a = 1;", "keep();", "const b = 2;"), code("const a = 10;", "keep();", "const b = 3;", "added();"))).toEqual([
      { deleted: "const a = 1;\n", inserted: "const a = 10;\n", inline: true },
      { deleted: "\nconst b = 2;", inserted: "\nconst b = 3;\nadded();", inline: true },
    ]);
    // A Mermaid fence shows its diagram, not its source: the old and new block.
    for (const language of ["mermaid", "Mermaid"]) {
      expect(describeDiff(`\`\`\`${language}\nA-->B\n\`\`\``, `\`\`\`${language}\nA-->C\n\`\`\``)).toEqual([{ deleted: "A-->B", inserted: "A-->C", inline: false }]);
    }
  });

  // The block test above has three paragraphs; this needs many unchanged sections between edits.
  test("a long rewrite keeps the sections it didn't touch; of repeated paragraphs, only the removed one changes", () => {
    const section = (title: string, body: string) => `## ${title}\n\n${body}`;
    const unchanged = Array.from({ length: 6 }, (_, k) => section(`Part ${k}`, `This section ${k} stays exactly as the agent found it.`));
    const older = [section("Intro", "The plan covers three teams."), ...unchanged.slice(0, 3), section("Risks", "Budget may slip."), ...unchanged.slice(3)].join("\n\n");
    const newer = [section("Intro", "The plan covers four teams."), ...unchanged.slice(0, 3), section("Risks", "Budget may slip by a quarter."), section("New", "Added later."), ...unchanged.slice(3)].join("\n\n");
    expect(describeDiff(older, newer)).toEqual([
      { deleted: "three", inserted: "four", inline: true },
      { deleted: "", inserted: " by a quarter", inline: true },
      { deleted: "", inserted: "New¶Added later.", inline: false },
    ]);
    expect(describeDiff("Same.\n\nRepeat.\n\nRepeat.\n\nEnd.", "Same.\n\nRepeat.\n\nEnd.")).toEqual([{ deleted: "Repeat.", inserted: "", inline: false }]);
  });

  test("nearby edits read as one replacement; edits a phrase apart stay separate", () => {
    expect(describeDiff("for lower-cost packages", "for higher-value packages")).toEqual([
      { deleted: "lower-cost", inserted: "higher-value", inline: true },
    ]);
    expect(describeDiff("the Q4 forecast projects a **continued** trend", "the **Q4 forecast** projects a continued trend")).toEqual([
      { deleted: "Q4 forecast", inserted: "Q4 forecast", inline: true },
      { deleted: "continued", inserted: "continued", inline: true },
    ]);
    // An ambiguous match never pulls shared letters into the replacement.
    expect(
      describeDiff(
        "in *Latin America* and rolling out localized marketing campaigns tailored",
        "in Latin America and rolling out *localized marketing campaigns* tailored"
      )
    ).toEqual([
      { deleted: "Latin America", inserted: "Latin America", inline: true },
      { deleted: "localized marketing campaigns", inserted: "localized marketing campaigns", inline: true },
    ]);
  });

  test("red deletions sit right before green insertions, labeled for screen readers, with no strikethrough, in their own marks", () => {
    const dom = render("In terms of product stratefy, we", "In terms of **product strategy**, we");
    const del = dom.querySelector("del")!;
    const ins = dom.querySelector("ins")!;
    expect(del.textContent).toBe("Deleted: product stratefy");
    expect(del.className).toContain("no-underline");
    expect(del.nextElementSibling?.textContent).toBe("Inserted: ");
    expect(ins.querySelector("strong")?.textContent ?? ins.closest("strong")?.textContent).toBe("product strategy");
    expect(dom.textContent).toBe("In terms of Deleted: product stratefyInserted: product strategy, we");
    // Deleted text never takes its new neighbor's link, and keeps its own.
    const linked = render("[see](https://example.org) more", "[see](https://example.org)");
    expect(linked.querySelector("del")?.closest("a")).toBeNull();
    expect(linked.querySelector("a")?.textContent).toBe("see");
    expect(render("[see](https://example.org) more", "more").querySelector("del a")?.textContent).toBe("see");
  });

  test("a deleted block renders as itself before the new blocks, which are marked inserted", () => {
    const dom = render("# Title\n\nGone.\n\n- [ ] task\n\nKept.", "# Title\n\n- Added\n\nKept.");
    const deleted = [...dom.querySelectorAll<HTMLElement>('[data-diff="deleted"]')];
    const inserted = dom.querySelector<HTMLElement>('ul[data-diff="inserted"]')!;
    expect(deleted.map((block) => block.tagName)).toEqual(["P", "UL"]);
    expect(deleted.map((block) => block.textContent)).toEqual(["Deleted: Gone.", "task"]);
    expect(inserted.textContent).toBe("Inserted: Added");
    // A text block shows its fill only; an outline is for opaque blocks, which hide it.
    expect(deleted[0].className).toContain("bg-destructive/30!");
    expect(deleted[0].className).not.toContain("outline");
    expect(inserted.className).not.toContain("outline");
    expect(render("# Rollout", "## Rollout").querySelector('h2[data-diff="inserted"]')?.className).not.toContain("outline");
    expect(render("![chart](/files/c)", "").querySelector('[data-diff="deleted"]')?.className).toContain("outline-destructive");
    // Serialized without node views, its checkbox would be live.
    expect(deleted[1].querySelector("input")?.disabled).toBe(true);
    // Each change's label sits in its first line of text, out of flow despite the editor's `position: relative`.
    const labels = [...dom.querySelectorAll<HTMLElement>(".sr-only")];
    expect(labels.map((label) => [label.textContent, label.parentElement?.tagName])).toEqual([["Deleted: ", "P"], ["Inserted: ", "P"]]);
    expect(labels.every((label) => label.style.position === "absolute")).toBe(true);
    // A block with no text of its own gets a box for its label.
    const image = render("Kept.\n\n![chart](/files/c)", "Kept.").querySelector<HTMLElement>('[data-diff="deleted"]')!;
    expect([image.tagName, image.firstElementChild?.textContent, image.querySelector("img")?.alt]).toEqual(["DIV", "Deleted: ", "chart"]);
  });

  // The block test above draws top-level blocks; rows and items need a table or list around them.
  test("a table row or list item changes inside its table or list, tinted across its cells", () => {
    const table = (rows: string[]) => ["| Region | Q3 |", "| --- | --- |", ...rows.map((row) => `| ${row} |`)].join("\n");
    const dom = render(table(["Asia | $870,000", "Asia | $870,000", "Europe | $1"]), table(["Asia | $870,000", "Europe | $1", "Africa | $2"]));
    const rows = [...dom.querySelectorAll("tbody > tr")];
    expect(rows.map((row) => [row.textContent, row.getAttribute("data-diff")])).toEqual([
      ["RegionQ3", null],
      ["Asia$870,000", null],
      ["Deleted: Asia$870,000", "deleted"],
      ["Europe$1", null],
      ["Inserted: Africa$2", "inserted"],
    ]);
    // Header cells have their own fill: the row's tint goes on every cell.
    expect(rows[2].className).toContain("*:bg-destructive/30!");
    expect(rows[4].className).toContain("*:bg-success/30!");
    // Cells compare by column, so every value stays under its header.
    const quarters = (asia: string) => ["| Name | Q1 | Q2 |", "| --- | --- | --- |", `| Asia | ${asia} |`, "| Europe | 1 | 2 |"].join("\n");
    expect(describeDiff(quarters("100 | 200"), quarters("200 | 250"))).toEqual([
      { deleted: "1", inserted: "2", inline: true },
      { deleted: "0", inserted: "5", inline: true },
    ]);
    const widths = [...render(quarters("100 | 200"), quarters("200 | 250")).querySelectorAll("tr")].map((row) => row.children.length);
    expect(widths).toEqual([3, 3, 3]);
    // A new column has no reliable cell mapping: the old and new table.
    expect(describeDiff("| A | B |\n| --- | --- |\n| 1 | 2 |", "| A | B | C |\n| --- | --- | --- |\n| 1 | 2 | 3 |")).toEqual([
      { deleted: "A¶B¶1¶2", inserted: "A¶B¶C¶1¶2¶3", inline: false },
    ]);
    // A deleted step keeps its old number, and the steps after it keep their new ones.
    const steps = render("3. A\n4. B\n5. C", "3. A\n4. C\n5. D");
    expect([...steps.querySelectorAll("ol > li")].map((item) => [item.textContent, item.getAttribute("value")])).toEqual([
      ["A", null],
      ["Deleted: B", "4"],
      ["C", "4"],
      ["Inserted: D", null],
    ]);
    // The editor's own code block fill would hide a deleted block's tint.
    expect(render("- Keep\n\n  ```js\n  removed();\n  ```", "- Keep").querySelector('pre[data-diff="deleted"]')?.className).toContain("bg-destructive/30!");
    const list = render("- one\n- gone\n- two", "- one\n- two");
    expect([...list.querySelectorAll("ul > li")].map((item) => item.getAttribute("data-diff"))).toEqual([null, "deleted", null]);
    // An image or a diagram covers its fill, so it keeps the outline, also nested.
    expect(list.querySelector('li[data-diff="deleted"]')?.className).not.toContain("outline");
    expect(render("> foo", "> foo\n>\n> ![chart](/files/c)").querySelector('img[data-diff="inserted"]')?.className).toContain("outline-success");
    expect(render("- a\n\n  ![chart](/files/c)", "- a").querySelector('[data-diff="deleted"]')?.className).toContain("outline-destructive");
    // A Mermaid fence shows its diagram, not its source: the insertion's label goes before it, not into the hidden source.
    const mermaid = render("```mermaid\nA-->B\n```", "```mermaid\nA-->C\n```");
    const insertedLabel = [...mermaid.querySelectorAll(".sr-only")].find((label) => label.textContent === "Inserted: ");
    expect(insertedLabel?.closest("pre")).toBeNull();
  });

  // The block test above draws whole blocks; code lines change inside one block's text.
  test("a changed code line shows as the old line above the new one; a blank line gets a mark", () => {
    const fence = (...lines: string[]) => `\`\`\`js\n${lines.join("\n")}\n\`\`\``;
    expect(render(fence("first();", "last(1);"), fence("first();", "last(2);")).querySelector("pre")?.textContent).toBe(
      "first();Deleted: \nlast(1);Inserted: \nlast(2);"
    );
    expect(render(fence("a();", "b();"), fence("a();")).querySelector("pre")?.textContent).toBe("a();Deleted: \nb();");
    // An added or removed blank line has no text to tint: each one shows a mark, labeled, also inside a longer run.
    const code = (older: string[], newer: string[]) => render(fence(...older), fence(...newer)).querySelector("pre")?.textContent;
    const added = render(fence("a"), fence("a", ""));
    expect([added.querySelector("pre")?.textContent, added.querySelector("pre ins")?.textContent]).toEqual(["aInserted: \nblank line↵", "\n"]);
    expect(code(["a", ""], ["a"])).toBe("aDeleted: \nblank line↵");
    expect(code(["a", "", "b"], ["a", "b"])).toBe("a\nDeleted: blank line↵\nb");
    expect(code(["a", ""], ["b"])).toBe("Deleted: a\nblank line↵\nInserted: b");
    expect(code(["foo"], ["bar", "", "baz"])).toBe("Deleted: foo\nInserted: bar\nblank line↵\nbaz");
    expect(code(["foo"], ["foo", "", ""])).toBe("fooInserted: \nblank line↵\nblank line↵");
    // A new blank first line is content: the deleted line still ends its own line.
    expect(code(["a"], ["", "b"])).toBe("Deleted: a\nInserted: blank line↵\nb");
    expect(code(["a"], ["", "", "b"])).toBe("Deleted: a\nInserted: blank line↵\nblank line↵\nb");
    // ProseMirror's widget style would join the lines, of deleted text and of a deleted code block.
    expect(render(fence("a();"), fence("b();")).querySelector<HTMLElement>("pre del")?.style.whiteSpace).toBe("inherit");
    const multiline = ["if (ok) {", "  save();", "}"];
    const deletedPre = render(fence(...multiline), fence(...multiline).replace("js", "ts")).querySelector<HTMLElement>('pre[data-diff="deleted"]');
    expect(deletedPre?.style.whiteSpace).toBe("inherit");
  });

  test("past the document's matching budget, changed blocks show whole", () => {
    // The blocks' match spends 4 cells, the first paragraph's the last one, and the second gets none: what lies
    // between its equal ends shows as one replacement.
    expect(describeDiff("Same.\n\nOne two three.\n\nFour five six.", "Same.\n\nOne two thrxe.\n\nFour fxve sxx.", 5)).toEqual([
      { deleted: "e", inserted: "x", inline: true },
      { deleted: "ive si", inserted: "xve sx", inline: true },
    ]);
    // Past it, blocks still match where they're equal: a unique block anchors, and an equal pair is never a change.
    expect(describeDiff("Old\n\n![s](/files/s)\n\nFinal.", "New\n\n![s](/files/s)\n\nFinal!", 0)).toEqual([
      { deleted: "Old", inserted: "New", inline: true },
      { deleted: ".", inserted: "!", inline: true },
    ]);
    expect(describeDiff("Old\n\n![s](/files/s)\n\n![s](/files/s)\n\nFinal.", "New\n\n![s](/files/s)\n\n![s](/files/s)\n\nFinal!", 0)).toEqual([
      { deleted: "Old", inserted: "New", inline: true },
      { deleted: ".", inserted: "!", inline: true },
    ]);
    // A gap too large to pair (over a million block pairs) shows whole, rather than allocating its tables.
    const many = (count: number, word: string) => Array.from({ length: count }, (_, k) => `Paragraph ${k} has a ${word}.`).join("\n\n");
    expect(describeDiff(many(1001, "rate"), `Inserted.\n\n${many(1001, "rates")}`).filter((region) => region.inline)).toEqual([]);
    // Comparing how alike blocks are spends the budget too: past it, the blocks around an added one show whole.
    const older = "Alpha beta gamma one.\n\nDelta epsilon two.";
    const newer = "Alpha beta gamma uno.\n\nA new paragraph here.\n\nDelta epsilon dos.";
    expect(describeDiff(older, newer).some((region) => region.inline)).toBe(true);
    expect(describeDiff(older, newer, 20)).toEqual([
      { deleted: "Alpha beta gamma one.¶Delta epsilon two.", inserted: "Alpha beta gamma uno.¶A new paragraph here.¶Delta epsilon dos.", inline: false },
    ]);
  });

  // The tests above draw decorations once on a bare view; these two run the plugin and the real editor.
  test("the plugin redraws when the shown doc changes, tags each change's pieces, and reports the count", () => {
    const older = doc("Old text.\n\nKeep.\n\n- [ ] gone\n- [ ] stays\n\n```\na\nb\n```");
    const onChanges = vi.fn();
    const view = new EditorView(document.createElement("div"), {
      state: EditorState.create({ doc: doc("New text.\n\nKeep.\n\n- [ ] stays\n\n```\na\n\nb\n```\n\nAdded."), plugins: [versionDiffPlugin(older.toJSON(), onChanges)] }),
      editable: () => false,
    });
    expect(onChanges.mock.calls).toEqual([[4]]);
    // Deleted and inserted text, a deleted item, a blank code line's mark, an added block: each piece by its change.
    const pieces = [...view.dom.querySelectorAll(`[${CHANGE_ATTR}]`)].map((piece) => `${piece.getAttribute(CHANGE_ATTR)}:${piece.textContent}`);
    expect(pieces).toEqual(["0:Deleted: Old", "0:New", "1:Deleted: gone", "2:blank line↵", "2:\n", "3:Inserted: Added."]);
    // A transaction that changes no count reports nothing.
    view.dispatch(view.state.tr.setMeta("refresh", true));
    view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, older.content));
    expect(view.dom.querySelector("del")).toBeNull();
    expect(view.dom.querySelector("ins")).toBeNull();
    expect(onChanges.mock.calls).toEqual([[4], [0]]);
  });

  test("the read-only artifact doc draws the comparison with the editor's own node views", async () => {
    const older = "# Plan\n\n- [ ] ship it\n\nSame.";
    // Parsed doc JSON renders as is, so the comparison doesn't parse the newer version twice.
    const { container } = renderReact(
      createElement(ArtifactReadOnlyDoc, { content: codec.parse("# Plans\n\nSame."), fullWidth: false, ariaLabel: "Version comparison", extensions: [versionDiffExtension(codec.parse(older))] })
    );
    await waitFor(() => expect(container.querySelector("ins")?.textContent).toBe("s"));
    expect(container.querySelector('[data-diff="deleted"] input')).toHaveProperty("disabled", true);
  });

  // The test above renders the doc alone; navigation lives in the compare view's banner.
  test("Previous and Next step through the rendered changes, scroll each to the middle, and ring it", async () => {
    versions.contents = { v1: "Old one.\n\nSame.\n\nOld two.", v2: "New one.\n\nSame.\n\nNew two." };
    const scrolled: Array<{ change: string | null; block?: string }> = [];
    // jsdom has no scrollIntoView: the stub goes when the test does.
    const original = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
    onTestFinished(() => {
      if (original) Object.defineProperty(Element.prototype, "scrollIntoView", original);
      else delete (Element.prototype as Partial<Element>).scrollIntoView;
    });
    Element.prototype.scrollIntoView = function (this: Element, options?: boolean | ScrollIntoViewOptions) {
      scrolled.push({ change: this.getAttribute(CHANGE_ATTR), block: typeof options === "object" ? options.block : undefined });
    };
    const version = (id: string) => ({ _id: id, createdAt: Date.now(), authorName: "Ann" }) as unknown as ArtifactVersion;
    const { container } = renderReact(
      createElement(ArtifactVersionCompareView, {
        artifactId: "artifact_1" as Id<"artifacts">,
        contentType: "markdown",
        pair: { older: version("v1"), newer: version("v2"), newerIsCurrent: false, pinnedId: "v2" as Id<"artifactVersions"> },
        fullWidth: false,
        onExit: () => {},
      })
    );
    expect(await screen.findByText("2 changes")).toBeTruthy();
    const previous = screen.getByRole("button", { name: "Previous change" });
    const next = screen.getByRole("button", { name: "Next change" });
    expect([previous.getAttribute("aria-disabled"), next.getAttribute("aria-disabled")]).toEqual(["true", "false"]);
    expect(container.querySelector("style")).toBeNull();
    fireEvent.click(next);
    expect(screen.getByText("1 of 2")).toBeTruthy();
    expect(scrolled).toEqual([{ change: "0", block: "center" }]);
    expect(container.querySelector("style")?.textContent).toContain(`[${CHANGE_ATTR}="0"]`);
    fireEvent.click(next);
    expect(screen.getByText("2 of 2")).toBeTruthy();
    expect([previous.getAttribute("aria-disabled"), next.getAttribute("aria-disabled")]).toEqual(["false", "true"]);
    // Unavailable stays focusable but does nothing.
    fireEvent.click(next);
    expect(screen.getByText("2 of 2")).toBeTruthy();
    fireEvent.click(previous);
    expect(screen.getByText("1 of 2")).toBeTruthy();
    expect(scrolled.map(({ change }) => change)).toEqual(["0", "1", "0"]);
  });

  test("a doc ending in a code block gets no trailing paragraph the versions don't have", async () => {
    const fence = (digit: number) => `\`\`\`js\nconst index = ${digit};\n\`\`\``;
    const { container } = renderReact(
      createElement(ArtifactReadOnlyDoc, { content: fence(2), fullWidth: false, ariaLabel: "Version comparison", extensions: [versionDiffExtension(codec.parse(fence(1)))] })
    );
    await waitFor(() => expect(container.querySelector("ins")?.textContent).toBe("const index = 2;"));
    // Any transaction (a highlighter refresh, say) would let the editor append its trailing paragraph.
    const editor = (container.querySelector(".ProseMirror") as HTMLElement & { editor: { view: EditorView } }).editor;
    editor.view.dispatch(editor.view.state.tr.setMeta("refresh", true));
    expect(container.querySelectorAll("[data-diff=inserted]")).toHaveLength(1);
    expect(editor.view.state.doc.childCount).toBe(1);
  });
});
