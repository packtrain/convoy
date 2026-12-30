/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useUnsavedChangesGuard } from "./use-unsaved-changes-guard";

const pushMock = vi.hoisted(() => vi.fn());

vi.mock("./core", () => ({
  useNavigation: () => ({ push: pushMock }),
}));

function Harness({ enabled }: { enabled: boolean }) {
  const guard = useUnsavedChangesGuard(enabled);
  return (
    <div>
      <a href="/guarded/next-page">Back to workflows</a>
      <a href="https://example.com/docs">Docs</a>
      <span>{guard.blockedHref ?? "not blocked"}</span>
      <button type="button" onClick={guard.stay}>
        Stay
      </button>
      <button type="button" onClick={guard.leave}>
        Leave
      </button>
      <button type="button" onClick={() => guard.push({ pathname: "/guarded/after-save" })}>
        Push
      </button>
      <button type="button" onClick={guard.reload}>
        Reload
      </button>
    </div>
  );
}

function dispatchBeforeUnload() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("useUnsavedChangesGuard", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  test("blocks reload only while enabled", () => {
    const { rerender } = render(<Harness enabled={false} />);
    expect(dispatchBeforeUnload()).toBe(false);

    rerender(<Harness enabled />);
    expect(dispatchBeforeUnload()).toBe(true);

    rerender(<Harness enabled={false} />);
    expect(dispatchBeforeUnload()).toBe(false);
  });

  test("swallows an in-app link click and navigates only once the user leaves", () => {
    render(<Harness enabled />);

    const click = fireEvent.click(screen.getByText("Back to workflows"));

    expect(click).toBe(false); // preventDefault kept the browser from navigating
    expect(screen.getByText("/guarded/next-page")).toBeTruthy();
    expect(pushMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Stay" }));
    expect(screen.getByText("not blocked")).toBeTruthy();
    expect(pushMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("Back to workflows"));
    fireEvent.click(screen.getByRole("button", { name: "Leave" }));
    expect(screen.getByText("not blocked")).toBeTruthy();
    expect(pushMock).toHaveBeenCalledWith(
      expect.objectContaining({ pathname: "/guarded/next-page" })
    );
  });

  test("a programmatic push navigates at once when disabled, and waits for Leave when enabled", () => {
    const { rerender } = render(<Harness enabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Push" }));
    expect(pushMock).toHaveBeenCalledWith({ pathname: "/guarded/after-save" });

    pushMock.mockClear();
    rerender(<Harness enabled />);
    fireEvent.click(screen.getByRole("button", { name: "Push" }));
    expect(screen.getByText("/guarded/after-save")).toBeTruthy();
    expect(pushMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Leave" }));
    expect(pushMock).toHaveBeenCalledWith(expect.objectContaining({ pathname: "/guarded/after-save" }));
  });

  // Closest: the push above. A reload also sets off the browser's own prompt, which must not follow the dialog.
  test("a reload runs at once when disabled, and waits for Leave when enabled, without a second prompt", () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    const { rerender } = render(<Harness enabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(reload).toHaveBeenCalledTimes(1);

    rerender(<Harness enabled />);
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(screen.queryByText("not blocked")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stay" }));
    expect([reload.mock.calls.length, dispatchBeforeUnload()]).toEqual([1, true]);

    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    fireEvent.click(screen.getByRole("button", { name: "Leave" }));
    expect([reload.mock.calls.length, pushMock.mock.calls.length, dispatchBeforeUnload()]).toEqual([2, 0, false]);
    // Only for that reload. If it was stopped, closing the page asks again.
    expect(dispatchBeforeUnload()).toBe(true);
    vi.unstubAllGlobals();
  });

  test("leaves clicks alone when disabled, and external links always", () => {
    const { rerender } = render(<Harness enabled={false} />);
    expect(fireEvent.click(screen.getByText("Back to workflows"))).toBe(true);
    expect(screen.getByText("not blocked")).toBeTruthy();

    rerender(<Harness enabled />);
    expect(fireEvent.click(screen.getByText("Docs"))).toBe(true);
    expect(screen.getByText("not blocked")).toBeTruthy();
  });
});
