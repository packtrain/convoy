import { CodexProviderKeySchema, codexProviderKeyIssue, PROVIDER_KEY_FIELDS, type CodexProviderKey, type Profile, type ProviderKey, type ProviderKeyRuntime } from "./types.js";
import { getProviderKey, listProviderKeys } from "./toml.js";
import type { ClaudeAuth } from "./credentials/validators.js";

export interface ResolvedProviderKey {
  name: string;
  key: ProviderKey;
}

export const PROVIDER_LABELS: Record<ProviderKey["provider"], string> = {
  bedrock: "AWS Bedrock",
  mantle: "AWS Bedrock (Mantle)",
  anthropic: "Claude.ai subscription",
  "anthropic-api": "Anthropic API key",
};

/** Managed store entries (`keys status`, TUI); here `anthropic` is an API key, not the sign-in entry. */
export const MANAGED_PROVIDER_LABELS: Record<string, string> = {
  openai: "OpenAI", anthropic: "Anthropic", mantle: PROVIDER_LABELS.mantle, bedrock: PROVIDER_LABELS.bedrock, cursor: "Cursor account key", gemini: "Gemini",
};

/** Providers that carry a credential; `anthropic` uses the machine's sign-in. */
export function providerRequiresToken(provider: ProviderKey["provider"]): boolean {
  return provider !== "anthropic";
}

/**
 * Resolve the key a profile assigns to a runtime. Throws when the profile
 * references a key that no longer exists (or no longer suits Codex) —
 * connecting silently on the machine's default config would be a misconfiguration.
 */
export function resolveProfileProviderKey(
  profile: Profile,
  runtime: ProviderKeyRuntime = "claude-code"
): ResolvedProviderKey | undefined {
  const name = profile[PROVIDER_KEY_FIELDS[runtime]];
  if (!name) {
    return undefined;
  }
  const key = getProviderKey(name);
  const unassign = runtime === "codex" ? "convoy keys unassign --runtime codex" : "convoy keys unassign";
  if (!key) {
    throw new Error(
      `Profile references provider key "${name}" which is not defined in config.toml. Run 'convoy keys list' or '${unassign}'.`
    );
  }
  const issue = runtime === "codex" ? codexProviderKeyIssue(name, key) : undefined;
  if (issue) {
    throw new Error(`${issue} Fix the key or run '${unassign}'.`);
  }
  return { name, key };
}

/**
 * Resolve a provider key by explicit name (the `--provider-key` connect
 * override). Throws when the key does not exist in config.toml.
 */
export function resolveProviderKeyByName(name: string): ResolvedProviderKey {
  const key = getProviderKey(name);
  if (!key) {
    throw new Error(
      `Provider key "${name}" is not defined in config.toml. Run 'convoy keys list' to see available keys.`
    );
  }
  return { name, key };
}

/**
 * Environment the Claude Code child gets when a provider key is assigned; connect hands it
 * to the Claude runner as a value, never through the CLI's own env (OS-2705). Mirrors a manual Claude Code Bedrock/Mantle setup; explicit "0"/"1" flags so
 * machine-level config cannot bleed in.
 *
 * `anthropic` emits only the "0" flags: they travel through `--settings`, which outranks
 * `~/.claude/settings.json`, so the run lands on the machine's Claude sign-in even where
 * Bedrock is enabled globally. A lingering AWS_BEARER_TOKEN_BEDROCK needs no unsetting —
 * Claude Code ignores it while the flags are off.
 *
 * `anthropic-api` clears every env source that outranks or replaces the key and pins the endpoint (OS-2016).
 */
export function buildProviderKeyEnv(key: ProviderKey): Record<string, string> {
  // Vertex and Foundry are switched off too, so a settings file enabling one cannot compete.
  const otherClouds = { CLAUDE_CODE_USE_VERTEX: "0", CLAUDE_CODE_USE_FOUNDRY: "0" };
  const firstParty = { CLAUDE_CODE_USE_BEDROCK: "0", CLAUDE_CODE_USE_MANTLE: "0", ...otherClouds };
  if (key.provider === "anthropic") return firstParty;
  if (key.provider === "anthropic-api") {
    return {
      ...firstParty,
      ANTHROPIC_AUTH_TOKEN: "", ANTHROPIC_CUSTOM_HEADERS: "", ANTHROPIC_API_KEY: key.token ?? "", ANTHROPIC_BASE_URL: "https://api.anthropic.com",
    };
  }

  const env: Record<string, string> = {
    CLAUDE_CODE_USE_BEDROCK: "1",
    CLAUDE_CODE_USE_MANTLE: key.provider === "mantle" ? "1" : "0",
    ...otherClouds,
    ...(key.token ? { AWS_BEARER_TOKEN_BEDROCK: key.token } : {}),
  };
  if (key.region) {
    env.AWS_REGION = key.region;
  }
  return env;
}

/** A key name a model value may carry after `@`, as in `opus-5-5@work-bedrock` (OS-2802, OS-2845). */
export function isKeyName(name: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(name);
}

/** The key name a managed Claude Code project's own sign-in is offered under (OS-2835). */
export const NATIVE_CLAUDE_KEY = "claude-subscription";

/** Env of every `[keys.*]` entry but the connected one, by name; a run's `model@key` picks one (OS-2802). */
export function claudeKeyEnvs(connectedName?: string): Record<string, Record<string, string>> {
  return Object.fromEntries(
    listProviderKeys()
      .filter(({ name }) => name !== connectedName && isKeyName(name))
      .map(({ name, key }) => [name, buildProviderKeyEnv(key)]),
  );
}

/** Every `[keys.*]` entry Codex can run on (Mantle or Bedrock with a region) but the connected one (OS-2845). */
export function codexKeyProviders(connectedName?: string): Record<string, CodexProviderKey> {
  return Object.fromEntries(
    listProviderKeys().flatMap(({ name, key }) => {
      const parsed = CodexProviderKeySchema.safeParse(key);
      return name !== connectedName && isKeyName(name) && parsed.success ? [[name, parsed.data]] : [];
    }),
  );
}

/** Provider env of a managed Claude Code credential (OS-2108); none when disabled. */
export function claudeAuthEnv(auth?: ClaudeAuth): Record<string, string> | undefined {
  if (!auth || auth.mode === "disabled") return undefined;
  if (auth.mode === "anthropic") return buildProviderKeyEnv({ provider: "anthropic-api", token: auth.secret });
  // The empty token hides one in the private home's settings, so the run signs with the instance role (OS-2732).
  if ("auth" in auth) return { ...buildProviderKeyEnv({ provider: auth.mode, region: auth.region }), AWS_BEARER_TOKEN_BEDROCK: "" };
  return buildProviderKeyEnv({ provider: auth.mode, token: auth.secret, region: auth.region });
}
