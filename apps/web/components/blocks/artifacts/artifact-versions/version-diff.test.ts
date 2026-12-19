/**
 * @vitest-environment jsdom
 */
import { createElement } from "react";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { render as renderReact, waitFor } from "@testing-library/react";
import { DOMSerializer } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { artifactContentCodec } from "@/convex/lib/contracts/taskDescription";
import { ArtifactReadOnlyDoc } from "@/components/blocks/artifacts/artifact-editor";
import { diffDecorations, diffDocs, versionDiffExtension, versionDiffPlugin } from "./version-diff";

vi.mock("convex/react", () => ({ useMutation: () => vi.fn() }));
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
  test("identical content has no changes", () => {
    expect(describeDiff("# Plan\n\nSame text.", "# Plan\n\nSame text.")).toEqual([]);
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

  test("a formatting-only change still counts", () => {
    expect(describeDiff("the Q4 forecast projects", "the **Q4 forecast** projects")).toEqual([
      { deleted: "Q4 forecast", inserted: "Q4 forecast", inline: true },
    ]);
  });

  test("added and removed blocks show whole, an edit beside them stays exact, and a nested change shows the whole block", () => {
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

    // A new list item: the old and new list (OS-3119 narrows it to the item).
    expect(describeDiff("- one\n- two", "- one\n- two\n- three")).toEqual([{ deleted: "one¶two", inserted: "one¶two¶three", inline: false }]);
    // An edit inside a list item stays exact.
    expect(describeDiff("- one\n- two", "- one\n- too")).toEqual([{ deleted: "w", inserted: "o", inline: true }]);
    // A Mermaid fence shows its diagram, not its source: the old and new block.
    expect(describeDiff("```mermaid\nA-->B\n```", "```mermaid\nA-->C\n```")).toEqual([{ deleted: "A-->B", inserted: "A-->C", inline: false }]);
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

  test("a deleted block renders as a block before the new blocks, which are marked inserted", () => {
    const dom = render("# Title\n\nGone.\n\n- [ ] task\n\nKept.", "# Title\n\n- Added\n\nKept.");
    const deleted = dom.querySelector<HTMLElement>('div[data-diff="deleted"]')!;
    const inserted = dom.querySelector<HTMLElement>('ul[data-diff="inserted"]')!;
    expect(deleted.querySelector("p")?.textContent).toBe("Gone.");
    expect(inserted.textContent).toBe("Added");
    // An opaque block (an image, a diagram) would hide the fill: both sides also get an outline.
    expect(deleted.className).toContain("outline-destructive");
    expect(inserted.className).toContain("outline-success");
    // Serialized without node views, its checkbox would be live.
    expect(deleted.querySelector("input")?.disabled).toBe(true);
    // Its label sits outside (the first paragraph keeps its margin), out of flow despite the editor's `position: relative`.
    expect(deleted.firstElementChild?.classList.contains("sr-only")).toBe(false);
    const labels = [...dom.querySelectorAll<HTMLElement>(".sr-only")];
    expect(labels.map((label) => label.textContent)).toEqual(["Deleted: ", "Inserted: "]);
    expect(labels.every((label) => label.style.position === "absolute")).toBe(true);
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
  test("the plugin redraws when the shown doc changes", () => {
    const older = doc("Old text.");
    const view = new EditorView(document.createElement("div"), {
      state: EditorState.create({ doc: doc("New text."), plugins: [versionDiffPlugin(older.toJSON())] }),
      editable: () => false,
    });
    expect(view.dom.querySelector("del")).not.toBeNull();
    view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, older.content));
    expect(view.dom.querySelector("del")).toBeNull();
    expect(view.dom.querySelector("ins")).toBeNull();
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

  test("a doc ending in a code block gets no trailing paragraph the versions don't have", async () => {
    const fence = (digit: number) => `\`\`\`js\nconst index = ${digit};\n\`\`\``;
    const { container } = renderReact(
      createElement(ArtifactReadOnlyDoc, { content: fence(2), fullWidth: false, ariaLabel: "Version comparison", extensions: [versionDiffExtension(codec.parse(fence(1)))] })
    );
    await waitFor(() => expect(container.querySelector("ins")?.textContent).toBe("2"));
    // Any transaction (a highlighter refresh, say) would let the editor append its trailing paragraph.
    const editor = (container.querySelector(".ProseMirror") as HTMLElement & { editor: { view: EditorView } }).editor;
    editor.view.dispatch(editor.view.state.tr.setMeta("refresh", true));
    expect(container.querySelectorAll("[data-diff=inserted]")).toHaveLength(1);
    expect(editor.view.state.doc.childCount).toBe(1);
  });
});
