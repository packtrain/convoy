import { describe, expect, test } from "vitest";
import { codeCitationMarkdown, diffLinesQuote, splitCodeCitations } from "./code-citation";

const PATCH = [
  "diff --git a/src/foo.ts b/src/foo.ts",
  "--- a/src/foo.ts",
  "+++ b/src/foo.ts",
  "@@ -1,4 +1,4 @@",
  " const a = 1;",
  "-const b = 2;",
  "+const b = 20;",
  " const c = 3;",
].join("\n");

describe("diffLinesQuote", () => {
  test("quotes the selected rows with their markers, named by new-file lines", () => {
    const quote = diffLinesQuote("src/foo.ts", PATCH, { start: 1, side: "additions", end: 3, endSide: "additions" });
    expect(quote?.citation).toEqual({ path: "src/foo.ts", lines: "lines 1-3", lang: "diff", code: " const a = 1;\n-const b = 2;\n+const b = 20;\n const c = 3;" });
    expect(quote?.last).toEqual({ lineNumber: 3, side: "additions" });
  });

  test("a drag upward ends on the lower row", () => {
    const quote = diffLinesQuote("src/foo.ts", PATCH, { start: 2, side: "additions", end: 2, endSide: "deletions" });
    expect(quote?.citation.code).toBe("-const b = 2;\n+const b = 20;");
    expect(quote?.citation.lines).toBe("line 2");
    expect(quote?.last).toEqual({ lineNumber: 2, side: "additions" });
  });

  test("removed-only rows are named by old-file lines", () => {
    expect(diffLinesQuote("src/foo.ts", PATCH, { start: 2, side: "deletions", end: 2 })?.citation.lines).toBe("removed line 2");
  });

  test("a line outside the patch quotes nothing", () => {
    expect(diffLinesQuote("src/foo.ts", PATCH, { start: 99, side: "additions", end: 99 })).toBeNull();
  });
});

describe("codeCitationMarkdown and splitCodeCitations", () => {
  const citation = { path: "src/foo.ts", lines: "lines 1-2", lang: "diff", code: "-a\n+b" };

  test("round-trips between the text around it", () => {
    const markdown = codeCitationMarkdown(citation);
    expect(markdown).toBe("@src/foo.ts (lines 1-2):\n```diff\n-a\n+b\n```");
    expect(splitCodeCitations(`Before\n\n${markdown}\n\nWhy?`)).toEqual([
      { type: "text", value: "Before\n\n" },
      { type: "citation", citation },
      { type: "text", value: "\n\nWhy?" },
    ]);
  });

  test("a longer fence wraps code that holds a fence", () => {
    const code = "```ts\nx\n```";
    const markdown = codeCitationMarkdown({ ...citation, code });
    expect(markdown).toContain("````diff\n");
    expect(splitCodeCitations(markdown)).toEqual([{ type: "citation", citation: { ...citation, code } }]);
  });

  test("leaves a plain @path mention as text", () => {
    expect(splitCodeCitations("See @src/foo.ts (line 2) please")).toEqual([{ type: "text", value: "See @src/foo.ts (line 2) please" }]);
  });
});
