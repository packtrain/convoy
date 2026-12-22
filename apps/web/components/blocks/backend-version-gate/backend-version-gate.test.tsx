/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import manifest from "@/convex/upgradeStops.json";
import { BackendVersionGate } from "./index";

const useQueryMock = vi.hoisted(() => vi.fn());
vi.mock("convex/react", () => ({ useQuery_experimental: useQueryMock }));
vi.mock("@/convex/_generated/api", () => ({ api: { appVersion: { core: { get: "appVersion:get" } } } }));

const LAST = manifest.at(-1)!.id;
const OLDER = manifest.at(-2)!.id;
const success = (upgradeStop?: string) => ({ status: "success", data: { buildId: "b", buildTime: null, gitRef: null, vercelEnvironment: null, ...(upgradeStop ? { upgradeStop } : {}) } });

function renderGate() {
  return render(
    <BackendVersionGate>
      <p>app</p>
    </BackendVersionGate>,
  );
}

// Closest: app-version-watcher.test.tsx polls HTTP for frontend builds; this gate needs a live Convex query and whether children mount.
describe("BackendVersionGate", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://convoy.example.com:3210");
    vi.stubEnv("NEXT_PUBLIC_VERCEL_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_APP_VERCEL_ENV", "");
    vi.stubEnv("NEXT_PUBLIC_CONVOY_INSTALL", "");
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    useQueryMock.mockReset();
  });

  test.each([
    ["at the app's last stop", LAST],
    ["at a stop this build doesn't list, so ahead", "upgrade-stop-2099-01-01"],
  ])("opens the app when the server is %s", (_, stop) => {
    useQueryMock.mockReturnValue(success(stop));
    renderGate();
    expect(screen.getByText("app")).toBeDefined();
    expect(useQueryMock).toHaveBeenCalledWith({ query: "appVersion:get", args: {} });
  });

  test("a stale preview display label doesn't skip the check", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_VERCEL_ENV", "preview");
    useQueryMock.mockReturnValue(success(OLDER));
    renderGate();
    expect(screen.getByRole("heading", { name: "The server needs an upgrade" })).toBeDefined();
  });

  test("a server at an earlier stop gets ./start.sh with copy on Docker, and both stop ids", () => {
    vi.stubEnv("NEXT_PUBLIC_CONVOY_INSTALL", "docker");
    vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn() } });
    useQueryMock.mockReturnValue(success(OLDER));
    renderGate();
    expect(screen.queryByText("app")).toBeNull();
    expect(screen.getByRole("heading", { name: "The server needs an upgrade" })).toBeDefined();
    expect(screen.getByText("./start.sh")).toBeDefined();
    expect(screen.getByRole("button", { name: "Copy ./start.sh" })).toBeDefined();
    expect(screen.getByText(LAST)).toBeDefined();
    expect(screen.getByText(OLDER)).toBeDefined();
  });

  test("a server without a stop is behind; off Docker it says to deploy the backend", () => {
    useQueryMock.mockReturnValue(success());
    renderGate();
    expect(screen.getByRole("heading", { name: "The server needs an upgrade" })).toBeDefined();
    expect(screen.getByText(/deploy the backend for this version/)).toBeDefined();
    expect(screen.queryByText("./start.sh")).toBeNull();
    expect(screen.getByText("none")).toBeDefined();
  });

  test("hides copy without a clipboard, as on plain HTTP", () => {
    vi.stubEnv("NEXT_PUBLIC_CONVOY_INSTALL", "docker");
    vi.stubGlobal("navigator", {});
    useQueryMock.mockReturnValue(success(OLDER));
    renderGate();
    expect(screen.getByText("./start.sh")).toBeDefined();
    expect(screen.queryByRole("button", { name: /Copy/ })).toBeNull();
  });

  test("shows the spinner while checking, then the backend URL after 15 s", () => {
    vi.useFakeTimers();
    vi.stubEnv("NEXT_PUBLIC_CONVOY_INSTALL", "docker");
    useQueryMock.mockReturnValue({ status: "pending" });
    renderGate();
    expect(screen.getByText("Loading…")).toBeDefined();
    act(() => vi.advanceTimersByTime(15_000));
    expect(screen.getByRole("heading", { name: "Can't reach the Convoy server" })).toBeDefined();
    expect(screen.getByText("https://convoy.example.com:3210")).toBeDefined();
    expect(screen.getByText("docker compose ps backend")).toBeDefined();
  });

  test("a failed check never says upgrade and offers a reload", () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    useQueryMock.mockReturnValue({ status: "error", error: new Error("[CONVEX Q(appVersion/core:get)] Server Error") });
    renderGate();
    expect(screen.getByRole("heading", { name: "Couldn't check the server version" })).toBeDefined();
    expect(screen.queryByText(/upgrade/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(reload).toHaveBeenCalled();
  });

  test("caches a passed stop per backend URL so repeat cold loads skip the check (OS-3193)", () => {
    useQueryMock.mockReturnValue(success(LAST));
    const first = renderGate();
    expect(screen.getByText("app")).toBeDefined();
    expect(useQueryMock).toHaveBeenCalledWith({ query: "appVersion:get", args: {} });
    first.unmount();

    useQueryMock.mockReset();
    useQueryMock.mockReturnValue({ status: "pending" });
    const second = renderGate();
    expect(screen.getByText("app")).toBeDefined();
    expect(useQueryMock).toHaveBeenCalledWith({ query: "appVersion:get", args: "skip" });
    second.unmount();

    // Changing the backend URL misses the cache and re-checks.
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://other.example.com:3210");
    useQueryMock.mockReset();
    useQueryMock.mockReturnValue({ status: "pending" });
    renderGate();
    expect(screen.getByText("Loading…")).toBeDefined();
    expect(useQueryMock).toHaveBeenCalledWith({ query: "appVersion:get", args: {} });
  });

  test("once the app opens it stays open and stops the check", () => {
    useQueryMock.mockReturnValue(success(OLDER));
    const view = renderGate();
    useQueryMock.mockReturnValue(success(LAST));
    view.rerender(<BackendVersionGate><p>app</p></BackendVersionGate>);
    expect(screen.getByText("app")).toBeDefined();
    useQueryMock.mockReturnValue({ status: "error", error: new Error("boom") });
    view.rerender(<BackendVersionGate><p>app</p></BackendVersionGate>);
    expect(screen.getByText("app")).toBeDefined();
    expect(useQueryMock).toHaveBeenLastCalledWith({ query: "appVersion:get", args: "skip" });
  });

  test.each([
    ["development builds", "NODE_ENV", "development"],
    ["Vercel previews", "NEXT_PUBLIC_VERCEL_ENV", "preview"],
  ])("%s skip the check", (_, name, value) => {
    vi.stubEnv(name, value);
    renderGate();
    expect(screen.getByText("app")).toBeDefined();
    expect(useQueryMock).not.toHaveBeenCalled();
  });
});
