import { describe, expect, it, vi } from "vitest";
import {
  buildProviderKeyEnv,
  claudeAuthEnv,
  claudeKeyEnvs,
  codexKeyProviders,
  resolveProfileProviderKey,
  resolveProviderKeyByName,
} from "./provider-keys.js";
import { ProviderKeySchema } from "./types.js";

vi.mock("./toml.js", () => ({
  getProviderKey: (name: string) =>
    name === "work-bedrock"
      ? { provider: "bedrock", token: "tok", region: "us-east-1" }
      : name === "no-region"
        ? { provider: "mantle", token: "tok" }
        : undefined,
  listProviderKeys: () => [
    { name: "work-bedrock", key: { provider: "bedrock", token: "tok", region: "us-east-1" } },
    { name: "sub", key: { provider: "anthropic" } },
    { name: "has.dot", key: { provider: "anthropic" } },
    { name: "no-region", key: { provider: "mantle", token: "tok" } },
  ],
}));

describe("claudeKeyEnvs (OS-2802)", () => {
  it("builds each key's env, skipping the connected key and names a model value cannot carry", () => {
    expect(claudeKeyEnvs("sub")).toEqual({
      "work-bedrock": buildProviderKeyEnv({ provider: "bedrock", token: "tok", region: "us-east-1" }),
      "no-region": buildProviderKeyEnv({ provider: "mantle", token: "tok" }),
    });
    expect(Object.keys(claudeKeyEnvs())).toEqual(["work-bedrock", "sub", "no-region"]);
  });

  it("keeps the AWS keys with a Region for Codex, skipping the connected one (OS-2845)", () => {
    expect(codexKeyProviders()).toEqual({ "work-bedrock": { provider: "bedrock", token: "tok", region: "us-east-1" } });
    expect(codexKeyProviders("work-bedrock")).toEqual({});
  });
});

describe("resolveProviderKeyByName", () => {
  it("resolves an existing key by name", () => {
    expect(resolveProviderKeyByName("work-bedrock")).toEqual({
      name: "work-bedrock",
      key: { provider: "bedrock", token: "tok", region: "us-east-1" },
    });
  });

  it("throws for a missing key", () => {
    expect(() => resolveProviderKeyByName("nope")).toThrow(
      /Provider key "nope" is not defined/
    );
  });
});

describe("buildProviderKeyEnv", () => {
  it("builds bedrock env with explicit flags", () => {
    expect(
      buildProviderKeyEnv({ provider: "bedrock", token: "tok", region: "us-east-1" })
    ).toEqual({
      CLAUDE_CODE_USE_BEDROCK: "1",
      CLAUDE_CODE_USE_MANTLE: "0",
      CLAUDE_CODE_USE_VERTEX: "0",
      CLAUDE_CODE_USE_FOUNDRY: "0",
      AWS_BEARER_TOKEN_BEDROCK: "tok",
      AWS_REGION: "us-east-1",
    });
  });

  it("builds mantle env and omits region when unset", () => {
    expect(buildProviderKeyEnv({ provider: "mantle", token: "tok" })).toEqual({
      CLAUDE_CODE_USE_BEDROCK: "1",
      CLAUDE_CODE_USE_MANTLE: "1",
      CLAUDE_CODE_USE_VERTEX: "0",
      CLAUDE_CODE_USE_FOUNDRY: "0",
      AWS_BEARER_TOKEN_BEDROCK: "tok",
    });
  });

  it("builds a credential-free opt-out env for anthropic", () => {
    // No token: an inherited AWS_BEARER_TOKEN_BEDROCK is ignored by Claude
    // Code while both flags are "0", and these flags ride the --settings
    // layer, so a Bedrock-pinned settings.json cannot win.
    expect(buildProviderKeyEnv({ provider: "anthropic" })).toEqual({
      CLAUDE_CODE_USE_BEDROCK: "0",
      CLAUDE_CODE_USE_MANTLE: "0",
      CLAUDE_CODE_USE_VERTEX: "0",
      CLAUDE_CODE_USE_FOUNDRY: "0",
    });
  });

  it("builds the managed Anthropic env for an anthropic-api entry (OS-2807)", () => {
    const env = buildProviderKeyEnv({ provider: "anthropic-api", token: "sk-ant-api-x" });
    expect(env).toEqual({
      CLAUDE_CODE_USE_BEDROCK: "0", CLAUDE_CODE_USE_MANTLE: "0", CLAUDE_CODE_USE_VERTEX: "0", CLAUDE_CODE_USE_FOUNDRY: "0",
      ANTHROPIC_AUTH_TOKEN: "", ANTHROPIC_CUSTOM_HEADERS: "", ANTHROPIC_API_KEY: "sk-ant-api-x", ANTHROPIC_BASE_URL: "https://api.anthropic.com",
    });
    expect(claudeAuthEnv({ mode: "anthropic", secret: "sk-ant-api-x" })).toEqual(env);
  });
});

// buildProviderKeyEnv's tests cover the keyed modes; a keyless entry also blanks a stored token.
describe("claudeAuthEnv (OS-2732)", () => {
  it("turns on Bedrock with the Region and an empty token for an instance-role entry", () => {
    expect(claudeAuthEnv({ mode: "bedrock", region: "us-east-1", auth: "iam" })).toEqual({
      CLAUDE_CODE_USE_BEDROCK: "1",
      CLAUDE_CODE_USE_MANTLE: "0",
      CLAUDE_CODE_USE_VERTEX: "0",
      CLAUDE_CODE_USE_FOUNDRY: "0",
      AWS_BEARER_TOKEN_BEDROCK: "",
      AWS_REGION: "us-east-1",
    });
    expect(claudeAuthEnv({ mode: "mantle", region: "eu-west-1", auth: "iam" })).toMatchObject({ CLAUDE_CODE_USE_MANTLE: "1", AWS_BEARER_TOKEN_BEDROCK: "" });
  });
});

describe("ProviderKeySchema", () => {
  it("accepts an anthropic entry without a token", () => {
    expect(ProviderKeySchema.parse({ provider: "anthropic" })).toEqual({
      provider: "anthropic",
    });
  });

  it("rejects a bedrock or anthropic-api entry without a token", () => {
    for (const provider of ["bedrock", "anthropic-api"]) {
      const result = ProviderKeySchema.safeParse({ provider });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toMatch(/requires a token/);
    }
  });
});

describe("Codex provider keys (OS-2105)", () => {
  const profile = { name: "A", url: "https://example.com", api_key: "k", project_id: "p", paths: ["/a"] };

  it("resolves each runtime from its own profile field", () => {
    const assigned = { ...profile, provider_key: "no-region", codex_provider_key: "work-bedrock" };
    expect(resolveProfileProviderKey(assigned)?.name).toBe("no-region");
    expect(resolveProfileProviderKey(assigned, "codex")).toEqual({
      name: "work-bedrock",
      key: { provider: "bedrock", token: "tok", region: "us-east-1" },
    });
    expect(resolveProfileProviderKey({ ...profile, provider_key: "work-bedrock" }, "codex")).toBeUndefined();
  });

  it("refuses a Codex key that lost its region", () => {
    expect(() => resolveProfileProviderKey({ ...profile, codex_provider_key: "no-region" }, "codex")).toThrow(/region/i);
  });
});
