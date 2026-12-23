/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { StrictMode } from "react";
import { measureTranscriptRows, useThreadDetailMessageVisibility } from "./use-thread-detail-message-visibility";

function createMessages(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    _id: `message_${index + 1}`,
    role: "user" as const,
    processedAt: 1 as number | undefined,
  }));
}

function user(id: string) {
  return { _id: id, role: "user" as const, processedAt: 1 as number | undefined };
}

function assistant(id: string) {
  return { _id: id, role: "assistant" as const };
}

function range(from: number, to: number) {
  return Array.from({ length: to - from + 1 }, (_, index) => `message_${from + index}`);
}

function ids(messages: Array<{ _id: string }>) {
  return messages.map((message) => message._id);
}

function measureAll(messages: Array<{ _id: string }>, rowHeight: number, viewportHeight: number) {
  return () => ({
    following: true,
    viewportHeight,
    heightById: new Map(messages.map((message) => [message._id, rowHeight])),
  });
}

type VisibilityProps = Partial<Parameters<typeof useThreadDetailMessageVisibility>[0]> & {
  messages: Parameters<typeof useThreadDetailMessageVisibility>[0]["messages"];
};

function renderVisibility(initialProps: VisibilityProps) {
  return renderHook(
    (props: VisibilityProps) =>
      useThreadDetailMessageVisibility({
        threadId: "thread_1",
        loadedChunkCount: props.messages.length,
        hasOlderChunks: false,
        isLoadingOlderChunks: false,
        loadOlderChunks: vi.fn(),
        ...initialProps,
        ...props,
      }),
    { initialProps }
  );
}

describe("useThreadDetailMessageVisibility", () => {
  beforeEach(() => {
    // The sizing pass waits two frames for real layout; run it at once here.
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {});
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  test("a fixed start opens on that many rows, keeps new ones, and shows the rest on request", () => {
    const { result, rerender } = renderVisibility({ messages: createMessages(6), fixedStartRows: 2, measure: measureAll(createMessages(8), 10, 1000) });
    expect(ids(result.current.visibleMessages)).toEqual(range(5, 6));

    rerender({ messages: createMessages(8) });
    expect(ids(result.current.visibleMessages)).toEqual(range(5, 8));

    act(() => result.current.handleShowOlderMessages());
    expect(ids(result.current.visibleMessages)).toEqual(range(1, 8));
  });

  test("shows the newest ten rows before anything is measured", () => {
    const { result } = renderVisibility({ messages: createMessages(101) });

    expect(ids(result.current.visibleMessages)).toEqual(range(92, 101));
    expect(result.current.showOlderMessagesCut).toBe(true);
    expect(result.current.showOlderMessagesLabel).toBe("Show earlier messages");
  });

  test("keeps a large reply visible after a short send", () => {
    // OS-3173: a part budget cut the whole oversized reply once a short
    // follow-up consumed it, leaving only the new message on screen.
    const messages = [...createMessages(20), assistant("big_reply"), user("follow_up")];
    const { result } = renderVisibility({ messages });

    expect(ids(result.current.visibleMessages)).toContain("big_reply");
    expect(result.current.visibleMessages).toHaveLength(10);
  });

  test("adds rows above until one viewport above the visible one is filled", () => {
    // 90 px rows in a 1,000 px viewport: 23 rows reach 2,000 px.
    const messages = createMessages(60);
    const { result } = renderVisibility({ messages, measure: measureAll(messages, 90, 1000) });

    expect(result.current.visibleMessages).toHaveLength(23);
  });

  test("caps the buffer at thirty rows however short they are", () => {
    const messages = createMessages(60);
    const { result } = renderVisibility({ messages, measure: measureAll(messages, 10, 1000) });

    expect(result.current.visibleMessages).toHaveLength(30);
  });

  test("keeps ten rows when they already fill two viewports", () => {
    const messages = createMessages(60);
    const { result } = renderVisibility({ messages, measure: measureAll(messages, 400, 700) });

    expect(result.current.visibleMessages).toHaveLength(10);
  });

  test("measures rows that were not mounted before settling the buffer", () => {
    // Pass one sees only the ten mounted rows and guesses 84 px for the rest
    // (22 rows). Pass two reads the rows it added, which are taller: 10 rows.
    const messages = createMessages(60);
    const measure = vi.fn(() => ({
      following: true,
      viewportHeight: 1000,
      heightById: new Map(messages.map((message) => [message._id, 200])),
    }));
    measure.mockImplementationOnce(() => ({
      following: true,
      viewportHeight: 1000,
      heightById: new Map(messages.slice(-10).map((message) => [message._id, 100])),
    }));
    const { result } = renderVisibility({ messages, measure });

    expect(result.current.visibleMessages).toHaveLength(10);
    expect(measure).toHaveBeenCalledTimes(2);
  });

  test("does not count inline steers or strip messages as rows", () => {
    const messages = [
      ...createMessages(20),
      { ...user("steer"), steeredAt: 5 },
      assistant("steered_reply"),
      { _id: "queued", role: "user" as const, processedAt: undefined },
    ];
    const { result } = renderVisibility({ messages, queueInStrip: true });

    // Ten own rows: the reply and nine before it; the steer and the queued
    // message ride along without taking a slot.
    expect(ids(result.current.visibleMessages)).toEqual([
      ...range(12, 20),
      "steer",
      "steered_reply",
      "queued",
    ]);
  });

  test("slides by one row when a new row arrives at the live end, and lets the cache release history", () => {
    const onSlideToLive = vi.fn();
    const { result, rerender } = renderVisibility({ messages: createMessages(30), onSlideToLive });
    expect(ids(result.current.visibleMessages)).toEqual(range(21, 30));
    expect(onSlideToLive).not.toHaveBeenCalled();

    rerender({ messages: createMessages(31) });

    expect(ids(result.current.visibleMessages)).toEqual(range(22, 31));
    expect(onSlideToLive).toHaveBeenCalledTimes(1);
    expect(onSlideToLive).toHaveBeenCalledWith("message_22");
  });

  test("keeps the top row while the reader is scrolled away from the live end", () => {
    const onSlideToLive = vi.fn();
    const measure = vi.fn(() => ({ following: true, viewportHeight: 0, heightById: new Map<string, number>() }));
    const { result, rerender } = renderVisibility({ messages: createMessages(30), measure, onSlideToLive });

    measure.mockImplementation(() => ({ following: false, viewportHeight: 0, heightById: new Map() }));
    rerender({ messages: createMessages(32) });

    expect(ids(result.current.visibleMessages)).toEqual(range(21, 32));
    expect(onSlideToLive).not.toHaveBeenCalled();
  });

  /**
   * Rows of 100 px (a far row reads at its 240 px placeholder height); the row
   * at index `state.top` sits at the viewport top, message_45 holds an open disclosure.
   */
  function readerSetup() {
    const state = { following: true, top: 19, held: 44, messages: createMessages(50) };
    const rendered: { view?: ReturnType<typeof renderVisibility> } = {};
    const measure = () => ({
      following: state.following,
      viewportHeight: 1000,
      heightById: new Map(state.messages.map((message) => [message._id, rendered.view?.result.current.farRowHeights.has(message._id) ? 240 : 100])),
      boxById: new Map(
        state.messages.map((message, index) => [
          message._id,
          { top: (index - state.top) * 100, bottom: (index - state.top + 1) * 100, held: index === state.held },
        ])
      ),
    });
    const scroller = document.createElement("div");
    const content = document.createElement("div");
    scroller.append(content);
    const view = renderVisibility({ messages: state.messages, measure, isFollowing: () => state.following, scrollElement: () => scroller });
    rendered.view = view;
    const scroll = (following: boolean) => {
      state.following = following;
      act(() => {
        scroller.dispatchEvent(new Event("scroll"));
      });
    };
    const showMore = (clicks: number) => {
      for (let click = 0; click < clicks; click += 1) act(() => view.result.current.handleShowOlderMessages());
    };
    /** Frames run when flushed, after React commits, as in a browser. */
    const deferFrames = () => {
      let frames: FrameRequestCallback[] = [];
      vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
      return () => {
        for (let round = 0; round < 6; round += 1) {
          const due = frames;
          frames = [];
          act(() => due.forEach((callback) => callback(0)));
        }
      };
    };
    return { ...view, state, scroll, showMore, scroller, content, measure, deferFrames };
  }

  test("while the reader is away, rows far from the viewport render empty, never a visible one", () => {
    const { result, scroll, showMore } = readerSetup();
    showMore(3);
    expect(result.current.visibleMessages).toHaveLength(50);

    scroll(false);

    // Visible 20–29, then the nearest rows within a viewport until 30 render.
    expect([...result.current.farRowHeights.keys()]).toEqual([...range(1, 9), ...range(40, 44), ...range(46, 50)]);
    expect(result.current.farRowHeights.get("message_1")).toBe(100);
    expect(result.current.visibleMessages).toHaveLength(50);
  });

  // Committed later, the jump paints its rows empty for a frame.
  test("a scroll's far rows are committed in the frame that places them", () => {
    const { result, scroller, showMore, state } = readerSetup();
    showMore(3);
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
    state.following = false;
    act(() => {
      scroller.dispatchEvent(new Event("scroll"));
    });

    frames.shift()?.(0);

    expect(result.current.farRowHeights.size).toBeGreaterThan(0);
  });

  test("rows arriving while the reader is away are placed too", () => {
    const { result, rerender, scroll, showMore, state, measure, deferFrames } = readerSetup();
    showMore(3);
    scroll(false);

    const flush = deferFrames();
    state.messages = createMessages(52);
    rerender({ messages: state.messages, measure });
    flush();

    expect(result.current.farRowHeights.has("message_52")).toBe(true);
    expect(result.current.visibleMessages).toHaveLength(52);
  });

  test("returning to the live end slides back to the live window, sized from rendered rows", () => {
    const { result, scroll, showMore, deferFrames } = readerSetup();
    showMore(3);
    scroll(false);
    expect(result.current.farRowHeights.size).toBeGreaterThan(0);

    const flush = deferFrames();
    scroll(true);
    flush();

    // Far rows read 240 px while empty; sized from those, the window would keep 10 rows.
    expect(ids(result.current.visibleMessages)).toEqual(range(31, 50));
    expect(result.current.farRowHeights.size).toBe(0);
  });

  test("returning keeps the revealed rows while one of them holds an unsent form", () => {
    const { result, scroll, showMore, state, deferFrames } = readerSetup();
    showMore(3);
    scroll(false);
    // An unanswered question in revealed history: sliding out would drop its draft.
    state.held = 4;

    const flush = deferFrames();
    scroll(true);
    flush();

    expect(result.current.visibleMessages).toHaveLength(50);
  });

  test("the reader pass reads the lock after stick-to-bottom updates it", () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const { result, scroller, showMore, state, deferFrames } = readerSetup();
      showMore(3);
      const flush = deferFrames();
      const jump = (following: boolean) => {
        // A scrollbar jump: one scroll event, whose frame still sees the old lock;
        // stick-to-bottom changes it 1 ms later, and nothing scrolls again.
        act(() => {
          scroller.dispatchEvent(new Event("scroll"));
        });
        flush();
        state.following = following;
        act(() => {
          vi.advanceTimersByTime(5);
        });
        flush();
      };

      jump(false);
      expect(result.current.farRowHeights.size).toBeGreaterThan(0);

      jump(true);
      expect(ids(result.current.visibleMessages)).toEqual(range(31, 50));
    } finally {
      vi.useRealTimers();
    }
  });

  test("a row collapsing while the reader is away re-places far rows", () => {
    let resizeContent: (() => void) | null = null;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private callback: () => void) {}
        observe(target: Element) {
          if (!(target as HTMLElement).childElementCount) resizeContent = this.callback;
        }
        disconnect() {}
      }
    );
    const { result, scroll, showMore, state } = readerSetup();
    showMore(3);
    scroll(false);
    expect(result.current.farRowHeights.has("message_42")).toBe(true);

    // A tall group above collapsed: rows 40–49 are on screen now, with no scroll.
    state.top = 39;
    act(() => resizeContent?.());

    expect(result.current.farRowHeights.has("message_42")).toBe(false);
  });

  test("a reader who never left the live end keeps the rows Show more revealed", () => {
    const { result, scroll } = readerSetup();
    act(() => result.current.handleShowOlderMessages());

    scroll(true);

    expect(result.current.visibleMessages).toHaveLength(30);
  });

  test("streamed parts and queued messages do not move the window", () => {
    const base = createMessages(30);
    const { result, rerender } = renderVisibility({ messages: base, queueInStrip: true });
    const before = ids(result.current.visibleMessages);

    // A new array per chunk with the same rows, then a message queued behind the run.
    rerender({ messages: [...base], queueInStrip: true });
    rerender({ messages: [...base, { _id: "queued", role: "user" as const, processedAt: undefined }], queueInStrip: true });

    expect(ids(result.current.visibleMessages).slice(0, 10)).toEqual(before);
  });

  test("an edited last message keeps the window size", () => {
    const base = createMessages(30);
    const { result, rerender } = renderVisibility({ messages: base });

    rerender({ messages: [...base.slice(0, -1), user("resent")] });

    expect(ids(result.current.visibleMessages)).toEqual([...range(21, 29), "resent"]);
  });

  test("reveals loaded rows on Show more without fetching", () => {
    const loadOlderChunks = vi.fn();
    const { result } = renderVisibility({ messages: createMessages(30), hasOlderChunks: true, loadOlderChunks });

    act(() => result.current.handleShowOlderMessages());

    expect(result.current.visibleMessages).toHaveLength(20);
    expect(loadOlderChunks).not.toHaveBeenCalled();
    expect(result.current.showOlderMessagesPlaceholder).toBe(false);
  });

  test("fetches older history once every loaded row is shown", () => {
    const loadOlderChunks = vi.fn();
    const tail = createMessages(5).map((message) => ({ ...message, _id: `tail_${message._id}` }));
    const { result, rerender } = renderVisibility({
      messages: tail,
      hasOlderChunks: true,
      loadOlderChunks,
      loadedChunkCount: 5,
    });

    act(() => result.current.handleShowOlderMessages());
    expect(loadOlderChunks).toHaveBeenCalledTimes(1);
    expect(result.current.showOlderMessagesPlaceholder).toBe(true);

    // The page brings ten older messages; all of them show.
    rerender({ messages: [...createMessages(10), ...tail], hasOlderChunks: true, loadOlderChunks, loadedChunkCount: 15 });

    expect(result.current.visibleMessages).toHaveLength(15);
    expect(result.current.showOlderMessagesPlaceholder).toBe(false);
  });

  test("slides back to the live window on the next row after Show more", () => {
    const { result, rerender } = renderVisibility({ messages: createMessages(40) });
    act(() => result.current.handleShowOlderMessages());
    expect(result.current.visibleMessages).toHaveLength(20);

    rerender({ messages: createMessages(41) });

    expect(ids(result.current.visibleMessages)).toEqual(range(32, 41));
  });

  test("resets the window when the thread changes", () => {
    const { result, rerender } = renderVisibility({ messages: createMessages(40) });
    act(() => result.current.handleShowOlderMessages());
    expect(result.current.visibleMessages).toHaveLength(20);

    rerender({ messages: createMessages(40), threadId: "thread_2" });

    expect(result.current.visibleMessages).toHaveLength(10);
  });

  test("a queue-only update while the reader is away leaves the window alone", () => {
    // The envelope window drops the oldest row when a message is queued; that
    // must not re-size the window from a reply that grew meanwhile.
    const messages = createMessages(50);
    const heights = new Map(messages.map((message) => [message._id, 90]));
    let following = true;
    const measure = () => ({ following, viewportHeight: 1000, heightById: new Map(heights) });
    const { result, rerender } = renderVisibility({ messages, measure, queueInStrip: true });
    expect(result.current.visibleMessages).toHaveLength(23);

    following = false;
    heights.set("message_50", 2100);
    rerender({ messages: [...messages.slice(1), { _id: "queued", role: "user" as const, processedAt: undefined }], measure, queueInStrip: true });

    expect(ids(result.current.visibleMessages).slice(0, 23)).toEqual(range(28, 50));
  });

  test("an edit after Show more keeps the revealed rows; the next new row slides", () => {
    const base = createMessages(40);
    const { result, rerender } = renderVisibility({ messages: base });
    act(() => result.current.handleShowOlderMessages());
    expect(result.current.visibleMessages).toHaveLength(20);

    rerender({ messages: [...base.slice(0, -1), user("resent")] });
    expect(result.current.visibleMessages).toHaveLength(20);

    rerender({ messages: [...base.slice(0, -1), user("resent"), assistant("reply")] });
    expect(ids(result.current.visibleMessages)).toEqual([...range(32, 39), "resent", "reply"]);
  });

  test("a taller viewport fills the window from loaded rows", () => {
    let resize: (() => void) | null = null;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe() {}
        disconnect() {}
      }
    );
    const messages = createMessages(50);
    let viewportHeight = 400;
    const measure = () => ({ following: true, viewportHeight, heightById: new Map(messages.map((message) => [message._id, 90])) });
    const scroller = document.createElement("div");
    Object.defineProperty(scroller, "clientHeight", { get: () => viewportHeight });
    const { result } = renderVisibility({ messages, measure, scrollElement: () => scroller });
    expect(result.current.visibleMessages).toHaveLength(10);

    viewportHeight = 1350;
    act(() => resize?.());

    expect(result.current.visibleMessages).toHaveLength(30);
  });

  test("a finished history request never brings the skeleton back", () => {
    const { result, rerender } = renderVisibility({ messages: createMessages(1), hasOlderChunks: true, loadedChunkCount: 100 });
    act(() => result.current.handleShowOlderMessages());
    expect(result.current.showOlderMessagesPlaceholder).toBe(true);

    rerender({ messages: createMessages(1), hasOlderChunks: true, loadedChunkCount: 150 });
    expect(result.current.showOlderMessagesPlaceholder).toBe(false);

    // An edit re-bootstraps a smaller window with history still above.
    rerender({ messages: createMessages(1), hasOlderChunks: true, loadedChunkCount: 60 });
    expect(result.current.showOlderMessagesPlaceholder).toBe(false);
  });

  test("a message moving into the composer strip and back keeps ten own rows", () => {
    const messages = [...createMessages(29), { _id: "queued", role: "user" as const, processedAt: undefined }];
    const { result, rerender } = renderVisibility({ messages, queueInStrip: false });
    expect(ids(result.current.visibleMessages)).toEqual([...range(21, 29), "queued"]);

    // The run starts streaming: the queued message moves to the strip.
    rerender({ messages, queueInStrip: true });
    expect(ids(result.current.visibleMessages)).toEqual([...range(20, 29), "queued"]);

    rerender({ messages, queueInStrip: false });
    expect(ids(result.current.visibleMessages)).toEqual([...range(21, 29), "queued"]);
  });

  test("a row leaving the top of the envelope window at the live end does not shrink the window", () => {
    const messages = createMessages(50);
    const heights = new Map(messages.map((message) => [message._id, 90]));
    const measure = () => ({ following: true, viewportHeight: 900, heightById: new Map(heights) });
    const { result, rerender } = renderVisibility({ messages, measure, queueInStrip: true });
    expect(ids(result.current.visibleMessages)[0]).toBe("message_31");

    heights.set("message_50", 2100);
    rerender({ messages: [...messages.slice(1), { _id: "queued", role: "user" as const, processedAt: undefined }], measure, queueInStrip: true });

    expect(ids(result.current.visibleMessages)[0]).toBe("message_31");
  });

  test("a request the stream cancels clears its skeleton", () => {
    const { result, rerender } = renderVisibility({ messages: createMessages(1), hasOlderChunks: true, loadedChunkCount: 100 });
    act(() => result.current.handleShowOlderMessages());
    rerender({ messages: createMessages(1), hasOlderChunks: true, loadedChunkCount: 100, isLoadingOlderChunks: true });
    expect(result.current.showOlderMessagesPlaceholder).toBe(true);

    // A live reset cancels the request; the fresh window has the same size.
    rerender({ messages: createMessages(1), hasOlderChunks: true, loadedChunkCount: 100, isLoadingOlderChunks: false });

    expect(result.current.showOlderMessagesPlaceholder).toBe(false);
    expect(result.current.showOlderMessagesLabel).toBe("Show earlier messages");
  });

  // New: the cancelled-request test above ends its request; this one stays in flight.
  test("a stalled request offers Retry, or the loaded rows first when a slide hid some (OS-3187)", () => {
    const loadOlderChunks = vi.fn();
    const stalled = { hasOlderChunks: true, isLoadingOlderChunks: true, olderHistoryStalled: true, loadOlderChunks };
    const { result, rerender } = renderVisibility({ messages: createMessages(1), ...stalled });
    expect(result.current.showOlderMessagesPlaceholder).toBe(true);
    expect(result.current.showOlderMessagesStalled).toBe(true);
    act(() => result.current.handleShowOlderMessages());
    expect(loadOlderChunks).toHaveBeenCalledTimes(1);

    rerender({ messages: createMessages(60), ...stalled });
    expect(result.current.showOlderMessagesPlaceholder).toBe(false);
    expect(result.current.showOlderMessagesStalled).toBe(false);
    expect(result.current.showOlderMessagesLabel).toBe("Show earlier messages");
  });

  test("shows the generic cut when older chunk pages remain", () => {
    const { result } = renderVisibility({ messages: createMessages(1), hasOlderChunks: true });

    expect(result.current.showOlderMessagesCut).toBe(true);
    expect(result.current.showOlderMessagesLabel).toBe("Show earlier messages");
  });

  test("clears the placeholder when older history is exhausted", () => {
    const { result, rerender } = renderVisibility({ messages: createMessages(1), hasOlderChunks: true });

    act(() => result.current.handleShowOlderMessages());
    expect(result.current.showOlderMessagesPlaceholder).toBe(true);

    rerender({ messages: createMessages(1), hasOlderChunks: false });

    expect(result.current.showOlderMessagesPlaceholder).toBe(false);
  });

  test("turns the cut into a static start-of-thread marker once history reaches message 1", () => {
    const { result, rerender } = renderVisibility({ messages: createMessages(1), hasOlderChunks: true });
    expect(result.current.showOlderMessagesLabel).toBe("Show earlier messages");

    rerender({ messages: createMessages(2), hasOlderChunks: false });

    expect(result.current.showOlderMessagesCut).toBe(true);
    expect(result.current.showOlderMessagesLabel).toBe("Start of thread");
    expect(result.current.isOlderMessagesCutActionable).toBe(false);
  });

  test("keeps the cut actionable while chunk pages remain", () => {
    const { result } = renderHook(() =>
      useThreadDetailMessageVisibility({
        threadId: "thread_1",
        messages: createMessages(1),
        loadedChunkCount: 1,
        hasOlderChunks: true,
        isLoadingOlderChunks: false,
        loadOlderChunks: vi.fn(),
      })
    );

    expect(result.current.showOlderMessagesLabel).toBe("Show earlier messages");
    expect(result.current.isOlderMessagesCutActionable).toBe(true);
  });

  test("shows no cut for a fully loaded short thread", () => {
    const { result } = renderHook(() =>
      useThreadDetailMessageVisibility({
        threadId: "thread_1",
        messages: createMessages(1),
        loadedChunkCount: 1,
        hasOlderChunks: false,
        isLoadingOlderChunks: false,
        loadOlderChunks: vi.fn(),
      })
    );

    expect(result.current.showOlderMessagesCut).toBe(false);
    expect(result.current.showOlderMessagesLabel).toBeUndefined();
  });
  test("offers continuation after the older-history budget pauses", () => {
    const { result } = renderHook(() => useThreadDetailMessageVisibility({
      threadId: "paused-thread", messages: createMessages(1),
      loadedChunkCount: 2000,
      hasOlderChunks: true, isLoadingOlderChunks: false,
      olderHistoryPaused: true, loadOlderChunks: vi.fn(),
    }));
    expect(result.current.showOlderMessagesLabel).toBe("More history remains. Continue loading");
    expect(result.current.showOlderMessagesPlaceholder).toBe(false);
    expect(result.current.isOlderMessagesCutActionable).toBe(true);
  });

});

describe("measureTranscriptRows", () => {
  test("measures each own row to the next row's top and its edges, skipping the fork prefix", () => {
    const scroller = document.createElement("div");
    Object.defineProperty(scroller, "clientHeight", { get: () => 729 });
    const fork = document.createElement("div");
    fork.setAttribute("data-thread-fork-prefix", "");
    scroller.append(fork);
    const place = (parent: HTMLElement, id: string, top: number, height: number) => {
      const row = document.createElement("div");
      row.setAttribute("data-thread-message-row", "");
      row.setAttribute("data-message-id", id);
      row.getBoundingClientRect = () => ({ top, height }) as DOMRect;
      parent.append(row);
    };
    place(fork, "forked", -500, 90);
    place(scroller, "a", 0, 68);
    place(scroller, "b", 100, 118);
    place(scroller, "c", 250, 80);

    const measured = measureTranscriptRows({ scrollToBottom: () => {}, isFollowing: () => false, scrollElement: () => scroller });

    expect(measured).toEqual({
      following: false,
      viewportHeight: 729,
      heightById: new Map([["a", 100], ["b", 150], ["c", 80]]),
      boxById: new Map([
        ["a", { top: 0, bottom: 68, held: false }],
        ["b", { top: 100, bottom: 218, held: false }],
        ["c", { top: 250, bottom: 330, held: false }],
      ]),
    });
  });
});

describe("sizing frames", () => {
  let frames: Array<FrameRequestCallback | null> = [];
  const flush = () => {
    const due = frames;
    frames = [];
    due.forEach((callback) => callback?.(0));
  };
  beforeEach(() => {
    frames = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
    vi.stubGlobal("cancelAnimationFrame", (handle: number) => {
      frames[handle - 1] = null;
    });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("streamed renders between frames do not postpone the sizing pass", () => {
    const messages = createMessages(60);
    const { result, rerender } = renderVisibility({ messages, measure: measureAll(messages, 10, 1000) });
    for (let frame = 0; frame < 4; frame += 1) {
      rerender({ messages: [...messages], measure: measureAll(messages, 10, 1000) });
      act(() => flush());
    }

    expect(result.current.visibleMessages).toHaveLength(30);
  });

  test("Show more between an append and its sizing pass keeps the revealed rows", () => {
    const messages = createMessages(60);
    const measure = measureAll(createMessages(70), 10, 1000);
    const { result, rerender } = renderVisibility({ messages, measure });
    act(() => flush());
    act(() => flush());
    expect(result.current.visibleMessages).toHaveLength(30);

    rerender({ messages: createMessages(61), measure });
    act(() => result.current.handleShowOlderMessages());
    act(() => flush());
    act(() => flush());
    expect(result.current.visibleMessages).toHaveLength(41);

    rerender({ messages: createMessages(62), measure });
    act(() => flush());
    act(() => flush());
    expect(result.current.visibleMessages).toHaveLength(30);
  });

  test("an append whose anchor slid out of the envelope window before the frame still slides", () => {
    // A background tab defers frames while the capped input advances row by row.
    const at = (newest: number) => createMessages(newest).slice(-50);
    const measure = measureAll(createMessages(200), 90, 900);
    const { result, rerender } = renderVisibility({ messages: at(50), measure });
    act(() => flush());
    act(() => flush());
    expect(result.current.visibleMessages).toHaveLength(20);

    for (let newest = 51; newest <= 100; newest += 1) rerender({ messages: at(newest), measure });
    act(() => flush());
    act(() => flush());

    expect(result.current.visibleMessages).toHaveLength(20);
  });

  test("Show more before the first sizing pass keeps its rows", () => {
    const messages = createMessages(60);
    const { result } = renderVisibility({ messages, measure: measureAll(messages, 400, 700) });
    act(() => result.current.handleShowOlderMessages());
    expect(result.current.visibleMessages).toHaveLength(20);

    act(() => flush());
    act(() => flush());

    expect(result.current.visibleMessages).toHaveLength(20);
  });

  test("a scroller the composer strip shrinks does not unmount rows", () => {
    let resize: (() => void) | null = null;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe() {}
        disconnect() {}
      }
    );
    const messages = createMessages(50);
    const heights = new Map(messages.map((message) => [message._id, 90]));
    let viewportHeight = 900;
    const measure = () => ({ following: true, viewportHeight, heightById: new Map(heights) });
    const scroller = document.createElement("div");
    Object.defineProperty(scroller, "clientHeight", { get: () => viewportHeight });
    const onViewportShrink = vi.fn();
    let following = true;
    const { result } = renderVisibility({
      messages, measure, scrollElement: () => scroller, isFollowing: () => following, onViewportShrink,
    });
    act(() => flush());
    act(() => flush());
    expect(ids(result.current.visibleMessages)[0]).toBe("message_31");

    heights.set("message_50", 2100);
    viewportHeight = 864;
    act(() => resize?.());
    act(() => flush());
    act(() => flush());

    expect(ids(result.current.visibleMessages)[0]).toBe("message_31");
    expect(onViewportShrink).toHaveBeenCalledTimes(1);

    viewportHeight = 900;
    act(() => resize?.());
    following = false;
    viewportHeight = 864;
    act(() => resize?.());
    expect(onViewportShrink).toHaveBeenCalledTimes(1);
  });

  test("rows loading above a window that ran out of rows fill it", () => {
    const all = createMessages(50);
    const measure = measureAll(all, 90, 900);
    const { result, rerender } = renderVisibility({ messages: all.slice(-12), measure });
    act(() => flush());
    act(() => flush());
    expect(result.current.visibleMessages).toHaveLength(12);

    rerender({ messages: all, measure });
    act(() => flush());
    act(() => flush());

    expect(result.current.visibleMessages).toHaveLength(20);
  });

  test("Strict Mode's effect replay still sizes the window", () => {
    const messages = createMessages(50);
    const { result } = renderHook(
      () =>
        useThreadDetailMessageVisibility({
          threadId: "thread_1",
          messages,
          loadedChunkCount: 50,
          hasOlderChunks: false,
          isLoadingOlderChunks: false,
          loadOlderChunks: vi.fn(),
          measure: measureAll(messages, 90, 900),
        }),
      { wrapper: StrictMode }
    );
    act(() => flush());
    act(() => flush());

    expect(result.current.visibleMessages).toHaveLength(20);
  });
});
