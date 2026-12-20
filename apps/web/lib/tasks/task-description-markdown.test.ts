import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";

import {
  getTaskDescriptionSchema,
  parseTaskDescriptionMarkdown,
  serializeTaskDescriptionDocAsMarkdown,
} from "./task-description-markdown";

const TASK_DESCRIPTION_SCHEMA = getTaskDescriptionSchema();
const text = (value: string, marks?: JSONContent["marks"]): JSONContent => ({
  type: "text",
  text: value,
  ...(marks && { marks }),
});
const paragraph = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });
const doc = (...content: JSONContent[]): JSONContent => ({ type: "doc", content });
const cell = (type: "tableCell" | "tableHeader", value: string): JSONContent => ({
  type,
  content: [paragraph(text(value))],
});
const sized = (node: JSONContent, width: number | null): JSONContent => ({ ...node, attrs: { colwidth: width ? [width] : null } });
/** A table whose columns have these widths, `null` for one nobody resized. */
const sizedTable = (widths: (number | null)[], ...rows: string[][]): JSONContent => ({
  type: "table",
  content: rows.map((row, index) => ({
    type: "tableRow",
    content: row.map((value, column) => sized(cell(index ? "tableCell" : "tableHeader", value), widths[column])),
  })),
});
const hardBreak: JSONContent = { type: "hardBreak" };
const listItem = (...content: JSONContent[]): JSONContent => ({ type: "listItem", content });
const taskItem = (checked: boolean, ...content: JSONContent[]): JSONContent => ({ type: "taskItem", attrs: { checked }, content });
type Mark = NonNullable<JSONContent["marks"]>[number];

/** One mark at a line start, mid-line, at the end, as a whole paragraph, and after a hard break. */
const markCase = (mark: Mark, value: string, ...extra: JSONContent[]): JSONContent =>
  doc(
    paragraph(text(value, [mark]), text(" start")),
    paragraph(text("a "), text(value, [mark]), text(" b")),
    paragraph(text("end "), text(value, [mark])),
    paragraph(text(value, [mark])),
    paragraph(text("Line"), hardBreak, text(value, [mark]), text(" after break")),
    ...extra
  );

function roundTrip(input: JSONContent) {
  const normalized = TASK_DESCRIPTION_SCHEMA.nodeFromJSON(input).toJSON();
  const markdown = serializeTaskDescriptionDocAsMarkdown(normalized);
  return { normalized, markdown, parsed: parseTaskDescriptionMarkdown(markdown) };
}

// One case per node and mark in the schema; the guard below fails when a new one lands untested.
const NODE_CASES: Record<string, JSONContent> = {
  paragraph: doc(
    { type: "paragraph" },
    paragraph(text("One")),
    { type: "paragraph" },
    { type: "paragraph" },
    paragraph(text("Two")),
    { type: "paragraph" },
    paragraph(text("Three"))
  ),
  text: doc(paragraph(text("Plain"))),
  heading: doc(
    ...[1, 2, 3, 4, 5, 6].map((level) => ({ type: "heading", attrs: { level }, content: [text(`H${level}`)] })),
    ...["hash #", "two ##", "#", "C# and #tag"].map((value) => ({ type: "heading", attrs: { level: 2 }, content: [text(value)] }))
  ),
  blockquote: doc({
    type: "blockquote",
    content: [paragraph(text("Quote")), { type: "bulletList", content: [{ type: "listItem", content: [paragraph(text("In quote"))] }] }],
  }),
  bulletList: doc({
    type: "bulletList",
    content: [
      { type: "listItem", content: [paragraph(text("First")), paragraph(text("Second paragraph"))] },
      {
        type: "listItem",
        content: [paragraph(text("Parent")), { type: "bulletList", content: [{ type: "listItem", content: [paragraph(text("Child"))] }] }],
      },
    ],
  }),
  orderedList: doc({
    type: "orderedList",
    attrs: { start: 3 },
    content: [{ type: "listItem", content: [paragraph(text("Three"))] }, { type: "listItem", content: [paragraph(text("Four"))] }],
  }),
  listItem: doc(
    { type: "bulletList", content: [listItem(paragraph(text("Item")))] },
    { type: "horizontalRule" },
    { type: "bulletList", content: [listItem({ type: "paragraph" }), listItem(paragraph(text("b"))), listItem({ type: "paragraph" })] }
  ),
  taskList: doc({
    type: "taskList",
    content: [
      {
        type: "taskItem",
        attrs: { checked: true },
        content: [
          paragraph(text("Done")),
          { type: "taskList", content: [{ type: "taskItem", attrs: { checked: false }, content: [paragraph(text("Nested todo"))] }] },
        ],
      },
      { type: "taskItem", attrs: { checked: false }, content: [paragraph(text("Todo"))] },
    ],
  }),
  taskItem: doc(
    { type: "taskList", content: [taskItem(false, paragraph(text("Item")))] },
    { type: "horizontalRule" },
    { type: "taskList", content: [taskItem(false, { type: "paragraph" }), taskItem(true, paragraph(text("b"))), taskItem(false, { type: "paragraph" })] }
  ),
  codeBlock: doc(
    { type: "codeBlock", attrs: { language: "ts" }, content: [text("const a = 1;\n\nconst b = `x`;")] },
    { type: "codeBlock", attrs: { language: null }, content: [text("```\nnested *fence*\n```")] },
    { type: "codeBlock", attrs: { language: "mermaid" }, content: [text("flowchart LR\n  A[Start] -->|go| B{Done?}")] }
  ),
  hardBreak: doc(
    paragraph(text("Line one"), hardBreak, text("Line two")),
    paragraph(text("Blank line"), hardBreak, hardBreak, text("between")),
    paragraph(hardBreak, text("Break first")),
    {
      type: "table",
      content: [
        { type: "tableRow", content: [cell("tableHeader", "H")] },
        { type: "tableRow", content: [{ type: "tableCell", content: [paragraph(text("a"), hardBreak, text("b"))] }] },
      ],
    }
  ),
  horizontalRule: doc(paragraph(text("Above")), { type: "horizontalRule" }, paragraph(text("Below"))),
  image: doc(
    { type: "image", attrs: { src: "https://example.com/a.png", alt: "Alt text", title: "Title" } },
    { type: "image", attrs: { src: "https://example.com/b.png" } },
    { type: "image", attrs: { src: "https://example.com/a)b c.png", alt: "x [y] *z*", title: 'say "hi"' } },
    { type: "bulletList", content: [listItem(paragraph(text("a")), { type: "image", attrs: { src: "https://example.com/c.png" } })] },
    // A project file link, as artifact images store it (docs/specs/project-files.md).
    { type: "image", attrs: { src: "/files/k17abc123", alt: "screenshot.png" } }
  ),
  table: doc(
    {
      type: "table",
      content: [
        { type: "tableRow", content: [cell("tableHeader", "Name"), cell("tableHeader", "Value")] },
        { type: "tableRow", content: [cell("tableCell", "a | b"), cell("tableCell", "2")] },
      ],
    },
    paragraph(text("Resized:")),
    sizedTable([240, null, 96], ["Community", "Topic", "Status"], ["r/selfhosted", "x", "y"]),
    { type: "bulletList", content: [listItem(paragraph(text("nested")), sizedTable([120], ["H"], ["c"]))] }
  ),
  tableRow: doc({
    type: "table",
    content: [{ type: "tableRow", content: [cell("tableHeader", "H")] }, { type: "tableRow", content: [cell("tableCell", "C")] }],
  }),
  tableHeader: doc({
    type: "table",
    content: [{ type: "tableRow", content: [cell("tableHeader", "Only header")] }, { type: "tableRow", content: [cell("tableCell", "x")] }],
  }),
  tableCell: doc({
    type: "table",
    content: [{ type: "tableRow", content: [cell("tableHeader", "H")] }, { type: "tableRow", content: [cell("tableCell", "Cell")] }],
  }),
};

const link: Mark = { type: "link", attrs: { href: "https://example.com/my_repo/a_(b) c?x=1", title: 'say "hi" \\ there' } };
const MARK_CASES: Record<string, JSONContent> = {
  bold: markCase(
    { type: "bold" },
    "bold",
    // Overlapping marks: MarkdownManager reopens italic as `<em>` here.
    paragraph(text("b", [{ type: "bold" }]), text("bi", [{ type: "bold" }, { type: "italic" }]), text("i", [{ type: "italic" }]))
  ),
  italic: markCase({ type: "italic" }, "italic"),
  strike: markCase({ type: "strike" }, "strike"),
  code: markCase({ type: "code" }, "x * y", paragraph(text("see "), text("foo.ts", [{ type: "code" }, link]))),
  underline: markCase({ type: "underline" }, "under"),
  highlight: markCase({ type: "highlight" }, "marked"),
  link: markCase(link, "docs"),
};

describe("task description Markdown round trip", () => {
  test("covers every node and mark in the schema", () => {
    const nodeNames = Object.keys(TASK_DESCRIPTION_SCHEMA.nodes).filter((name) => name !== "doc");
    expect(nodeNames.sort()).toEqual(Object.keys(NODE_CASES).sort());
    expect(Object.keys(TASK_DESCRIPTION_SCHEMA.marks).sort()).toEqual(Object.keys(MARK_CASES).sort());
  });

  test.each(Object.entries({ ...NODE_CASES, ...MARK_CASES }))("%s survives serialize → parse", (_name, input) => {
    const { normalized, parsed } = roundTrip(input);
    expect(parsed).toEqual(normalized);
  });

  test("text that looks like Markdown stays literal", () => {
    const { normalized, parsed } = roundTrip(
      doc(
        paragraph(text("*not italic* _nor_ ~~this~~ [a](b) `c` \\ back <b>tag</b> a<b & c")),
        paragraph(text("# not a heading")),
        paragraph(text("1. not a list")),
        paragraph(text("- [ ] not a task")),
        paragraph(text("+ plus")),
        paragraph(text("> not a quote")),
        paragraph(text("---")),
        paragraph(text("a==b== and C++ or x == y")),
        paragraph(text("|pipe| and ==mark==")),
        paragraph(text("Line"), hardBreak, text("# after break")),
        paragraph(text("    four leading spaces")),
        paragraph(text("\ttab first")),
        paragraph(text("3.14 is pi"), hardBreak, text("2) two"), hardBreak, text("1.")),
        paragraph(text("Title"), hardBreak, text("===")),
        paragraph(text("| a | b |"), hardBreak, text("| - | - |")),
        paragraph(text("snake_case in convex/_generated, end_ and _lead"))
      )
    );
    expect(parsed).toEqual(normalized);
  });

  test("a description agents read is plain Markdown", () => {
    const { markdown } = roundTrip(
      doc(
        { type: "heading", attrs: { level: 2 }, content: [text("Plan")] },
        { type: "taskList", content: [{ type: "taskItem", attrs: { checked: true }, content: [paragraph(text("Ship"))] }] },
        {
          type: "table",
          content: [
            { type: "tableRow", content: [cell("tableHeader", "Step"), cell("tableHeader", "Owner")] },
            { type: "tableRow", content: [cell("tableCell", "Build"), cell("tableCell", "Ana")] },
          ],
        },
        { type: "codeBlock", attrs: { language: "sh" }, content: [text("pnpm test")] },
        sizedTable([240, null], ["A", "B"], ["a", "b"]),
        paragraph(text("Rename snake_case_name, 3.14"))
      )
    );
    expect(markdown).toBe(
      "## Plan\n\n- [x] Ship\n\n\n| Step  | Owner |\n| ----- | ----- |\n| Build | Ana   |\n\n\n```sh\npnpm test\n```\n\n\n" +
        "<!-- table-widths: 240 auto -->\n| A   | B   |\n| --- | --- |\n| a   | b   |\n\n\nRename snake_case_name, 3.14"
    );
  });
});

describe("parseTaskDescriptionMarkdown", () => {
  test("parses Markdown task lists into task items (OS-2848)", () => {
    expect(parseTaskDescriptionMarkdown("- [ ] todo\n- [x] done")).toEqual(
      doc({
        type: "taskList",
        content: [
          { type: "taskItem", attrs: { checked: false }, content: [paragraph(text("todo"))] },
          { type: "taskItem", attrs: { checked: true }, content: [paragraph(text("done"))] },
        ],
      })
    );
  });

  // Tiptap returned raw Markdown text for these; the item didn't fit its schema and the whole doc became plain text (OS-2893).
  test("a paragraph after a nested list or code block in a list item stays a paragraph", () => {
    const markdown = "- a:\n  1. one\n\n  After.\n- b\n  ```\n  x\n  ```\n  Before **c**.";
    expect(parseTaskDescriptionMarkdown(markdown)).toEqual(
      doc({
        type: "bulletList",
        content: [
          listItem(paragraph(text("a:")), { type: "orderedList", attrs: { start: 1, type: null }, content: [listItem(paragraph(text("one")))] }, paragraph(text("After."))),
          listItem(paragraph(text("b")), { type: "codeBlock", attrs: { language: null }, content: [text("x")] }, paragraph(text("Before "), text("c", [{ type: "bold" }]), text("."))),
        ],
      })
    );
  });

  // The test above parses once; this one checks the ordered-list indent stays put across round trips (OS-2916).
  test.each([
    ["a code block", "1. Run:\n   ```bash\n   a\n   ```", { type: "codeBlock", attrs: { language: "bash" }, content: [text("a")] }],
    ["a code block after a two-digit marker", "10. Run:\n    ```\n    a\n    ```", { type: "codeBlock", attrs: { language: null }, content: [text("a")] }],
    ["a code block after a ) marker", "1) Run:\n   ```\n   a\n   ```", { type: "codeBlock", attrs: { language: null }, content: [text("a")] }],
  ])("%s in an ordered list item keeps its indent on every round trip", (_name, markdown, block) => {
    const parsed = parseTaskDescriptionMarkdown(markdown);
    expect(parsed.content?.[0]?.content?.[0]?.content?.[1]).toEqual(block);
    expect(parseTaskDescriptionMarkdown(serializeTaskDescriptionDocAsMarkdown(parsed))).toEqual(parsed);
  });

  test("lifts an inline image out of its paragraph", () => {
    const image = { type: "image", attrs: { src: "https://x/a.png", alt: "a", title: null, width: null, height: null } };
    expect(parseTaskDescriptionMarkdown("See ![a](https://x/a.png) here\n\n- item ![a](https://x/a.png)")).toEqual(
      doc(
        paragraph(text("See")),
        image,
        paragraph(text("here")),
        { type: "bulletList", content: [{ type: "listItem", content: [paragraph(text("item")), image] }] }
      )
    );
  });

  test.each([
    ["code in a link keeps both", "[`foo.ts`](https://x)", [text("foo.ts", [{ type: "code" }, { type: "link", attrs: { href: "https://x" } }])]],
    ["code in bold stays code", "**`x`**", [text("x", [{ type: "code" }])]],
    ["nested italic is one italic", "*a *b* c*", [text("a b c", [{ type: "italic" }])]],
    ["a link in a link is one link", "[[a](https://u)](https://v)", [text("a", [{ type: "link", attrs: { href: "https://u" } }])]],
    ["a soft line break is a space", "line one\nline two", [text("line one line two")]],
    ["a javascript: link is plain text", "[x](javascript:alert(1)) [y](https://ok)", [text("x "), text("y", [{ type: "link", attrs: { href: "https://ok" } }])]],
    ["<br> is a hard break", "one<br>two<br/>three", [text("one"), hardBreak, text("two"), hardBreak, text("three")]],
    ["<em> and <strong> are marks", "<em>i</em> <strong>b</strong>", [text("i", [{ type: "italic" }]), text(" "), text("b", [{ type: "bold" }])]],
  ])("%s", (_name, markdown, content) => {
    const expected = TASK_DESCRIPTION_SCHEMA.nodeFromJSON(doc(paragraph(...content))).toJSON();
    expect(parseTaskDescriptionMarkdown(markdown)).toEqual(expected);
  });

  test.each(["https://github.com/acme/my_repo", "https://example.com/search?a=1&b=2&c=3", "https://example.com/search?q=*test*x", "https://example.com/?filter[status]=open"])("a bare URL keeps its href on every read and write: %s", (href) => {
    const linked = TASK_DESCRIPTION_SCHEMA.nodeFromJSON(doc(paragraph(text("Repo: "), text(href, [{ type: "link", attrs: { href } }])))).toJSON();
    expect(parseTaskDescriptionMarkdown(`Repo: ${href}`)).toEqual(linked);
    expect(serializeTaskDescriptionDocAsMarkdown(doc(paragraph(text(`Repo: ${href}`))))).toBe(`Repo: ${href}`);
    expect(parseTaskDescriptionMarkdown(serializeTaskDescriptionDocAsMarkdown(linked))).toEqual(linked);
    const plain = parseTaskDescriptionMarkdown(serializeTaskDescriptionDocAsMarkdown(doc(paragraph(text(`Repo: ${href}`)))));
    expect(plain).toEqual(linked);
    expect(parseTaskDescriptionMarkdown(serializeTaskDescriptionDocAsMarkdown(plain))).toEqual(linked);
  });

  // Escaping that is skipped for a bare URL still applies inside a link's text (OS-2850 round 3).
  test.each(["https://example.com/search?q=*test*", "https://example.com/?filter[status]=open", "https://x/?a=1&amp;b=2"])("a link whose text is a URL survives: %s", (href) => {
    const { normalized, parsed } = roundTrip(doc(paragraph(text(href, [{ type: "link", attrs: { href } }]))));
    expect(parsed).toEqual(normalized);
  });

  test("a hard break that ends a paragraph is dropped, not written as a backslash", () => {
    const parsed = parseTaskDescriptionMarkdown(
      serializeTaskDescriptionDocAsMarkdown(doc(paragraph(text("a"), hardBreak), paragraph(hardBreak, hardBreak), paragraph(text("b"), hardBreak)))
    );
    expect(JSON.stringify(parsed)).not.toContain("\\\\");
    expect(parsed.content?.[0]).toEqual(paragraph(text("a")));
    expect(parsed.content?.at(-1)).toEqual(paragraph(text("b")));
  });

  test("keeps soft line breaks inside code", () => {
    expect(parseTaskDescriptionMarkdown("```\na\nb\n```")).toEqual(doc({ type: "codeBlock", attrs: { language: null }, content: [text("a\nb")] }));
  });

  test("a table cell with two paragraphs comes back as one with a hard break", () => {
    const table = (...content: JSONContent[]) =>
      doc({ type: "table", content: [{ type: "tableRow", content: [cell("tableHeader", "H")] }, { type: "tableRow", content: [{ type: "tableCell", content }] }] });
    const markdown = serializeTaskDescriptionDocAsMarkdown(table(paragraph(text("one")), paragraph(text("two"))));
    expect(parseTaskDescriptionMarkdown(markdown)).toEqual(
      TASK_DESCRIPTION_SCHEMA.nodeFromJSON(table(paragraph(text("one"), hardBreak, text("two")))).toJSON()
    );
  });

  // Not the round-trip cases: these feed Markdown the serializer never writes.
  test("reads a widths comment: missing widths are auto, extra ones dropped, and only a whole comment line right above a table counts", () => {
    const table = "| A | B |\n| - | - |\n| a | b |";
    const expected = (widths: (number | null)[]) => TASK_DESCRIPTION_SCHEMA.nodeFromJSON(doc(sizedTable(widths, ["A", "B"], ["a", "b"]))).toJSON();
    expect(parseTaskDescriptionMarkdown(`<!-- table-widths: 150 -->\n${table}`)).toEqual(expected([150, null]));
    expect(parseTaskDescriptionMarkdown(`<!--table-widths: 1 2 3-->\n${table}`)).toEqual(expected([1, 2]));
    expect(parseTaskDescriptionMarkdown(`<!-- table-widths: auto x 80 -->\n${table}`)).toEqual(expected([null, null]));
    expect(parseTaskDescriptionMarkdown("<!-- table-widths: 150 -->\n\ntext")).toEqual(doc(paragraph(text("<!-- table-widths: 150 -->")), paragraph(text("text"))));
    expect(parseTaskDescriptionMarkdown("text\n\n<!-- table-widths: 150 -->")).toEqual(doc(paragraph(text("text")), paragraph(text("<!-- table-widths: 150 -->"))));
    // Only the comment right above the table is its widths.
    const [first, second] = parseTaskDescriptionMarkdown(`<!-- table-widths: 120 -->\n<!-- table-widths: 230 -->\n${table}`).content!;
    expect([first, second]).toEqual([paragraph(text("<!-- table-widths: 120 -->")), expected([230, null]).content![0]]);
    const note = "<!-- table-widths: 120 --> text <!-- note -->";
    expect(parseTaskDescriptionMarkdown(`${note}\n${table}`).content).toEqual([paragraph(text(note)), expected([null, null]).content![0]]);
  });

  test("keeps other raw HTML as literal text, with no DOM", () => {
    expect(parseTaskDescriptionMarkdown("<div>raw</div>\n\nan <span>inline</span> tag")).toEqual(
      doc(paragraph(text("<div>raw</div>")), paragraph(text("an <span>inline</span> tag")))
    );
  });
});
