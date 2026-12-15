/**
 * @vitest-environment jsdom
 */

// Own file: collaborative-doc.test.tsx mocks convex/react for the component, not for this hook's call order.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useDocPresence, type DocPresenceApi } from "./use-doc-presence";

const mocks = vi.hoisted(() => ({
  heartbeat: vi.fn(),
  disconnect: vi.fn<(args: { sessionToken: string }) => Promise<null>>(() => Promise.resolve(null)),
}));
vi.mock("convex/react", () => ({
  useConvex: () => ({ url: "https://example.convex.cloud" }),
  useMutation: (ref: string) => (ref === "heartbeat" ? mocks.heartbeat : mocks.disconnect),
  useQuery: () => [],
}));

const api = { heartbeat: "heartbeat", disconnect: "disconnect", listPresence: "listPresence" } as unknown as DocPresenceApi;
vi.mock("convex/server", () => ({ getFunctionName: (ref: string) => `tasks/sync:${ref}` }));
const INTERVAL = 30_000;
let hidden = false;
const setHidden = (next: boolean) => {
  hidden = next;
  document.dispatchEvent(new Event("visibilitychange"));
};
const flush = () => act(async () => {});

beforeEach(() => {
  vi.useFakeTimers();
  hidden = false;
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  mocks.heartbeat.mockImplementation(() => Promise.resolve({ sessionToken: "token" }));
  mocks.disconnect.mockImplementation(() => Promise.resolve(null));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("useDocPresence", () => {
  test("heartbeats every interval while visible, and disconnects on unmount", async () => {
    const { unmount } = renderHook(() => useDocPresence(api, "doc_1", INTERVAL));
    await flush();
    expect(mocks.heartbeat).toHaveBeenCalledTimes(1);
    expect(mocks.heartbeat).toHaveBeenCalledWith({ id: "doc_1", sessionId: expect.any(String) });

    await act(async () => void vi.advanceTimersByTime(INTERVAL));
    expect(mocks.heartbeat).toHaveBeenCalledTimes(2);

    unmount();
    expect(mocks.disconnect).toHaveBeenCalledWith({ sessionToken: "token" });
  });

  test("a tab hidden at mount sends nothing until it is shown", async () => {
    hidden = true;
    renderHook(() => useDocPresence(api, "doc_1", INTERVAL));
    await act(async () => void vi.advanceTimersByTime(INTERVAL * 3));
    expect(mocks.heartbeat).not.toHaveBeenCalled();

    await act(async () => setHidden(false));
    expect(mocks.heartbeat).toHaveBeenCalledTimes(1);
  });

  test("a heartbeat that returns after the tab hid disconnects its session", async () => {
    let resolve!: (value: { sessionToken: string }) => void;
    mocks.heartbeat.mockImplementationOnce(() => new Promise((res) => (resolve = res)));
    renderHook(() => useDocPresence(api, "doc_1", INTERVAL));

    await act(async () => setHidden(true));
    expect(mocks.disconnect).not.toHaveBeenCalled();
    await act(async () => resolve({ sessionToken: "late" }));

    expect(mocks.disconnect).toHaveBeenCalledWith({ sessionToken: "late" });
    await act(async () => void vi.advanceTimersByTime(INTERVAL * 2));
    expect(mocks.heartbeat).toHaveBeenCalledTimes(1);
  });

  test("hiding and showing while a renewal is out keeps the tab listed", async () => {
    renderHook(() => useDocPresence(api, "doc_1", INTERVAL));
    await flush();
    let resolve!: (value: { sessionToken: string }) => void;
    mocks.heartbeat.mockImplementationOnce(() => new Promise((res) => (resolve = res)));
    mocks.heartbeat.mockImplementation(() => Promise.resolve({ sessionToken: "fresh" }));
    await act(async () => void vi.advanceTimersByTime(INTERVAL));

    await act(async () => setHidden(true));
    await act(async () => setHidden(false));
    await act(async () => resolve({ sessionToken: "stale" }));

    // Showing starts its own session; the stale renewal is disconnected, the new one kept.
    expect(mocks.heartbeat).toHaveBeenCalledTimes(3);
    expect(mocks.heartbeat.mock.calls[2][0].sessionId).not.toBe(mocks.heartbeat.mock.calls[0][0].sessionId);
    expect(mocks.disconnect.mock.calls.map(([args]) => args)).toEqual([{ sessionToken: "token" }, { sessionToken: "stale" }]);
  });

  test("a page hidden and then closed still beacons the disconnect that hasn't landed", async () => {
    const sendBeacon = vi.fn(() => true);
    Object.defineProperty(navigator, "sendBeacon", { configurable: true, value: sendBeacon });
    mocks.disconnect.mockImplementation(() => new Promise(() => {}));
    renderHook(() => useDocPresence(api, "doc_1", INTERVAL));
    await flush();

    await act(async () => setHidden(true));
    window.dispatchEvent(new Event("pagehide"));

    expect(sendBeacon).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
    const blob = (sendBeacon.mock.calls[0] as unknown as [string, Blob])[1];
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.readAsText(blob);
    });
    const body = JSON.parse(text);
    expect(body).toEqual({ path: "tasks/sync:disconnect", args: { sessionToken: "token" } });
  });

  test("a rejected heartbeat doesn't stop the next one", async () => {
    mocks.heartbeat.mockImplementationOnce(() => Promise.reject(new Error("offline")));
    renderHook(() => useDocPresence(api, "doc_1", INTERVAL));
    await flush();

    await act(async () => void vi.advanceTimersByTime(INTERVAL));
    expect(mocks.heartbeat).toHaveBeenCalledTimes(2);
  });
});
