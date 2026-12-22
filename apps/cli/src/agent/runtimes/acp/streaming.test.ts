import { describe, expect, it } from "vitest";
import { acpChunkStreamPolicy as policy, boundToolUpdate, MAX_TOOL_STRING_CHARS } from "./streaming.js";

const delta = (sessionUpdate: string, text: string) => ({
  type: "session/update",
  data: JSON.stringify({ sessionId: "s-1", update: { sessionUpdate, content: { type: "text", text } } }),
});

describe("acpChunkStreamPolicy", () => {
  it("defers and merges message chunks of one kind only", () => {
    const merged = policy.coalesce(delta("agent_message_chunk", "Hel"), delta("agent_message_chunk", "lo"));
    expect(merged && policy.text(merged)).toBe("Hello");
    expect(policy.coalesce(delta("agent_message_chunk", "a"), delta("agent_thought_chunk", "b"))).toBeNull();
    expect(policy.isDeferrable({ type: "session/update", data: JSON.stringify({ update: { sessionUpdate: "tool_call" } }) })).toBe(false);
    expect(policy.text(policy.withText(delta("agent_thought_chunk", "x"), "y"))).toBe("y");
  });
});

describe("boundToolUpdate", () => {
  const long = "a".repeat(MAX_TOOL_STRING_CHARS) + "tail";
  it("keeps a command's last characters, its newest output", () => {
    expect(boundToolUpdate({ kind: "execute", rawOutput: { content: long } })).toEqual({ kind: "execute", rawOutput: { content: `[4 characters omitted]\n${long.slice(4)}` } });
  });

  it("keeps the head of any other tool's strings, so a patch keeps its headers and a view its first line", () => {
    for (const kind of ["read", "edit", undefined]) {
      expect(boundToolUpdate({ kind, rawOutput: { detailedContent: long } })).toEqual({ kind, rawOutput: { detailedContent: `${"a".repeat(MAX_TOOL_STRING_CHARS)}\n[4 characters omitted]` } });
    }
  });
});
