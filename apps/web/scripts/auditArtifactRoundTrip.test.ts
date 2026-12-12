import { describe, expect, test } from "vitest";
import { auditArtifact, formatReport, listShape } from "./auditArtifactRoundTrip";

const constructs = (content: string, key: "changed" | "present") =>
  auditArtifact({ _id: "a", content })
    .constructs.filter((c) => c[key])
    .map((c) => c.name);
const changed = (content: string) => constructs(content, "changed");

describe("auditArtifactRoundTrip", () => {
  test("flags a construct the schema can't hold", () => {
    expect(changed("---\ntitle: x\n---\n\n# H")).toEqual(["front matter"]);
    expect(changed("---\r\ntitle: x\r\n---\r\n\r\n# H")).toEqual(["front matter"]);
    expect(changed(":::note\nHi\n:::")).toEqual(["`:::` admonitions"]);
    expect(changed("  :::note\n  Hi\n  :::")).toEqual(["`:::` admonitions"]);
    // Tiptap's ordered-list tokenizer moves `- c` under `1. x`.
    expect(changed("1. a\n   - b\n     1. x\n   - c")).toEqual(["lists (nesting, start, checkboxes)"]);
    // Tiptap keeps the under-indented `  b` in the fence; marked ends the item before it.
    expect(changed("1. a\n   ```\n  b\n   ```")).toEqual(["code block text"]);
  });

  test("ignores a construct quoted as code, and one that round-trips", () => {
    expect(changed("Use `:::note` and `[^1]`.\n\n| a | b |\n|:--|--:|\n| x | y |\n\n- a\n  - **b** `c`\n\n1. a\n   - b")).toEqual([]);
    expect(constructs("```\nx\n:::note\n```", "present")).not.toContain("`:::` admonitions");
    // Dropped before the ordered-list patch (OS-2916).
    expect(changed("1. a\n\n   b\n\n   ```py\n   print(1)\n   ```")).toEqual([]);
  });

  // CR OS-2893 round 3 #4: the codec writes `a\n\n- [x] foo`.
  test("a list, code or table the round trip adds counts as a change", () => {
    expect(changed("a - [x] foo")).toContain("lists (nesting, start, checkboxes)");
  });

  test("an export with no Markdown artifacts reports zero", () => {
    expect(formatReport([])).toBe("Markdown artifacts: 0.");
  });

  test("scans the prose right after a multi-line fence", () => {
    expect(changed("```\na\nb\n```\n[^1]: demo")).toContain("footnotes");
  });

  test("finds code inside any bold or italic spelling", () => {
    for (const content of ["__bold `a`__", "(**bold `a`**)", "*it `a`*"]) expect(constructs(content, "present")).toContain("code inside bold or italic");
  });

  test("a list's shape is its items' parents, kind, start and checkboxes, not their markers", () => {
    const shape = (markdown: string) => listShape(markdown).join();
    expect(shape("1) a\n   * b\n     1) x\n     2) y\n   * c")).toBe(shape("1. a\n   - b\n     1. x\n     2. y\n   - c"));
    expect(shape("1. a\n   - b\n   1. x\n   2. y\n   - c")).not.toBe(shape("1. a\n   - b\n     1. x\n     2. y\n   - c"));
    expect(shape("- first\n  - child\n- second")).not.toBe(shape("- first\n- second\n  - child"));
    expect(shape("0. zero\n1. one")).not.toBe(shape("1. zero\n2. one"));
    expect(shape("1. [x] done\n2. [ ] open")).not.toBe(shape("1. done\n2. open"));
    expect(shape("- [ ] first\n- second")).not.toBe(shape("- first\n- [ ] second"));
    expect(shape("1. a\n".repeat(12))).not.toBe(shape("11. a\n12. b"));
    expect(shape("plain")).toBe("");
  });

  test("tables and hard breaks are read as marked reads them", () => {
    expect(changed("| a | b |\n|---|---|\n| x | y |")).toEqual([]);
    expect(constructs("Use `x`  \nnext", "present")).toContain("hard breaks");
    expect(constructs("    [^1]: example", "present")).not.toContain("footnotes");
  });

  test("flags an artifact that is raw JSON and stops parsing as the same value", () => {
    expect(changed('{"a": "say \\"hi\\""}')).toContain("whole artifact is JSON");
    expect(changed('{"a": 1}')).toEqual([]);
  });

  test("any change to inline code text counts", () => {
    expect(changed("| h |\n|---|\n| `a  b` |")).toContain("inline code text");
  });

  test("counts lists that become tight and lists that become loose", () => {
    expect(auditArtifact({ _id: "a", content: "- a\n\n- b" })).toMatchObject({ listsTightened: true, listsLoosened: false });
    expect(auditArtifact({ _id: "a", content: "- a\n  ```\n  x\n  ```\n  b" })).toMatchObject({ listsLoosened: true });
  });

  test("deep indentation doesn't stall the scan", () => {
    const start = performance.now();
    auditArtifact({ _id: "a", content: `${" ".repeat(40)}example\n`.repeat(20) });
    expect(performance.now() - start).toBeLessThan(1000);
  });

  test("whitespace inside code counts as a rendering change", () => {
    expect(auditArtifact({ _id: "a", content: "| h |\n|---|\n| `a  b` |" }).sameRendering).toBe(false);
  });

  test("reports whitespace-only changes and the doc's JSON size", () => {
    const audit = auditArtifact({ _id: "a", content: "Hello\n" });
    expect(audit).toMatchObject({ changed: true, whitespaceOnly: true, sameRendering: true, fellBackToText: false });
    expect(audit.jsonBytes).toBe(Buffer.byteLength(JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }] })));
  });
});
