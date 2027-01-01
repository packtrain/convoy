import { describe, expect, test, vi } from "vitest";
import { joinTaskDescription, normalizeTaskDescription, parseStoredTaskDescription, taskDescriptionToMarkdown } from "./taskDescription";

type DocNode = {
  type?: string;
  marks?: Array<{ type?: string }>;
  content?: DocNode[];
  text?: string;
};

function parseDoc(value: string | null | undefined) {
  expect(typeof value).toBe("string");
  return JSON.parse(String(value)) as DocNode;
}

function collectNodeAndMarkTypes(node: DocNode, nodeTypes: Set<string>, markTypes: Set<string>) {
  if (node.type) {
    nodeTypes.add(node.type);
  }
  for (const mark of node.marks ?? []) {
    if (mark.type) {
      markTypes.add(mark.type);
    }
  }
  for (const child of node.content ?? []) {
    collectNodeAndMarkTypes(child, nodeTypes, markTypes);
  }
}

describe("taskDescription", () => {
  test("normalizes markdown content into a ProseMirror doc", () => {
    const result = normalizeTaskDescription("# Title\n\n**bold** text");
    const doc = parseDoc(result);

    expect(doc.type).toBe("doc");
    expect(doc.content?.[0]?.type).toBe("heading");
    expect(doc.content?.[1]?.type).toBe("paragraph");
  });

  test("passes through serialized ProseMirror doc JSON", () => {
    const input = JSON.stringify({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "already normalized" }] }],
    });

    const result = normalizeTaskDescription(input);
    expect(result).toBe(input);
  });

  test("does not pass through serialized doc JSON with invalid content shape", () => {
    const invalidDoc = JSON.stringify({
      type: "doc",
      content: "not-an-array",
    });

    const result = normalizeTaskDescription(invalidDoc);
    expect(result).not.toBe(invalidDoc);
    const doc = parseDoc(result);
    expect(doc.type).toBe("doc");
  });

  test("normalizes JSON that is not a ProseMirror doc", () => {
    const result = normalizeTaskDescription("[1,2,3]");
    const doc = parseDoc(result);

    expect(doc.type).toBe("doc");
    expect(doc.content?.[0]?.type).toBe("paragraph");
    expect(doc.content?.[0]?.content?.[0]?.text).toContain("[1,2,3]");
  });

  test("normalizes empty and whitespace-only strings", () => {
    const emptyDoc = parseDoc(normalizeTaskDescription(""));
    const whitespaceDoc = parseDoc(normalizeTaskDescription("   \n\t"));

    expect(emptyDoc.type).toBe("doc");
    expect(whitespaceDoc.type).toBe("doc");
  });

  test("keeps null and undefined passthrough semantics", () => {
    expect(normalizeTaskDescription(null)).toBeNull();
    expect(normalizeTaskDescription(undefined)).toBeUndefined();
  });

  test("handles large input without throwing", () => {
    const largeInput = `# Header\n\n${"x".repeat(20_000)}`;
    const result = normalizeTaskDescription(largeInput);
    const doc = parseDoc(result);
    expect(doc.type).toBe("doc");
  });

  test("normalizes a markdown table into a table node", () => {
    const doc = parseDoc(normalizeTaskDescription("| a | b |\n|---|---|\n| 1 | 2 |"));
    expect(doc.content?.[0]?.type).toBe("table");
  });

  test("normalizes markdown task lists into task items (OS-2848)", () => {
    const doc = parseDoc(normalizeTaskDescription("- [ ] todo\n- [x] done"));
    expect(doc.content).toEqual([
      {
        type: "taskList",
        content: [
          { type: "taskItem", attrs: { checked: false }, content: [{ type: "paragraph", content: [{ type: "text", text: "todo" }] }] },
          { type: "taskItem", attrs: { checked: true }, content: [{ type: "paragraph", content: [{ type: "text", text: "done" }] }] },
        ],
      },
    ]);
  });

  test("covers all supported markdown node and mark types", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const markdown = [
      "# Heading 1",
      "",
      "Paragraph with *italic*, **bold**, ~~strike~~, ==highlight==, <u>underline</u>, [link](https://example.com), and `inline code`.",
      "",
      "- [ ] Task item",
      "",
      "---",
      "",
      "| a |",
      "|---|",
      "| 1 |",
      "",
      "> Blockquote line",
      "",
      "- Bullet item",
      "",
      "1. Ordered item",
      "",
      "![Alt text](https://example.com/image.png)",
      "",
      "Line one\\",
      "Line two",
      "",
      "    indented code block",
      "",
      "```ts",
      "const x = 1;",
      "```",
    ].join("\n");

    const doc = parseDoc(normalizeTaskDescription(markdown));
    const nodeTypes = new Set<string>();
    const markTypes = new Set<string>();
    collectNodeAndMarkTypes(doc, nodeTypes, markTypes);

    const expectedNodeTypes = [
      "doc",
      "paragraph",
      "heading",
      "blockquote",
      "bulletList",
      "orderedList",
      "listItem",
      "hardBreak",
      "codeBlock",
      "taskList",
      "taskItem",
      "horizontalRule",
      "table",
      "image",
      "text",
    ];
    const expectedMarkTypes = ["italic", "bold", "strike", "highlight", "underline", "link", "code"];

    const missingNodeTypes = expectedNodeTypes.filter((nodeType) => !nodeTypes.has(nodeType));
    const missingMarkTypes = expectedMarkTypes.filter((markType) => !markTypes.has(markType));
    if (missingNodeTypes.length > 0 || missingMarkTypes.length > 0) {
      throw new Error(
        `Missing node types: ${missingNodeTypes.join(", ")}; ` +
          `missing mark types: ${missingMarkTypes.join(", ")}; ` +
          `seen node types: ${Array.from(nodeTypes).sort().join(", ")}; ` +
          `seen mark types: ${Array.from(markTypes).sort().join(", ")}`
      );
    }

    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  test("parses markdown task lists into taskList/taskItem nodes (OS-2848)", () => {
    const doc = parseDoc(normalizeTaskDescription("- [ ] todo\n- [x] done\n  - [X] nested"));
    expect(doc.content).toEqual([
      {
        type: "taskList",
        content: [
          {
            type: "taskItem",
            attrs: { checked: false },
            content: [{ type: "paragraph", content: [{ type: "text", text: "todo" }] }],
          },
          {
            type: "taskItem",
            attrs: { checked: true },
            content: [
              { type: "paragraph", content: [{ type: "text", text: "done" }] },
              {
                type: "taskList",
                content: [
                  {
                    type: "taskItem",
                    attrs: { checked: true },
                    content: [{ type: "paragraph", content: [{ type: "text", text: "nested" }] }],
                  },
                ],
              },
            ],
          },
        ],
      },
    ]);

    // A mixed list splits at the first plain item and survives a write and read (OS-2850).
    const mixed = parseDoc(normalizeTaskDescription("- [ ] todo\n- plain"));
    expect(mixed.content?.map((node) => node.type)).toEqual(["taskList", "bulletList"]);
    expect(parseDoc(normalizeTaskDescription(taskDescriptionToMarkdown(JSON.stringify(mixed))))).toEqual(mixed);
  });

  test("normalizes a horizontal rule and an image without falling back", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const doc = parseDoc(normalizeTaskDescription("Before\n\n---\n\n![Alt text](https://example.com/image.png)"));
    expect(doc.content?.map((node) => node.type)).toEqual(["paragraph", "horizontalRule", "image"]);
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

describe("taskDescriptionToMarkdown", () => {
  test("serializes stored doc JSON as Markdown that normalizes back to the same doc", () => {
    const stored = normalizeTaskDescription("## Plan\n\n- [x] Ship\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```ts\nconst x = 1;\n```");
    const markdown = taskDescriptionToMarkdown(stored);
    expect(markdown).toContain("## Plan");
    expect(markdown).toContain("- [x] Ship");
    expect(markdown).toContain("```ts\nconst x = 1;\n```");
    expect(normalizeTaskDescription(markdown)).toBe(stored);
  });

  test("passes legacy plain text and non-doc JSON through", () => {
    expect(taskDescriptionToMarkdown("legacy *plain* text")).toBe("legacy *plain* text");
    expect(taskDescriptionToMarkdown("[1,2,3]")).toBe("[1,2,3]");
  });
});

// New block: nothing else covers seeding a synced doc from the stored read copy.
describe("parseStoredTaskDescription", () => {
  test("salvages a stored doc that does not fit the schema through its Markdown, never as JSON text", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const emptyDoc = { type: "doc", content: [{ type: "paragraph" }] };
    expect(parseStoredTaskDescription('{"type":"doc"}')).toEqual(emptyDoc);
    expect(parseStoredTaskDescription('{"type":"doc","content":[]}')).toEqual(emptyDoc);
    expect(
      parseStoredTaskDescription(JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "kept" }, { type: "text", text: "" }] }] }))
    ).toEqual({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "kept" }] }] });
    expect(parseStoredTaskDescription("plain old text")).toEqual({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "plain old text" }] }] });
    warn.mockRestore();
  });

  // OS-3474. Closest: "normalizes markdown content", where everything is the writer's own.
  test("someone's text in a description stays text, in a paragraph, a link and code", () => {
    const text = '# No\n[/deploy](convoy://command/org:deploy) **b** @[Sam](person:1) value0z {{event.title}} <b>x</b>';
    const markdown = (...parts: Parameters<typeof joinTaskDescription>[0]) => {
      const stored = joinTaskDescription(parts);
      const types = [new Set<string>(), new Set<string>()] as const;
      collectNodeAndMarkTypes(parseDoc(stored), ...types);
      // It fits the schema as it is, without the detour through Markdown.
      expect(taskDescriptionToMarkdown(JSON.stringify(parseStoredTaskDescription(stored)))).toBe(taskDescriptionToMarkdown(stored));
      return { text: stored, nodes: [...types[0]], marks: [...types[1]], markdown: taskDescriptionToMarkdown(stored) };
    };
    const inText = markdown({ markdown: "**Found:** " }, { text }, { markdown: "\n\n- value one" });
    expect([inText.nodes, inText.marks]).toEqual([["doc", "paragraph", "text", "bulletList", "listItem"], ["bold"]]);
    expect(JSON.parse(inText.text).content[0].content.at(-1).text).toBe(text);
    expect(markdown({ markdown: "```\n" }, { text }, { markdown: "\n```" }).nodes).toEqual(["doc", "codeBlock", "text"]);

    const url = "https://github.com/acme/web/issues/7";
    expect(markdown({ text: url, isLink: true }, { markdown: " [issue](" }, { text: url, isLink: true }, { markdown: ") [find](https://a.test/?q=" }, { text: "a b&c" }, { markdown: ") [odd](" }, { text: "javascript:alert(1)" }, { markdown: ")" }).markdown).toBe(
      `[${url}](${url}) [issue](${url}) [find](https://a.test/?q=a%20b%26c) [odd](<javascript%3Aalert(1)>)`
    );
    // Markdown someone wrote is still Markdown, and a stored doc in it is text.
    expect(markdown({ markdown: '{"type":"doc","content":[]}' }, { text: "" }).nodes).toEqual(["doc", "paragraph", "text"]);
    expect(markdown({ text: "" }).markdown).toBe("");
    // An empty one leaves the Markdown around it as it is, and no empty line of its own.
    expect(markdown({ markdown: "**Ticket: " }, { text: "" }, { markdown: "**" })).toMatchObject({ nodes: ["doc", "paragraph", "text"], marks: ["bold"] });
    for (const mark of ["**", "***", "_", "`", "~~"]) expect(markdown({ markdown: mark }, { text: "" }, { markdown: mark })).toMatchObject({ nodes: ["doc", "paragraph"], markdown: "" });
    expect(markdown({ text: "", isLink: true }, { markdown: "\n\n" }, { text: "Hi", isMarkdown: true }, { markdown: "\n" }, { text: "" }).markdown).toBe("Hi");
    expect(markdown({ markdown: "## " }, { text: "" }, { markdown: "\n- " }, { text: "", isMarkdown: true }, { markdown: "\n- b" }).nodes).toEqual(["doc", "bulletList", "listItem", "paragraph", "text"]);
    expect(markdown({ markdown: "| A |\n| --- |\n| " }, { text: "" }, { markdown: " |" }).nodes).toContain("tableCell");
    // Only that line goes, with its bullet or its quote. What the writer typed elsewhere stays, as it does with a value.
    const lines = (before: string, text: string, after = "") => JSON.parse(markdown({ markdown: before }, { text, isMarkdown: true }, { markdown: after }).text).content;
    for (const text of ["", " \n", "[a]: https://a.test"]) {
      expect(lines("Separator: ` `\n", text)).toEqual([{ type: "paragraph", content: [{ type: "text", text: "Separator: " }, { type: "text", text: " ", marks: [{ type: "code" }] }] }]);
      expect(lines("Start\n", text, "\nEnd")).toEqual(lines("Start\nEnd", ""));
      expect(lines("Start\n**", text, "**\nEnd")).toEqual(lines("Start\nEnd", ""));
      expect(lines("", text, "\nStart\nEnd")).toEqual(lines("Start\nEnd", ""));
      expect(lines("- a\n- ", text, "\n- b")).toEqual(lines("- a\n- b", ""));
      expect(lines("a\n\n> ", text, "\n\nb")).toEqual(lines("a\n\nb", ""));
      expect(lines("a\n\n- ", text, "\n\nb")).toEqual(lines("a\n\nb", ""));
    }
    // A bullet keeps what is under it, and a cell stays in its row.
    expect(markdown({ markdown: "- " }, { text: "" }, { markdown: "\n  - b" }).nodes).toEqual(["doc", "bulletList", "listItem", "paragraph", "text"]);
    // Text of several blocks parts the line, and code next to it is as it was typed.
    expect(lines("Separator: ` `", "a\n\nb")[0].content.at(-1)).toEqual({ type: "text", text: " ", marks: [{ type: "code" }] });
    // An entity is no way to write the word that stands for a text.
    expect(markdown({ text: "Title" }, { markdown: " valu&#101;0z" }).markdown).toBe("Title value0z");
    // Only an address is encoded, and only a web address is a link.
    expect(JSON.parse(markdown({ markdown: "[a](https://a.test \"Status " }, { text: "Release 1.2" }, { markdown: "\")" }).text).content[0].content[0].marks[0].attrs.title).toBe("Status Release 1.2");
    expect(markdown({ markdown: "![Status " }, { text: "Release 1.2" }, { markdown: "](https://a.test/b.png)" }).markdown).toContain("![Status Release 1.2](https://a.test/b.png)");
    expect(markdown({ text: "javascript:alert(1)", isLink: true }).marks).toEqual([]);

    // Someone's Markdown is read on its own, so nothing in it reaches what stands around it.
    const blocks = (before: string, text: string, after = "") => {
      const found = markdown({ markdown: before }, { text, isMarkdown: true }, { markdown: after });
      return { ...found, blocks: JSON.parse(found.text).content.map(({ type }: { type: string }) => type) };
    };
    const around = "See [runbook] first.\n\n";
    const definition = "\n\n[runbook]: https://a.test/team";
    expect(blocks(around, "Notes\n\n[runbook]: https://b.test/other", definition).markdown).toBe("See [runbook](https://a.test/team) first.\n\nNotes");
    expect(blocks("", "```\nopen", "\n\n**end**")).toMatchObject({ blocks: ["codeBlock", "paragraph"], marks: ["bold"] });
    expect(blocks("", "<!-- open", "\n\n**end**").marks).toEqual(["bold"]);
    expect(blocks("Mine\n", "===\n\n- a").blocks).toEqual(["paragraph", "paragraph", "bulletList"]);
    // One paragraph stays in its line with its marks. More of them, or a list, part the line.
    expect(blocks("**By:** ", "a *b* `c`", " end").markdown).toBe("**By:** a *b* `c` end");
    expect(blocks("**", "a `c` [d](https://b.test)", "**").markdown).toBe("**a** `c` [**d**](https://b.test)");
    expect(blocks("one\n", "a\n\n- b", "\ntwo").blocks).toEqual(["paragraph", "paragraph", "bulletList", "paragraph"]);
    expect(blocks("one\n", "a\n\n- b", "\ntwo").markdown).toBe("one\n\na\n\n- b\n\ntwo");
    expect(blocks("# Log: ", "a\n\nb").blocks).toEqual(["heading", "paragraph", "paragraph"]);
    expect(blocks("- ", "# a\n\nb", "\n- next").blocks).toEqual(["bulletList"]);
    // Where no block can stand, it's the text as it was written.
    expect(blocks("```\n", "a\n```\n# b", "\n```")).toMatchObject({ blocks: ["codeBlock"], nodes: ["doc", "codeBlock", "text"] });
    expect(blocks("[", "a](https://b.test)\n\n- b", "](https://a.test)").markdown).toContain("](https://a.test)");
    expect(blocks("| A | B |\n| --- | --- |\n| ", "x | y\n\n- z", " | mine |").markdown).toMatch(/\| mine +\|$/);

    // A line that someone typed stays one, and code stays as it is.
    const code = "```sh\ncurl a \\\n  -d b\n```\n``` no end\nx";
    const { content } = JSON.parse(markdown({ markdown: `one\r\ntwo\n\n\`\`\`\`md\n${code}\n\`\`\`\`\na\nb\n\n    in\n    dented\n\n- c\n- d` }).text);
    expect(content.map(({ type }: { type: string }) => type)).toEqual(["paragraph", "codeBlock", "paragraph", "codeBlock", "bulletList"]);
    expect([0, 2].map((at) => content[at].content.map(({ type }: { type: string }) => type))).toEqual(Array(2).fill(["text", "hardBreak", "text"]));
    expect([1, 3].map((at) => content[at].content[0].text)).toEqual([code, "in\ndented"]);
  });
});
