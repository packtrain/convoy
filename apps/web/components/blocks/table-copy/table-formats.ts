import type { TableData } from "streamdown";

// Clipboard formats for a rendered table (docs/specs/cli-thread-table-copy.md).

const clean = (cell: string | undefined) => (cell ?? "").replace(/\s+/g, " ").trim();

function grid({ headers, rows }: TableData): string[][] {
  const columns = Math.max(headers.length, ...rows.map((row) => row.length));
  return [headers, ...rows].map((row) => Array.from({ length: columns }, (_, i) => clean(row[i])));
}

// ponytail: code-point width; wide CJK/emoji glyphs misalign. Use a wcwidth table if users hit it.
const width = (text: string) => [...text].length;

export function tableToAlignedText(data: TableData): string {
  const [header, ...body] = grid(data);
  const widths = header.map((_, i) => Math.max(...[header, ...body].map((row) => width(row[i]))));
  const line = (cells: string[]) =>
    cells.map((cell, i) => cell + " ".repeat(widths[i] - width(cell))).join("  ").trimEnd();
  return [line(header), line(widths.map((w) => "-".repeat(w))), ...body.map(line)].join("\n");
}

const CELL_STYLE = "border:1px solid #d4d4d4;padding:6px 10px;text-align:left;vertical-align:top";

export function tableToHtml(data: TableData): string {
  const [header, ...body] = grid(data);
  const table = document.createElement("table");
  table.setAttribute("style", "border-collapse:collapse");
  const addRow = (parent: HTMLElement, cells: string[], tag: "th" | "td") => {
    const tr = parent.appendChild(document.createElement("tr"));
    for (const text of cells) {
      const cell = tr.appendChild(document.createElement(tag));
      cell.setAttribute("style", tag === "th" ? `${CELL_STYLE};font-weight:600;background:#f5f5f5` : CELL_STYLE);
      cell.textContent = text;
    }
  };
  addRow(table.appendChild(document.createElement("thead")), header, "th");
  const tbody = table.appendChild(document.createElement("tbody"));
  for (const row of body) addRow(tbody, row, "td");
  return table.outerHTML;
}

const SCALE = 2;
const PAD_X = 12;
const ROW_HEIGHT = 32;
// Safari caps a canvas at 16.7M pixels; Chromium fails past 32k on a side.
const MAX_PIXELS = 16_777_216;
const MAX_SIDE = 16_384;

export class TableTooLargeError extends Error {
  constructor() {
    super("Table is too large for an image. Copy it as HTML or aligned text.");
  }
}

/** Throws synchronously when the table can't be drawn, so the caller can toast before the clipboard write. */
export function tableToPng(data: TableData): Promise<Blob> {
  const rows = grid(data);
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is not available");

  const family = getComputedStyle(document.body).fontFamily || "sans-serif";
  const fontFor = (row: number) => `${row === 0 ? 600 : 400} 14px ${family}`;
  const widths = rows[0].map((_, col) =>
    Math.ceil(Math.max(...rows.map((row, r) => ((ctx.font = fontFor(r)), ctx.measureText(row[col]).width)))) + PAD_X * 2
  );
  // +1 keeps the right and bottom half-pixel grid lines inside the image.
  const totalWidth = widths.reduce((sum, w) => sum + w, 0) + 1;
  const totalHeight = rows.length * ROW_HEIGHT + 1;
  const scale = Math.min(
    SCALE,
    MAX_SIDE / totalWidth,
    MAX_SIDE / totalHeight,
    Math.sqrt(MAX_PIXELS / (totalWidth * totalHeight))
  );
  if (scale < 1) throw new TableTooLargeError();
  canvas.width = Math.floor(totalWidth * scale);
  canvas.height = Math.floor(totalHeight * scale);

  // Resizing resets the context, so styles are set after it.
  ctx.scale(scale, scale);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, totalWidth, totalHeight);
  ctx.fillStyle = "#f5f5f5";
  ctx.fillRect(0, 0, totalWidth, ROW_HEIGHT);
  ctx.strokeStyle = "#d4d4d4";
  ctx.lineWidth = 1;
  ctx.textBaseline = "middle";
  rows.forEach((row, r) => {
    ctx.font = fontFor(r);
    let x = 0;
    row.forEach((cell, col) => {
      ctx.strokeRect(x + 0.5, r * ROW_HEIGHT + 0.5, widths[col], ROW_HEIGHT);
      ctx.fillStyle = "#171717";
      ctx.fillText(cell, x + PAD_X, r * ROW_HEIGHT + ROW_HEIGHT / 2);
      x += widths[col];
    });
  });

  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG encoding failed"))), "image/png")
  );
}
