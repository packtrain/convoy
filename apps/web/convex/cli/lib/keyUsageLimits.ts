import type { CliKeyUsageLimit, CliRunFailure } from "../../lib/contracts/validators";
import { parseClaudeModelValue } from "./runtimes/claudeCode/models";
import { parseCodexModelValue } from "./runtimes/codex/models";
import { MAX_SCHEDULE_HORIZON_MS, USAGE_LIMIT_CONTINUATION_FALLBACK_DELAY_MS } from "./constants";

/** Spec: docs/specs/cli-provider-keys.md#known-usage-limits-os-2974 */
const MAX_KEY_USAGE_LIMITS = 16;

type KeyScope = Pick<CliKeyUsageLimit, "cliType" | "key" | "model">;
type CliType = CliKeyUsageLimit["cliType"];

/** Runtimes whose model value can name a key and whose runs report usage limits. */
const MODEL_VALUE_PARSERS: Partial<Record<CliType, (value: unknown) => { slot: string; key?: string } | undefined>> = {
  "claude-code": parseClaudeModelValue,
  codex: parseCodexModelValue,
};

/** Whether runs of the runtime can record or clear a known usage limit. */
export function tracksKeyUsageLimits(cliType: CliType): boolean {
  return MODEL_VALUE_PARSERS[cliType] !== undefined;
}

/** A run as the limits see it; `rerouted` when Codex served another model than the one asked for. */
type Run = { cliType: CliType; cliModel?: string; rerouted?: boolean };

/**
 * The runtime, key and slot a run's model value names; undefined when it can't be told. A missing
 * value is uncertain: a batch's newest message may lack one while the CLI ran an older one's key.
 * `model` is absent when the served model is unknown: a reroute, or the machine's `default`.
 */
function runScope(run: Run): KeyScope | undefined {
  const parsed = run.cliModel === undefined ? undefined : MODEL_VALUE_PARSERS[run.cliType]?.(run.cliModel);
  if (!parsed) return undefined;
  const modelKnown = !run.rerouted && parsed.slot !== "default";
  return { cliType: run.cliType, key: parsed.key, ...(modelKnown && { model: parsed.slot }) };
}

/** When the warning lapses: the reset, or an hour after it was seen without one. */
export function keyUsageLimitExpiresAt(limit: CliKeyUsageLimit): number {
  return limit.resetsAt ?? limit.recordedAt + USAGE_LIMIT_CONTINUATION_FALLBACK_DELAY_MS;
}

/** The live limit that applies to `model` on `key` of the runtime and lasts longest, if any. */
export function findKeyUsageLimit(
  limits: readonly CliKeyUsageLimit[] | undefined,
  scope: { cliType: string; key?: string; model?: string },
  now: number,
): CliKeyUsageLimit | undefined {
  const live = (limits ?? []).filter((limit) =>
    limit.cliType === scope.cliType &&
    limit.key === scope.key &&
    (limit.model === undefined || limit.model === scope.model) &&
    keyUsageLimitExpiresAt(limit) > now
  );
  return live.reduce<CliKeyUsageLimit | undefined>(
    (longest, limit) => (longest && keyUsageLimitExpiresAt(longest) >= keyUsageLimitExpiresAt(limit) ? longest : limit),
    undefined
  );
}

const sameScope = (a: KeyScope, b: KeyScope) => a.cliType === b.cliType && a.key === b.key && a.model === b.model;

/** The limits after a run on `cliModel` failed with `failure`, or undefined when nothing changes. */
export function recordKeyUsageLimit(
  limits: readonly CliKeyUsageLimit[] | undefined,
  run: Run,
  failure: CliRunFailure,
  now: number,
): CliKeyUsageLimit[] | undefined {
  if (failure.reason !== "usageLimit") return undefined;
  const scope = runScope(run);
  if (!scope) return undefined;
  const model = failure.scope === "account" ? undefined : scope.model;
  if (failure.scope !== "account" && model === undefined) return undefined;
  // The limit's own reset. `resetsAt` is the continuation's and may be another window's, so it is never used here.
  const limitResetsAt = failure.limitResetsAt;
  // A past reset means the limit is over. A far-off one counts as none.
  if (limitResetsAt !== undefined && limitResetsAt <= now) return undefined;
  const reported = limitResetsAt !== undefined && limitResetsAt <= now + MAX_SCHEDULE_HORIZON_MS ? limitResetsAt : undefined;
  // A live reset the scope already has is kept when later: reports from two threads can arrive out of order.
  const known = limits?.find((limit) => sameScope(limit, { ...scope, model }))?.resetsAt;
  const live = known !== undefined && known > now ? known : undefined;
  const resetsAt = reported === undefined ? live : live === undefined ? reported : Math.max(reported, live);
  const entry: CliKeyUsageLimit = {
    cliType: scope.cliType,
    ...(scope.key !== undefined && { key: scope.key }),
    ...(model !== undefined && { model }),
    ...(resetsAt !== undefined && { resetsAt }),
    recordedAt: now,
  };
  const kept = (limits ?? []).filter((limit) => keyUsageLimitExpiresAt(limit) > now && !sameScope(limit, entry));
  return [...kept, entry].slice(-MAX_KEY_USAGE_LIMITS);
}

/**
 * The limits after a run claimed at `startedAt` succeeded on `cliModel`, or undefined when nothing
 * changes. Only entries recorded before the run started are cleared, so older runs keep newer evidence.
 */
export function clearKeyUsageLimits(
  limits: readonly CliKeyUsageLimit[] | undefined,
  run: Run & { startedAt: number },
  now: number,
): CliKeyUsageLimit[] | undefined {
  if (!limits?.length) return undefined;
  const scope = runScope(run);
  const kept = limits.filter((limit) =>
    keyUsageLimitExpiresAt(limit) > now &&
    !(scope && limit.cliType === scope.cliType && limit.key === scope.key &&
      (limit.model === undefined || limit.model === scope.model) && limit.recordedAt < run.startedAt)
  );
  return kept.length === limits.length ? undefined : kept;
}

type RuntimeLogin = { type: string; login?: unknown };

/** The runtimes of `after` that are signed in differently than in `before`. */
export function reloggedRuntimes(before: readonly RuntimeLogin[] | undefined, after: readonly RuntimeLogin[]): Set<string> {
  const logins = new Map(before?.map((cli) => [cli.type, cli.login]));
  return new Set(after.filter((cli) => cli.login !== logins.get(cli.type)).map((cli) => cli.type));
}

/** The limits without Default's entries for `cliTypes`, whose sign-in changed and may be another account now. */
export function forgetDefaultKeyUsageLimits(
  limits: readonly CliKeyUsageLimit[] | undefined,
  cliTypes: ReadonlySet<string>,
): CliKeyUsageLimit[] | undefined {
  const kept = limits?.filter((limit) => limit.key !== undefined || !cliTypes.has(limit.cliType));
  return kept?.length ? kept : undefined;
}
