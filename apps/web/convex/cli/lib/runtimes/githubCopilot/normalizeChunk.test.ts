import { describe, expect, test } from "vitest";
import { getContinuationIdFromIncomingChunks, isEphemeralCliChunk, normalizeCliChunk } from "../registry";

// Shapes recorded from Copilot CLI 1.0.129 over ACP (docs/specs/cli-acp-runtime.md#github-copilot).
const update = (u: Record<string, unknown>) => ({
  type: "session/update",
  data: JSON.stringify({ sessionId: "s-1", update: u }),
});
const normalize = (chunk: { type: string; data: string }) => normalizeCliChunk({ cliType: "github-copilot", chunk });
const shell = { toolCallId: "call_1", title: "printf hi > a.txt && cat a.txt", kind: "execute" };

describe("Copilot chunk normalization", () => {
  test("a tool call is a titled row with its raw input", () => {
    expect(normalize(update({ sessionUpdate: "tool_call", ...shell, status: "pending", rawInput: { command: "printf hi > a.txt && cat a.txt" } }))).toEqual({
      kind: "tool-input",
      toolCallId: "call_1",
      toolName: "printf hi > a.txt && cat a.txt",
      inputJson: JSON.stringify({ command: "printf hi > a.txt && cat a.txt" }),
    });
  });

  test("a finished call shows its text content, not the copies in rawOutput", () => {
    const text = "hi\n<shellId: 0 completed with exit code 0>";
    const event = normalize(
      update({
        sessionUpdate: "tool_call_update",
        ...shell,
        status: "completed",
        content: [{ type: "content", content: { type: "text", text } }],
        rawOutput: { content: text, detailedContent: text, contents: [{ type: "shell_exit", exitCode: 0 }] },
      })
    );
    expect(event).toEqual({ kind: "tool-output", toolCallId: "call_1", outputJson: JSON.stringify(text) });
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
