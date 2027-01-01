import { getSingularPatch } from "@pierre/diffs";
import { describe, expect, test } from "vitest";
import {
  buildApplyChangePatch,
  countApplyChangesLines,
  getApplyChangesTitle,
  parseApplyChangesToolPart,
  parseRequestedChanges,
  parseSingleFilePatch,
} from "./apply-changes-tool";

const EXEC_CHANGE = {
  path: "/workspace/apps/web/components/blocks/thread/thread-list-item.tsx",
  kind: { type: "update", move_path: null },
  diff: '@@ -578,3 +578,3 @@\n           isUnread={chat.hasUnread}\n-          className="mt-2.5"\n+          className="flex size-5"\n         />\n',
};

describe("apply-changes-tool parser", () => {
  test("parses exec-style output with object kind", () => {
    const part = {
      type: "dynamic-tool",
      toolName: "Apply changes",
      toolCallId: "exec-1",
      state: "output-available",
      input: { changes: [EXEC_CHANGE] },
      output: { changes: [EXEC_CHANGE], status: "completed" },
    } as const;

    const payload = parseApplyChangesToolPart(part);
    expect(payload).toEqual({
      toolName: "Apply changes",
      toolCallId: "exec-1",
      state: "output-available",
      changes: [
        {
          path: EXEC_CHANGE.path,
          kind: "update",
          diff: EXEC_CHANGE.diff,
        },
      ],
    });
  });

  test("parses app-server-style string kind and falls back to input changes", () => {
    const part = {
      type: "dynamic-tool",
      toolName: "Apply changes",
      toolCallId: "as-1",
      state: "output-available",
      input: { changes: [{ path: "a.ts", kind: "add", diff: "+x" }] },
      output: { status: "completed" },
    } as const;

    expect(parseApplyChangesToolPart(part)?.changes).toEqual([
      { path: "a.ts", kind: "add", diff: "+x" },
    ]);
  });

  test("keeps input changes on error state with error text", () => {
    const part = {
      type: "dynamic-tool",
      toolName: "Apply changes",
      toolCallId: "err-1",
      state: "output-error",
      input: { changes: [{ path: "a.ts", kind: "update", diff: "+x" }] },
      errorText: "File changes were not approved.",
    } as const;

    const payload = parseApplyChangesToolPart(part);
    expect(payload?.state).toBe("output-error");
    expect(payload?.errorText).toBe("File changes were not approved.");
    expect(payload?.changes).toHaveLength(1);
  });

  test("ignores other tool names", () => {
    const part = {
      type: "dynamic-tool",
      toolName: "Edit",
      toolCallId: "t1",
      state: "input-available",
      input: { file_path: "a.ts" },
    } as const;

    expect(parseApplyChangesToolPart(part)).toBeNull();
  });

  test("buildApplyChangePatch prepends file headers to hunk-only diffs", () => {
    const patch = buildApplyChangePatch({ path: "a.ts", diff: "@@ -1,1 +1,1 @@\n-x\n+y" });
    expect(patch).toBe("diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n-x\n+y\n");
  });

  test("buildApplyChangePatch uses movePath for the new file header", () => {
    const patch = buildApplyChangePatch({
      path: "old.ts",
      movePath: "new.ts",
      diff: "@@ -1,1 +1,1 @@\n-x\n+y\n",
    });
    expect(patch.startsWith("diff --git a/old.ts b/new.ts\n--- a/old.ts\n+++ b/new.ts\n")).toBe(true);
  });

  test("buildApplyChangePatch synthesizes a hunk for delete-kind raw content", () => {
    const patch = buildApplyChangePatch({
      path: "gone.js",
      kind: "delete",
      diff: "const a = 1;\nconsole.log(a);\n",
    });
    expect(patch).toBe(
      "diff --git a/gone.js b/gone.js\n--- a/gone.js\n+++ b/gone.js\n@@ -1,2 +0,0 @@\n-const a = 1;\n-console.log(a);\n"
    );
  });

  // Raw content is never a patch, even when it reads like one: front matter, or a stored diff.
  test.each(["---\nname: x\n---\n", "@@ -1 +1 @@\n-x\n", "diff --git a/x b/x\n"])("an added or deleted file keeps every line of %j", (content) => {
    const lines = content.trimEnd().split("\n");
    for (const [kind, sign] of [["add", "+"], ["delete", "-"]] as const) {
      const change = { path: "a.md", kind, diff: content };
      expect(buildApplyChangePatch(change)).toContain(`\n${lines.map((line) => sign + line).join("\n")}\n`);
      expect(countApplyChangesLines([change])).toEqual({ additions: kind === "add" ? lines.length : 0, deletions: kind === "add" ? 0 : lines.length });
    }
  });

  test("buildApplyChangePatch synthesizes a hunk for add-kind raw content", () => {
    const patch = buildApplyChangePatch({
      path: "new.js",
      kind: "add",
      diff: "hello",
    });
    expect(patch).toBe("diff --git a/new.js b/new.js\n--- a/new.js\n+++ b/new.js\n@@ -0,0 +1,1 @@\n+hello\n");
  });

  test("countApplyChangesLines counts raw-content delete changes as deletions", () => {
    expect(
      countApplyChangesLines([
        { path: "gone.js", kind: "delete", diff: "const a = 1;\nconsole.log(a);\n" },
      ])
    ).toEqual({ additions: 0, deletions: 2 });
  });

  test("countApplyChangesLines counts additions and deletions across changes", () => {
    expect(
      countApplyChangesLines([
        { path: "a.ts", diff: "@@ -1,2 +1,2 @@\n ctx\n-x\n+y\n+z" },
        { path: "b.ts", diff: "@@ -1,1 +1,0 @@\n-gone" },
        // Inside a hunk, `---i` and `+++i` are a removed `--i` and an added `++i`.
        { path: "d.ts", diff: "@@ -1,1 +1,1 @@\n---i\n+++i" },
      ])
    ).toEqual({ additions: 3, deletions: 3 });
    // With a file whose diff is missing, no total: it would read as the whole patch's.
    expect(countApplyChangesLines([{ path: "a.ts", diff: "@@ -1,1 +1,1 @@\n-x\n+y" }, { path: "c.ts", diff: "" }])).toEqual({ additions: 0, deletions: 0 });
  });

  test("getApplyChangesTitle covers single, multiple, and empty changes", () => {
    const base = {
      toolName: "Apply changes",
      toolCallId: "t",
      state: "output-available",
    } as const;
    expect(
      getApplyChangesTitle({ ...base, changes: [{ ...EXEC_CHANGE, kind: "update" }] })
    ).toBe("Apply changes to thread-list-item.tsx");
    expect(
      getApplyChangesTitle({
        ...base,
        changes: [
          { path: "a.ts", diff: "" },
          { path: "b.ts", diff: "" },
        ],
      })
    ).toBe("Apply changes to 2 files");
    expect(getApplyChangesTitle({ ...base, changes: [] })).toBe("Apply changes");
  });

  // parseApplyChangesToolPart drops an entry it can't read; an approval has to keep it and say so.
  test("parseRequestedChanges keeps every file and marks the ones whose change is not all there", () => {
    const hunk = "@@ -1,1 +1,1 @@\n-x\n+y\n";
    const update = { type: "update", move_path: null };
    const moved = { type: "update", move_path: "/w/b.ts" };
    expect(
      parseRequestedChanges([
        { path: "a.ts", kind: update, diff: hunk },
        // Codex's app-server ends a renamed file's diff with the new path.
        { path: "a.ts", kind: moved, diff: `${hunk}\n\nMoved to: /w/b.ts` },
        { path: "a.ts", kind: moved, diff: "\n\nMoved to: /w/b.ts" },
        { path: "a.ts", kind: { type: "add" }, diff: "" },
        { path: "a.ts", kind: update, diff: hunk.replace("+y\n", "") },
        { path: "a.ts", kind: update, diff: "" },
        { path: "a.ts", kind: update },
        "?",
      ])
    ).toEqual([
      { path: "a.ts", kind: "update", diff: hunk, partial: false },
      { path: "a.ts", kind: "update", movePath: "/w/b.ts", diff: hunk, partial: false },
      { path: "a.ts", kind: "update", movePath: "/w/b.ts", diff: "", partial: false },
      { path: "a.ts", kind: "add", diff: "", partial: false },
      { path: "a.ts", kind: "update", diff: "@@ -1,1 +1,1 @@\n-x\n", partial: true },
      { path: "a.ts", kind: "update", diff: "", partial: true },
      { path: "a.ts", kind: "update", diff: "", partial: true },
      { path: "Unknown file", diff: "", partial: true },
    ]);
  });

  // The approval card's test covers which patches show as text; this one what the drawn ones say they do.
  test("parseSingleFilePatch tells a created or deleted file from an edited one, and refuses a patch for another file", () => {
    const patch = (from: string, to: string, hunk: string, git = `${from} ${to}`) => `\ndiff --git ${git}\nindex 0000000..0000000 100644\n--- ${from}\n+++ ${to}\ncopilot:whole-file-v1\n${hunk}\n\n`;
    const [added, removed] = ["@@ -0,0 +1,1 @@\n+x", "@@ -1,1 +0,0 @@\n-x"];
    for (const none of ["/dev/null", "a/dev/null"]) {
      expect(parseSingleFilePatch("/w/a.md", patch(none, "b/w/a.md", added, "a/w/a.md b/w/a.md"))).toEqual({ change: { path: "/w/a.md", diff: added }, operation: "create" });
    }
    // Copilot 1.0.129's own header for a new file.
    const created = `\ndiff --git a/w/a.md b/w/a.md\ncreate file mode 100644\nindex 0000000..0000000\n--- a/dev/null\n+++ b/w/a.md\ncopilot:whole-file-v1\n${added}\n\n`;
    expect(parseSingleFilePatch("/w/a.md", created)).toEqual({ change: { path: "/w/a.md", diff: added }, operation: "create" });
    expect(parseSingleFilePatch("/w/a.md", created.replace("100644", "100755"))).toBeNull();
    expect(parseSingleFilePatch("/w/a.md", patch("a/w/a.md", "b/dev/null", removed))).toEqual({ change: { path: "/w/a.md", diff: removed }, operation: "delete" });
    // A second header or unknown metadata would disappear in the viewer.
    expect.soft(parseSingleFilePatch("/w/a.md", created.replace("create file mode", "diff --git a/dev/null b/w/a.md\ncreate file mode"))).toBeNull();
    expect.soft(parseSingleFilePatch("/w/a.md", created + "\\ truncated")).toBeNull();
    expect.soft(parseSingleFilePatch("/w/a.md", patch("a/w/a.md", "b/w/a.md", "@@ -1,2 +1,2 @@\n-x\n\n+y"))).toBeNull();
    // The same hunk, but the file stays.
    expect(parseSingleFilePatch("/w/a.md", patch("a/w/a.md", "b/w/a.md", removed))).toEqual({ change: { path: "/w/a.md", diff: removed } });
    expect(parseSingleFilePatch("/w/other", patch("a/w/a.md", "b/w/a.md", removed))).toBeNull();
    expect(parseSingleFilePatch("/w/a.md", patch("a/w/a.md", "b/w/a.md", removed, "a/w/a.md b/dev/null"))).toBeNull();
    expect(parseSingleFilePatch("/w/a.md", patch("a/w/a.md", "b/w/a.md", removed).replace("100644", "100755"))).toBeNull();
    expect(parseSingleFilePatch("/w/a.md", patch("a/dev/null", "b/w/a.md", added).replace("index", "new file mode 100755\nindex"))).toBeNull();
  });

  // The cases above compare the patch text; this one needs the viewer's own parser.
  test("the viewer reads a changed line that looks like a file header", () => {
    const diff = "@@ -1,2 +1,1 @@\n--- old note\n x\n@@ -9,1 +8,2 @@\n y\n+++ z";
    const file = getSingularPatch(buildApplyChangePatch({ path: "/w/my query.sql", diff }));
    expect(file.deletionLines).toEqual(["-- old note\n", "x\n", "y\n"]);
    expect(file.additionLines).toEqual(["x\n", "y\n", "++ z\n"]);
  });
});
