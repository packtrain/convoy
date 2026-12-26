/**
 * @vitest-environment jsdom
 */
// Closest test: message-parts/apply-changes-tool-part.test.tsx. It replaces the diff library with a stub, so it has no pool.
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useWorkerPool } from "@pierre/diffs/react";
import { DiffWorkerPool } from "./diff-worker-pool";

const { setRenderOptions } = vi.hoisted(() => ({ setRenderOptions: vi.fn() }));
vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: "dark" }) }));
vi.mock("@pierre/diffs/worker", () => ({ getOrCreateWorkerPoolSingleton: () => ({ setRenderOptions }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Probe() {
  return <p>{useWorkerPool() ? "pool" : "no pool"}</p>;
}

// A diff given a pool that never starts renders blank.
test("diffs get the pool only once its worker answers (OS-3192)", async () => {
  let answer = () => {};
  setRenderOptions.mockReturnValue(new Promise<void>((resolve) => { answer = resolve; }));
  vi.stubGlobal("Worker", class {});
  vi.stubGlobal("requestIdleCallback", (callback: () => void) => { callback(); return 1; });
  vi.stubGlobal("cancelIdleCallback", () => {});

  await act(async () => { render(<DiffWorkerPool><Probe /></DiffWorkerPool>); });
  expect(screen.getByText("no pool")).toBeTruthy();

  await act(async () => answer());
  expect(screen.getByText("pool")).toBeTruthy();
});
