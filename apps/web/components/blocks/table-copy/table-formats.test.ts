// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { tableToAlignedText, tableToHtml, tableToPng } from "./table-formats";

const data = {
  headers: ["Name", "Status"],
  rows: [
    ["OS-1", "Done"],
    ["Longer  name\nwrapped", "<b>&"],
    ["Short"],
  ],
};

test("aligned text pads columns, collapses whitespace, and fills short rows", () => {
  expect(tableToAlignedText(data)).toBe(
    [
      "Name                 Status",
      "-------------------  ------",
      "OS-1                 Done",
      "Longer name wrapped  <b>&",
      "Short",
    ].join("\n")
  );
});

test("HTML escapes cell text and keeps header and body rows", () => {
  const table = new DOMParser().parseFromString(tableToHtml(data), "text/html").querySelector("table")!;
  expect([...table.querySelectorAll("thead th")].map((th) => th.textContent)).toEqual(["Name", "Status"]);
  expect(table.querySelectorAll("tbody tr")).toHaveLength(3);
  expect(table.querySelector("tbody tr:nth-child(2) td:nth-child(2)")!.innerHTML).toBe("&lt;b&gt;&amp;");
  expect(table.querySelector("b")).toBeNull();
});

function stubCanvas() {
  const ctx = new Proxy({ measureText: () => ({ width: 40 }) } as Record<string, unknown>, {
    get: (target, key) => target[key as string] ?? (() => {}),
    set: () => true,
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => done(new Blob()));
}

afterEach(() => vi.restoreAllMocks());

test("PNG encodes a small table", async () => {
  stubCanvas();
  await expect(tableToPng(data)).resolves.toBeInstanceOf(Blob);
});

test("PNG refuses a table past the canvas size limit before the clipboard write", () => {
  stubCanvas();
  const rows = Array.from({ length: 1100 }, (_, i) => [`OS-${i}`, "Done"]);
  expect(() => tableToPng({ headers: ["Task", "Status"], rows })).toThrow(
    "Table is too large for an image. Copy it as HTML or aligned text."
  );
});
