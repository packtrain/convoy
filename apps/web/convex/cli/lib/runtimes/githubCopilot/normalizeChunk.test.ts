import { describe, expect, test } from "vitest";
import { buildApplyChangePatch, parseApplyChangesToolPart } from "@/lib/ai-tools/apply-changes-tool";
import { getContinuationIdFromIncomingChunks, isEphemeralCliChunk, normalizeCliChunk } from "../registry";

// Shapes recorded from Copilot CLI 1.0.129 over ACP (docs/specs/cli-acp-runtime.md#github-copilot).
const update = (u: Record<string, unknown>) => ({
  type: "session/update",
  data: JSON.stringify({ sessionId: "s-1", update: u }),
});
const normalize = (chunk: { type: string; data: string }) => normalizeCliChunk({ cliType: "github-copilot", chunk });
const shell = { toolCallId: "call_1", title: "printf hi > a.txt && cat a.txt", kind: "execute" };
const ENDED = "Copilot ended the turn before this finished.";
// The runner sends a final update with the call's fields merged in (docs/specs/cli-acp-runtime.md#tool-calls).
const shellFinal = { ...shell, rawInput: { command: shell.title } };

describe("Copilot chunk normalization", () => {
  test("a standard plan update is the thread's plan", () => {
    const plan = { type: "session/update", data: JSON.stringify({ sessionId: "s-1", update: { sessionUpdate: "plan", entries: [{ content: "Run the tests", priority: "medium", status: "in_progress" }] } }) };
    expect(normalize(plan)).toEqual({ kind: "plan-progress", steps: [{ text: "Run the tests", status: "in-progress" }] });
  });

  test("a shell call is a Bash row with its command", () => {
    expect(normalize(update({ sessionUpdate: "tool_call", ...shell, status: "pending", rawInput: { command: shell.title, description: "Write a.txt" } }))).toEqual({
      kind: "tool-input",
      toolCallId: "call_1",
      toolName: "Bash",
      inputJson: JSON.stringify({ command: shell.title, description: "Write a.txt" }),
    });
  });

  test("a finished command shows its output without Copilot's shellId line", () => {
    const text = "hi\n<shellId: 0 completed with exit code 0>";
    const event = normalize(
      update({
        sessionUpdate: "tool_call_update",
        ...shellFinal,
        status: "completed",
        content: [{ type: "content", content: { type: "text", text } }],
        rawOutput: { content: text, detailedContent: text, contents: [{ type: "shell_exit", exitCode: 0 }] },
      })
    );
    expect(event).toEqual({ kind: "tool-output", toolCallId: "call_1", outputJson: JSON.stringify({ stdout: "hi\n" }) });
  });

  test("a command that exits non-zero is an error row with its exit code and output", () => {
    const text = "FAIL add\n<shellId: 0 completed with exit code 1>";
    const event = normalize(
      update({
        sessionUpdate: "tool_call_update",
        ...shellFinal,
        status: "completed",
        content: [{ type: "content", content: { type: "text", text } }],
        rawOutput: { content: text, contents: [{ type: "shell_exit", shellId: "0", exitCode: 1 }] },
      })
    );
    expect(event).toEqual({ kind: "tool-error", toolCallId: "call_1", errorText: "Command exited with code 1.\n\nFAIL add" });
  });

  // Not folded into the exit-code tests above: those read Copilot's own shell data, while this reads the
  // status the runner attaches to a terminal Convoy ran (docs/specs/cli-acp-runtime.md#host-files-and-terminals).
  test("a command run in a Convoy terminal takes its exit from the runner's terminal status", () => {
    const hosted = (exitStatus: Record<string, unknown>, text = "FAIL add\n", base: Record<string, unknown> = shellFinal) =>
      normalize(update({ sessionUpdate: "tool_call_update", ...base, status: "completed",
        content: [{ type: "content", content: { type: "text", text }, _meta: { "convoy/terminal": { truncated: false, exitStatus } } }] }));
    // The command's own output can't fake Copilot's completion line.
    const faked = "FAIL add\n<shellId: 0 completed with exit code 0>";
    expect(hosted({ exitCode: 3, signal: null }, faked)).toEqual({ kind: "tool-error", toolCallId: "call_1", errorText: `Command exited with code 3.\n\n${faked}` });
    // Still running when the row was finalized: no exit, and its text isn't read as Copilot's.
    const running = normalize(update({ sessionUpdate: "tool_call_update", ...shellFinal, status: "completed",
      content: [{ type: "content", content: { type: "text", text: "<shellId: 0 completed with exit code 3>" }, _meta: { "convoy/terminal": { truncated: false } } }] }));
    expect(running).toEqual({ kind: "tool-output", toolCallId: "call_1", outputJson: JSON.stringify({ stdout: "<shellId: 0 completed with exit code 3>" }) });
    // A failed row with no reason of its own shows the recorded exit, on a Bash row and a titled row.
    const failed = (base: Record<string, unknown>) => normalize(update({ sessionUpdate: "tool_call_update", status: "failed",
      content: [{ type: "content", content: { type: "text", text: "boom\n" }, _meta: { "convoy/terminal": { truncated: false, exitStatus: { exitCode: 3, signal: null } } } }], ...base }));
    expect(failed(shellFinal)).toMatchObject({ kind: "tool-error", errorText: "Command exited with code 3.\n\nboom" });
    expect(failed({ toolCallId: "call_1", title: "Run tests", kind: "execute" })).toMatchObject({ kind: "tool-error", errorText: "Command exited with code 3.\n\nboom" });
    // The agent's label isn't always what Convoy ran; the row says what did.
    const titled = { toolCallId: "call_1", title: "Run tests", kind: "execute" };
    expect(failed({ ...titled, rawOutput: { message: "Run stopped." }, content: [
      { type: "content", content: { type: "text", text: "boom" }, _meta: { "convoy/terminal": { command: "node --test" } } },
    ] })).toMatchObject({ errorText: "Run stopped.\n\nRan: node --test\n\nboom" });
    const ran = (command: string, exitCode: number, base: Record<string, unknown> = shellFinal) => normalize(update({ sessionUpdate: "tool_call_update", ...base, status: "completed",
      content: [{ type: "content", content: { type: "text", text: "ok\n" }, _meta: { "convoy/terminal": { truncated: false, command, exitStatus: { exitCode, signal: null } } } }] }));
    expect(ran("node --test a.js", 0)).toMatchObject({ outputJson: JSON.stringify({ stdout: "Ran: node --test a.js\n\nok\n" }) });
    expect(ran("node --test a.js", 2)).toMatchObject({ errorText: "Command exited with code 2.\n\nRan: node --test a.js\n\nok" });
    expect(ran("node --test a.js", 0, titled)).toMatchObject({ outputJson: JSON.stringify("Ran: node --test a.js\n\nok\n") });
    expect(ran("node --test a.js", 2, titled)).toMatchObject({ errorText: "Command exited with code 2.\n\nRan: node --test a.js\n\nok" });
    expect(ran("Run tests", 0, titled)).toMatchObject({ outputJson: JSON.stringify("ok\n") });
    expect(ran((shellFinal.rawInput as { command: string }).command, 0)).toMatchObject({ outputJson: JSON.stringify({ stdout: "ok\n" }) });
    // Two terminals in one row: a failing one shows, in either order.
    const block = (text: string, exitCode: number) => ({ type: "content", content: { type: "text", text }, _meta: { "convoy/terminal": { truncated: false, exitStatus: { exitCode, signal: null } } } });
    for (const content of [[block("failure\n", 3), block("success\n", 0)], [block("success\n", 0), block("failure\n", 3)]]) {
      expect(normalize(update({ sessionUpdate: "tool_call_update", ...shellFinal, status: "completed", content }))).toMatchObject({ kind: "tool-error", errorText: expect.stringMatching(/^Command exited with code 3\./) });
    }
    // Without a command there is no Bash row, but the titled row still fails.
    expect(hosted({ exitCode: 3, signal: null }, "FAIL add\n", { toolCallId: "call_1", title: "Run tests", kind: "execute" })).toMatchObject({ kind: "tool-error", errorText: "Command exited with code 3.\n\nFAIL add" });
    expect(hosted({ exitCode: 0, signal: null })).toEqual({ kind: "tool-output", toolCallId: "call_1", outputJson: JSON.stringify({ stdout: "FAIL add\n" }) });
    expect(hosted({ exitCode: 3, signal: null })).toEqual({ kind: "tool-error", toolCallId: "call_1", errorText: "Command exited with code 3.\n\nFAIL add" });
    expect(hosted({ exitCode: null, signal: "SIGKILL" })).toEqual({ kind: "tool-error", toolCallId: "call_1", errorText: "Command was killed by SIGKILL.\n\nFAIL add" });
  });

  test("a command settled before it finished keeps its output so far, after the reason", () => {
    const settled = { sessionUpdate: "tool_call_update", ...shellFinal, status: "failed", rawOutput: { message: ENDED }, content: [{ type: "content", content: { type: "text", text: "hi\n" } }] };
    expect(normalize(update(settled))).toEqual({ kind: "tool-error", toolCallId: "call_1", errorText: `${ENDED}\n\nhi` });
    const noReason = { ...settled, rawOutput: {} };
    expect(normalize(update(noReason))).toEqual({ kind: "tool-error", toolCallId: "call_1", errorText: "Command did not finish.\n\nhi" });
  });

  test("a view or edit settled before it finished gives the reason", () => {
    for (const kind of ["read", "edit"]) {
      const event = normalize(update({ sessionUpdate: "tool_call_update", toolCallId: "call_9", kind, title: "x", rawInput: { path: "/w/a" }, status: "failed", rawOutput: { message: ENDED } }));
      expect(event).toEqual({ kind: "tool-error", toolCallId: "call_9", errorText: ENDED });
    }
  });

  test("only Copilot's own completion line is stripped and read as the exit code", () => {
    const final = (text: string, contents?: unknown[]) =>
      normalize(update({ sessionUpdate: "tool_call_update", ...shellFinal, status: "completed", content: [{ type: "content", content: { type: "text", text } }], rawOutput: { content: text, ...(contents ? { contents } : {}) } }));
    // No shell_exit entry: the completion line is the fallback.
    expect(final("boom\n<shellId: 4 completed with exit code 2>")).toEqual({ kind: "tool-error", toolCallId: "call_1", errorText: "Command exited with code 2.\n\nboom" });
    expect(final("progress\n<shellId: 4 running>")).toEqual({ kind: "tool-output", toolCallId: "call_1", outputJson: JSON.stringify({ stdout: "progress\n<shellId: 4 running>" }) });
    expect(final("the file says exit code 7>")).toMatchObject({ kind: "tool-output" });
    // A background start is the command's whole output.
    expect(final("<command started in detached background with shellId: 0>")).toEqual({
      kind: "tool-output",
      toolCallId: "call_1",
      outputJson: JSON.stringify({ stdout: "<command started in detached background with shellId: 0>" }),
    });
  });

  test("reading a background command's output shows Copilot's whole text, exit line included", () => {
    // Recorded on 1.0.129: read_bash is a `read` without a path. An error row would hide all but the tooltip's last lines.
    const text = "Output:\nbg-done\n<detached command with shellId: 0 completed with exit code 3>";
    const readShell = { toolCallId: "call_7", title: "Reading shell output", kind: "read", rawInput: { shellId: "0", delay: 10 } };
    expect(normalize(update({ sessionUpdate: "tool_call", ...readShell, status: "pending" }))).toMatchObject({ toolName: "Reading shell output" });
    const event = normalize(
      update({ sessionUpdate: "tool_call_update", ...readShell, status: "completed", content: [{ type: "content", content: { type: "text", text } }], rawOutput: { content: text, contents: [{ type: "shell_exit", shellId: "0", exitCode: 3 }] } })
    );
    expect(event).toEqual({ kind: "tool-output", toolCallId: "call_7", outputJson: JSON.stringify(text) });
  });

  test("a call without a command stays a titled row", () => {
    expect(normalize(update({ sessionUpdate: "tool_call", ...shell, status: "pending" }))).toMatchObject({ toolName: shell.title, inputJson: "{}" });
  });

  test("a file view is a Read row with its path and line range", () => {
    const view = { toolCallId: "call_5", title: "Viewing /w/lines.txt", kind: "read", locations: [{ path: "/w/lines.txt" }] };
    expect(normalize(update({ sessionUpdate: "tool_call", ...view, status: "pending", rawInput: { path: "/w/lines.txt", view_range: [2, 3] } }))).toEqual({
      kind: "tool-input",
      toolCallId: "call_5",
      toolName: "Read",
      inputJson: JSON.stringify({ file_path: "/w/lines.txt", offset: 2, limit: 2 }),
    });
    expect(normalize(update({ sessionUpdate: "tool_call", ...view, status: "pending", rawInput: { path: "/w/lines.txt", view_range: [2, -1] } }))).toMatchObject({
      inputJson: JSON.stringify({ file_path: "/w/lines.txt", offset: 2 }),
    });
  });

  test("a finished view shows the file's text verbatim, from its first line", () => {
    const view = { toolCallId: "call_5", title: "Viewing /w/t.tsv", kind: "read" };
    const read = (rawInput: Record<string, unknown>, rawOutput: Record<string, unknown>) =>
      normalize(update({ sessionUpdate: "tool_call_update", ...view, status: "completed", rawInput, rawOutput }));
    const diff = "\ndiff --git a/w/t.tsv b/w/t.tsv\n@@ -2,2 +2,2 @@\n";
    // Structured, so the viewer never strips TSV numbers as line numbers.
    expect(read({ path: "/w/t.tsv", view_range: [2, 3] }, { content: "1\tone\n2\ttwo", detailedContent: diff })).toEqual({
      kind: "tool-output",
      toolCallId: "call_5",
      outputJson: JSON.stringify({ file: { filePath: "/w/t.tsv", content: "1\tone\n2\ttwo", startLine: 2 } }),
    });
    expect(read({ path: "/w/t.tsv" }, { content: "a\n", detailedContent: diff })).toMatchObject({ outputJson: JSON.stringify({ file: { filePath: "/w/t.tsv", content: "a" } }) });
    // An empty file is still a read.
    expect(read({ path: "/w/t.tsv" }, { content: "", detailedContent: diff })).toMatchObject({ outputJson: JSON.stringify("") });
    // A blank last line inside a closed range is a line of the file.
    expect(read({ path: "/w/t.tsv", view_range: [1, 2] }, { content: "aaa\n", detailedContent: diff })).toMatchObject({
      outputJson: JSON.stringify({ file: { filePath: "/w/t.tsv", content: "aaa\n", startLine: 1 } }),
    });
  });

  test("a view of an empty file or a blank line shows its lines, not Copilot's synthetic patch", () => {
    // Recorded by a reviewer on 1.0.129: Copilot sends the same patch as content and detailedContent.
    const view = (rawInput: Record<string, unknown>, patch: string) =>
      normalize(update({ sessionUpdate: "tool_call_update", toolCallId: "call_5", kind: "read", status: "completed", rawInput, rawOutput: { content: patch, detailedContent: patch } }));
    const empty = "\ndiff --git a/w/e.txt b/w/e.txt\nindex 0000000..0000000 100644\n--- a/w/e.txt\n+++ b/w/e.txt\n@@ -1,0 +1,0 @@\n";
    expect(view({ path: "/w/e.txt" }, empty)).toMatchObject({ outputJson: JSON.stringify("") });
    const blank = "\ndiff --git a/w/b.txt b/w/b.txt\nindex 0000000..0000000 100644\n--- a/w/b.txt\n+++ b/w/b.txt\n@@ -2,1 +2,1 @@\n \n";
    // One blank line is "", which the Read row titles "lines 2–2" from the input's offset.
    expect(view({ path: "/w/b.txt", view_range: [2, 2] }, blank)).toMatchObject({ outputJson: JSON.stringify("") });
  });

  test("a view the runner clipped shows only whole lines, no marker line, and the range it holds", () => {
    const view = (content: string, rawInput: Record<string, unknown> = { path: "/w/l.txt", view_range: [1, 170] }) =>
      normalize(update({ sessionUpdate: "tool_call_update", toolCallId: "call_5", kind: "read", status: "completed", rawInput, rawOutput: { content, detailedContent: "\ndiff --git a/w/l.txt b/w/l.txt\n" } }));
    // The runner keeps exactly the first 8,000 characters (apps/cli/src/agent/runtimes/acp/streaming.ts).
    const head = (text: string) => text.padEnd(8_000, "x");
    // Cut inside line 3, then just after line 2's newline.
    const l2 = `l1\n${"y".repeat(7_990)}\n`;
    expect(view(`${head(`${l2}l3`)}\n[4069 characters omitted]`)).toMatchObject({ outputJson: JSON.stringify({ file: { filePath: "/w/l.txt", content: l2.slice(0, -1), startLine: 1 } }) });
    const boundary = `l1\n${"y".repeat(7_996)}\n`;
    expect(view(`${boundary}\n[4069 characters omitted]`)).toMatchObject({ outputJson: JSON.stringify({ file: { filePath: "/w/l.txt", content: boundary.slice(0, -1), startLine: 1 } }) });
    // A whole-file view gets a start line, so its title shows the range it holds.
    expect(view(`${head(`${l2}l3`)}\n[1 characters omitted]`, { path: "/w/l.txt" })).toMatchObject({ outputJson: JSON.stringify({ file: { filePath: "/w/l.txt", content: l2.slice(0, -1), startLine: 1 } }) });
    // One line longer than the bound keeps its start rather than showing an empty file.
    expect(view(`${"z".repeat(8_000)}\n[1301 characters omitted]`, { path: "/w/l.txt" })).toMatchObject({ outputJson: JSON.stringify({ file: { filePath: "/w/l.txt", content: "z".repeat(8_000), startLine: 1 } }) });
  });

  test("a short file whose last line reads like the runner's marker is shown verbatim", () => {
    const content = "legitimate\n[5 characters omitted]";
    const event = normalize(update({ sessionUpdate: "tool_call_update", toolCallId: "call_5", kind: "read", status: "completed", rawInput: { path: "/w/m.txt" }, rawOutput: { content, detailedContent: "\ndiff --git a/w/m.txt b/w/m.txt\n" } }));
    expect(event).toMatchObject({ outputJson: JSON.stringify({ file: { filePath: "/w/m.txt", content } }) });
  });

  test("a closed range that stops short at the end of the file drops the file's last newline", () => {
    // Reviewer on 1.0.129: [1, 100] on "line1\nline2\n".
    const event = normalize(
      update({ sessionUpdate: "tool_call_update", toolCallId: "call_5", kind: "read", status: "completed", rawInput: { path: "/w/eof.txt", view_range: [1, 100] }, rawOutput: { content: "line1\nline2\n", detailedContent: "\ndiff --git a/w/eof.txt b/w/eof.txt\n" } })
    );
    expect(event).toMatchObject({ outputJson: JSON.stringify({ file: { filePath: "/w/eof.txt", content: "line1\nline2", startLine: 1 } }) });
  });

  test("a view Copilot refused is an error with its notice, not file text", () => {
    const notice = "File too large to read at once (21.0 KB). Use view_range to read a portion of the file.";
    const event = normalize(
      update({ sessionUpdate: "tool_call_update", toolCallId: "call_8", title: "Viewing /w/big.txt", kind: "read", status: "completed", rawInput: { path: "/w/big.txt" }, rawOutput: { content: notice, detailedContent: notice } })
    );
    expect(event).toEqual({ kind: "tool-error", toolCallId: "call_8", errorText: notice });
  });

  test("a file search is a titled row, not a Read", () => {
    const glob = { sessionUpdate: "tool_call", toolCallId: "call_6", title: "Finding files matching *.js", kind: "read", status: "pending", rawInput: { pattern: "*.js", paths: "/w" } };
    expect(normalize(update(glob))).toMatchObject({ toolName: "Finding files matching *.js" });
  });

  test("an edit is an Apply changes row with one diff per file from Copilot's patch", () => {
    const patch = "*** Begin Patch\n*** Update File: lines.txt\n@@\n-two\n+TWO\n*** Delete File: gone.txt\n*** End Patch\n";
    const edit = { toolCallId: "custom_1", title: "apply_patch", kind: "edit", rawInput: patch };
    expect(normalize(update({ sessionUpdate: "tool_call", ...edit, status: "pending" }))).toEqual({
      kind: "tool-input",
      toolCallId: "custom_1",
      toolName: "Apply changes",
      // The files are known before the edit is; their diffs aren't.
      inputJson: JSON.stringify({ changes: [{ path: "lines.txt", diff: "" }, { path: "gone.txt", diff: "" }] }),
    });
    const started = (call: Record<string, unknown>) => normalize(update({ sessionUpdate: "tool_call", toolCallId: "c", title: "Write", kind: "edit", status: "pending", ...call }));
    for (const call of [{ rawInput: { path: "/w/a.md" } }, { rawInput: { fileName: "/w/a.md" } }, { locations: [{ path: "/w/a.md" }] }]) {
      expect(started(call)).toMatchObject({ inputJson: JSON.stringify({ changes: [{ path: "/w/a.md", diff: "" }] }) });
    }
    // The runner's bound cut the patch before its second file.
    const locations = [{ path: "/w/lines.txt" }, { path: "/w/gone.txt" }];
    expect(started({ rawInput: "*** Begin Patch\n*** Update File: lines.txt\n@@\n-tw\n[9000 characters omitted]", locations })).toMatchObject({
      inputJson: JSON.stringify({ changes: [{ path: "/w/lines.txt", diff: "" }, { path: "/w/gone.txt", diff: "" }] }),
    });
    const partialHeader = "*** Delete File: gon";
    const clipped = patch.slice(0, patch.indexOf("*** Delete")).padEnd(7999 - partialHeader.length, "x") + "\n" + partialHeader + "\n[40 characters omitted]";
    expect(started({ rawInput: clipped, locations })).toMatchObject({
      inputJson: JSON.stringify({ changes: [{ path: "/w/lines.txt", diff: "" }, { path: "/w/gone.txt", diff: "" }] }),
    });
    expect(started({})).toMatchObject({ inputJson: JSON.stringify({ changes: [] }) });
    const detailedContent =
      "\ndiff --git a/w/lines.txt b/w/lines.txt\nindex 0000000..0000000 100644\n--- a/w/lines.txt\n+++ b/w/lines.txt\n@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n \n\n\n" +
      "diff --git a/w/gone.txt b/dev/null\nindex 0000000..0000000 100644\n--- a/w/gone.txt\n+++ b/dev/null\ncopilot:whole-file-v1\n@@ -1,1 +0,0 @@\n-x\n\n";
    const event = normalize(
      update({
        sessionUpdate: "tool_call_update",
        ...edit,
        status: "completed",
        content: [
          { type: "diff", path: "/w/lines.txt", oldText: "one\ntwo\n", newText: "one\nTWO\n" },
          { type: "diff", path: "/w/gone.txt", oldText: "x\n", newText: "" },
          { type: "diff", path: "/w/other.txt", oldText: "a", newText: "b" },
        ],
        rawOutput: { content: "Modified 2 file(s)", detailedContent },
      })
    );
    // A file without its own diff in the patch is named with no diff; none is rebuilt from the whole-file texts.
    expect(event).toEqual({
      kind: "tool-output",
      toolCallId: "custom_1",
      outputJson: JSON.stringify({
        changes: [
          { path: "/w/lines.txt", diff: "@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n " },
          { path: "/w/gone.txt", diff: "@@ -1,1 +0,0 @@\n-x" },
          { path: "/w/other.txt", diff: "" },
        ],
      }),
    });
  });

  test("a file whose diff the length bound cut short is named with no diff", () => {
    // The runner keeps a patch's head: the second file's hunk ends at the marker.
    const detailedContent =
      "\ndiff --git a/w/a.txt b/w/a.txt\n--- a/w/a.txt\n+++ b/w/a.txt\n@@ -1,1 +1,1 @@\n-a\n+A\n\n\n" +
      "diff --git a/w/big.txt b/w/big.txt\n--- a/dev/null\n+++ b/w/big.txt\n@@ -0,0 +1,300 @@\n+line 1\n+li\n[9000 characters omitted]";
    const event = normalize(
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "custom_2",
        kind: "edit",
        status: "completed",
        content: [
          { type: "diff", path: "/w/a.txt", oldText: "a\n", newText: "A\n" },
          { type: "diff", path: "/w/big.txt", oldText: "", newText: "line 1\n" },
        ],
        rawOutput: { content: "Modified 2 file(s)", detailedContent },
      })
    );
    expect(event).toMatchObject({ outputJson: JSON.stringify({ changes: [{ path: "/w/a.txt", diff: "@@ -1,1 +1,1 @@\n-a\n+A" }, { path: "/w/big.txt", diff: "" }] }) });
  });

  test("a file's diff is the section whose header names exactly that path", () => {
    const section = (path: string, line: string) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,1 +1,1 @@\n-${line}\n+${line}!\n`;
    const blocks = [
      { type: "diff", path: "/w/file copy", oldText: "c", newText: "c!" },
      { type: "diff", path: "/w/file", oldText: "f", newText: "f!" },
    ];
    for (const order of [["w/file copy", "w/file"], ["w/file", "w/file copy"]]) {
      const detailedContent = "\n" + order.map((path) => section(path, path === "w/file" ? "f" : "c")).join("\n");
      const event = normalize(update({ sessionUpdate: "tool_call_update", toolCallId: "custom_3", kind: "edit", status: "completed", content: blocks, rawOutput: { detailedContent } }));
      expect(event).toMatchObject({
        outputJson: JSON.stringify({ changes: [{ path: "/w/file copy", diff: "@@ -1,1 +1,1 @@\n-c\n+c!" }, { path: "/w/file", diff: "@@ -1,1 +1,1 @@\n-f\n+f!" }] }),
      });
    }
  });

  test("a renamed file shows its diff as a move", () => {
    // Recorded by a reviewer on 1.0.129 (`*** Move to:`): the block names the destination.
    const detailedContent = "\ndiff --git a/w/original.txt b/w/moved.txt\nindex 0000000..0000000 100644\n--- a/w/original.txt\n+++ b/w/moved.txt\n@@ -1,1 +1,1 @@\n-hello\n+hi\n";
    const event = normalize(
      update({ sessionUpdate: "tool_call_update", toolCallId: "custom_4", kind: "edit", status: "completed", content: [{ type: "diff", path: "/w/moved.txt", oldText: "hello\n", newText: "hi\n" }], rawOutput: { detailedContent } })
    );
    // The nested `kind` form the Apply changes parser reads a move from.
    expect(event).toMatchObject({ outputJson: JSON.stringify({ changes: [{ path: "/w/original.txt", kind: { type: "update", move_path: "/w/moved.txt" }, diff: "@@ -1,1 +1,1 @@\n-hello\n+hi" }] }) });
    const output = JSON.parse((event as { outputJson: string }).outputJson) as unknown;
    const part = parseApplyChangesToolPart({ type: "dynamic-tool", toolName: "Apply changes", toolCallId: "custom_4", state: "output-available", input: { changes: [] }, output });
    expect(part?.changes[0]).toMatchObject({ path: "/w/original.txt", movePath: "/w/moved.txt" });
    expect(buildApplyChangePatch(part!.changes[0]!)).toContain("+++ b//w/moved.txt");
  });

  test("a complete hunk whose lines read like a clip marker keeps its diff", () => {
    const detailedContent = "\ndiff --git a/w/m.txt b/w/m.txt\n--- a/w/m.txt\n+++ b/w/m.txt\n@@ -1,1 +1,1 @@\n-old\n+[5 characters omitted]\n";
    const event = normalize(
      update({ sessionUpdate: "tool_call_update", toolCallId: "custom_5", kind: "edit", status: "completed", content: [{ type: "diff", path: "/w/m.txt", oldText: "old", newText: "x" }], rawOutput: { detailedContent } })
    );
    expect(event).toMatchObject({ outputJson: JSON.stringify({ changes: [{ path: "/w/m.txt", diff: "@@ -1,1 +1,1 @@\n-old\n+[5 characters omitted]" }] }) });
  });

  test("a patch Copilot truncated lists every file its summary names, without a cut diff", () => {
    // Recorded by a reviewer on 1.0.129: seven files changed, one diff block, a cut patch.
    const paths = [1, 2, 3, 4, 5, 6, 7].map((n) => `/w/g${n}.txt`);
    const detailedContent = "\ndiff --git a/w/g1.txt b/w/g1.txt\n--- a/w/g1.txt\n+++ b/w/g1.txt\n@@ -1,3 +1,3 @@\n-a\n+b\n xxxx\n[Truncated: the full output was saved to /tmp/copilot-out.txt]";
    const event = normalize(
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "custom_6",
        kind: "edit",
        status: "completed",
        content: [{ type: "diff", path: paths[0], oldText: "a\n", newText: "b\n" }],
        rawOutput: { content: `Modified 7 file(s): ${paths.join(", ")}`, detailedContent },
      })
    );
    expect(event).toMatchObject({ outputJson: JSON.stringify({ changes: paths.map((path) => ({ path, diff: "" })) }) });
  });

  test("Copilot's summary adds no path when the blocks cover its count, or when its list is ambiguous", () => {
    const section = (rel: string) => `diff --git a/${rel} b/${rel}\n--- a/${rel}\n+++ b/${rel}\n@@ -1,1 +1,1 @@\n-a\n+b\n`;
    const edit = (paths: string[], summary: string, sectionPaths = paths) =>
      normalize(
        update({
          sessionUpdate: "tool_call_update",
          toolCallId: "custom_7",
          kind: "edit",
          status: "completed",
          content: paths.map((path) => ({ type: "diff", path, oldText: "a", newText: "b" })),
          rawOutput: { content: summary, detailedContent: "\n" + sectionPaths.map((path) => section(path.slice(1))).join("\n") },
        })
      );
    const paths = (event: unknown) => (JSON.parse((event as { outputJson: string }).outputJson) as { changes: Array<{ path: string }> }).changes.map((change) => change.path);
    // Reviewer on 1.0.129: a file named "a, b.txt".
    expect(paths(edit(["/w/a, b.txt", "/w/c.txt"], "Modified 2 file(s): /w/a, b.txt, /w/c.txt"))).toEqual(["/w/a, b.txt", "/w/c.txt"]);
    // One block for two declared files, and a list that splits into three: no path is guessed.
    expect(paths(edit(["/w/x.txt"], "Modified 2 file(s): /w/x.txt, /w/y, z.txt"))).toEqual(["/w/x.txt"]);
  });

  test("a denied edit says why", () => {
    const event = normalize(
      update({ sessionUpdate: "tool_call_update", toolCallId: "custom_1", title: "apply_patch", kind: "edit", status: "failed", rawOutput: { message: "The user rejected this tool call." } })
    );
    expect(event).toEqual({ kind: "tool-error", toolCallId: "custom_1", errorText: "The user rejected this tool call." });
  });

  test("a finished read without content blocks shows rawOutput.content, not its synthetic diff", () => {
    const event = normalize(
      update({ sessionUpdate: "tool_call_update", toolCallId: "call_3", status: "completed", rawOutput: { content: "1. one", detailedContent: "diff --git a/a.txt b/a.txt\n+one" } })
    );
    expect(event).toEqual({ kind: "tool-output", toolCallId: "call_3", outputJson: JSON.stringify("1. one") });
    const empty = normalize(update({ sessionUpdate: "tool_call_update", toolCallId: "call_4", status: "completed", rawOutput: { content: "", detailedContent: "diff --git a/b.txt b/b.txt" } }));
    expect(empty).toEqual({ kind: "tool-output", toolCallId: "call_4", outputJson: JSON.stringify("") });
  });

  test("a denied call says why", () => {
    const event = normalize(
      update({ sessionUpdate: "tool_call_update", toolCallId: "call_2", status: "failed", rawOutput: { message: "The user rejected this tool call.", code: "rejected" } })
    );
    expect(event).toEqual({ kind: "tool-error", toolCallId: "call_2", errorText: "The user rejected this tool call." });
  });

  test("uses the shared ACP text, delta and continuation handling", () => {
    const delta = update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" }, messageId: "m-1" });
    expect(normalize(delta)).toEqual({ kind: "text-delta", text: "hi" });
    expect(isEphemeralCliChunk({ cliType: "github-copilot", chunk: delta })).toBe(true);
    expect(normalize({ type: "convoy/acp_text", data: JSON.stringify({ sessionId: "s-1", text: "hi" }) })).toEqual({ kind: "text", text: "hi" });
    const session = { type: "convoy/acp_session", data: JSON.stringify({ sessionId: "s-1", agentVersion: "1.0.129" }) };
    expect(getContinuationIdFromIncomingChunks({ cliType: "github-copilot", chunks: [session] })).toBe("s-1");
  });
});
