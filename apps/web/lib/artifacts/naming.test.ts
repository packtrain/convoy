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
  // Found in folders of other names, they are apart already; in folders of one name they aren't.
  const found = (_id: string, parent: string) => ({ ...folder(_id, "Design", morning), path: [{ name: parent }] });
  expect(labels(found("a", "Web"), found("b", "App"))).toEqual([]);
  expect(labels(found("a", "Web"), found("b", "web"))).toHaveLength(2);
  // Still a date, for the tooltip's "Created on".
  const day = morning.toLocaleDateString(undefined, { dateStyle: "medium" });
  expect(labels(folder("a11111", "Design", morning), folder("b11111", "Design", morning))).toEqual([`${day} · a11111`, `${day} · b11111`]);
});
