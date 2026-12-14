import { describe, expect, test } from "vitest";
import { getPlanModeToggleTarget, getSteppedCliEffort } from "./types";

describe("thread-types helpers", () => {
  test("toggles between agent and plan when plan mode is supported", () => {
    expect(getPlanModeToggleTarget("claude-code", "agent")).toBe("plan");
    expect(getPlanModeToggleTarget("claude-code", "plan")).toBe("agent");
    expect(getPlanModeToggleTarget("claude-code", undefined)).toBe("plan");
    expect(getPlanModeToggleTarget("codex", "agent")).toBe("plan");
    expect(getPlanModeToggleTarget("codex", "plan")).toBe("agent");
  });

  test("returns undefined for plan toggle when plan mode is unsupported", () => {
    expect(getPlanModeToggleTarget("other", "agent")).toBeUndefined();
  });

  test("steps effort one level within the runtime's catalog, stopping at the ends", () => {
    const claude = { cliType: "claude-code" as const, cliModel: undefined };
    expect(getSteppedCliEffort({ ...claude, cliEffort: "medium" }, 1)).toBe("high");
    expect(getSteppedCliEffort({ ...claude, cliEffort: "medium" }, -1)).toBe("low");
    expect(getSteppedCliEffort({ ...claude, cliEffort: undefined }, 1)).toBe("low");
    expect(getSteppedCliEffort({ ...claude, cliEffort: undefined }, -1)).toBeUndefined();
    expect(getSteppedCliEffort({ ...claude, cliEffort: "ultracode" }, 1)).toBeUndefined();
  });

  test("steps within the selected model's efforts", () => {
    expect(getSteppedCliEffort({ cliType: "codex", cliModel: "gpt-6.3-astra", cliEffort: "xhigh" }, 1)).toBe("max");
    expect(getSteppedCliEffort({ cliType: "codex", cliModel: undefined, cliEffort: "xhigh" }, 1)).toBeUndefined();
  });

  test("returns undefined for runtimes without efforts", () => {
    expect(getSteppedCliEffort({ cliType: "other", cliModel: undefined, cliEffort: undefined }, 1)).toBeUndefined();
  });
});
