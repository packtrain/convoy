export const CLI_RUNTIME_SLUGS = [
  "claude-code",
  "codex",
  "amp",
  "opencode",
  "droid",
  "cursor",
  "gemini",
  "antigravity",
  "coderabbit",
  "github-copilot",
  "other",
] as const;

export type CliRuntimeSlug = (typeof CLI_RUNTIME_SLUGS)[number];

/** The runtime the product assumes when none is picked (composers, workflow lanes). */
export const DEFAULT_FALLBACK_CLI_TYPE: CliRuntimeSlug = "claude-code";

/**
 * Modes each runtime offers, as its composer lists them (registry.test.ts holds them equal).
 * Runners run an unknown mode, or Antigravity and Copilot anything but `default`, without approvals.
 */
export const CLI_MODES_BY_RUNTIME: Record<CliRuntimeSlug, readonly string[]> = {
  "claude-code": ["agent", "default", "acceptEdits", "auto", "plan"],
  codex: ["agent", "default", "auto", "plan"],
  opencode: ["agent", "default", "plan"],
  cursor: ["agent", "default"],
  antigravity: ["agent", "default"],
  amp: [],
  droid: [],
  gemini: [],
  coderabbit: [],
  "github-copilot": ["agent", "default"],
  other: [],
};

export const GENERIC_CLI_RUNTIME_SLUGS = [
  "amp",
  "droid",
  "cursor",
  "gemini",
  "coderabbit",
  "other",
] as const;

/** Runtimes that advertise a per-machine model catalog, stored in `cliRuntimeCatalogs` (OS-1721). */
export const CATALOG_CLI_RUNTIME_SLUGS = ["opencode", "antigravity", "github-copilot"] as const;
export type CatalogCliRuntimeSlug = (typeof CATALOG_CLI_RUNTIME_SLUGS)[number];

export function isCatalogCliType(cliType: string): cliType is CatalogCliRuntimeSlug {
  return (CATALOG_CLI_RUNTIME_SLUGS as readonly string[]).includes(cliType);
}

export type GenericCliRuntimeSlug = (typeof GENERIC_CLI_RUNTIME_SLUGS)[number];

export type GenericAvailableCli<
  T extends GenericCliRuntimeSlug = GenericCliRuntimeSlug,
> = {
  type: T;
  version: string;
};

export type CliRuntimeModel = string;

export type CliRuntimeModelOption = {
  value: CliRuntimeModel;
  label: string;
  description: string;
  runModel?: string;
  /** The runtime version the model works best with, set when the machine's is older (OS-3488). */
  updateTo?: string;
};

export type CliRuntimeEffortOption = {
  value: string;
  label: string;
  description: string;
};

export type RawCliChunk = {
  type: string;
  data: string;
};

export type ParseResult<T> =
  | { success: true; value: T }
  | { success: false; message: string };
