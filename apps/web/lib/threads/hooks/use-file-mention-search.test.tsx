/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { useFileMentionSearch } from "./use-file-mention-search";

// Each enqueue answers with its own query as the only file, once `settle` runs.
const ops = vi.hoisted(() => ({ rows: [] as { query: string; status: string; resultJson?: string }[], notify: new Set<() => void>(), offline: false, reply: Promise.resolve() }));
const convex = vi.hoisted(() => ({
  mutation: async (_ref: unknown, { query }: { query: string }) => {
    if (ops.offline) throw new Error("offline");
    const id = `op${ops.rows.push({ query, status: "pending" }) - 1}`;
    await ops.reply;
    return id;
  },
  watchQuery: (_ref: unknown, { opId }: { opId: string }) => ({
    localQueryResult: () => ops.rows[Number(opId.slice(2))] ?? null,
    onUpdate: (callback: () => void) => {
      ops.notify.add(callback);
      // Like Convex, whose unsubscribe throws the second time.
      return () => {
        if (!ops.notify.delete(callback)) throw new TypeError("already unsubscribed");
      };
    },
  }),
}));
vi.mock("convex/react", () => ({ useConvex: () => convex }));

const settle = () =>
  act(async () => {
    for (const op of ops.rows) Object.assign(op, { status: "done", resultJson: JSON.stringify({ files: [`${op.query}.ts`] }) });
    ops.notify.forEach((callback) => callback());
  });
const wait = () => act(() => vi.advanceTimersByTimeAsync(500));

afterEach(() => {
  vi.useRealTimers();
  ops.rows = [];
  ops.notify.clear();
  ops.offline = false;
  ops.reply = Promise.resolve();
});

// CR round 1 (OS-3439): the Files filter leaves and comes back with another query.
test("a reopened search never shows the last one's files", async () => {
  vi.useFakeTimers();
  const context = { profileId: "p1", pathId: "path1", isProfileOnline: true };
  const { result, rerender } = renderHook(({ query }: { query: string | null }) => useFileMentionSearch(context, query), { initialProps: { query: "claude" as string | null } });
  await wait();
  await settle();
  expect(result.current).toEqual({ files: ["claude.ts"], isLoading: false });
  // While typing goes on, the previous rows stay.
  rerender({ query: "claude2" });
  expect(result.current).toEqual({ files: ["claude.ts"], isLoading: true });
  await wait();

  rerender({ query: null });
  rerender({ query: "gpt" });
  expect(result.current).toEqual({ files: [], isLoading: true });
  // Nor does the search that was still running when it closed.
  await settle();
  expect(result.current.files).toEqual([]);
  await wait();
  await settle();
  expect(result.current).toEqual({ files: ["gpt.ts"], isLoading: false });
});

// CR round 2.
test("a search still running for one directory never answers for the next", async () => {
  vi.useFakeTimers();
  const { result, rerender } = renderHook(({ pathId }) => useFileMentionSearch({ profileId: "p1", pathId, isProfileOnline: true }, "ags"), { initialProps: { pathId: "path1" } });
  await wait();
  rerender({ pathId: "path2" });
  ops.notify.forEach((callback) => callback());
  Object.assign(ops.rows[0], { status: "done", resultJson: JSON.stringify({ files: ["first/ags.ts"] }) });
  act(() => ops.notify.forEach((callback) => callback()));
  expect(result.current).toEqual({ files: [], isLoading: true });
  await wait();
  await settle();
  expect(result.current).toEqual({ files: ["ags.ts"], isLoading: false });
});

test.each(["the request fails", "its row is gone"])("the search ends with no files when %s", async (reason) => {
  vi.useFakeTimers();
  ops.offline = reason === "the request fails";
  const { result } = renderHook(() => useFileMentionSearch({ profileId: "p1", pathId: "path1", isProfileOnline: true }, "ags"));
  await wait();
  if (!ops.offline) {
    ops.rows = [];
    act(() => ops.notify.forEach((callback) => callback()));
  }
  expect(result.current).toEqual({ files: [], isLoading: false });
});

// CR round 3. Closest: the first test above, which never has two requests open at once.
test("an older search that ends as the next one starts doesn't cancel it", async () => {
  vi.useFakeTimers();
  const { result, rerender } = renderHook(({ query }) => useFileMentionSearch({ profileId: "p1", pathId: "path1", isProfileOnline: true }, query), { initialProps: { query: "foo" } });
  await wait();
  const [first] = ops.notify;
  let reply = () => {};
  ops.reply = new Promise((resolve) => {
    reply = resolve;
  });
  rerender({ query: "food" });
  await wait();
  // The second request's reply and the first one's result land in one batch.
  await act(async () => {
    reply();
    for (let turn = 0; turn < 5; turn++) await Promise.resolve();
    Object.assign(ops.rows[0], { status: "done", resultJson: JSON.stringify({ files: ["foo.ts"] }) });
    first();
  });
  await settle();
  expect(result.current).toEqual({ files: ["food.ts"], isLoading: false });
});
