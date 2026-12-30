/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { api } from "@/convex/_generated/api";
import { appRoute } from "@/lib/navigation";
import { withProjectRole } from "@/test-utils/project-role";
import { clearLastResolvedValueCacheForTests } from "@/hooks/react/use-last-resolved-value";
import { RESOURCE_DRAG_MIME } from "@/lib/tasks/resource-drag";
import { ProjectArtifactsPage } from "./index";

let results: unknown[] = [];
let pageStatus = "Exhausted";
let role: "member" | "viewer" = "member";
let pinnedIds: string[] | null = [];
const paginatedArgs = vi.fn();
const loadMore = vi.fn();
const createArtifact = vi.fn<(args: unknown) => Promise<string>>(async () => "artifact_new");
const mutate = vi.fn<(name: string, args: unknown) => Promise<null>>(async () => null);
const toastError = vi.fn();
const toastSuccess = vi.fn();
vi.mock("sonner", () => ({ toast: { error: (...args: unknown[]) => toastError(...args), success: (...args: unknown[]) => toastSuccess(...args) } }));
const push = vi.fn();

vi.mock("convex/react", () => ({
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) =>
    args === "skip"
      ? undefined
      : getFunctionName(fn) === getFunctionName(api.projects.core.getByAlias)
        ? { _id: "project_1" }
        : getFunctionName(fn) === getFunctionName(api.artifacts.artifacts.listPinnedArtifactsForOrganization)
          ? // null: an archived project, which has no entry.
            pinnedIds && [{ projectId: "project_1", artifacts: pinnedIds.map((_id) => ({ _id, name: "Pinned", contentType: "markdown" })) }]
          : withProjectRole(role)(fn, args),
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(fn) === getFunctionName(api.artifacts.artifacts.createTaskArtifact)
      ? createArtifact
      : (args: unknown) => mutate(getFunctionName(fn), args),
}));
// The helpers' hook pins each loaded page's end, so a rerun can't skip or repeat rows across pages.
vi.mock("convex-helpers/react", () => ({
  usePaginatedQuery: (_fn: unknown, args: unknown) => {
    paginatedArgs(args);
    return { results, status: pageStatus, loadMore };
  },
}));
vi.mock("@/lib/auth/hooks", () => ({ useAppConvexAuth: () => ({ isAuthenticated: true }) }));
vi.mock("@/lib/routing/current-org-project-context", () => ({
  useCurrentOrgProject: () => ({ organizationId: "org_1" }),
  useOptionalCurrentOrgProject: () => ({ organizationId: "org_1" }),
}));
let isMobile = false;
vi.mock("@/hooks/browser/use-mobile", async (importActual) => ({
  ...(await importActual<typeof import("@/hooks/browser/use-mobile")>()),
  useIsMobile: () => isMobile,
}));
vi.mock("@/hooks/react/use-debounce", () => ({ useDebounce: <T,>(value: T) => value }));
vi.mock("@/lib/navigation", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/navigation")>()),
  useRouteParams: () => ({ organizationSlug: "org", projectAlias: "WEB" }),
  useNavigation: () => ({ location: { pathname: "/o/org/WEB/artifacts", search: "", hash: "" }, push }),
}));

afterEach(() => {
  cleanup();
  results = [];
  pageStatus = "Exhausted";
  role = "member";
  pinnedIds = [];
  isMobile = false;
  vi.clearAllMocks();
  localStorage.clear();
  clearLastResolvedValueCacheForTests();
});

/** Starts a drag on `element` and returns what it wrote. */
function dragStart(element: HTMLElement) {
  const store = new Map<string, string>();
  const dataTransfer = { setData: (type: string, value: string) => store.set(type, value), effectAllowed: "" };
  fireEvent.dragStart(element, { dataTransfer });
  return store;
}

const artifact = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  _id: id,
  name,
  contentType: "markdown",
  updatedAt: Date.now(),
  ...extra,
});

describe("ProjectArtifactsPage", () => {
  test("cards show name, time, and the stored preview, and link to the full page; private ones carry a lock", () => {
    results = [artifact("a1", "Runbook", { preview: "Deploy steps" }), artifact("a2", "Report", { contentType: "html", visibility: "private" })];
    render(<ProjectArtifactsPage />);
    expect(screen.getAllByLabelText("Private")).toHaveLength(1);
    // The card's name carries the type, so two same-named cards of different types read apart.
    expect(screen.getByRole("link", { name: "Report, HTML, private" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Runbook, Markdown" })).toBeTruthy();

    const runbook = screen.getByRole("link", { name: /Runbook/ });
    expect(runbook.textContent).toContain("Updated just now");
    expect(runbook.textContent).toContain("Deploy steps");
    expect(runbook.getAttribute("href")).toBe(appRoute.projectArtifact("org", "WEB", "a1").pathname);
    // The type reads as a badge, as on the Resources pill: the two file icons look alike.
    expect(within(runbook).getByText("md")).toBeTruthy();
    // Read aloud as the type's name, not "md".
    expect(within(runbook).getByText("md").getAttribute("aria-hidden")).toBe("true");
    expect(within(runbook).getByText("Markdown")).toBeTruthy();
    expect(within(screen.getByRole("link", { name: /Report/ })).getByText("html")).toBeTruthy();
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", owner: "anyone", sort: "updatedAt" });

    // Cards drag onto a task's Resources; a private one says so, for the "becomes Team" warning.
    const payload = JSON.parse(dragStart(screen.getByRole("link", { name: "Report, HTML, private" })).get(RESOURCE_DRAG_MIME) ?? "");
    expect(payload).toEqual({ kind: "artifact", projectId: "project_1", resourceId: "a2", name: "Report", isPrivate: true });
  });

  // docs/specs/project-artifacts.md#pins. The card test above has no actions, so this one can't extend it.
  test("cards pin and unpin from the button and the ... menu; private ones have no pin", async () => {
    results = [artifact("a1", "Runbook"), artifact("a2", "Plan"), artifact("a3", "Notes", { visibility: "private" })].map((item) => ({
      ...item,
      projectId: "project_1",
    }));
    pinnedIds = ["a2"];
    render(<ProjectArtifactsPage />);

    // One label form with the sidebar's: "Unpin <name> from sidebar".
    expect(screen.getAllByRole("button", { name: /^Pin .* to sidebar$/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Pin Runbook to sidebar" }));
    expect(mutate).toHaveBeenLastCalledWith(getFunctionName(api.artifacts.artifacts.pinArtifact), { artifactId: "a1" });
    // A pin is team-wide, so it says who sees it.
    await waitFor(() => expect(toastSuccess).toHaveBeenLastCalledWith("Pinned to the sidebar for everyone in the workspace"));
    fireEvent.click(screen.getByRole("button", { name: "Unpin Plan from sidebar" }));
    expect(mutate).toHaveBeenLastCalledWith(getFunctionName(api.artifacts.artifacts.unpinArtifact), { artifactId: "a2" });
    await waitFor(() => expect(toastSuccess).toHaveBeenLastCalledWith("Unpinned from the sidebar for everyone in the workspace"));

    fireEvent.pointerDown(screen.getByRole("button", { name: "Actions for Plan" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Unpin from sidebar" }));
    expect(mutate).toHaveBeenCalledTimes(3);
    expect(mutate).toHaveBeenLastCalledWith(getFunctionName(api.artifacts.artifacts.unpinArtifact), { artifactId: "a2" });

    // A denied clipboard write says so instead of claiming success.
    const writeText = vi.fn(async () => Promise.reject(new Error("denied")));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    fireEvent.pointerDown(screen.getByRole("button", { name: "Actions for Notes" }), { button: 0, ctrlKey: false });
    expect(screen.queryByRole("menuitem", { name: /Pin/ })).toBeNull();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy ID" }));
    expect(writeText).toHaveBeenCalledWith("a3");
    // Copy link hands over the full page's absolute URL.
    fireEvent.pointerDown(screen.getByRole("button", { name: "Actions for Notes" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy link" }));
    expect(writeText).toHaveBeenLastCalledWith(`${window.location.origin}/o/org/WEB/artifacts/a3`);
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Could not copy the artifact ID"));
    expect(toastSuccess).not.toHaveBeenCalledWith("Artifact ID copied to clipboard");

    // An archived project is out of the sidebar, so its cards offer no pin.
    cleanup();
    pinnedIds = null;
    render(<ProjectArtifactsPage />);
    expect(screen.queryByRole("button", { name: /sidebar/ })).toBeNull();
  });

  // docs/specs/project-artifacts.md#artifacts-page. The pin test above covers the menu's pins; a delete adds its confirm.
  test("the ... menu deletes an artifact after a confirm; viewers get no Delete", async () => {
    results = [artifact("a1", "Runbook", { projectId: "project_1" })];
    render(<ProjectArtifactsPage />);

    fireEvent.pointerDown(screen.getByRole("button", { name: "Actions for Runbook" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete…" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Delete artifact?" });
    // No undo, so it says what goes with it.
    expect(dialog.textContent).toContain("version history and comments");
    expect(mutate).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(mutate).toHaveBeenLastCalledWith(getFunctionName(api.artifacts.artifacts.deleteTaskArtifact), { artifactId: "a1" });
    await waitFor(() => expect(toastSuccess).toHaveBeenLastCalledWith("Artifact deleted"));

    cleanup();
    role = "viewer";
    render(<ProjectArtifactsPage />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Actions for Runbook" }), { button: 0, ctrlKey: false });
    await screen.findByRole("menuitem", { name: "Copy ID" });
    expect(screen.queryByRole("menuitem", { name: /Delete/ })).toBeNull();
  });

  test("type, owner, and sort share one menu that stays open; they and search go to the server", async () => {
    results = [artifact("a1", "Runbook")];
    render(<ProjectArtifactsPage />);

    const openMenu = () => fireEvent.pointerDown(screen.getByRole("button", { name: "Filter and sort" }), { button: 0, ctrlKey: false });
    const choose = async (item: string) => fireEvent.click(await screen.findByRole("menuitemradio", { name: item }));
    // One open covers several picks: a choice leaves the menu up.
    openMenu();
    await choose("HTML");
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", owner: "anyone", sort: "updatedAt", contentType: "html" });
    await choose("Name");
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", owner: "anyone", sort: "name", contentType: "html" });
    // "Shared" read as sharing with chosen people; these are the other members' Team artifacts.
    await choose("Team, by others");
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", owner: "sharedWithYou", sort: "name", contentType: "html" });
    expect(screen.getByRole("menu")).toBeTruthy();
    // Nothing matches: Clear filters resets search, Type, and owner, and keeps the sort.
    cleanup();
    results = [];
    render(<ProjectArtifactsPage />);
    openMenu();
    await choose("Name");
    await choose("HTML");
    await choose("Team, by you");
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search artifacts" }), { target: { value: "zzz" } });
    expect(screen.getByText("No artifacts match")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "No artifacts match" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", owner: "anyone", sort: "name" });
    expect((screen.getByRole("searchbox", { name: "Search artifacts" }) as HTMLInputElement).value).toBe("");
    // The button leaves with the empty state, so focus goes to the search box.
    expect(document.activeElement).toBe(screen.getByRole("searchbox", { name: "Search artifacts" }));

    fireEvent.change(screen.getByRole("searchbox", { name: "Search artifacts" }), { target: { value: " run " } });
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", owner: "anyone", sort: "name", search: "run" });
    // Search ranks by relevance, so the menu says so in place of the sort rows until it clears.
    openMenu();
    expect(await screen.findByText("Search results sort by relevance")).toBeTruthy();
    expect(screen.queryByRole("menuitemradio", { name: "Name" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    // Punctuation holds no search terms, so the server lists everything sorted.
    fireEvent.change(screen.getByRole("searchbox", { name: "Search artifacts" }), { target: { value: "-- /" } });
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", owner: "anyone", sort: "name" });
    openMenu();
    expect(await screen.findByRole("menuitemradio", { name: "Name" })).toBeTruthy();
  });

  test("on mobile the filter menu is a bottom sheet that stays open across picks", async () => {
    isMobile = true;
    results = [artifact("a1", "Runbook")];
    render(<ProjectArtifactsPage />);

    fireEvent.click(screen.getByRole("button", { name: "Filter and sort" }));
    const sheet = await screen.findByRole("dialog", { name: "Filter and sort" });
    fireEvent.click(within(sheet).getByRole("radio", { name: "HTML" }));
    fireEvent.click(within(sheet).getByRole("radio", { name: "Private" }));
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", owner: "private", sort: "updatedAt", contentType: "html" });
    expect(within(sheet).getByRole("radio", { name: "Private" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("dialog", { name: "Filter and sort" })).toBeTruthy();
  });

  test("the menu's layout switches to rows and is remembered", async () => {
    results = [artifact("a1", "Runbook", { projectId: "project_1" })];
    const openMenu = () => fireEvent.pointerDown(screen.getByRole("button", { name: "Filter and sort" }), { button: 0, ctrlKey: false });
    const { unmount } = render(<ProjectArtifactsPage />);
    openMenu();
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "List" }));
    expect(screen.getByRole("menuitemradio", { name: "List" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    // Rows end in the time, which gives way to pin and ... on hover, keyboard focus, or an open menu.
    const time = screen.getByText("now");
    expect(screen.getByRole("link", { name: /Runbook/ }).contains(time)).toBe(false);
    expect(time.className).toContain("group-hover:opacity-0");
    expect(time.className).toContain("group-focus-within:opacity-0");
    expect(time.className).toContain("group-has-[[aria-expanded=true]]:opacity-0");
    expect(time.parentElement?.contains(screen.getByRole("button", { name: "Actions for Runbook" }))).toBe(true);
    expect(screen.getByRole("button", { name: "Pin Runbook to sidebar" })).toBeTruthy();
    unmount();

    render(<ProjectArtifactsPage />);
    openMenu();
    expect((await screen.findByRole("menuitemradio", { name: "List" })).getAttribute("aria-checked")).toBe("true");
  });

  test("New document creates a team document on the project and opens it", async () => {
    render(<ProjectArtifactsPage />);
    const panel = screen.getByRole("region", { name: "No artifacts yet" });

    fireEvent.click(screen.getByRole("button", { name: /New document/ }));

    await waitFor(() => expect(push).toHaveBeenCalledWith(appRoute.projectArtifact("org", "WEB", "artifact_new")));
    expect(createArtifact).toHaveBeenCalledWith({ projectId: "project_1", name: "Untitled" });

    // The first-use empty state offers the same action, as Watch Tower's does.
    const action = within(panel).getByRole("button", { name: "Write the first document" });
    expect(action.getAttribute("data-variant")).toBe("default");
    fireEvent.click(action);
    await waitFor(() => expect(createArtifact).toHaveBeenCalledTimes(2));
  });

  test("New → Private document creates a private document and opens it", async () => {
    render(<ProjectArtifactsPage />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "More ways to create an artifact" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Private document" }));

    await waitFor(() => expect(push).toHaveBeenCalledWith(appRoute.projectArtifact("org", "WEB", "artifact_new")));
    expect(createArtifact).toHaveBeenCalledWith({ projectId: "project_1", name: "Untitled", visibility: "private" });
  });

  test("a double click creates one document", async () => {
    let finish!: (id: string) => void;
    createArtifact.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    render(<ProjectArtifactsPage />);
    const button = screen.getByRole("button", { name: /New document/ });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(createArtifact).toHaveBeenCalled());
    finish("artifact_new");
    await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
    expect(createArtifact).toHaveBeenCalledTimes(1);
  });

  test("Upload makes an artifact from a .md or .html file; a failed read says so and creates nothing", async () => {
    const { container } = render(<ProjectArtifactsPage />);
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(["<p>Hi</p>"], "Weekly report.html", { type: "text/html" });
    file.text = () => Promise.resolve("<p>Hi</p>");
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() =>
      expect(createArtifact).toHaveBeenCalledWith({ projectId: "project_1", name: "Weekly report", content: "<p>Hi</p>", contentType: "html" })
    );

    createArtifact.mockClear();
    const unreadable = new File(["x"], "notes.md");
    unreadable.text = () => Promise.reject(new Error("gone"));
    fireEvent.change(input, { target: { files: [unreadable] } });
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(createArtifact).not.toHaveBeenCalled();
  });

  test("viewers see no create actions, and can't drag cards to move them", () => {
    role = "viewer";
    results = [artifact("a1", "Runbook")];
    render(<ProjectArtifactsPage />);
    expect(dragStart(screen.getByRole("link", { name: /Runbook/ })).size).toBe(0);
    expect(screen.queryByRole("button", { name: /New document/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "More ways to create an artifact" })).toBeNull();
    // Pins are a team-wide write (docs/specs/project-artifacts.md#pins).
    expect(screen.queryByRole("button", { name: /sidebar/ })).toBeNull();
    cleanup();
    results = [];
    render(<ProjectArtifactsPage />);
    expect(screen.queryByRole("button", { name: "Write the first document" })).toBeNull();
  });

  test("the first page loads as card-shaped skeletons", () => {
    pageStatus = "LoadingFirstPage";
    render(<ProjectArtifactsPage />);
    expect(screen.getByLabelText("Loading artifacts").children).toHaveLength(12);
  });

  // A Type filter can read a full page of other types and find no match yet.
  test("an empty page with more to read keeps loading instead of saying nothing matches", () => {
    // An earlier empty result is cached; it must not stand in for this one.
    const { rerender } = render(<ProjectArtifactsPage />);
    expect(screen.getByText("No artifacts yet")).toBeTruthy();
    pageStatus = "CanLoadMore";
    rerender(<ProjectArtifactsPage />);
    expect(screen.queryByText(/No artifacts/)).toBeNull();
    expect(screen.getByLabelText("Loading artifacts")).toBeTruthy();
    expect(loadMore).toHaveBeenCalledWith(40);

    results = [artifact("a1", "Runbook")];
    pageStatus = "Exhausted";
    rerender(<ProjectArtifactsPage />);
    expect(screen.getByRole("link", { name: /Runbook/ })).toBeTruthy();
    expect(screen.queryByLabelText("Loading artifacts")).toBeNull();
  });
});
