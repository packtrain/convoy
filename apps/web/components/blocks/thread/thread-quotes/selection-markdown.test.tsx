/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { MessageResponse } from "@/components/ai-elements/message";
import { selectionToMarkdown } from "./selection-markdown";

vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: "dark" }) }));

afterEach(cleanup);

const MARKDOWN = `Intro with **bold** and \`code\`, see [docs](https://example.com/docs).

- first item
- second item

| Step | Owner |
|---|---|
| Popover | web |
| Spec | docs |

\`\`\`ts
const a = 1;
const b = 2;
\`\`\``;

async function renderMessage() {
  const { container } = render(<MessageResponse>{MARKDOWN}</MessageResponse>);
  await waitFor(() => expect(container.querySelector('[data-streamdown="code-block"] code span')).not.toBeNull());
  return container as HTMLElement;
}

function rangeOver(start: Node, startOffset: number, end: Node, endOffset: number) {
  const range = document.createRange();
  range.setStart(start, startOffset);
  range.setEnd(end, endOffset);
  return range;
}

const textOf = (root: HTMLElement, selector: string, index = 0) => root.querySelectorAll(selector)[index]!.firstChild!;

describe("selectionToMarkdown", () => {
  test("a few words inside one paragraph are plain inline text", async () => {
    const root = await renderMessage();
    const text = textOf(root, "p");
    expect(selectionToMarkdown(rangeOver(text, 0, text, 5), root)).toBe("Intro");
  });

  test.each([
    ['[data-streamdown="strong"]', "**bold**"],
    ['[data-streamdown="inline-code"]', "`code`"],
    ['[data-streamdown="link"]', "[docs](https://example.com/docs)"],
  ])("a selection wholly inside %s keeps its mark", async (selector, markdown) => {
    const root = await renderMessage();
    const text = textOf(root, selector);
    expect(selectionToMarkdown(rangeOver(text, 0, text, text.textContent!.length), root)).toBe(markdown);
  });

  test("plain pre-wrapped text, as in a user message, keeps its line breaks", () => {
    const root = document.body.appendChild(document.createElement("div"));
    root.innerHTML = '<span style="white-space: pre-wrap">first line\nsecond *line*</span>';
    const text = textOf(root, "span");
    expect(selectionToMarkdown(rangeOver(text, 0, text, text.textContent!.length), root)).toBe("first line\nsecond *line*");
    root.remove();
  });

  test("a selection inside a span within a task link keeps the link", () => {
    const root = document.body.appendChild(document.createElement("div"));
    root.innerHTML = '<p>See <a href="/o/acme/OS?task=OS-1"><span><span>OS-1</span></span> Fix login</a> now</p>';
    const text = textOf(root, "a span span");
    expect(selectionToMarkdown(rangeOver(text, 0, text, 4), root)).toBe("[OS-1](/o/acme/OS?task=OS-1)");
    root.remove();
  });

  test("a selection across class-styled user messages keeps each message's line breaks", () => {
    const style = document.head.appendChild(document.createElement("style"));
    style.textContent = ".pre-wrap { white-space: pre-wrap; }";
    const root = document.body.appendChild(document.createElement("div"));
    root.innerHTML = '<div><span class="pre-wrap">first\nsecond</span></div><div><span class="pre-wrap">third\nfourth</span></div>';
    const first = textOf(root, "span", 0);
    const second = textOf(root, "span", 1);
    expect(selectionToMarkdown(rangeOver(first, 0, second, second.textContent!.length), root)).toMatch(/^first\\?\nsecond\n\nthird\\?\nfourth$/);
    root.remove();
    style.remove();
  });

  test("rows picked from a table body keep the table's header row", async () => {
    const root = await renderMessage();
    const rows = root.querySelectorAll("tbody tr");
    const container = root.querySelector("table")!.closest("[data-slot=card-block]")!.parentElement!;
    const range = rangeOver(container.querySelector("p")!, 0, rows[0]!, rows[0]!.childNodes.length);
    expect(selectionToMarkdown(range, root)).toMatch(/\| Step +\| Owner +\|\n\| -+ \| -+ \|\n\| Popover +\| web +\|$/);
    const bodyOnly = rangeOver(rows[0]!, 0, rows[1]!, rows[1]!.childNodes.length);
    expect(selectionToMarkdown(bodyOnly, root)).toMatch(/^\| Step +\| Owner +\|\n\| -+ \| -+ \|\n\| Popover +\| web +\|\n\| Spec +\| docs +\|$/);
  });

  test("a restored table header keeps its links and bold", async () => {
    const { container: root } = render(<MessageResponse>{"| **Step** | [Docs](https://example.com/docs) |\n|---|---|\n| one | two |\n| three | four |"}</MessageResponse>);
    const rows = root.querySelectorAll("tbody tr");
    expect(selectionToMarkdown(rangeOver(rows[0]!, 0, rows[1]!, rows[1]!.childNodes.length), root as HTMLElement)).toMatch(/^\| \*\*Step\*\* +\| \[Docs\]\(https:\/\/example\.com\/docs\) +\|/);
  });

  test("keeps the text of buttons that carry content, as in Check rows", () => {
    const root = document.body.appendChild(document.createElement("div"));
    root.innerHTML = '<ul><li><button type="button"><span>Architecture changes</span> <span>2 modules</span></button><button aria-label="Copy"><svg></svg></button></li><li><button type="button">Manual test cases 12 cases</button></li></ul>';
    const items = root.querySelectorAll("li");
    expect(selectionToMarkdown(rangeOver(items[0]!, 0, items[1]!, items[1]!.childNodes.length), root)).toBe("- Architecture changes 2 modules\n- Manual test cases 12 cases");
    root.remove();
  });

  test("separates label and value laid out side by side in a flex row", () => {
    const root = document.body.appendChild(document.createElement("div"));
    root.innerHTML = '<ul><li><button type="button" style="display: flex"><span>Merge risk</span><span>High</span></button></li><li><button type="button" style="display: flex"><span>Scope</span><span>Frontend only</span></button></li></ul>';
    const items = root.querySelectorAll("li");
    expect(selectionToMarkdown(rangeOver(items[0]!, 0, items[1]!, items[1]!.childNodes.length), root)).toBe("- Merge risk High\n- Scope Frontend only");
    const [label, value] = items[0]!.querySelectorAll("span");
    expect(selectionToMarkdown(rangeOver(label!.firstChild!, 0, value!.firstChild!, 4), root)).toBe("Merge risk High");
    root.remove();
  });

  test("keeps marks and list items across blocks", async () => {
    const root = await renderMessage();
    const items = root.querySelectorAll("li");
    const range = rangeOver(root.querySelector("p")!, 0, items[1]!, items[1]!.childNodes.length);
    expect(selectionToMarkdown(range, root)).toBe("Intro with **bold** and `code`, see [docs](https://example.com/docs).\n\n- first item\n- second item");
  });

  test("keeps the list when the selection spans its items only", async () => {
    const root = await renderMessage();
    const items = root.querySelectorAll("li");
    const range = rangeOver(items[0]!, 0, items[1]!, items[1]!.childNodes.length);
    expect(selectionToMarkdown(range, root)).toBe("- first item\n- second item");
  });

  test("a selection inside a code block is a fenced block with its language and lines", async () => {
    const root = await renderMessage();
    const code = root.querySelector('[data-streamdown="code-block"] code')!;
    const range = rangeOver(code, 0, code, code.childNodes.length);
    expect(selectionToMarkdown(range, root)).toBe("```ts\nconst a = 1;\nconst b = 2;\n```");
  });

  test("a code block inside a wider selection drops its header and buttons", async () => {
    const root = await renderMessage();
    const rows = root.querySelectorAll("tbody tr");
    const code = root.querySelector('[data-streamdown="code-block"] code')!;
    const range = rangeOver(rows[1]!, 0, code, code.childNodes.length);
    expect(selectionToMarkdown(range, root)).toMatch(/^\| Step +\| Owner +\|\n\| -+ \| -+ \|\n\| Spec +\| docs +\|\n\n```ts\nconst a = 1;\nconst b = 2;\n```$/);
  });

  test("tool output in a pre is a fenced block", () => {
    const root = document.body.appendChild(document.createElement("div"));
    root.innerHTML = "<pre><code>$ pnpm test\n ✓ 42 tests</code></pre>";
    const text = textOf(root, "code");
    expect(selectionToMarkdown(rangeOver(text, 0, text, text.textContent!.length), root)).toBe("```\n$ pnpm test\n ✓ 42 tests\n```");
    root.remove();
  });
});
