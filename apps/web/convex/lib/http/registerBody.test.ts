import { describe, expect, test } from "vitest";
import { MIN_SUPPORTED_CLI_VERSION, checkMinSupportedCliVersion, parseRegisterAvailableClis, validateRegisterScalars } from "./registerBody";

async function errorBody(response: Response) {
  return (await response.json()) as {
    error: string;
    code: string;
    minVersion: string;
  };
}

// No other test covers the scalars; http.test.ts covers the route around them (CR OS-3415 round 1 #11).
test("a registration says it has one folder only with exactly one path", () => {
  const accepts = (paths?: { path: string }[], oneFolder = true) => validateRegisterScalars({ instanceId: "i", projectId: "p", oneFolder, paths }).success;
  expect([accepts([{ path: "/a" }]), accepts([{ path: "/a" }, { path: "/b" }], false)]).toEqual([true, true]);
  expect([accepts(), accepts([]), accepts([{ path: "/a" }, { path: "/b" }])]).toEqual([false, false, false]);
});

describe("checkMinSupportedCliVersion", () => {
  // Older CLIs heartbeat over the HTTP route that OS-2627 removed; the minimum keeps them out at register.
  test("the minimum admits the first CLI that heartbeats over WebSocket and nothing older", () => {
    expect(checkMinSupportedCliVersion("0.183.0", MIN_SUPPORTED_CLI_VERSION).success).toBe(true);
    expect(checkMinSupportedCliVersion("0.182.9", MIN_SUPPORTED_CLI_VERSION).success).toBe(false);
  });

  test("passes when version equals the minimum", () => {
    expect(checkMinSupportedCliVersion("0.50.0", "0.50.0").success).toBe(true);
  });

  test("passes when version is newer than the minimum", () => {
    expect(checkMinSupportedCliVersion("0.50.1", "0.50.0").success).toBe(true);
    expect(checkMinSupportedCliVersion("0.51.0", "0.50.9").success).toBe(true);
    expect(checkMinSupportedCliVersion("1.0.0", "0.99.99").success).toBe(true);
  });

  test("rejects an older version with 426 and CLI_UPDATE_REQUIRED", async () => {
    const result = checkMinSupportedCliVersion("0.49.9", "0.50.0");
    if (result.success) throw new Error("expected rejection");
    expect(result.response.status).toBe(426);
    const body = await errorBody(result.response);
    expect(body.code).toBe("CLI_UPDATE_REQUIRED");
    expect(body.minVersion).toBe("0.50.0");
    expect(body.error).toContain("0.49.9");
    expect(body.error).toContain("0.50.0");
    expect(body.error).toContain("npm install -g @useconvoy/cli@latest");
  });

  test("compares segments numerically, not lexicographically", () => {
    expect(checkMinSupportedCliVersion("0.100.0", "0.50.0").success).toBe(true);
  });

  test("treats a missing version as 0.0.0", () => {
    expect(checkMinSupportedCliVersion(undefined, "0.0.0").success).toBe(true);
    expect(checkMinSupportedCliVersion(undefined, "0.50.0").success).toBe(false);
  });

  test("treats a malformed version as 0.0.0", () => {
    expect(checkMinSupportedCliVersion("dev", "0.50.0").success).toBe(false);
  });

  test("ignores prerelease suffixes", () => {
    expect(checkMinSupportedCliVersion("0.50.0-beta.1", "0.50.0").success).toBe(
      true
    );
  });
});

describe("parseRegisterAvailableClis", () => {
  const advertised = [
    { type: "codex", version: "0.142.0" },
    { type: "antigravity", version: "1.5.13" },
  ];
  const types = (appVersion: string | undefined) => {
    const parsed = parseRegisterAvailableClis(advertised, appVersion);
    return parsed.success ? parsed.value?.map((cli) => cli.type) : parsed;
  };

  test("drops a runtime the connecting CLI is too old to run safely", () => {
    // 0.151.0 ignores Ask to approve and would run it with permissions skipped (OS-2469).
    expect(types("0.151.0")).toEqual(["codex"]);
    expect(types(undefined)).toEqual(["codex"]);
    // 0.152.x ignores the selected model and thinking level (OS-2470).
    expect(types("0.152.1")).toEqual(["codex"]);
    // 0.153.x wraps agy's slash commands in the run envelope, so they would reach agy as prose (OS-2471).
    expect(types("0.153.0")).toEqual(["codex"]);
    expect(types("0.154.0")).toEqual(["codex", "antigravity"]);
  });
});

describe("runtime login (OS-2654)", () => {
  test("keeps a logged-out Claude Code or Codex and drops other login values", () => {
    const parsed = parseRegisterAvailableClis([
      { type: "claude-code", version: "2.1.52", login: "signed-out" },
      { type: "codex", version: "0.150.0", login: "signed-out" },
      { type: "codex", version: "0.150.0", login: "maybe" },
    ], "0.192.0");
    expect(parsed.success && parsed.value).toEqual([
      { type: "claude-code", version: "2.1.52", login: "signed-out" },
      { type: "codex", version: "0.150.0", login: "signed-out" },
      { type: "codex", version: "0.150.0" },
    ]);
  });
});
