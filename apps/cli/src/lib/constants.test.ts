import { describe, expect, it, vi } from "vitest";
import { threadAttributionArgs } from "./constants.js";

// No other test covers lib/constants.ts.
describe("threadAttributionArgs", () => {
  // docs/specs/agent-attribution.md#how-a-write-carries-it
  it("sends the thread context only from inside a thread run", () => {
    expect(threadAttributionArgs()).toEqual({});
    vi.stubEnv("CONVOY_THREAD_CONTEXT", "  ");
    expect(threadAttributionArgs()).toEqual({});
    vi.stubEnv("CONVOY_THREAD_CONTEXT", " signed.context ");
    expect(threadAttributionArgs()).toEqual({ attributionToken: "signed.context" });
  });
});
