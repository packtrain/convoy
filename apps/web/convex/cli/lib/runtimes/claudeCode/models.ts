import { isVersionAtLeast, parseKeyedModelValue, parseVersion } from "../shared/parsing";
import type {
  CliRuntimeModel,
  CliRuntimeModelOption,
} from "../contracts";
import type { CliRuntimeAvailableCli } from "../registry";
import {
  CLAUDE_CODE_MODEL_SLOTS,
  CLAUDE_CODE_PROVIDERS,
  CLAUDE_CODE_SELECTABLE_MODEL_SLOTS,
  type ClaudeCodeAvailableCli,
  type ClaudeCodeModelSlot,
  type ClaudeCodeProvider,
} from "./contracts";

export type ClaudeCodeResolvedModel = {
  label: string;
  runModel?: string;
};

const GENERIC_MODEL_OPTIONS: Record<
  ClaudeCodeModelSlot,
  ClaudeCodeResolvedModel
> = {
  default: { label: "Default" },
  sonnet: { label: "Sonnet", runModel: "sonnet" },
  "sonnet-1m": { label: "Sonnet (1M)", runModel: "sonnet[1m]" },
  "sonnet-5-6": { label: "Sonnet 5.6", runModel: "claude-sonnet-5-6" },
  "sonnet-5-5": { label: "Sonnet 5.5", runModel: "claude-sonnet-5-5" },
  "opus-5-6": { label: "Opus 5.6", runModel: "claude-opus-5-6" },
  "opus-5-5": { label: "Opus 5.5", runModel: "claude-opus-5-5" },
  "opus-5": { label: "Opus 5", runModel: "claude-opus-5" },
  opus: { label: "Opus", runModel: "opus" },
  "opus-1m": { label: "Opus (1M)", runModel: "opus[1m]" },
  "opus-4-7": { label: "Opus 4.7", runModel: "claude-opus-4-7" },
  "opus-4-7-1m": {
    label: "Opus 4.7 (1M)",
    runModel: "claude-opus-4-7[1m]",
  },
  "fable-5-2": { label: "Fable 5.2", runModel: "claude-fable-5-2" },
  "fable-5-1": { label: "Fable 5.1", runModel: "claude-fable-5-1" },
  fable: { label: "Fable 5", runModel: "claude-fable-5" },
  "haiku-5-5": { label: "Haiku 5.5", runModel: "claude-haiku-5-5" },
  haiku: { label: "Haiku", runModel: "haiku" },
};

const CLAUDE_CODE_MODEL_DESCRIPTIONS: Record<ClaudeCodeModelSlot, string> = {
  default: "Use Claude Code's default model",
  sonnet: "Balanced speed and quality",
  "sonnet-1m": "Long-context Sonnet session",
  "sonnet-5-6": "Latest Sonnet, balanced speed and quality with 1M context",
  "sonnet-5-5": "Sonnet 5.5, balanced speed and quality with 1M context",
  "opus-5-6": "Latest Opus for agentic coding and long-running work",
  "opus-5-5": "Opus 5.5 for agentic coding and long-running work",
  "opus-5": "Opus 5 for agentic coding and long-running work",
  opus: "High-capability Opus 4.8 model",
  "opus-1m": "Long-context Opus 4.8 session",
  "opus-4-7": "Legacy Opus 4.7 model",
  "opus-4-7-1m": "Legacy long-context Opus 4.7 session",
  "fable-5-2": "Latest Fable for demanding reasoning and long-horizon work",
  "fable-5-1": "Fable 5.1 for demanding reasoning and long-horizon work",
  fable: "Next-generation intelligence for long-running agents",
  "haiku-5-5": "Haiku 5.5, fastest model with effort levels and 1M context",
  haiku: "Fastest lightweight model",
};

/**
 * The Claude Code version Anthropic recommends for a model; older ones may still run it.
 * Spec: docs/specs/cli-thread-model-selection.md#recommended-claude-code-version-os-3488
 */
const RECOMMENDED_CLAUDE_CODE_VERSIONS: Record<ClaudeCodeModelSlot, string | undefined> = {
  default: undefined,
  sonnet: undefined,
  "sonnet-1m": undefined,
  "sonnet-5-6": "2.1.354",
  "sonnet-5-5": "2.1.284",
  "opus-5-6": "2.1.354",
  "opus-5-5": "2.1.280",
  "opus-5": undefined,
  opus: undefined,
  "opus-1m": undefined,
  "opus-4-7": undefined,
  "opus-4-7-1m": undefined,
  "fable-5-2": "2.1.321",
  "fable-5-1": "2.1.257",
  fable: undefined,
  "haiku-5-5": "2.1.293",
  haiku: undefined,
};

type ProviderModelOptions = Partial<
  Record<ClaudeCodeModelSlot, ClaudeCodeResolvedModel>
>;

const BEDROCK_MODEL_OPTIONS: ProviderModelOptions = {
  sonnet: {
    label: "Sonnet 5",
    runModel: "us.anthropic.claude-sonnet-5",
  },
  "sonnet-1m": {
    label: "Sonnet 5 (1M)",
    runModel: "us.anthropic.claude-sonnet-5[1m]",
  },
  "sonnet-5-6": {
    label: "Sonnet 5.6",
    runModel: "us.anthropic.claude-sonnet-5-6",
  },
  "sonnet-5-5": {
    label: "Sonnet 5.5",
    runModel: "us.anthropic.claude-sonnet-5-5",
  },
  "opus-5-6": {
    label: "Opus 5.6",
    runModel: "us.anthropic.claude-opus-5-6",
  },
  "opus-5-5": {
    label: "Opus 5.5",
    runModel: "us.anthropic.claude-opus-5-5",
  },
  "opus-5": {
    label: "Opus 5",
    runModel: "us.anthropic.claude-opus-5",
  },
  opus: {
    label: "Opus 4.8",
    runModel: "us.anthropic.claude-opus-4-8",
  },
  "opus-1m": {
    label: "Opus 4.8 (1M)",
    runModel: "us.anthropic.claude-opus-4-8[1m]",
  },
  "opus-4-7": {
    label: "Opus 4.7",
    runModel: "us.anthropic.claude-opus-4-7",
  },
  "opus-4-7-1m": {
    label: "Opus 4.7 (1M)",
    runModel: "us.anthropic.claude-opus-4-7[1m]",
  },
  "fable-5-2": {
    label: "Fable 5.2",
    runModel: "us.anthropic.claude-fable-5-2",
  },
  "fable-5-1": {
    label: "Fable 5.1",
    runModel: "us.anthropic.claude-fable-5-1",
  },
  fable: {
    label: "Fable 5",
    runModel: "us.anthropic.claude-fable-5",
  },
  "haiku-5-5": {
    label: "Haiku 5.5",
    runModel: "us.anthropic.claude-haiku-5-5",
  },
  haiku: {
    label: "Haiku 4.5",
    runModel: "us.anthropic.claude-haiku-4-5-20251001-v1:0",
  },
};

// Mantle proxies Bedrock but rejects the `us.` cross-region prefix, so its
// catalog is the Bedrock one with that prefix stripped from each runModel.
// Slots whose Mantle ID does not follow that rule are listed as overrides.
const MANTLE_RUN_MODEL_OVERRIDES: Partial<Record<ClaudeCodeModelSlot, string>> =
  {
    // Bedrock's dated/versioned Haiku ID; Mantle exposes the short alias.
    haiku: "anthropic.claude-haiku-4-5",
  };

const MANTLE_MODEL_OPTIONS: ProviderModelOptions = Object.fromEntries(
  Object.entries(BEDROCK_MODEL_OPTIONS).map(([slot, model]) => [
    slot,
    {
      ...model,
      runModel:
        MANTLE_RUN_MODEL_OVERRIDES[slot as ClaudeCodeModelSlot] ??
        model.runModel?.replace(/^us\./, ""),
    },
  ]),
);

const PROVIDER_MODEL_OPTIONS: Record<
  Exclude<ClaudeCodeProvider, "unknown">,
  ProviderModelOptions
> = {
  anthropic: {
    sonnet: { label: "Sonnet 5", runModel: "claude-sonnet-5" },
    "sonnet-1m": {
      label: "Sonnet 5 (1M)",
      runModel: "claude-sonnet-5[1m]",
    },
    "sonnet-5-6": { label: "Sonnet 5.6", runModel: "claude-sonnet-5-6" },
    "sonnet-5-5": { label: "Sonnet 5.5", runModel: "claude-sonnet-5-5" },
    "opus-5-6": { label: "Opus 5.6", runModel: "claude-opus-5-6" },
    "opus-5-5": { label: "Opus 5.5", runModel: "claude-opus-5-5" },
    "opus-5": { label: "Opus 5", runModel: "claude-opus-5" },
    opus: { label: "Opus 4.8", runModel: "claude-opus-4-8" },
    "opus-1m": {
      label: "Opus 4.8 (1M)",
      runModel: "claude-opus-4-8[1m]",
    },
    "opus-4-7": {
      label: "Opus 4.7",
      runModel: "claude-opus-4-7",
    },
    "opus-4-7-1m": {
      label: "Opus 4.7 (1M)",
      runModel: "claude-opus-4-7[1m]",
    },
    "fable-5-2": {
      label: "Fable 5.2",
      runModel: "claude-fable-5-2",
    },
    "fable-5-1": {
      label: "Fable 5.1",
      runModel: "claude-fable-5-1",
    },
    fable: {
      label: "Fable 5",
      runModel: "claude-fable-5",
    },
    "haiku-5-5": { label: "Haiku 5.5", runModel: "claude-haiku-5-5" },
    haiku: {
      label: "Haiku 4.5",
      runModel: "claude-haiku-4-5-20251001",
    },
  },
  bedrock: BEDROCK_MODEL_OPTIONS,
  mantle: MANTLE_MODEL_OPTIONS,
};

export function isClaudeCodeProvider(
  value: unknown,
): value is ClaudeCodeProvider {
  return CLAUDE_CODE_PROVIDERS.includes(value as ClaudeCodeProvider);
}

export function isClaudeCodeModelSlot(
  value: unknown,
): value is ClaudeCodeModelSlot {
  return CLAUDE_CODE_MODEL_SLOTS.includes(value as ClaudeCodeModelSlot);
}

export function getClaudeAvailableCli(
  availableClis: readonly CliRuntimeAvailableCli[] | undefined,
): ClaudeCodeAvailableCli | undefined {
  return availableClis?.find(
    (cli): cli is ClaudeCodeAvailableCli => cli.type === "claude-code",
  );
}

export function getProviderAwareClaudeModel(
  slot: ClaudeCodeModelSlot,
  provider: ClaudeCodeProvider | undefined,
): ClaudeCodeResolvedModel {
  if (!provider || provider === "unknown") {
    return GENERIC_MODEL_OPTIONS[slot];
  }

  return PROVIDER_MODEL_OPTIONS[provider][slot] ?? GENERIC_MODEL_OPTIONS[slot];
}

export function resolveClaudeRunModelFromProvider(
  slot: ClaudeCodeModelSlot | undefined,
  provider: ClaudeCodeProvider | undefined,
): string | undefined {
  if (!slot || slot === "default") {
    return undefined;
  }

  return getProviderAwareClaudeModel(slot, provider).runModel;
}

/** `opus-5-5`, or `opus-5-5@work-bedrock` to run on another key of the connection (OS-2802). */
export function parseClaudeModelValue(
  value: unknown,
): { slot: ClaudeCodeModelSlot; key?: string } | undefined {
  return parseKeyedModelValue(value, isClaudeCodeModelSlot);
}

/** The key's provider for a keyed value, else the connection's. */
function providerOf(
  key: string | undefined,
  availableClis: readonly CliRuntimeAvailableCli[] | undefined,
): ClaudeCodeProvider | undefined {
  const cli = getClaudeAvailableCli(availableClis);
  return key === undefined ? cli?.provider : cli?.keys?.find((entry) => entry.name === key)?.provider;
}

export function normalizeClaudeCodeModel(
  cliModel: CliRuntimeModel | undefined,
): CliRuntimeModel | undefined {
  return parseClaudeModelValue(cliModel) ? cliModel : undefined;
}

export function resolveClaudeRunModel(
  cliModel: CliRuntimeModel | undefined,
  availableClis: readonly CliRuntimeAvailableCli[] | undefined,
): string | undefined {
  const parsed = parseClaudeModelValue(cliModel);
  if (!parsed) {
    return undefined;
  }

  return resolveClaudeRunModelFromProvider(parsed.slot, providerOf(parsed.key, availableClis));
}

/** A keyed option's label names its key, so flattened search results stay distinct. */
function toClaudeModelOption(
  slot: ClaudeCodeModelSlot,
  key: string | undefined,
  provider: ClaudeCodeProvider | undefined,
  version: string | undefined,
): CliRuntimeModelOption {
  const providerModel = getProviderAwareClaudeModel(slot, provider);
  const recommended = RECOMMENDED_CLAUDE_CODE_VERSIONS[slot];
  const outdated = recommended !== undefined && parseVersion(version) !== undefined && !isVersionAtLeast(version, recommended);
  return {
    value: key === undefined ? slot : `${slot}@${key}`,
    label: key === undefined ? providerModel.label : `${providerModel.label} · ${key}`,
    description: CLAUDE_CODE_MODEL_DESCRIPTIONS[slot],
    runModel: providerModel.runModel,
    ...(outdated ? { updateTo: recommended } : {}),
  };
}

/** The connection's slots, then each other advertised key's slots as `slot@key`. */
export function getClaudeModelOptions(
  availableClis?: readonly CliRuntimeAvailableCli[],
): Array<CliRuntimeModelOption> {
  const cli = getClaudeAvailableCli(availableClis);
  const sources = [{ key: undefined, provider: cli?.provider }, ...(cli?.keys ?? []).map((entry) => ({ key: entry.name, provider: entry.provider }))];
  return sources.flatMap(({ key, provider }) =>
    CLAUDE_CODE_SELECTABLE_MODEL_SLOTS.map((slot) => toClaudeModelOption(slot, key, provider, cli?.version)),
  );
}

/**
 * Resolve a single value to its option, covering retired slots that are no
 * longer selectable so stored drafts/messages keep rendering their labels.
 */
export function getClaudeModelOption(
  value: CliRuntimeModel | undefined,
  availableClis?: readonly CliRuntimeAvailableCli[],
): CliRuntimeModelOption | undefined {
  const parsed = parseClaudeModelValue(value);
  if (!parsed) {
    return value === undefined ? undefined : getClaudeModelOptionByRunModel(value);
  }

  const { slot, key } = parsed;
  return toClaudeModelOption(slot, key, providerOf(key, availableClis), getClaudeAvailableCli(availableClis)?.version);
}

/** The slot a reported model id runs as, labeled from the provider catalog that lists it (OS-3133). */
function getClaudeModelOptionByRunModel(runModel: string): CliRuntimeModelOption | undefined {
  for (const provider of [undefined, ...Object.keys(PROVIDER_MODEL_OPTIONS)] as Array<ClaudeCodeProvider | undefined>) {
    const slot = CLAUDE_CODE_MODEL_SLOTS.find((candidate) => getProviderAwareClaudeModel(candidate, provider).runModel === runModel);
    if (slot) return toClaudeModelOption(slot, undefined, provider, undefined);
  }
  return undefined;
}
