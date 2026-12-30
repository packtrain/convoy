/**
 * @vitest-environment jsdom
 */
import { useInsertionEffect, useSyncExternalStore, type ComponentProps } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { RecordLastPage } from "@/app/o/[organizationSlug]/[projectAlias]/record-last-page";
import { NotFoundState } from "@/components/blocks/not-found-state";
import { DropdownMenu, DropdownMenuContent } from "@/components/ui/dropdown-menu";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useAppSignOut } from "@/lib/auth/hooks";
import { useUnsavedChangesGuard } from "@/lib/navigation";
import { CurrentOrgProjectProvider } from "@/lib/routing/current-org-project-context";
import type { NavProject } from "@/lib/routing/use-current-project";
import { AppShellSkeleton } from "../app-shell-skeleton";
import { PinnedProjects, PinProjectButton } from ".";
import type { PinnedProject } from "./use-pinned-projects";

const PREFERENCES = getFunctionName(api.users.preferences.get);
const LIST = getFunctionName(api.projects.pinned.list);
const PROJECTS = getFunctionName(api.projects.core.listByOrganization);

// `nav-projects.test.tsx` is the closest suite. It mocks the Convex client per call, so it can't roll an update back.

/** A stand-in for the Convex client that applies optimistic updates and rolls back the ones that fail. */
const convex = vi.hoisted(() => ({
  results: {} as Record<string, unknown>,
  skipped: [] as string[],
  save: vi.fn(),
  isAuthenticated: true,
  listeners: new Set<() => void>(),
}));
const mocks = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), signOut: vi.fn(), userId: "user_1" as string | null, nextPathname: null as string | null }));

const NO_RESULTS: Record<string, unknown> = {};
function setResults(results: Record<string, unknown>) {
  convex.results = results;
  convex.listeners.forEach((listener) => listener());
}

vi.mock("convex/react", () => ({
  useQuery: (query: FunctionReference<"query">, args: unknown) => {
    const name = getFunctionName(query);
    if (args === "skip") convex.skipped.push(name);
    const results = useSyncExternalStore(
      (listener) => {
        convex.listeners.add(listener);
        return () => convex.listeners.delete(listener);
      },
      () => convex.results,
      () => NO_RESULTS
    );
    return args === "skip" ? undefined : results[name];
  },
  useMutation: (mutation: FunctionReference<"mutation">) => ({
    withOptimisticUpdate: (update: (store: unknown, args: unknown) => void) => async (args: unknown) => {
      const before = convex.results;
      const next = { ...before };
      update({ getQuery: (query: FunctionReference<"query">) => next[getFunctionName(query)], setQuery: (query: FunctionReference<"query">, _: unknown, value: unknown) => (next[getFunctionName(query)] = value) }, args);
      setResults(next);
      try {
        await convex.save(getFunctionName(mutation).split(":")[1], args);
      } catch (error) {
        act(() => setResults(before));
        throw error;
      }
    },
  }),
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: convex.isAuthenticated }),
}));
vi.mock("@/lib/auth/adapters/clerk", () => ({
  clerkAdapter: {
    useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: mocks.userId }),
    useConvexAuth: () => ({ isLoading: false, isAuthenticated: convex.isAuthenticated }),
    useSignOut: () => mocks.signOut,
  },
}));
vi.mock("@/lib/auth/auth-mode", () => ({ authMode: "clerk" }));
vi.mock("next/navigation", () => ({
  usePathname: () => mocks.nextPathname ?? window.location.pathname,
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
  useParams: () => ({ organizationSlug: window.location.pathname.split("/")[2], projectAlias: window.location.pathname.split("/")[3] }),
}));
vi.mock("next/link", () => ({
  default: ({ scroll, ...props }: ComponentProps<"a"> & { scroll?: boolean }) => <a data-scroll={scroll} {...props} />,
}));
const toastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { error: toastError } }));

const pin = (alias: string, name: string, organization = "Acme") =>
  ({ _id: alias, alias, name, organizationName: organization, organizationSlug: organization.toLowerCase() }) as unknown as PinnedProject;
const pins = [pin("HO", "Home"), pin("ST", "Studio", "Beta"), pin("TR", "Travel")];
const withPins = (list: PinnedProject[]) => ({ [PREFERENCES]: { pinnedProjectIds: list.map((project) => project._id) }, [LIST]: list });

const grid = <PinnedProjects currentProjectId={"HO" as Id<"projects">} isLoading={false} />;
const path = (link: HTMLElement) => link.getAttribute("href")?.split("#")[0];
const names = () => screen.queryAllByRole("link").map((tile) => tile.getAttribute("aria-label")?.split(" · ")[0]);
const tile = (name: RegExp) => screen.getByRole("link", { name });

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  window.history.replaceState(null, "", "/o/acme/HO");
  setResults(withPins(pins));
  convex.save.mockResolvedValue(null);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
  convex.skipped = [];
  convex.isAuthenticated = true;
  mocks.userId = "user_1";
  mocks.nextPathname = null;
});

describe("the grid", () => {
  test("shows the pins in order with both names, and marks the current project", () => {
    // The preferences hold the order, whatever order the tiles come in.
    setResults({ ...withPins(pins), [LIST]: [...pins].reverse() });
    render(grid);
    expect(names()).toEqual(["Home", "Studio", "Travel"]);
    expect(tile(/^Studio/).getAttribute("aria-label")).toBe("Studio · Beta");
    expect(screen.getByRole("link", { current: true })).toBe(tile(/^Home/));
  });

  test("without pins, renders nothing and doesn't ask for tiles", () => {
    setResults({ [PREFERENCES]: { pinnedProjectIds: [] } });
    const { container } = render(grid);
    expect(container.innerHTML).toBe("");
    expect(convex.skipped).toContain(LIST);
  });

  test("shows the last known pins while loading, then the live ones, even none", () => {
    render(grid).unmount();
    setResults({});
    const { container } = render(grid);
    expect(names()).toEqual(["Home", "Studio", "Travel"]);
    act(() => setResults({ [PREFERENCES]: { pinnedProjectIds: [] } }));
    expect(container.innerHTML).toBe("");
    cleanup();
    setResults({});
    expect(render(grid).container.innerHTML).toBe("");
  });

  test("shows a placeholder per known pin until the rest of the sidebar has loaded", () => {
    const placeholders = (container: HTMLElement) => container.querySelectorAll("[data-testid=pin-skeleton]").length;
    render(grid).unmount();
    // Even live pins wait for the rows below them.
    const sidebar = render(<PinnedProjects currentProjectId={undefined} isLoading />);
    expect([names(), placeholders(sidebar.container)]).toEqual([[], 3]);
    sidebar.rerender(grid);
    expect([names(), placeholders(sidebar.container)]).toEqual([["Home", "Studio", "Travel"], 0]);
    sidebar.unmount();

    setResults({});
    expect(placeholders(render(<AppShellSkeleton />).container)).toBe(3);
    cleanup();
    // A browser without a cache knows the count once the order loads.
    localStorage.clear();
    setResults({ [PREFERENCES]: withPins(pins)[PREFERENCES] });
    expect(placeholders(render(grid).container)).toBe(3);
  });

  test("the server's HTML shows the placeholders before React runs, and hydrates without a mismatch", async () => {
    render(grid).unmount();
    setResults({});
    mocks.userId = null;
    const consoleError = vi.spyOn(console, "error");
    const container = document.body.appendChild(document.createElement("div"));
    container.innerHTML = renderToString(<AppShellSkeleton />);
    const visible = () => [...container.querySelectorAll("[data-testid=pin-skeleton]")].filter((tile) => !tile.closest("[hidden]")).length;
    expect(visible()).toBe(0);

    // jsdom doesn't run scripts set through innerHTML.
    const script = container.querySelector("script")!;
    vi.spyOn(document, "currentScript", "get").mockReturnValue(script);
    new Function(script.textContent!)();
    expect(visible()).toBe(3);

    // Hydrated, but the auth provider doesn't know the user yet.
    const root = await act(async () => hydrateRoot(container, <AppShellSkeleton />));
    expect(visible()).toBe(3);
    expect(consoleError).not.toHaveBeenCalled();
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  test("ignores damaged tiles in the cache", () => {
    render(grid).unmount();
    const key = Object.keys(localStorage).find((name) => name.endsWith(":pinned-projects"))!;
    localStorage.setItem(key, JSON.stringify([null, 7, { ...pins[0], alias: undefined }, pins[1]]));
    setResults({});
    render(grid);
    expect(names()).toEqual(["Studio"]);
  });

  test("another user doesn't see the last known pins", () => {
    render(grid).unmount();
    setResults({});
    mocks.userId = "user_2";
    expect(render(grid).container.innerHTML).toBe("");
  });

  test("keeps the pins while the client re-authenticates and reads as signed out", () => {
    const { rerender } = render(grid);
    convex.isAuthenticated = false;
    act(() => setResults({ [PREFERENCES]: { pinnedProjectIds: [] } }));
    rerender(grid);
    expect(names()).toEqual(["Home", "Studio", "Travel"]);
  });

  test("signing out forgets the pins and the last pages, and nothing else", () => {
    localStorage.setItem("theme", "dark");
    render(grid);
    visit("/o/acme/HO");
    cleanup();
    expect(localStorage.length).toBe(4);
    const SignOut = () => <button onClick={useAppSignOut() as () => void}>Sign out</button>;
    render(<SignOut />);
    fireEvent.click(screen.getByRole("button"));
    expect(mocks.signOut).toHaveBeenCalled();
    expect(Object.keys(localStorage)).toEqual(["theme"]);
  });
});

/** Opens `url` in the project it belongs to, like the project layout does. */
function visit(url: string, project = pins.find((candidate) => url.split("/")[3]?.toUpperCase() === candidate.alias)!) {
  window.history.pushState(null, "", url);
  convex.results = { ...convex.results, [PROJECTS]: [project] };
  return render(
    <CurrentOrgProjectProvider organizationId={"org" as Id<"organizations">} organizationSlug={project.organizationSlug} projectAlias={project.alias}>
      <RecordLastPage />
    </CurrentOrgProjectProvider>
  );
}

describe("opening a pin", () => {
  const GONE = "/o/beta/ST/threads/gone";
  /** The link of Studio's pin, whose last page is gone by now. */
  function goneLink() {
    visit(GONE).unmount();
    window.history.pushState(null, "", "/o/acme/HO");
    render(grid);
    return tile(/^Studio/);
  }

  test("goes to the last page in that project, else to its tasks in the default view", () => {
    setResults(withPins([pins[0], { ...pins[1], defaultViewMode: "board" }, pins[2]]));
    visit("/o/acme/ho/threads/thread_1?tab=files").unmount();
    visit("/o/acme/TR/settings/integrations?setup=half-done").unmount();
    visit("/o/beta/ST/approvals/approval_1").unmount();
    render(grid);
    expect(path(tile(/^Home/))).toBe("/o/acme/HO/threads/thread_1?tab=files");
    expect(path(tile(/^Travel/))).toBe("/o/acme/TR/settings/integrations");
    expect(path(tile(/^Studio/))).toBe("/o/beta/ST/kanban");
  });

  test("the last page follows the project through a rename, and not its old alias", () => {
    visit("/o/acme/HO/threads/thread_1").unmount();
    setResults(withPins([{ ...pins[0], alias: "HM" }, { ...pins[2], alias: "HO" }]));
    render(grid);
    expect(path(tile(/^Home/))).toBe("/o/acme/HM/threads/thread_1");
    expect(path(tile(/^Travel/))).toBe("/o/acme/HO");
  });

  test("ignores stored pages that are damaged or outside the project", () => {
    visit("/o/acme/HO/threads").unmount();
    const key = Object.keys(localStorage).find((name) => name.endsWith(":last-pages"))!;
    for (const page of ["https://[", "/../../beta/ST", 7, null]) {
      localStorage.setItem(key, JSON.stringify({ HO: page, "acme/HO": page }));
      render(grid);
      expect(path(tile(/^Home/))).toBe("/o/acme/HO");
      cleanup();
    }
  });

  test("a page that is gone gives way to the project's tasks, once", () => {
    const url = goneLink().getAttribute("href")!;
    fireEvent.click(tile(/^Studio/));
    expect(mocks.push).toHaveBeenCalledWith(url, expect.anything());
    cleanup();

    // Next renders the new page before it updates the URL, which it does on commit.
    mocks.nextPathname = GONE;
    const UpdateUrl = () => {
      useInsertionEffect(() => window.history.pushState(null, "", url), []);
      return null;
    };
    render(<UpdateUrl />);
    visit(url);
    // The address bar shows the plain page.
    expect(window.location.href.endsWith(GONE)).toBe(true);
    render(<NotFoundState />);
    expect(mocks.replace).toHaveBeenCalledExactlyOnceWith("/o/beta/ST", expect.anything());
  });

  test("a dead link followed directly stays on not found, whatever pins opened before", () => {
    const link = goneLink();
    fireEvent.click(link, { ctrlKey: true });
    fireEvent.click(link);
    cleanup();
    visit(link.getAttribute("href")!).unmount();
    window.history.pushState(null, "", "/o/acme/settings/general");
    visit(GONE);
    render(<NotFoundState />);
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  test("a pin opened after confirming to leave unsaved edits still gives way", () => {
    const UnsavedForm = () => {
      const guard = useUnsavedChangesGuard(true);
      return <button onClick={guard.leave}>Leave</button>;
    };
    render(<UnsavedForm />);
    fireEvent.click(goneLink());
    fireEvent.click(screen.getByRole("button", { name: "Leave" }));
    const url = mocks.push.mock.calls[0][0];
    cleanup();
    visit(url);
    render(<NotFoundState />);
    expect(mocks.replace).toHaveBeenCalledExactlyOnceWith("/o/beta/ST", expect.anything());
  });
});

describe("reordering", () => {
  beforeEach(() => {
    // Three 40 px tiles in a row; the grid is their parent, and the lifted copy is one tile.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const index = this.matches("[role=group] > a") ? [...this.parentElement!.children].indexOf(this) : -1;
      const [left, width] = index === -1 ? [0, this.matches("[role=group]") ? 120 : 40] : [index * 40, 40];
      return { x: left, y: 0, left, top: 0, width, height: 40, right: left + width, bottom: 40, toJSON: () => null } as DOMRect;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  async function drag(name: RegExp, x: number, y = 20) {
    const element = tile(name);
    fireEvent.pointerDown(element);
    fireEvent.mouseDown(element, { button: 0, clientX: 20, clientY: 20 });
    await act(async () => void fireEvent.mouseMove(document, { clientX: 30, clientY: 20 }));
    await act(async () => void fireEvent.mouseMove(document, { clientX: x, clientY: y }));
    return element;
  }
  async function drop(element: HTMLElement) {
    await act(async () => void fireEvent.mouseUp(document));
    fireEvent.click(element, { detail: 1 });
  }

  test("a drop saves the new order once and opens nothing", async () => {
    render(grid);
    await drop(await drag(/^Home/, 100));
    expect(convex.save.mock.calls).toEqual([["move", { projectId: "HO", beforeProjectId: null }]]);
    expect(names()).toEqual(["Studio", "Travel", "Home"]);
    expect(screen.getByText("Home is in position 3 of 3.")).toBeDefined();
    expect(mocks.push).not.toHaveBeenCalled();
    // The next press is an ordinary click again, once dnd-kit lets clicks through (50 ms).
    await waitFor(() => {
      fireEvent.pointerDown(tile(/^Studio/));
      fireEvent.click(tile(/^Studio/), { detail: 1 });
      expect(mocks.push).toHaveBeenCalledTimes(1);
    });
  });

  test("Escape and a drop outside the grid keep the order and open nothing", async () => {
    render(grid);
    const element = await drag(/^Home/, 100);
    await act(async () => void fireEvent.keyDown(document, { code: "Escape" }));
    await drop(element);
    await drop(await drag(/^Home/, 100, 300));
    expect(convex.save).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
    expect(names()).toEqual(["Home", "Studio", "Travel"]);
  });

  test("Alt with an arrow moves the focused tile one place, and stops at the ends", () => {
    render(grid);
    fireEvent.keyDown(tile(/^Home/), { key: "ArrowLeft", altKey: true });
    fireEvent.keyDown(tile(/^Home/), { key: "ArrowRight" });
    expect(convex.save).not.toHaveBeenCalled();
    fireEvent.keyDown(tile(/^Home/), { key: "ArrowRight", altKey: true });
    expect(convex.save).toHaveBeenCalledWith("move", { projectId: "HO", beforeProjectId: "TR" });
    expect(names()).toEqual(["Studio", "Home", "Travel"]);
  });

  test("a failed save restores the order and says so", async () => {
    convex.save.mockRejectedValue(new Error("offline"));
    render(grid);
    fireEvent.keyDown(tile(/^Home/), { key: "ArrowRight", altKey: true });
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(names()).toEqual(["Home", "Studio", "Travel"]);
    expect(screen.getByText("Home is in position 1 of 3.")).toBeDefined();
  });

  test("cached tiles move once the order is known, and not before", () => {
    render(grid).unmount();
    setResults({});
    render(grid);
    fireEvent.keyDown(tile(/^Home/), { key: "ArrowRight", altKey: true });
    expect(convex.save).not.toHaveBeenCalled();
    act(() => setResults({ [PREFERENCES]: withPins(pins)[PREFERENCES] }));
    fireEvent.keyDown(tile(/^Home/), { key: "ArrowRight", altKey: true });
    expect(names()).toEqual(["Studio", "Home", "Travel"]);
  });

  test("an order that fails to save after the menu closed is not cached", async () => {
    let fail: (error: Error) => void = () => {};
    convex.save.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    const menu = render(grid);
    fireEvent.keyDown(tile(/^Home/), { key: "ArrowRight", altKey: true });
    expect(names()).toEqual(["Studio", "Home", "Travel"]);
    menu.unmount();
    fail(new Error("offline"));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    setResults({});
    render(grid);
    expect(names()).toEqual(["Home", "Studio", "Travel"]);
  });
});

test("the pin button adds a project last, removes it again, and keeps the menu open", async () => {
  setResults({ [PREFERENCES]: { pinnedProjectIds: [] } });
  const project = { ...pin("GA", "Garden"), myRole: "member", description: "Private" } as unknown as NavProject;
  render(
    <>
      {grid}
      <DropdownMenu open modal={false}>
        <DropdownMenuContent><PinProjectButton project={project} organization={{ name: "Beta", slug: "beta" }} /></DropdownMenuContent>
      </DropdownMenu>
    </>
  );
  fireEvent.click(screen.getByRole("menuitem", { name: "Pin Garden" }));
  // Shown before the server answers.
  expect(await screen.findByRole("link", { name: "Garden · Beta" })).toBeDefined();
  expect(convex.save).toHaveBeenCalledWith("pin", { projectId: "GA" });
  // Only what a tile needs reaches the browser's storage.
  await waitFor(() => expect(JSON.stringify(localStorage)).toContain("Garden"));
  expect(JSON.stringify(localStorage)).not.toContain("Private");

  fireEvent.click(screen.getByRole("menuitem", { name: "Unpin Garden" }));
  await waitFor(() => expect(names()).toEqual([]));
  expect(convex.save).toHaveBeenCalledWith("unpin", { projectId: "GA" });
});

test("the pin button waits until the pins are known", () => {
  setResults({});
  render(
    <DropdownMenu open modal={false}>
      <DropdownMenuContent><PinProjectButton project={pins[0] as unknown as NavProject} organization={{ name: "Acme", slug: "acme" }} /></DropdownMenuContent>
    </DropdownMenu>
  );
  fireEvent.click(screen.getByRole("menuitem"));
  expect(convex.save).not.toHaveBeenCalled();
});
