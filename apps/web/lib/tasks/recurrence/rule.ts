import { fromZoned, toZoned, type ZonedDateTime } from "./timezone";

/** Recurrence rule and its slots, shared by Convex and the UI (docs/specs/recurring-tasks.md#rule). */

export const RECURRENCE_UNITS = ["hour", "day", "week", "month", "year"] as const;
export type RecurrenceUnit = (typeof RECURRENCE_UNITS)[number];

export type RecurrenceRule = {
  every: number;
  unit: RecurrenceUnit;
  /** JS weekdays, 0 is Sunday. Used by weekly rules. */
  weekdays: number[];
  /** 1 to 31; clamps to a short month's last day. Used by monthly and yearly rules. */
  dayOfMonth: number;
  /** 0 is January. Used by yearly rules. */
  month: number;
  /** "HH:mm" wall-clock time in the Recurrence's timezone. Unused by hourly rules. */
  time: string;
};

export const MAX_RECURRENCE_INTERVAL = 99;

export const DEFAULT_RECURRENCE_RULE: RecurrenceRule = { every: 1, unit: "week", weekdays: [1], dayOfMonth: 1, month: 0, time: "09:00" };

export const UNIT_LABEL: Record<RecurrenceUnit, [one: string, many: string]> = {
  hour: ["hour", "hours"],
  day: ["day", "days"],
  week: ["week", "weeks"],
  month: ["month", "months"],
  year: ["year", "years"],
};

/** Sunday first, indexed by JS weekday. */
export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** Monday first, the order the weekday buttons and the rule text use. */
export const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

/** A unit's short form in `convoy tasks recurrence set --every` and the MCP `recurrence` argument, e.g. `2w`. */
export const UNIT_SUFFIX: Record<RecurrenceUnit, string> = { hour: "h", day: "d", week: "w", month: "mo", year: "y" };

/** Weekdays as the CLI and MCP name them, indexed like `weekdays` (0 is Sunday). */
export const WEEKDAY_ABBREVIATIONS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** Days `month` can have, counting Feb 29. */
export function maxDayOfMonth(month: number): number {
  return new Date(Date.UTC(2024, month + 1, 0)).getUTCDate();
}

/** Why the rule cannot be stored, or null. */
export function ruleError(rule: RecurrenceRule): string | null {
  if (!Number.isInteger(rule.every) || rule.every < 1 || rule.every > MAX_RECURRENCE_INTERVAL) {
    return `Repeat interval must be a whole number from 1 to ${MAX_RECURRENCE_INTERVAL}`;
  }
  if (!TIME_PATTERN.test(rule.time)) return "Repeat time must be HH:mm";
  if (!Number.isInteger(rule.month) || rule.month < 0 || rule.month > 11) return "Repeat month must be 1 to 12";
  if (!Number.isInteger(rule.dayOfMonth) || rule.dayOfMonth < 1 || rule.dayOfMonth > 31) return "Repeat day must be 1 to 31";
  if (rule.unit === "year" && rule.dayOfMonth > maxDayOfMonth(rule.month)) {
    return `${MONTH_NAMES[rule.month]} has no day ${rule.dayOfMonth}`;
  }
  const validWeekdays = rule.weekdays.every((day) => Number.isInteger(day) && day >= 0 && day <= 6);
  if (!validWeekdays || new Set(rule.weekdays).size !== rule.weekdays.length) return "Repeat weekdays must be distinct days";
  if (rule.unit === "week" && rule.weekdays.length === 0) return "A weekly repeat needs at least one weekday";
  return null;
}

/** Same schedule; weekday order does not count. */
export function rulesEqual(a: RecurrenceRule, b: RecurrenceRule): boolean {
  const days = (rule: RecurrenceRule) => [...rule.weekdays].sort((x, y) => x - y).join(",");
  return (
    a.every === b.every &&
    a.unit === b.unit &&
    a.dayOfMonth === b.dayOfMonth &&
    a.month === b.month &&
    a.time === b.time &&
    days(a) === days(b)
  );
}

/** A form edit: a weekly rule gets Monday if it has no day, weekdays stay sorted, and a yearly day fits its month. */
export function applyRuleChange(rule: RecurrenceRule, fields: Partial<RecurrenceRule>): RecurrenceRule {
  const next = normalizeRule({ ...rule, ...fields });
  if (next.unit === "week" && next.weekdays.length === 0) next.weekdays = [...DEFAULT_RECURRENCE_RULE.weekdays];
  if (next.unit === "year") next.dayOfMonth = Math.min(next.dayOfMonth, maxDayOfMonth(next.month));
  return next;
}

/** The stored form: weekdays in ascending order. */
export function normalizeRule(rule: RecurrenceRule): RecurrenceRule {
  return { ...rule, weekdays: [...rule.weekdays].sort((x, y) => x - y) };
}

function ordinal(n: number): string {
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${suffix}`;
}

const RULE_DETAIL: Record<RecurrenceUnit, (rule: RecurrenceRule) => string> = {
  hour: () => "",
  day: (rule) => ` at ${rule.time}`,
  week: (rule) => {
    const days = WEEKDAY_ORDER.filter((day) => rule.weekdays.includes(day)).map((day) => WEEKDAY_NAMES[day].slice(0, 3));
    return ` on ${days.join(", ")} at ${rule.time}`;
  },
  month: (rule) => ` on the ${ordinal(rule.dayOfMonth)} at ${rule.time}`,
  year: (rule) => ` on ${MONTH_NAMES[rule.month].slice(0, 3)} ${rule.dayOfMonth} at ${rule.time}`,
};

/** "Every weekday at 09:00", "Every 2 weeks on Mon, Thu at 09:00". */
export function describeRule(rule: RecurrenceRule): string {
  const weekdaysOnly =
    rule.unit === "week" && rule.every === 1 && rule.weekdays.length === 5 && [1, 2, 3, 4, 5].every((day) => rule.weekdays.includes(day));
  if (weekdaysOnly) return `Every weekday at ${rule.time}`;
  const [one, many] = UNIT_LABEL[rule.unit];
  return `Every ${rule.every === 1 ? one : `${rule.every} ${many}`}${RULE_DETAIL[rule.unit](rule)}`;
}

function dayNumber(zoned: Pick<ZonedDateTime, "year" | "month" | "day">): number {
  return Math.floor(Date.UTC(zoned.year, zoned.month, zoned.day) / DAY_MS);
}

/** Monday-based week index; day 0 (1970-01-01) is a Thursday. */
function weekNumber(day: number): number {
  return Math.floor((day + 3) / 7);
}

function slotOn(rule: RecurrenceRule, timeZone: string, year: number, month: number, day: number): number {
  const [hour, minute] = rule.time.split(":").map(Number);
  return fromZoned({ year, month, day, hour, minute }, timeZone);
}

function slotOnDay(rule: RecurrenceRule, timeZone: string, day: number): number {
  const date = new Date(day * DAY_MS);
  return slotOn(rule, timeZone, date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function slotInMonth(rule: RecurrenceRule, timeZone: string, monthIndex: number): number {
  const year = Math.floor(monthIndex / 12);
  const month = monthIndex % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return slotOn(rule, timeZone, year, month, Math.min(rule.dayOfMonth, lastDay));
}

/**
 * The first slot strictly after `after`. The interval counts from `anchorAt`, the Recurrence's first slot.
 * Hourly rules step fixed hours from the anchor, so daylight saving does not shift them.
 */
export function nextSlotAfter(rule: RecurrenceRule, timeZone: string, anchorAt: number, after: number): number {
  if (rule.unit === "hour") {
    const step = rule.every * HOUR_MS;
    if (after < anchorAt) return anchorAt;
    return anchorAt + (Math.floor((after - anchorAt) / step) + 1) * step;
  }
  const anchor = toZoned(anchorAt, timeZone);
  const anchorDay = dayNumber(anchor);
  const fromDay = Math.max(anchorDay, dayNumber(toZoned(after, timeZone)));
  // A slot on `fromDay` may already be past, so each search runs one period further.
  if (rule.unit === "day") {
    const first = anchorDay + Math.ceil((fromDay - anchorDay) / rule.every) * rule.every;
    for (let day = first; ; day += rule.every) {
      const slot = slotOnDay(rule, timeZone, day);
      if (slot > after) return slot;
    }
  }
  if (rule.unit === "week") {
    const anchorWeek = weekNumber(anchorDay);
    for (let day = fromDay; day <= fromDay + 7 * (rule.every + 1); day++) {
      const weekday = (day + 4) % 7;
      if (!rule.weekdays.includes(weekday) || (weekNumber(day) - anchorWeek) % rule.every !== 0) continue;
      const slot = slotOnDay(rule, timeZone, day);
      if (slot > after) return slot;
    }
    throw new Error("A weekly repeat needs at least one weekday");
  }
  const anchorMonth = anchor.year * 12 + anchor.month;
  const fromDate = new Date(fromDay * DAY_MS);
  const fromMonth = fromDate.getUTCFullYear() * 12 + fromDate.getUTCMonth();
  if (rule.unit === "month") {
    const first = anchorMonth + Math.ceil((fromMonth - anchorMonth) / rule.every) * rule.every;
    for (let monthIndex = first; ; monthIndex += rule.every) {
      const slot = slotInMonth(rule, timeZone, monthIndex);
      if (slot > after) return slot;
    }
  }
  const fromYear = Math.floor(fromMonth / 12);
  const firstYear = anchor.year + Math.ceil((fromYear - anchor.year) / rule.every) * rule.every;
  for (let year = firstYear; ; year += rule.every) {
    const slot = slotInMonth(rule, timeZone, year * 12 + rule.month);
    if (slot > after) return slot;
  }
}

/** The first slot of a new Recurrence: the next matching time, or the next full hour for an hourly rule. */
export function firstSlotAfter(rule: RecurrenceRule, timeZone: string, now: number): number {
  if (rule.unit === "hour") {
    // Every offset is a multiple of 15 minutes, so a local :00 falls on a UTC quarter hour. Stepping instants,
    // not the wall clock, keeps a clock change (even a half-hour one) from shifting the anchor.
    const quarter = 15 * 60_000;
    let at = now - (now % quarter) + quarter;
    while (toZoned(at, timeZone).minute !== 0) at += quarter;
    return at;
  }
  return nextSlotAfter({ ...rule, every: 1 }, timeZone, now, now);
}

/** The next `count` slots after `after`. */
export function nextSlots(rule: RecurrenceRule, timeZone: string, anchorAt: number, after: number, count: number): number[] {
  const slots: number[] = [];
  let cursor = after;
  while (slots.length < count) {
    cursor = nextSlotAfter(rule, timeZone, anchorAt, cursor);
    slots.push(cursor);
  }
  return slots;
}
