import { describe, expect, it } from "vitest";
import { MAX_TOOL_STRING_CHARS } from "../acp/streaming.js";
import { compactToolUpdate } from "./streaming.js";

describe("compactToolUpdate", () => {
  it("marks a clipped string so a partial file or command never reads as whole", () => {
    const content = "IMPORTANT HEADER\n" + "x".repeat(8_000);
    const compacted = compactToolUpdate({ sessionUpdate: "tool_call", rawInput: { Content: content, Path: "/w/a.txt" } });
    const kept = (compacted.rawInput as { Content: string; Path: string }).Content;
    expect(kept.startsWith("[17 characters omitted]\n")).toBe(true);
    expect(kept.endsWith("x".repeat(100))).toBe(true);
    expect(kept.length).toBeLessThanOrEqual(MAX_TOOL_STRING_CHARS + 40);
    expect((compacted.rawInput as { Path: string }).Path).toBe("/w/a.txt");
  });
});
