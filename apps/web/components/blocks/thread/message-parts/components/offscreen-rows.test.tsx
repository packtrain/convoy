/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { anchoredRowKeys, OffscreenRows, releaseOffscreenRows, renderEveryOffscreenRow } from "./offscreen-rows";

let observed = new Map<Element, IntersectionObserverCallback>();

/** Reports the row holding `text` (or its empty placeholder at `index`) as near or far. */
function setNear(row: Element, isIntersecting: boolean, height = 0) {
  const callback = observed.get(row);
  if (!callback) {
    throw new Error("row is not observed");
  }
  act(() =>
    callback(
      [{ isIntersecting, target: row, boundingClientRect: { height } } as unknown as IntersectionObserverEntry],
      {} as IntersectionObserver
    )
  );
}

function rowAt(container: HTMLElement, index: number): HTMLElement {
  return container.querySelectorAll<HTMLElement>(".row")[index];
}

function renderRows(count: number) {
  return render(
    <OffscreenRows
      count={count}
      rowClassName="row"
      rowKey={(index) => `r${index}`}
      renderRow={(index) => <span>item {index}</span>}
    />
  );
}

describe("OffscreenRows (OS-3182)", () => {
  beforeEach(() => {
    observed = new Map();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(private callback: IntersectionObserverCallback) {}
        observe(element: Element) {
          observed.set(element, this.callback);
        }
        unobserve(element: Element) {
          observed.delete(element);
        }
        disconnect() {
          observed.clear();
        }
      }
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("renders the newest 50 rows and holds older ones as estimated blocks", () => {
    const { container } = renderRows(80);

    expect(screen.queryByText("item 29")).toBeNull();
    expect(screen.getByText("item 30")).toBeDefined();
    expect(screen.getByText("item 79")).toBeDefined();
    expect(rowAt(container, 0).style.height).toBe("32px");
    // Every row keeps its wrapper, and only the older 30 are observed.
    expect(container.querySelectorAll(".row")).toHaveLength(80);
    expect(observed.size).toBe(30);
  });

  test("an older row renders near the viewport and keeps its measured height when it leaves", () => {
    const { container } = renderRows(80);

    setNear(rowAt(container, 0), true);
    expect(screen.getByText("item 0")).toBeDefined();

    setNear(rowAt(container, 0), false, 731);
    expect(screen.queryByText("item 0")).toBeNull();
    expect(rowAt(container, 0).style.height).toBe("731px");
  });

  test("a row stays mounted while a disclosure inside it is open (review rounds 1 and 2)", () => {
    function Toggle({ index }: { index: number }) {
      const [open, setOpen] = useState(false);
      return (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          toggle {index}
        </button>
      );
    }
    const { container } = render(
      <OffscreenRows count={80} rowClassName="row" rowKey={(index) => `r${index}`} renderRow={(index) => <Toggle index={index} />} />
    );

    setNear(rowAt(container, 0), true);
    fireEvent.click(screen.getByText("toggle 0"));
    setNear(rowAt(container, 0), false, 40);
    expect(screen.getByText("toggle 0")).toBeDefined();

    // Closed without leaving (a live group collapsing does the same): the next exit unmounts it.
    setNear(rowAt(container, 0), true);
    fireEvent.click(screen.getByText("toggle 0"));
    setNear(rowAt(container, 0), false, 40);
    expect(screen.queryByText("toggle 0")).toBeNull();
  });

  test("a row kept by keepRow is never observed", () => {
    const { container } = render(
      <OffscreenRows
        count={80}
        rowClassName="row"
        keepRow={(index) => index === 3}
        rowKey={(index) => `r${index}`}
        renderRow={(index) => <span>item {index}</span>}
      />
    );

    expect(screen.getByText("item 3")).toBeDefined();
    expect(observed.has(rowAt(container, 3))).toBe(false);
  });

  test("rows loaded above keep every mounted row and its state (review rounds 1 and 2)", () => {
    function Toggle({ label }: { label: string }) {
      const [open, setOpen] = useState(false);
      return (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          {label}
        </button>
      );
    }
    const list = (ids: (string | undefined)[]) => {
      const keys = anchoredRowKeys(ids.length, (index) => (ids[index] ? [ids[index]] : []));
      return (
        <OffscreenRows
          count={ids.length}
          rowClassName="row"
          rowKey={(index) => keys[index]}
          renderRow={(index) => <Toggle label={ids[index] ?? `text after ${keys[index]}`} />}
        />
      );
    };
    // Tool rows alternate with text rows, which have no id.
    const loaded = Array.from({ length: 60 }, (_, index) => (index % 2 === 0 ? `toolu_${index}` : undefined));
    const { rerender } = render(list(loaded));
    const tool = screen.getByText("toolu_40");
    const text = screen.getByText("text after id:toolu_40~1");
    fireEvent.click(tool);

    rerender(list([...Array.from({ length: 30 }, (_, index) => `earlier_${index}`), ...loaded]));

    expect(screen.getByText("toolu_40")).toBe(tool);
    expect(tool.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("text after id:toolu_40~1")).toBe(text);
  });

  test("without scroll anchoring, a row above the viewport that changes height shifts the scroller (review rounds 1 and 2)", () => {
    vi.stubGlobal("CSS", { supports: () => false });
    let resize: ResizeObserverCallback = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: ResizeObserverCallback) {
          resize = callback;
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    const heights = new Map<Element, number>();
    const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!;
    const rect = HTMLElement.prototype.getBoundingClientRect;
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return heights.get(this) ?? 0;
      },
    });
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return { top: this.classList.contains("row") ? -3000 : 0 } as DOMRect;
    };
    const grow = (row: Element, height: number) => {
      heights.set(row, height);
      act(() => resize([{ target: row } as unknown as ResizeObserverEntry], {} as ResizeObserver));
    };
    try {
      const { container } = render(
        <div style={{ overflowY: "auto" }}>
          <OffscreenRows count={80} rowClassName="row" rowKey={(index) => `r${index}`} renderRow={(index) => <p>item {index}</p>} />
        </div>
      );
      const scroller = container.firstElementChild as HTMLElement;
      scroller.scrollTop = 5000;
      const row = rowAt(container, 0);

      grow(row, 32); // first observation: nothing to compensate
      grow(row, 500); // revealed
      grow(row, 700); // Markdown replaces the plain first render
      expect(scroller.scrollTop).toBe(5000 + 468 + 200);

      grow(row, 700); // hidden into an equal-height block
      expect(scroller.scrollTop).toBe(5668);
    } finally {
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeight);
      HTMLElement.prototype.getBoundingClientRect = rect;
    }
  });

  test("without scroll anchoring, a nested row above the viewport is compensated once (review round 3 #2)", () => {
    vi.stubGlobal("CSS", { supports: () => false });
    let resize: ResizeObserverCallback = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: ResizeObserverCallback) {
          resize = callback;
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    const heights = new Map<Element, number>();
    const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!;
    const rect = HTMLElement.prototype.getBoundingClientRect;
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return heights.get(this) ?? 0;
      },
    });
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return { top: this.dataset.offscreenRow !== undefined ? -3000 : 0 } as DOMRect;
    };
    const report = (rows: [Element, number][]) => {
      for (const [row, height] of rows) heights.set(row, height);
      act(() => resize(rows.map(([target]) => ({ target }) as unknown as ResizeObserverEntry), {} as ResizeObserver));
    };
    try {
      const { container } = render(
        <div style={{ overflowY: "auto" }}>
          <OffscreenRows
            count={1}
            rowClassName="outer"
            rowKey={() => "outer"}
            renderRow={() => <OffscreenRows count={1} rowClassName="inner" rowKey={() => "inner"} renderRow={() => <p>nested</p>} />}
          />
        </div>
      );
      const scroller = container.firstElementChild as HTMLElement;
      scroller.scrollTop = 600;
      const outer = container.querySelector(".outer")!;
      const inner = container.querySelector(".inner")!;
      report([[outer, 60], [inner, 40]]);

      report([[outer, 160], [inner, 140]]);
      expect(scroller.scrollTop).toBe(700);
    } finally {
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeight);
      HTMLElement.prototype.getBoundingClientRect = rect;
    }
  });

  test("print renders every loaded row, and releases the far ones afterwards (review round 3 #5)", () => {
    const { container } = renderRows(80);
    expect(screen.queryByText("item 0")).toBeNull();

    act(() => renderEveryOffscreenRow());
    expect(screen.getByText("item 0")).toBeDefined();

    act(() => releaseOffscreenRows());
    expect(screen.queryByText("item 0")).toBeNull();
    // A row the observer last reported near stays.
    setNear(rowAt(container, 1), true);
    act(() => renderEveryOffscreenRow());
    act(() => releaseOffscreenRows());
    expect(screen.getByText("item 1")).toBeDefined();
  });

  test("a row inside the selection stays mounted until the selection clears (review round 3 #6)", () => {
    const { container } = renderRows(80);
    setNear(rowAt(container, 0), true);
    const text = screen.getByText("item 0");
    const selection = document.getSelection()!;
    selection.selectAllChildren(text);

    setNear(rowAt(container, 0), false, 40);
    expect(screen.getByText("item 0")).toBe(text);

    act(() => {
      selection.removeAllRanges();
      document.dispatchEvent(new Event("selectionchange"));
    });
    expect(screen.queryByText("item 0")).toBeNull();
  });

  test("renders everything without IntersectionObserver", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    renderRows(80);

    expect(screen.getByText("item 0")).toBeDefined();
    expect(screen.getByText("item 79")).toBeDefined();
  });
});

describe("anchoredRowKeys", () => {
  test("keys rows by id, and rows without one by the id above plus an offset, or the first id below", () => {
    const ids = [[], ["a"], [], [], ["b"], ["a"]];
    expect(anchoredRowKeys(ids.length, (index) => ids[index])).toEqual(["id:a~-1", "id:a", "id:a~1", "id:a~2", "id:b", "id:a#5"]);
  });

  test("rows before the first id anchor to it, so earlier rows loading above leave them alone (review round 3 #1)", () => {
    const memory = new Map<string, string>();
    const loaded = [[], [], ["t5"], []];
    const keys = anchoredRowKeys(loaded.length, (index) => loaded[index], memory);
    expect(keys).toEqual(["id:t5~-2", "id:t5~-1", "id:t5", "id:t5~1"]);
    const prepended = [["t1"], [], ...loaded];
    expect(anchoredRowKeys(prepended.length, (index) => prepended[index], memory)).toEqual(["id:t1", "id:t1~1", ...keys]);
    expect(anchoredRowKeys(3, () => [])).toEqual(["start~1", "start~2", "start~3"]);
  });

  test("a group keeps its key when tools join at either end", () => {
    const memory = new Map<string, string>();
    expect(anchoredRowKeys(1, () => ["t2", "t3"], memory)).toEqual(["id:t2"]);
    expect(anchoredRowKeys(1, () => ["t1", "t2", "t3", "t4"], memory)).toEqual(["id:t2"]);
  });
});
