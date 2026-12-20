import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildProviderKeyEnv } from "../../../lib/config/provider-keys.js";
import { writeNodeCommand } from "../../../__tests__/test-helpers.js";
import { resolveExecutable } from "../../sdk/adapters/executable-resolution.js";
import { detectClaudeCode, detectProvider } from "./detect.js";

const { execFileMock } = vi.hoisted(() => ({
  execFileMock: vi.fn((_cmd: string, _args: string[], _options: unknown, callback: (error: null, result: { stdout: string }) => void) =>
    callback(null, { stdout: "2.1.0 (Claude Code)" })),
}));
vi.mock("child_process", () => ({ execFile: execFileMock }));

const MANTLE = "CLAUDE_CODE_USE_MANTLE";
const BEDROCK = "CLAUDE_CODE_USE_BEDROCK";
const BEDROCK_TOKEN = "AWS_BEARER_TOKEN_BEDROCK";

describe("detectProvider", () => {
  const original = {
    [MANTLE]: process.env[MANTLE],
    [BEDROCK]: process.env[BEDROCK],
    [BEDROCK_TOKEN]: process.env[BEDROCK_TOKEN],
  };

  beforeEach(() => {
    delete process.env[MANTLE];
    delete process.env[BEDROCK];
    delete process.env[BEDROCK_TOKEN];
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  test("classifies Mantle even when Bedrock flags are also set", () => {
    // Mantle rides on top of Bedrock, so both flags are present.
    process.env[MANTLE] = "1";
    process.env[BEDROCK] = "1";
    process.env[BEDROCK_TOKEN] = "token";
    expect(detectProvider(null)).toBe("mantle");
  });

  test("detects Mantle from settings env", () => {
    expect(detectProvider({ env: { [MANTLE]: "1" } })).toBe("mantle");
  });

  test("falls back to bedrock without the Mantle flag", () => {
    process.env[BEDROCK] = "1";
    expect(detectProvider(null)).toBe("bedrock");
  });

  test("defaults to anthropic", () => {
    expect(detectProvider(null)).toBe("anthropic");
  });

  test("detects bedrock from a token when no flag is set", () => {
    expect(detectProvider({ env: { [BEDROCK_TOKEN]: "token" } })).toBe(
      "bedrock"
    );
  });

  test("explicit settings opt-out beats a stored bedrock token", () => {
    // A kept-around Mantle/Bedrock token with USE_BEDROCK=0 means Claude Code
    // still talks to claude.ai — the provider must not read as bedrock.
    expect(
      detectProvider({
        env: { [BEDROCK]: "0", [MANTLE]: "0", [BEDROCK_TOKEN]: "token" },
      })
    ).toBe("anthropic");
  });

  test("explicit process opt-out beats a settings token", () => {
    process.env[BEDROCK] = "0";
    expect(detectProvider({ env: { [BEDROCK_TOKEN]: "token" } })).toBe(
      "anthropic"
    );
  });

  test("injected provider-key env wins over a settings opt-out", () => {
    // `convoy connect` re-sends this env through `--settings`, which
    // outranks the user settings file inside Claude Code.
    expect(detectProvider({ env: { [BEDROCK]: "0" } }, { [BEDROCK]: "1" })).toBe("bedrock");
  });

  test("a managed credential's env wins over process and settings env (OS-2108)", () => {
    process.env[BEDROCK] = "0";
    expect(detectProvider({ env: { [BEDROCK]: "0" } }, { [BEDROCK]: "1", [MANTLE]: "1" })).toBe("mantle");
  });

  test("an injected anthropic key forces claude.ai over a Bedrock machine", () => {
    // The `anthropic` provider key exists for exactly this case: settings
    // enable Mantle and a token is inherited, yet the run must be claude.ai.
    process.env[BEDROCK_TOKEN] = "token";
    expect(
      detectProvider({ env: { [BEDROCK]: "1", [MANTLE]: "1" } }, buildProviderKeyEnv({ provider: "anthropic" }))
    ).toBe("anthropic");
  });

  test("settings env wins over inherited process env", () => {
    // Devcontainer case: the host forwards opt-out flags, but Claude Code
    // applies the container's settings file on top of them and runs Mantle.
    process.env[BEDROCK] = "0";
    process.env[MANTLE] = "0";
    expect(
      detectProvider({ env: { [MANTLE]: "1", [BEDROCK_TOKEN]: "token" } })
    ).toBe("mantle");
  });

  test("explicit opt-out beats a bedrock default model", () => {
    expect(
      detectProvider({
        env: { [BEDROCK]: "0" },
        model: "us.anthropic.claude-sonnet-5",
      })
    ).toBe("anthropic");
  });
});

describe("detectClaudeCode", () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "convoy-detect-"));
    mkdirSync(join(home, ".claude"));
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ env: { [BEDROCK]: "1", [BEDROCK_TOKEN]: "machine" } }));
    vi.stubEnv("HOME", home);
    // A fixture, never the host's claude: the version probe runs what the resolver finds.
    vi.stubEnv("CONVOY_CLAUDE_EXECUTABLE", writeNodeCommand(home, "claude", "console.log('2.1.0 (Claude Code)')"));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  // The version probe found `claude` on PATH while launch honored the override and the npm shim's prefix.
  test("probes the version of the executable a run launches: the override, with its npm shim prefix (OS-2984)", async () => {
    const override = writeNodeCommand(home, "my-claude", "console.log('2.1.0 (Claude Code)')");
    vi.stubEnv("CONVOY_CLAUDE_EXECUTABLE", override);
    vi.stubEnv("PATH", "");
    const launched = await resolveExecutable("claude", { executablePath: override });
    await expect(detectClaudeCode()).resolves.toMatchObject({ version: "2.1.0" });
    expect(execFileMock).toHaveBeenLastCalledWith(launched.command, [...launched.args, "--version"], expect.objectContaining({ timeout: 10_000 }), expect.any(Function));
  });

  test("reports the profile key's provider over a Bedrock machine (OS-2705)", async () => {
    await expect(detectClaudeCode()).resolves.toMatchObject({ provider: "bedrock" });
    await expect(detectClaudeCode({ claudeProviderEnv: buildProviderKeyEnv({ provider: "anthropic" }) }))
      .resolves.toMatchObject({ provider: "anthropic" });
    await expect(detectClaudeCode({ claudeProviderEnv: buildProviderKeyEnv({ provider: "mantle", token: "t" }) }))
      .resolves.toMatchObject({ provider: "mantle" });
    // An API key reports its type apart from the provider, so the model catalog stays first-party (OS-2807).
    await expect(detectClaudeCode({ claudeProviderEnv: buildProviderKeyEnv({ provider: "anthropic-api", token: "t" }) }))
      .resolves.toMatchObject({ provider: "anthropic", auth: "api-key" });
    await expect(detectClaudeCode({ claudeAuth: { mode: "anthropic", secret: "t" } }))
      .resolves.toMatchObject({ provider: "anthropic", auth: "api-key" });
  });

  test("lists the other keys with their providers and no tokens, none under a managed credential (OS-2802)", async () => {
    const claudeKeyEnvs = {
      "work-bedrock": buildProviderKeyEnv({ provider: "bedrock", token: "secret-1" }),
      sub: buildProviderKeyEnv({ provider: "anthropic" }),
      api: buildProviderKeyEnv({ provider: "anthropic-api", token: "secret-2" }),
    };
    const detected = await detectClaudeCode({ claudeKeyEnvs });
    expect(detected?.keys).toEqual([
      { name: "work-bedrock", provider: "bedrock" },
      { name: "sub", provider: "anthropic" },
      { name: "api", provider: "anthropic", auth: "api-key" },
    ]);
    expect(detected).not.toHaveProperty("auth");
    expect(JSON.stringify(detected)).not.toContain("secret-");
    await expect(detectClaudeCode({})).resolves.not.toHaveProperty("keys");
    await expect(detectClaudeCode({ claudeKeyEnvs, claudeAuth: { mode: "disabled" } })).resolves.not.toHaveProperty("keys");
    // An isolated project's extra keys sit beside its managed binding (OS-2835).
    const managed = await detectClaudeCode({ claudeKeyEnvs, claudeAuth: { mode: "mantle", secret: "secret-3", region: "us-east-1" } });
    expect(managed).toMatchObject({ provider: "mantle", keys: detected?.keys });
  });
});
