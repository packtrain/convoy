import { isRecord } from "../../../sdk/adapters/adapter-interface.js";
import type { QuotaBucket, QuotaWindow } from "./validators.js";

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function parseBucket(value: unknown, fallbackId: string): QuotaBucket | undefined {
  if (!isRecord(value)) return undefined;
  const windows: QuotaWindow[] = [];
  for (const name of ["primary", "secondary"] as const) {
    const window = value[name];
    if (!isRecord(window)) continue;
    const used = finite(window.usedPercent);
    const duration = finite(window.windowDurationMins);
    const resetsAt = finite(window.resetsAt);
    windows.push({
      name,
      ...(used !== undefined && used >= 0 && used <= 100 ? { usedPercent: used } : {}),
      ...(duration !== undefined && duration > 0 ? { durationMinutes: duration } : {}),
      ...(resetsAt !== undefined && resetsAt >= 0 && resetsAt <= 8_640_000_000_000 ? { resetsAt } : {}),
    });
  }
  return {
    id: typeof value.limitId === "string" && value.limitId ? value.limitId : fallbackId,
    ...(typeof value.limitName === "string" && value.limitName ? { name: value.limitName } : {}),
    windows,
  };
}

export function parseQuotaBuckets(value: unknown): QuotaBucket[] {
  if (!isRecord(value)) return [];
  const buckets = new Map<string, QuotaBucket>();
  const legacy = parseBucket(value.rateLimits, "codex");
  if (legacy) buckets.set(legacy.id, legacy);
  if (isRecord(value.rateLimitsByLimitId)) {
    for (const [id, raw] of Object.entries(value.rateLimitsByLimitId)) {
      const bucket = parseBucket(raw, id);
      if (bucket) buckets.set(bucket.id, bucket);
    }
  }
  return [...buckets.values()];
}

export function readQuotaAccount(value: unknown): { identity: string; label: string } {
  const account = isRecord(value) && isRecord(value.account) ? value.account : undefined;
  if (!account || account.type !== "chatgpt") {
    throw new Error("Account quota requires a ChatGPT login on this runner. API-key billing and other authentication modes do not expose subscription quota.");
  }
  if (typeof account.email !== "string" || !account.email.trim()) {
    throw new Error("Codex did not identify the runtime account. Usage is unavailable; update Codex and sign in again.");
  }
  return {
    identity: JSON.stringify([account.email, account.id ?? null, account.planType ?? null]),
    label: account.email,
  };
}

const exhausted = (window: QuotaWindow) => (window.usedPercent ?? 0) >= 100;

/** The latest reset among windows at 100%, in Unix ms (OS-2663); Codex sends seconds. */
export function latestExhaustedResetMs(buckets: QuotaBucket[]): number | undefined {
  const resets = buckets.flatMap(bucket => bucket.windows)
    .filter(window => exhausted(window) && window.resetsAt)
    .map(window => window.resetsAt! * 1000);
  return resets.length ? Math.max(...resets) : undefined;
}

/**
 * Which models a usage limit covers and when it resets, for the key's warning (OS-2974). An exhausted general
 * `codex` bucket covers every model, with its reset. Otherwise the limit is model-only, without a reset: no
 * bucket can be tied to the run's model.
 */
export function usageLimitScope(buckets: QuotaBucket[]): { scope: "account" | "model"; limitResetsAt?: number } {
  const general = buckets.filter(bucket => bucket.id === "codex");
  if (!general.some(bucket => bucket.windows.some(exhausted))) return { scope: "model" };
  const limitResetsAt = latestExhaustedResetMs(general);
  return limitResetsAt === undefined ? { scope: "account" } : { scope: "account", limitResetsAt };
}
