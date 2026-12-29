import { parseOptionalEnum } from "../../lib/parsers.js";

/** Mirrors `cliTypeValidator` in `apps/web/convex/cli/lib/runtimes/validators.ts`. */
export const CLI_TYPES = [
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

export type CliType = (typeof CLI_TYPES)[number];

/** Rejected here so a typo names the valid runtimes instead of failing in the validator. */
export function parseCliType(value: string | undefined): CliType | undefined {
  return parseOptionalEnum(value, "--cli-type", CLI_TYPES);
}

/** Mirrors `THREAD_SUBSCRIPTION_EVENTS` in `apps/web/convex/lib/contracts/validators.ts`. */
export const SUBSCRIPTION_EVENTS = ["finished", "failed", "stopped", "question"] as const;
type SubscriptionEvent = (typeof SUBSCRIPTION_EVENTS)[number];

/** `flag` alone (true) means every event; a value names some, comma-separated (docs/specs/thread-subscriptions.md). */
export function parseSubscribe(flag: string, value: boolean | string | undefined): SubscriptionEvent[] | undefined {
  if (value === undefined || value === false) return undefined;
  if (value === true) return [...SUBSCRIPTION_EVENTS];
  const events = value.split(",").map((event) => event.trim()).filter(Boolean);
  const unknown = events.filter((event) => !(SUBSCRIPTION_EVENTS as readonly string[]).includes(event));
  if (events.length === 0 || unknown.length > 0) {
    throw new Error(`${flag} takes ${SUBSCRIPTION_EVENTS.join(", ")}, comma-separated, or leave the list out for all of them.`);
  }
  return events as SubscriptionEvent[];
}

const DURATION_UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 } as const;

/** `--in` duration ("90s", "2m", "3h", "7d", "2w") → milliseconds. */
export function parseDuration(value: string): number {
  const match = /^(\d+)([smhdw])$/.exec(value.trim());
  const amount = match ? Number(match[1]) : 0;
  if (!match || amount <= 0) {
    throw new Error(`Invalid --in "${value}". Use a number and a unit: s, m, h, d or w (e.g. 30m, 7d).`);
  }
  return amount * DURATION_UNIT_MS[match[2] as keyof typeof DURATION_UNIT_MS];
}

/** `--at` / `--in` → the send time in Unix ms, or undefined to send now. */
export function parseSendAt(at: string | undefined, inDuration: string | undefined, now: number): number | undefined {
  if (at !== undefined && inDuration !== undefined) {
    throw new Error("Use --at or --in, not both");
  }
  if (inDuration !== undefined) {
    return now + parseDuration(inDuration);
  }
  if (at === undefined) {
    return undefined;
  }
  // A full datetime: `Date.parse` reads "2027" as Jan 1, "Dec 6" as 2001, and a bare date as UTC.
  // Without an offset the datetime is local time.
  const match = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/.exec(at);
  // Feb 30 parses as March 2, so the date part must survive a round trip.
  const realDay = match && new Date(Date.UTC(+match[1], +match[2] - 1, +match[3])).toISOString().startsWith(at.slice(0, 10));
  const parsed = realDay ? Date.parse(at) : NaN;
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid --at "${at}". Use an ISO-8601 datetime, e.g. 2026-12-06T09:00:00Z.`);
  }
  return parsed;
}
