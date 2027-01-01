import { expect, test } from "vitest";
import { folderDistinctions } from "./naming";

// project-artifacts-page.test.tsx shows the day on the page; the ties need folders made together, which no UI test has.
test("namesakes get the shortest label that tells all of them apart", () => {
  const folder = (_id: string, name: string, createdAt: Date) => ({ _id, name, createdAt: createdAt.getTime() });
  const labels = (...folders: ReturnType<typeof folder>[]) => [...folderDistinctions(folders).values()];
  const morning = new Date(2026, 2, 5, 9, 30);

  expect(labels(folder("a", "Design", morning), folder("b", "Plans", morning))).toEqual([]);
  const days = labels(folder("a", "Design", morning), folder("b", "design", new Date(2026, 2, 6)));
  expect(days).toEqual([morning, new Date(2026, 2, 6)].map((date) => date.toLocaleDateString(undefined, { dateStyle: "medium" })));
  const times = labels(folder("a", "Design", morning), folder("b", "Design", new Date(2026, 2, 5, 9, 31)));
  expect(times[0]).toContain("30");
  expect(times[1]).toContain("31");
  // Made in one minute, as a script does: the end of the ID, as in the mention menu.
  const ids = labels(folder("x11111", "Design", morning), folder("x22222", "Design", morning));
  expect(ids[0]).toMatch(/ · 11111$/);
  expect(ids[1]).toMatch(/ · 22222$/);
  // A card has room for the day only, or the time alone when the days match.
  const short = (...dates: Date[]) => [...folderDistinctions(dates.map((date, index) => folder(`x${index}1111`, "Design", date)), "short").values()];
  const monthDay = (date: Date) => date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const time = (date: Date) => date.toLocaleTimeString(undefined, { timeStyle: "short" });
  const [minuteLater, nextDay, nextYear] = [new Date(2026, 2, 5, 9, 31), new Date(2026, 2, 6), new Date(2027, 2, 5, 9, 30)];
  expect(short(morning, nextDay)).toEqual([morning, nextDay].map(monthDay));
  expect(short(morning, minuteLater)).toEqual([morning, minuteLater].map(time));
  expect(short(morning, nextYear)).toEqual([morning, nextYear].map((date) => date.toLocaleDateString(undefined, { dateStyle: "short" })));
  expect(short(morning, morning)).toEqual(["01111", "11111"]);
  expect(new Set(labels(folder("a11111", "Design", morning), folder("b11111", "Design", morning))).size).toBe(2);
});
