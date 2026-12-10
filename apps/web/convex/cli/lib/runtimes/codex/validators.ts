import { v, type Infer } from "convex/values";
import type { ParseResult } from "../contracts";
import { isRecord } from "@/lib/type-guards";
import { isKeyName, success } from "../shared/parsing";
import { runtimeLoginValidator, toRuntimeLogin } from "../shared/validators";

/** AWS providers a Codex profile can be assigned (OS-2105); see docs/specs/cli-provider-keys.md. */
export const codexProviderValidator = v.union(
  v.literal("mantle"),
  v.literal("bedrock"),
  v.literal("unknown"),
);

export type CodexProvider = Infer<typeof codexProviderValidator>;

export const availableCodexCliValidator = v.object({
  type: v.literal("codex"),
  version: v.string(),
  provider: v.optional(codexProviderValidator),
  region: v.optional(v.string()),
  login: v.optional(runtimeLoginValidator),
  /** Other AWS keys a run can pick as `slot@name`; never their tokens (OS-2845). */
  keys: v.optional(v.array(v.object({
    name: v.string(),
    provider: codexProviderValidator,
    region: v.optional(v.string()),
  }))),
});

export type CodexAvailableCli = Infer<typeof availableCodexCliValidator>;

const REGION_PATTERN = /^[a-z0-9-]{1,32}$/;

function toProvider(value: unknown): CodexProvider {
  return value === "mantle" || value === "bedrock" ? value : "unknown";
}

function toRegion(value: unknown, provider: CodexProvider | undefined): string | undefined {
  return typeof value === "string" && REGION_PATTERN.test(value) && provider !== "unknown" ? value : undefined;
}

/** Unrecognized providers degrade to "unknown" so a newer CLI still registers; a malformed key is dropped. */
export function parseCodexAvailableCli(
  cli: Record<string, unknown>,
  version: string,
): ParseResult<CodexAvailableCli> {
  const provider = cli.provider === undefined ? undefined : toProvider(cli.provider);
  const region = toRegion(cli.region, provider);
  const keys = (Array.isArray(cli.keys) ? cli.keys : []).flatMap((key: unknown) => {
    if (!isRecord(key) || typeof key.name !== "string" || !isKeyName(key.name)) return [];
    const keyProvider = toProvider(key.provider);
    const keyRegion = toRegion(key.region, keyProvider);
    return [{ name: key.name, provider: keyProvider, ...(keyRegion ? { region: keyRegion } : {}) }];
  });
  return success({
    type: "codex",
    version,
    ...(provider ? { provider } : {}),
    ...(region ? { region } : {}),
    ...toRuntimeLogin(cli),
    ...(keys.length > 0 ? { keys } : {}),
  });
}
