import { describe, expect, it } from "vitest";
import { formatProfileConnectionStatus, formatRuntimeDetail } from "./profile-details";

describe("formatProfileConnectionStatus", () => {
  it("reads a sleeping project, which is online without a session, as connected (OS-3356)", () => {
    const now = Date.now();
    const sleeping = { isOnline: true, isSleeping: true, lastConnectedAt: now - 120_000 };
    expect(formatProfileConnectionStatus(sleeping)).toBe("Connected now");
    expect(formatProfileConnectionStatus({ isOnline: true, sessionStartedAt: now - 120_000 })).toBe("Connected 2 minutes ago");
    expect(formatProfileConnectionStatus({ isOnline: false, lastConnectedAt: now - 120_000 })).toBe("Last seen 2 minutes ago");
  });
});

describe("formatRuntimeDetail", () => {
  it("names a managed Gemini key on Antigravity without a model count (OS-2476)", () => {
    expect(formatRuntimeDetail({ type: "antigravity", version: "1.5.14", provider: "gemini", modelCount: 8 })).toBe("1.5.14 · Gemini API key");
  });
  it("names an Anthropic API key on Claude Code instead of Claude.ai (OS-2807)", () => {
    expect(formatRuntimeDetail({ type: "claude-code", version: "2.1.325", provider: "anthropic", auth: "api-key" })).toBe("2.1.325 · Anthropic API key");
    expect(formatRuntimeDetail({ type: "claude-code", version: "2.1.325", provider: "anthropic" })).toBe("2.1.325 · Claude.ai");
  });
  it("keeps other runtimes' model counts", () => {
    expect(formatRuntimeDetail({ type: "opencode", version: "1.19.5", modelCount: 150 })).toBe("1.19.5 · 150 models");
  });
});
