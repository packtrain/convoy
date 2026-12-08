/** Wall-clock math in an IANA zone through `Intl`, which the Convex runtime supports (docs/specs/recurring-tasks.md#timezone). */

export type ZonedDateTime = { year: number; month: number; day: number; hour: number; minute: number };

const DAY_MS = 86_400_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/**
 * The zone with its proper casing ("europe/berlin" gives "Europe/Berlin"), or null for an unknown zone or a fixed
 * offset. An alias stays as given: runtimes disagree on names such as Europe/Kyiv and Europe/Kiev.
 */
export function canonicalTimeZone(timeZone: string): string | null {
  try {
    const name = formatterFor(timeZone).resolvedOptions().timeZone;
    if (/^[+-]/.test(name)) return null;
    return name.toLowerCase() === timeZone.toLowerCase() ? name : timeZone;
  } catch {
    return null;
  }
}

/** The wall clock in `timeZone` at `at`. `month` is 0-based, as in `Date`. */
export function toZoned(at: number, timeZone: string): ZonedDateTime {
  const parts: Record<string, number> = {};
  for (const part of formatterFor(timeZone).formatToParts(new Date(at))) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return { year: parts.year, month: parts.month - 1, day: parts.day, hour: parts.hour, minute: parts.minute };
}

function offsetAt(at: number, timeZone: string): number {
  const zoned = toZoned(at, timeZone);
  const wall = Date.UTC(zoned.year, zoned.month, zoned.day, zoned.hour, zoned.minute);
  return wall - (at - (((at % 60_000) + 60_000) % 60_000));
}

/** The instant a wall-clock time happens in `timeZone`. A time in a DST gap moves forward; a repeated one takes the first. */
export function fromZoned(wall: ZonedDateTime, timeZone: string): number {
  const asUtc = Date.UTC(wall.year, wall.month, wall.day, wall.hour, wall.minute);
  // The offsets on either side of any transition near this time; a candidate is valid when its own offset agrees.
  const offsetBefore = offsetAt(asUtc - DAY_MS, timeZone);
  const offsetAfter = offsetAt(asUtc + DAY_MS, timeZone);
  const valid = [asUtc - offsetBefore, asUtc - offsetAfter].filter((at) => offsetAt(at, timeZone) === asUtc - at);
  return valid.length > 0 ? Math.min(...valid) : asUtc - offsetBefore;
}

/** `at` as "2026-12-31 23:59" on the wall clock in `timeZone`. */
export function formatZoned(at: number, timeZone: string): string {
  const { year, month, day, hour, minute } = toZoned(at, timeZone);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${year}-${pad(month + 1)}-${pad(day)} ${pad(hour)}:${pad(minute)}`;
}
