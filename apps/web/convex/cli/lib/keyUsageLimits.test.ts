import { describe, expect, test } from "vitest";
import type { CliKeyUsageLimit } from "../../lib/contracts/validators";
import { clearKeyUsageLimits, findKeyUsageLimit, recordKeyUsageLimit } from "./keyUsageLimits";
import { MAX_SCHEDULE_HORIZON_MS } from "./constants";

// Spec: docs/specs/cli-provider-keys.md#known-usage-limits-os-2974
const NOW = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;
const claude = (cliModel?: string) => ({ cliType: "claude-code" as const, cliModel });

describe("recordKeyUsageLimit", () => {
  test("a model value that is missing (a batch's newest message had none) records nothing", () => {
    expect(recordKeyUsageLimit([], claude(), { reason: "usageLimit", scope: "account" }, NOW)).toBeUndefined();
  });

  test("a reset already past records nothing: that limit is over", () => {
    expect(recordKeyUsageLimit([], claude("opus-5-5@work"), { reason: "usageLimit", limitResetsAt: NOW - 1, scope: "account" }, NOW)).toBeUndefined();
  });

  test("the warning takes the reset of the window `scope` names; the continuation's latest reset is ignored", () => {
    const codex = { cliType: "codex" as const, cliModel: "gpt-6-sol" };
    const record = (failure: Parameters<typeof recordKeyUsageLimit>[2]) => recordKeyUsageLimit([], codex, failure, NOW)?.[0];
    expect(record({ reason: "usageLimit", resetsAt: NOW + 72 * HOUR, limitResetsAt: NOW + HOUR, scope: "account" }))
      .toEqual({ cliType: "codex", resetsAt: NOW + HOUR, recordedAt: NOW });
    // A model window the CLI could not link has no reset.
    expect(record({ reason: "usageLimit", resetsAt: NOW + 72 * HOUR, scope: "model" }))
      .toEqual({ cliType: "codex", model: "gpt-6-sol", recordedAt: NOW });
    // An older CLI sends no scope; its `resetsAt` may be another window's, so the warning has none.
    expect(record({ reason: "usageLimit", resetsAt: NOW + 2 * HOUR }))
      .toEqual({ cliType: "codex", model: "gpt-6-sol", recordedAt: NOW });
  });

  test("a rerouted run or the `default` slot records no model-only limit, but an account-wide one", () => {
    const rerouted = { cliType: "codex" as const, cliModel: "gpt-6-sol", rerouted: true };
    expect(recordKeyUsageLimit([], rerouted, { reason: "usageLimit", scope: "model" }, NOW)).toBeUndefined();
    expect(recordKeyUsageLimit([], claude("default@work"), { reason: "usageLimit", scope: "model" }, NOW)).toBeUndefined();
    expect(recordKeyUsageLimit([], rerouted, { reason: "usageLimit", scope: "account" }, NOW)).toEqual([{ cliType: "codex", recordedAt: NOW }]);
  });

  test("a beyond-horizon reset counts as none: the entry lapses an hour after it was seen", () => {
    for (const resetsAt of [NOW + MAX_SCHEDULE_HORIZON_MS + 1]) {
      const [entry] = recordKeyUsageLimit([], claude("opus-5-5@work"), { reason: "usageLimit", limitResetsAt: resetsAt, scope: "account" }, NOW)!;
      expect(entry).toEqual({ cliType: "claude-code", key: "work", recordedAt: NOW });
      expect(findKeyUsageLimit([entry!], { cliType: "claude-code", key: "work", model: "opus-5-5" }, NOW + HOUR - 1)).toBe(entry);
      expect(findKeyUsageLimit([entry!], { cliType: "claude-code", key: "work", model: "opus-5-5" }, NOW + HOUR)).toBeUndefined();
    }
  });

  test("a newer failure without a reset keeps the known future reset it replaces", () => {
    const known: CliKeyUsageLimit = { cliType: "claude-code", key: "work", resetsAt: NOW + 3 * HOUR, recordedAt: NOW - HOUR };
    expect(recordKeyUsageLimit([known], claude("opus-5-5@work"), { reason: "usageLimit", scope: "account" }, NOW))
      .toEqual([{ ...known, recordedAt: NOW }]);
  });

  test("a failure reported late keeps the later of two live resets for the scope", () => {
    const later: CliKeyUsageLimit = { cliType: "claude-code", key: "work", resetsAt: NOW + 72 * HOUR, recordedAt: NOW - 2000 };
    expect(recordKeyUsageLimit([later], claude("opus-5-5@work"), { reason: "usageLimit", limitResetsAt: NOW + 2 * HOUR, scope: "account" }, NOW))
      .toEqual([{ ...later, recordedAt: NOW }]);
    const earlier: CliKeyUsageLimit = { ...later, resetsAt: NOW + 2 * HOUR };
    expect(recordKeyUsageLimit([earlier], claude("opus-5-5@work"), { reason: "usageLimit", limitResetsAt: NOW + 72 * HOUR, scope: "account" }, NOW))
      .toEqual([{ ...earlier, resetsAt: NOW + 72 * HOUR, recordedAt: NOW }]);
  });

  test("keeps the 16 newest entries", () => {
    let limits: CliKeyUsageLimit[] = [];
    for (let index = 0; index < 17; index++) {
      limits = recordKeyUsageLimit(limits, claude(`opus-5-5@k${index}`), { reason: "usageLimit", scope: "account" }, NOW)!;
    }
    expect(limits.map((limit) => limit.key)).toEqual(Array.from({ length: 16 }, (_, index) => `k${index + 1}`));
  });
});

describe("findKeyUsageLimit", () => {
  test("returns the longest-lasting live match, whatever the write order", () => {
    const account: CliKeyUsageLimit = { cliType: "claude-code", key: "work", resetsAt: NOW + 2 * HOUR, recordedAt: NOW };
    const opus: CliKeyUsageLimit = { cliType: "claude-code", key: "work", model: "opus-5-5", resetsAt: NOW + 72 * HOUR, recordedAt: NOW };
    for (const limits of [[account, opus], [opus, account]]) {
      expect(findKeyUsageLimit(limits, { cliType: "claude-code", key: "work", model: "opus-5-5" }, NOW)).toBe(opus);
      expect(findKeyUsageLimit(limits, { cliType: "claude-code", key: "work", model: "sonnet-5-5" }, NOW)).toBe(account);
    }
  });
});

describe("clearKeyUsageLimits", () => {
  test("a rerouted success clears the key's account-wide limit, not the requested model's", () => {
    const limits: CliKeyUsageLimit[] = [
      { cliType: "codex", recordedAt: NOW - 1000 },
      { cliType: "codex", model: "gpt-6-sol", recordedAt: NOW - 1000 },
    ];
    expect(clearKeyUsageLimits(limits, { cliType: "codex", cliModel: "gpt-6-sol", rerouted: true, startedAt: NOW }, NOW)).toEqual([limits[1]]);
  });

  test("a run with no model value clears nothing", () => {
    const limits: CliKeyUsageLimit[] = [{ cliType: "claude-code", recordedAt: NOW - 1000 }];
    expect(clearKeyUsageLimits(limits, { ...claude(), startedAt: NOW }, NOW)).toBeUndefined();
  });
});
