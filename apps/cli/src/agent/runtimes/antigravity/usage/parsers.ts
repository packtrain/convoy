import { isRecord } from "../../../sdk/adapters/adapter-interface.js";
import type { AntigravityUsageReport, AntigravityUsageWindow } from "./validators.js";

const WINDOW_MINUTES = new Map<unknown, number>([["5h", 300], ["weekly", 10_080]]);

const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : []);

/** A report without quota: the card shows `detail` as the reason. */
export function unavailableUsage(detail: string): AntigravityUsageReport {
  return { provider: "antigravity", source: "unavailable", account: "Account unavailable", refreshedAt: Date.now(), buckets: [], detail };
}

/** Null for a bucket without an id, which is no quota window. */
function parseWindow(bucket: Record<string, unknown>): AntigravityUsageWindow | null {
  const name = text(bucket.id);
  if (!name) return null;
  const fraction = bucket.remaining_fraction;
  const durationMinutes = WINDOW_MINUTES.get(bucket.window);
  const label = text(bucket.name);
  // Absent on an untouched window; t3code also saw the Unix epoch there.
  const reset = typeof bucket.reset_time === "string" ? Date.parse(bucket.reset_time) : NaN;
  return {
    name,
    ...(durationMinutes ? { durationMinutes } : label ? { label } : {}),
    ...(typeof fraction === "number" && fraction >= 0 && fraction <= 1 ? { usedPercent: Number(((1 - fraction) * 100).toFixed(2)) } : {}),
    ...(reset > 0 ? { resetsAt: reset / 1000 } : {}),
  };
}

/** Maps `agy usage --json` output; null when it holds no quota and no reason for that. */
export function parseAntigravityUsage(stdout: string): AntigravityUsageReport | null {
  let output: unknown;
  try {
    output = JSON.parse(stdout);
  } catch {
    return null;
  }
  const command = isRecord(output) && output.status === "SUCCESS" && isRecord(output.command) && output.command.name === "usage" ? output.command : {};
  const groups = list(isRecord(command.data) ? command.data.groups : undefined);
  const buckets = groups.flatMap((group, index) => {
    const windows = list(group.buckets).map(parseWindow).filter((window) => window !== null);
    return windows.length > 0 ? [{ id: `group-${index + 1}`, name: text(group.name) ?? `Model group ${index + 1}`, windows }] : [];
  });
  if (buckets.length > 0) {
    return {
      provider: "antigravity", source: "reported", refreshedAt: Date.now(), buckets,
      account: "The Google account agy is signed in to on this machine",
    };
  }
  return groups.some((group) => /contact your administrator/i.test(text(group.description) ?? ""))
    ? unavailableUsage("Google does not report the remaining quota for this work account. Ask your administrator for usage details.")
    : null;
}
