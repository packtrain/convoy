import { describe, expect, test } from "vitest";
import { applyRuleChange, describeRule, firstSlotAfter, nextSlotAfter, nextSlots, ruleError, type RecurrenceRule } from "./rule";
import { canonicalTimeZone, formatZoned } from "./timezone";

const base: RecurrenceRule = { every: 1, unit: "week", weekdays: [1], dayOfMonth: 1, month: 0, time: "09:00" };
const iso = (ms: number) => new Date(ms).toISOString();
const at = (value: string) => Date.parse(value);

describe("describeRule", () => {
  test("names each unit", () => {
    expect(describeRule({ ...base, unit: "hour", every: 6 })).toBe("Every 6 hours");
    expect(describeRule({ ...base, unit: "day" })).toBe("Every day at 09:00");
    expect(describeRule({ ...base, every: 2, weekdays: [4, 1] })).toBe("Every 2 weeks on Mon, Thu at 09:00");
    expect(describeRule({ ...base, weekdays: [1, 2, 3, 4, 5] })).toBe("Every weekday at 09:00");
    expect(describeRule({ ...base, unit: "month", dayOfMonth: 31 })).toBe("Every month on the 31st at 09:00");
    expect(describeRule({ ...base, unit: "year", month: 1, dayOfMonth: 29 })).toBe("Every year on Feb 29 at 09:00");
  });
});

describe("applyRuleChange", () => {
  test("seeds Monday when a rule without weekdays turns weekly, keeps weekdays sorted, and clamps a yearly day", () => {
    expect(applyRuleChange({ ...base, unit: "day", weekdays: [] }, { unit: "week" }).weekdays).toEqual([1]);
    expect(applyRuleChange(base, { weekdays: [4, 1] }).weekdays).toEqual([1, 4]);
    expect(applyRuleChange({ ...base, unit: "year", dayOfMonth: 31 }, { month: 1 }).dayOfMonth).toBe(29);
  });
});

describe("ruleError", () => {
  test("accepts a valid rule and rejects bad fields", () => {
    expect(ruleError(base)).toBeNull();
    expect(ruleError({ ...base, every: 0 })).toMatch(/1 to 99/);
    expect(ruleError({ ...base, every: 1.5 })).toMatch(/1 to 99/);
    expect(ruleError({ ...base, time: "9:00" })).toMatch(/HH:mm/);
    expect(ruleError({ ...base, weekdays: [] })).toMatch(/at least one weekday/);
    expect(ruleError({ ...base, weekdays: [1, 1] })).toMatch(/distinct/);
    expect(ruleError({ ...base, unit: "year", month: 3, dayOfMonth: 31 })).toBe("April has no day 31");
    expect(ruleError({ ...base, unit: "year", month: 1, dayOfMonth: 29 })).toBeNull();
  });
});

describe("slots", () => {
  test("weekly Monday 09:00 in Tokyo is Monday 00:00 UTC", () => {
    const now = at("2026-12-03T12:00:00Z"); // Thursday
    const first = firstSlotAfter(base, "Asia/Tokyo", now);
    expect(iso(first)).toBe("2026-12-07T00:00:00.000Z");
    expect(nextSlots(base, "Asia/Tokyo", first, now, 3).map(iso)).toEqual([
      "2026-12-07T00:00:00.000Z",
      "2026-12-14T00:00:00.000Z",
      "2026-12-21T00:00:00.000Z",
    ]);
  });

  test("a daily wall-clock time keeps its hour across a daylight saving change", () => {
    const rule: RecurrenceRule = { ...base, unit: "day" };
    const now = at("2026-03-07T15:00:00Z"); // Mar 7, 10:00 in New York, after the slot
    const first = firstSlotAfter(rule, "America/New_York", now);
    expect(nextSlots(rule, "America/New_York", first, now, 2).map(iso)).toEqual([
      "2026-03-08T13:00:00.000Z", // 09:00 EDT
      "2026-03-09T13:00:00.000Z",
    ]);
    expect(iso(nextSlotAfter(rule, "America/New_York", first, at("2026-03-06T00:00:00Z")))).toBe("2026-03-08T13:00:00.000Z");
  });

  test("a time inside the spring-forward gap moves to after the gap", () => {
    const rule: RecurrenceRule = { ...base, unit: "day", time: "02:30" };
    const slot = nextSlotAfter(rule, "America/New_York", at("2026-03-07T12:00:00Z"), at("2026-03-08T05:00:00Z"));
    expect(iso(slot)).toBe("2026-03-08T07:30:00.000Z"); // 03:30 EDT
  });

  test("east of UTC, a gap time moves forward and a repeated time takes the first", () => {
    const rule: RecurrenceRule = { ...base, unit: "day", time: "02:30" };
    const anchor = at("2026-03-27T12:00:00Z");
    // Berlin springs forward at 02:00 on Mar 29: 02:30 does not exist, 03:30 CEST does.
    expect(iso(nextSlotAfter(rule, "Europe/Berlin", anchor, at("2026-03-28T23:00:00Z")))).toBe("2026-03-29T01:30:00.000Z");
    // Saved at 01:45 CET that day, the slot is still ahead.
    expect(iso(nextSlotAfter(rule, "Europe/Berlin", anchor, at("2026-03-29T00:45:00Z")))).toBe("2026-03-29T01:30:00.000Z");
    // Berlin falls back on Oct 25: 02:30 happens twice; the first is 02:30 CEST.
    expect(iso(nextSlotAfter(rule, "Europe/Berlin", anchor, at("2026-10-24T23:00:00Z")))).toBe("2026-10-25T00:30:00.000Z");
    // Sydney springs forward on Oct 4.
    expect(iso(nextSlotAfter(rule, "Australia/Sydney", anchor, at("2026-10-03T14:00:00Z")))).toBe("2026-10-03T16:30:00.000Z");
  });

  test("the first hourly slot is the next full hour, also in the repeated fall-back hour", () => {
    const rule: RecurrenceRule = { ...base, unit: "hour", every: 1 };
    // 01:30 EDT on Nov 1; the next full hour is 01:00 EST, 30 minutes later.
    expect(iso(firstSlotAfter(rule, "America/New_York", at("2026-11-01T05:30:00Z")))).toBe("2026-11-01T06:00:00.000Z");
    // Lord Howe falls back half an hour at 02:00 on Apr 5: from 01:45 the next full hour is 02:00 after it.
    expect(iso(firstSlotAfter(rule, "Australia/Lord_Howe", at("2026-04-04T14:45:00Z")))).toBe("2026-04-04T15:30:00.000Z");
    // A zone with a half-hour offset still lands on its own full hour.
    expect(iso(firstSlotAfter(rule, "Asia/Kolkata", at("2026-12-03T12:10:00Z")))).toBe("2026-12-03T12:30:00.000Z");
  });

  test("hourly rules step fixed hours from the first slot", () => {
    const rule: RecurrenceRule = { ...base, unit: "hour", every: 6 };
    const first = firstSlotAfter(rule, "America/New_York", at("2026-03-08T05:20:00Z"));
    expect(iso(first)).toBe("2026-03-08T06:00:00.000Z");
    expect(iso(nextSlotAfter(rule, "America/New_York", first, first))).toBe("2026-03-08T12:00:00.000Z");
  });

  test("every 2 weeks counts weeks from the first slot", () => {
    const rule: RecurrenceRule = { ...base, every: 2, weekdays: [1, 4] };
    const first = firstSlotAfter(rule, "UTC", at("2026-12-01T12:00:00Z")); // Tuesday
    expect(nextSlots(rule, "UTC", first, at("2026-12-01T12:00:00Z"), 4).map(iso)).toEqual([
      "2026-12-03T09:00:00.000Z", // Thu, first week
      "2026-12-14T09:00:00.000Z", // Mon, two weeks on
      "2026-12-17T09:00:00.000Z",
      "2026-12-28T09:00:00.000Z",
    ]);
  });

  test("a monthly day clamps to a short month's last day", () => {
    const rule: RecurrenceRule = { ...base, unit: "month", dayOfMonth: 31 };
    const first = firstSlotAfter(rule, "UTC", at("2027-01-31T10:00:00Z"));
    expect(nextSlots(rule, "UTC", first, at("2027-01-31T10:00:00Z"), 2).map(iso)).toEqual([
      "2027-02-28T09:00:00.000Z",
      "2027-03-31T09:00:00.000Z",
    ]);
  });

  test("Feb 29 runs on Feb 28 in a year without one", () => {
    const rule: RecurrenceRule = { ...base, unit: "year", month: 1, dayOfMonth: 29 };
    const now = at("2026-12-03T00:00:00Z");
    const first = firstSlotAfter(rule, "UTC", now);
    expect(nextSlots(rule, "UTC", first, now, 2).map(iso)).toEqual(["2027-02-28T09:00:00.000Z", "2028-02-29T09:00:00.000Z"]);
  });
});

test("canonicalTimeZone", () => {
  expect(canonicalTimeZone("Europe/Kyiv")).toBe("Europe/Kyiv");
  expect(canonicalTimeZone("asia/tokyo")).toBe("Asia/Tokyo");
  expect(canonicalTimeZone("Mars/Olympus")).toBeNull();
  expect(canonicalTimeZone("+05:30")).toBeNull();
});

test("formatZoned writes the wall clock in the zone, zero-padded", () => {
  expect(formatZoned(at("2026-12-31T22:59:00Z"), "Europe/Berlin")).toBe("2026-12-31 23:59");
  expect(formatZoned(at("2027-01-05T00:07:00Z"), "UTC")).toBe("2027-01-05 00:07");
});
