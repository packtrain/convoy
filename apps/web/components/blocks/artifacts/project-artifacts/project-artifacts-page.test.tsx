/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { colorName } from "@/lib/colors/palette";
import { ConvexError } from "convex/values";
import { errors } from "@/convex/artifacts/errors";
import { api } from "@/convex/_generated/api";
import { appRoute } from "@/lib/navigation";
import { withProjectRole } from "@/test-utils/project-role";
import { clearLastResolvedValueCacheForTests } from "@/hooks/react/use-last-resolved-value";
import { RESOURCE_DRAG_MIME, setResourceDragPayload } from "@/lib/tasks/resource-drag";
import { ProjectArtifactsPage } from "./index";

let results: unknown[] = [];
let pageStatus = "Exhausted";
let role: "member" | "viewer" = "member";
let pinnedIds: string[] | null = [];
let locationSearch = "";
let viewerId: string | undefined;
let authUserId = "auth_1";
type FolderList = { _id: string; name: string; color?: string; parentId?: string; visibility?: "private" | "team"; createdAt?: number; createdBy?: string; projectId?: string }[] | undefined;
let folders: FolderList = [];
let folderPath: { _id: string; name: string; visibility?: "private" | "team"; color?: string }[] | null | undefined;
/** Per parent, for a test that needs levels to differ or to load; the rest get `folders`. */
const foldersIn = new Map<string, FolderList>();
/** Who can be named; undefined while it loads. */
let members: { _id: string; name: string }[] | undefined;
const memberArgs = vi.fn();
function listMembers(args: unknown) {
  memberArgs(args);
  return members;
}
const folderArgs = vi.fn<(args: { parentId?: string }) => void>();
const paginatedArgs = vi.fn();
const loadMore = vi.fn();
const createArtifact = vi.fn<(args: unknown) => Promise<string>>(async () => "artifact_new");
const mutate = vi.fn<(name: string, args: unknown) => Promise<string | null>>(async () => null);
const toastError = vi.fn();
const toastSuccess = vi.fn();
const toastWarning = vi.fn();
/** A move that went offers Undo. */
const withUndo = expect.objectContaining({ action: { label: "Undo", onClick: expect.any(Function) } });
vi.mock("sonner", () => ({
  toast: { error: (...args: unknown[]) => toastError(...args), success: (...args: unknown[]) => toastSuccess(...args), warning: (...args: unknown[]) => toastWarning(...args) },
}));
type BatchArgs = { items: { kind: string; id: string; expectedFolderId?: string | null }[] };
/** Per ID, why a batch leaves that one; the rest go. */
const failures = new Map<string, string>();
function answerBatch({ items }: BatchArgs) {
  const went = items.filter((item) => !failures.has(item.id));
  const failed = items.filter((item) => failures.has(item.id)).map(({ kind, id }) => ({ kind, id, error: failures.get(id) }));
  const visibilityOf = (id: string) => (results as { _id: string; visibility?: string }[]).find((item) => item._id === id)?.visibility ?? "team";
  const moved = went.map(({ kind, id, expectedFolderId = null }) => ({ kind, id, from: { taskId: null, folderId: expectedFolderId, visibility: visibilityOf(id) }, unpinned: pinnedIds?.includes(id) ?? false }));
  return { moved, removed: went, failed };
}
const batchMove = getFunctionName(api.artifacts.batch.move);
const batchRemove = getFunctionName(api.artifacts.batch.remove);
const push = vi.fn();
const replace = vi.fn();

/** What a folder search finds; undefined while it loads. */
let foundFolders: unknown[] | undefined = [];
const folderSearchArgs = vi.fn();
const searchFolders = (args: unknown) => (folderSearchArgs(args), foundFolders);

function listFolders(args: { parentId?: string }) {
  folderArgs(args);
  return args.parentId && foldersIn.has(args.parentId) ? foldersIn.get(args.parentId) : folders;
}

vi.mock("convex/react", () => ({
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) =>
    args === "skip"
      ? undefined
      : getFunctionName(fn) === getFunctionName(api.projects.core.getByAlias)
        ? { _id: "project_1" }
        : getFunctionName(fn) === getFunctionName(api.artifacts.artifacts.listPinnedArtifactsForOrganization)
          ? // null: an archived project, which has no entry.
            pinnedIds && [{ projectId: "project_1", artifacts: pinnedIds.map((_id) => ({ _id, name: "Pinned", contentType: "markdown" })) }]
          : getFunctionName(fn) === getFunctionName(api.artifacts.artifactFolders.list)
            ? listFolders(args as { parentId?: string })
            : getFunctionName(fn) === getFunctionName(api.artifacts.artifactFolders.search)
            ? searchFolders(args)
            : getFunctionName(fn) === getFunctionName(api.artifacts.artifactFolders.getPath)
              ? folderPath
              : getFunctionName(fn) === getFunctionName(api.projects.members.listAssignable)
                ? listMembers(args)
                : getFunctionName(fn) === getFunctionName(api.users.core.current)
                  ? viewerId && { _id: viewerId }
                  : withProjectRole(role)(fn, args),
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(fn) === getFunctionName(api.artifacts.artifacts.createTaskArtifact)
      ? createArtifact
      : async (args: unknown) => {
          const name = getFunctionName(fn);
          const answer = await mutate(name, args);
          return name === batchMove || name === batchRemove ? answerBatch(args as BatchArgs) : answer;
        },
}));
// The helpers' hook pins each loaded page's end, so a rerun can't skip or repeat rows across pages.
vi.mock("convex-helpers/react", () => ({
  usePaginatedQuery: (_fn: unknown, args: unknown) => {
    paginatedArgs(args);
    return { results, status: pageStatus, loadMore };
  },
}));
vi.mock("@/lib/auth/hooks", () => ({ useAppConvexAuth: () => ({ isAuthenticated: true }), useAppAuth: () => ({ userId: authUserId }) }));
vi.mock("@/lib/routing/current-org-project-context", () => ({
  useCurrentOrgProject: () => ({ organizationId: "org_1" }),
  useOptionalCurrentOrgProject: () => ({ organizationId: "org_1" }),
}));
let isMobile = false;
vi.mock("@/hooks/browser/use-mobile", async (importActual) => ({
  ...(await importActual<typeof import("@/hooks/browser/use-mobile")>()),
  useIsMobile: () => isMobile,
}));
/** The delay after a keystroke: what was typed hasn't gone out yet. */
let isTyping = false;
vi.mock("@/hooks/react/use-debounce", () => ({ useDebounce: (value: string) => (isTyping ? "" : value) }));
vi.mock("@/lib/navigation", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/navigation")>()),
  useRouteParams: () => ({ organizationSlug: "org", projectAlias: "WEB" }),
  useNavigation: () => ({ location: { pathname: "/o/org/WEB/artifacts", search: locationSearch, hash: "" }, push, replace }),
}));

// A folder that takes focus opens its tooltip, which measures itself.
beforeEach(() => void vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  results = [];
  pageStatus = "Exhausted";
  role = "member";
  pinnedIds = [];
  locationSearch = "";
  folders = [];
  foundFolders = [];
  isTyping = false;
  foldersIn.clear();
  folderPath = undefined;
  members = undefined;
  viewerId = undefined;
  authUserId = "auth_1";
  isMobile = false;
  failures.clear();
  vi.clearAllMocks();
  localStorage.clear();
  clearLastResolvedValueCacheForTests();
});

const setDragImage = vi.fn();
/** Starts a drag on `element` and returns what it wrote. */
function dragStart(element: HTMLElement) {
  const store = new Map<string, string>();
  const dataTransfer = { setData: (type: string, value: string) => store.set(type, value), setDragImage, effectAllowed: "" };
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

/** The colors of the folder icons in `element`; a colorless one has none. */
const iconColors = (element: HTMLElement) => [...element.querySelectorAll("svg")].map((icon) => icon.style.getPropertyValue("--folder-color")).filter(Boolean);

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
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", owner: "anyone", sort: "updatedAt", folderId: null });

    // Cards drag onto a task's Resources; a private one says so, for the "becomes Team" warning.
    const payload = JSON.parse(dragStart(screen.getByRole("link", { name: "Report, HTML, private" })).get(RESOURCE_DRAG_MIME) ?? "");
    expect(payload).toEqual({ kind: "artifact", projectId: "project_1", resourceId: "a2", name: "Report", folderId: null, isPrivate: true });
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
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", owner: "anyone", sort: "updatedAt", contentType: "html", folderId: null });
    await choose("Name");
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", owner: "anyone", sort: "name", contentType: "html", folderId: null });
    // "Shared" read as sharing with chosen people; these are the other members' Team artifacts.
    await choose("Team, by others");
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", owner: "sharedWithYou", sort: "name", contentType: "html", folderId: null });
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
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", owner: "anyone", sort: "name", folderId: null });
    expect((screen.getByRole("searchbox", { name: "Search artifacts" }) as HTMLInputElement).value).toBe("");
    // The button leaves with the empty state, so focus goes to the search box.
    expect(document.activeElement).toBe(screen.getByRole("searchbox", { name: "Search artifacts" }));

    fireEvent.change(screen.getByRole("searchbox", { name: "Search artifacts" }), { target: { value: " run " } });
    // With no filter set there is only the search to clear.
    expect(screen.getByText("Clear search")).toBeTruthy();
    expect(screen.getByText("Try another name.")).toBeTruthy();
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", owner: "anyone", sort: "name", search: "run", withFolderNames: true });
    // Search ranks by relevance, so the menu says so in place of the sort rows until it clears.
    openMenu();
    expect(await screen.findByText("Search results sort by relevance")).toBeTruthy();
    expect(screen.queryByRole("menuitemradio", { name: "Name" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    // Punctuation holds no search terms, so the server lists everything sorted.
    fireEvent.change(screen.getByRole("searchbox", { name: "Search artifacts" }), { target: { value: "-- /" } });
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", owner: "anyone", sort: "name", folderId: null });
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
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", owner: "private", sort: "updatedAt", contentType: "html", folderId: null });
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

  // docs/specs/project-artifacts.md#folders. The card tests above have no folders; these need their own queries.
  test("folders come before the files in the grid and the list, link by ID, and lead a search's results, which say where each is", async () => {
    folders = [
      { _id: "f1", name: "Reports", createdAt: new Date(2026, 2, 5, 9, 30).getTime() },
      { _id: "f2", name: "reports", createdAt: new Date(2026, 3, 7).getTime() },
      { _id: "f3", name: "Weekly", createdAt: new Date(2026, 3, 7).getTime(), createdBy: "user_ann", projectId: "project_1" },
      { _id: "f4", name: "Yours", visibility: "private", createdAt: new Date(2026, 3, 7).getTime(), projectId: "project_1" },
    ];
    results = [artifact("a1", "Runbook", { projectId: "project_1" })];
    render(<ProjectArtifactsPage />);
    // Names can repeat, so a namesake's accessible name says when it was made; the page shows the name only.
    const day = (date: Date) => date.toLocaleDateString(undefined, { dateStyle: "medium" });
    const expectNameOnly = () => {
      const link = screen.getByRole("link", { name: `Reports, folder, created ${day(new Date(2026, 2, 5))}` });
      expect(link.textContent).toBe("Reports");
    };
    expectNameOnly();
    expect(screen.getByRole("link", { name: `reports, folder, created ${day(new Date(2026, 3, 7))}` })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Weekly, folder" }).textContent).toBe("Weekly");

    // Touch opens no tooltip, so the menu that edits, moves and deletes says which namesake it is for.
    fireEvent.pointerDown(screen.getByRole("button", { name: `Actions for Reports, created ${day(new Date(2026, 2, 5))}` }), { button: 0, ctrlKey: false });
    expect(within(await screen.findByRole("menu")).getByText(`Created ${day(new Date(2026, 2, 5))}`)).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    fireEvent.pointerDown(screen.getByRole("button", { name: "Actions for Weekly" }), { button: 0, ctrlKey: false });
    expect(within(await screen.findByRole("menu")).queryByText(/Created/)).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    // Every folder's tooltip says who made it and when. Members are read only while one is open.
    const weekly = screen.getByRole("link", { name: "Weekly, folder" });
    // Not even while the pointer passes over it.
    fireEvent.pointerMove(weekly);
    await new Promise((resolve) => setTimeout(resolve, 50));
    fireEvent.pointerLeave(weekly);
    expect(memberArgs).not.toHaveBeenCalled();
    // One tooltip per folder, also over the lock: a second one would close it.
    const yours = screen.getByRole("link", { name: "Yours, private folder" });
    fireEvent.pointerMove(within(yours).getByLabelText("Private"));
    const yoursTooltip = `YoursCreated on ${day(new Date(2026, 3, 7))}Private: only you and your agents`;
    expect((await screen.findByRole("tooltip")).textContent).toBe(yoursTooltip);
    fireEvent.pointerLeave(yours);
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
    fireEvent.focus(weekly);
    expect((await screen.findByRole("tooltip")).textContent).toBe(`WeeklyCreated on ${day(new Date(2026, 3, 7))}`);
    expect(memberArgs).toHaveBeenLastCalledWith({ projectId: "project_1" });
    fireEvent.blur(weekly);
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
    members = [{ _id: "user_ann", name: "Ann Lee" }];
    fireEvent.focus(weekly);
    expect((await screen.findByRole("tooltip")).textContent).toBe(`WeeklyCreated by Ann Lee on ${day(new Date(2026, 3, 7))}`);
    fireEvent.blur(weekly);
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
    // A creator who has left isn't named, and a namesake has what tells it apart.
    const reports = screen.getByRole("link", { name: /^Reports, folder/ });
    fireEvent.focus(reports);
    expect((await screen.findByRole("tooltip")).textContent).toBe(`ReportsCreated on ${day(new Date(2026, 2, 5))}`);
    // The mouse takes over from the keyboard: the tooltip would take the click on the folder below it.
    fireEvent.pointerMove(screen.getByRole("searchbox"));
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
    // A tap focuses the link too, and a tooltip there would take the next one.
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(hover: none)", addEventListener() {}, removeEventListener() {} }));
    fireEvent.blur(reports);
    fireEvent.focus(reports);
    expect(screen.queryByRole("tooltip")).toBeNull();
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    fireEvent.blur(reports);

    const links = () => screen.getAllByRole("link").map((link) => link.getAttribute("href"));
    const expected = ["/o/org/WEB/artifacts?folder=f1", "/o/org/WEB/artifacts?folder=f2", "/o/org/WEB/artifacts?folder=f3", "/o/org/WEB/artifacts?folder=f4", "/o/org/WEB/artifacts/a1"];
    expect(links()).toEqual(expected);
    expect(folderArgs).toHaveBeenLastCalledWith({ projectId: "project_1" });

    fireEvent.pointerDown(screen.getByRole("button", { name: "Filter and sort" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "List" }));
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(links()).toEqual(expected);

    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expectNameOnly();
    // Results come from every folder, so each says where it is, in rows and in cards. A namesake elsewhere is apart already.
    const archive = { _id: "f9", name: "Archive", visibility: "team", color: "#3b82f6" };
    foundFolders = [
      { _id: "f1", name: "Runs", createdAt: 1, projectId: "project_1", path: [] },
      { _id: "f5", name: "Runs", createdAt: 1, projectId: "project_1", path: [{ _id: "f8", name: "Old", visibility: "team" }, archive] },
    ];
    results = [artifact("a1", "Runbook"), artifact("a2", "Run log", { folderId: "f9", folderName: "Archive", folderColor: "#3b82f6" })];
    fireEvent.change(screen.getByRole("searchbox", { name: "Search artifacts" }), { target: { value: "run" } });
    expect(folderSearchArgs).toHaveBeenLastCalledWith({ projectId: "project_1", search: "run" });
    const foundLinks = ["/o/org/WEB/artifacts?folder=f1", "/o/org/WEB/artifacts?folder=f5", "/o/org/WEB/artifacts/a1", "/o/org/WEB/artifacts/a2"];
    expect(links()).toEqual(foundLinks);
    expect(screen.getByRole("link", { name: "Runs, folder, in Artifacts" }).textContent).toBe("RunsArtifacts");
    const inArchive = screen.getByRole("link", { name: "Runs, folder, in Archive" });
    expect(iconColors(inArchive)).toEqual(["#3b82f6"]);
    // So do the controls beside it, for who can't see which row they are in.
    for (const where of ["in Artifacts", "in Archive"]) {
      expect(screen.getByRole("checkbox", { name: `Select Runs, ${where}` })).toBeTruthy();
      expect(screen.getByRole("button", { name: `Actions for Runs, ${where}` })).toBeTruthy();
    }
    fireEvent.focus(inArchive);
    expect((await screen.findByRole("tooltip")).textContent).toContain("In Artifacts / Old / Archive");
    fireEvent.blur(inArchive);
    expect(within(screen.getByRole("link", { name: /Runbook/ })).getByText("Artifacts")).toBeTruthy();
    expect(within(screen.getByRole("link", { name: /Run log/ })).getByText("Archive")).toBeTruthy();
    expect([/Runbook/, /Run log/].map((name) => iconColors(screen.getByRole("link", { name })))).toEqual([[], ["#3b82f6"]]);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Filter and sort" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Grid" }));
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.getByRole("link", { name: "Run log, Markdown, in Archive" })).toBeTruthy();
    expect(links()).toEqual(foundLinks);
    // Only folders match: they are the answer, unless a filter hides files.
    results = [];
    fireEvent.change(screen.getByRole("searchbox", { name: "Search artifacts" }), { target: { value: "runs" } });
    expect(links()).toEqual(foundLinks.slice(0, 2));
    expect(screen.queryByText("No artifacts match")).toBeNull();
    // At the root the scope is the page's own; only inside a folder does it need saying.
    expect(screen.queryByText("Results from all folders")).toBeNull();
  });

  test("an open folder lists and creates in itself, and its breadcrumb leads up", async () => {
    locationSearch = "?folder=f5";
    folderPath = ["f1", "f2", "f3", "f4", "f5"].map((_id) => ({ _id, name: _id === "f5" ? "Weekly" : `Level ${_id}`, ...(_id === "f2" && { color: "#ef4444" }) }));
    const { rerender } = render(<ProjectArtifactsPage />);

    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", owner: "anyone", sort: "updatedAt", folderId: "f5" });
    expect(folderArgs).toHaveBeenLastCalledWith({ projectId: "project_1", parentId: "f5" });
    const breadcrumb = within(screen.getByRole("navigation", { name: "breadcrumb" }));
    // Every link says the folder it opens; what is between them and the root folds into a menu behind the dots.
    expect(breadcrumb.getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["Artifacts", "/o/org/WEB/artifacts"],
      ["Level f3", "/o/org/WEB/artifacts?folder=f3"],
      ["Level f4", "/o/org/WEB/artifacts?folder=f4"],
    ]);
    // Phones fold one more, in a menu of their own.
    fireEvent.pointerDown(breadcrumb.getByRole("button", { name: "Show 2 more folders" }), { button: 0, ctrlKey: false });
    const hidden = await screen.findByRole("menu");
    expect(within(hidden).getAllByRole("menuitem").map((item) => [item.textContent, item.getAttribute("href"), iconColors(item)])).toEqual([
      ["Level f1", "/o/org/WEB/artifacts?folder=f1", []],
      ["Level f2", "/o/org/WEB/artifacts?folder=f2", ["#ef4444"]],
    ]);
    fireEvent.keyDown(hidden, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(breadcrumb.getByRole("button", { name: "Show 3 more folders" })).toBeTruthy();
    expect(breadcrumb.getByRole("heading", { name: "Weekly" })).toBeTruthy();

    // The way up comes first, also above the empty message: the root, then the parent.
    const wayUp = () => screen.queryAllByRole("link", { name: /^Up to / }).map((link) => [link.getAttribute("aria-label"), link.textContent, link.getAttribute("href")]);
    const upToBoth = [
      ["Up to Artifacts, the top level", "Artifacts", "/o/org/WEB/artifacts"],
      ["Up to Level f4", "Level f4", "/o/org/WEB/artifacts?folder=f4"],
    ];
    expect(wayUp()).toEqual(upToBoth);
    // It is no item of the folder: nothing selects it, and a modifier click stays the browser's.
    const up = screen.getByRole("link", { name: "Up to Level f4" });
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Actions for/ })).toBeNull();
    for (const modifier of [{ metaKey: true }, { shiftKey: true }]) expect(fireEvent.click(up, modifier)).toBe(true);

    fireEvent.click(within(screen.getByRole("region", { name: "This folder is empty" })).getByRole("button", { name: "New document" }));
    await waitFor(() => expect(createArtifact).toHaveBeenCalledWith({ projectId: "project_1", folderId: "f5", name: "Untitled" }));
    fireEvent.click(within(screen.getByRole("region", { name: "This folder is empty" })).getByRole("button", { name: "New folder" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "New folder" })).getByRole("button", { name: "Cancel" }));

    // The open folder is a result too. Its link leads to this page, so opening it only ends the search.
    foundFolders = [{ _id: "f5", name: "Weekly", path: [{ _id: "f1", name: "Reports", visibility: "team" }] }];
    fireEvent.change(screen.getByRole("searchbox", { name: "Search artifacts" }), { target: { value: "week" } });
    // A modifier click selects it; the second one undoes that.
    for (let click = 0; click < 2; click++) fireEvent.click(screen.getByRole("link", { name: "Weekly, folder, in Reports" }), { metaKey: true });
    expect((screen.getByRole("searchbox", { name: "Search artifacts" }) as HTMLInputElement).value).toBe("week");
    // Results come from every folder, so nothing is above them.
    expect(wayUp()).toEqual([]);
    fireEvent.click(screen.getByRole("link", { name: "Weekly, folder, in Reports" }));
    expect((screen.getByRole("searchbox", { name: "Search artifacts" }) as HTMLInputElement).value).toBe("");
    foundFolders = [];
    // A search covers every folder; opening another folder ends it.
    fireEvent.change(screen.getByRole("searchbox", { name: "Search artifacts" }), { target: { value: "run" } });
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", owner: "anyone", sort: "updatedAt", search: "run", withFolderNames: true });
    expect(screen.getByText("Results from all folders")).toBeTruthy();
    locationSearch = "?folder=f3";
    rerender(<ProjectArtifactsPage />);
    expect(paginatedArgs).toHaveBeenLastCalledWith({ projectId: "project_1", owner: "anyone", sort: "updatedAt", folderId: "f3" });
    // One level down the parent is the root, and the root has nothing above it.
    for (const [search, path, expected] of [["?folder=f1", folderPath?.slice(0, 1), upToBoth.slice(0, 1)], ["", undefined, []]] as const) {
      [locationSearch, folderPath] = [search, path];
      rerender(<ProjectArtifactsPage />);
      expect(wayUp()).toEqual(expected);
    }
  });

  // The test above changes the folder with nothing open and every query answered.
  test("another folder closes an open dialog, and its files never mix with a search's", async () => {
    locationSearch = "?folder=f1";
    folderPath = [{ _id: "f1", name: "Reports" }];
    results = [artifact("a1", "In the folder")];
    const { rerender } = render(<ProjectArtifactsPage />);
    const search = screen.getByRole("searchbox", { name: "Search artifacts" });
    results = [artifact("a2", "From elsewhere")];
    // Files and folders of a search show together, so neither pushes the other down.
    foundFolders = undefined;
    fireEvent.change(search, { target: { value: "else" } });
    expect(screen.getByRole("link", { name: /In the folder/ })).toBeTruthy();
    foundFolders = [{ _id: "f7", name: "Elsewhere", path: [] }];
    rerender(<ProjectArtifactsPage />);
    expect(screen.getByRole("link", { name: /From elsewhere/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: /^Elsewhere/ })).toBeTruthy();
    // Cleared, while the folder's own page loads again.
    results = [];
    pageStatus = "LoadingFirstPage";
    fireEvent.change(search, { target: { value: "" } });
    expect(screen.queryByRole("link", { name: /elsewhere/i })).toBeNull();
    expect(screen.getByRole("link", { name: /In the folder/ })).toBeTruthy();

    // A dialog left open would create in the folder the page has left.
    fireEvent.pointerDown(screen.getByRole("button", { name: "More ways to create an artifact" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "New folder" }));
    expect(await screen.findByRole("dialog", { name: "New folder" })).toBeTruthy();
    locationSearch = "";
    rerender(<ProjectArtifactsPage />);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New folder" })).toBeNull());

    // So would the open menu, which could still create at the root while the next folder's path loads.
    fireEvent.pointerDown(screen.getByRole("button", { name: "More ways to create an artifact" }), { button: 0, ctrlKey: false });
    expect(await screen.findByRole("menuitem", { name: "New folder" })).toBeTruthy();
    locationSearch = "?folder=f2";
    folderPath = undefined;
    rerender(<ProjectArtifactsPage />);
    await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());
    expect((screen.getByRole("button", { name: "More ways to create an artifact" }) as HTMLButtonElement).disabled).toBe(true);
  });

  // use-artifact-move-drop.test.tsx covers the drop itself; what on the page takes one, and what it drags, is this page's choice.
  test("files and folders drag onto folders and the breadcrumb; the page itself takes only a task's artifact", async () => {
    locationSearch = "?folder=f2";
    folderPath = [{ _id: "f1", name: "Reports" }, { _id: "f2", name: "Weekly" }];
    folders = [{ _id: "f3", name: "Old", parentId: "f2" }, { _id: "f4", name: "New", parentId: "f2" }];
    results = [artifact("a1", "Runbook", { folderId: "f2" })];
    render(<ProjectArtifactsPage />);
    const transfer = (store: Map<string, string>) => ({ types: [...store.keys()], getData: (type: string) => store.get(type) ?? "", dropEffect: "none" });
    // fireEvent returns false when the element takes the drag.
    const takes = (element: HTMLElement, store: Map<string, string>) => !fireEvent.dragOver(element, { dataTransfer: transfer(store) });
    const old = screen.getByRole("link", { name: "Old, folder" });
    const breadcrumb = within(screen.getByRole("navigation", { name: "breadcrumb" }));

    const file = dragStart(screen.getByRole("link", { name: /Runbook/ }));
    const folder = dragStart(old);
    for (const own of [file, folder]) {
      expect(takes(screen.getByRole("main"), own)).toBe(false);
      expect(takes(screen.getByRole("link", { name: "New, folder" }), own)).toBe(true);
      expect(takes(breadcrumb.getByRole("link", { name: "Reports" }), own)).toBe(true);
      expect(takes(screen.getByRole("link", { name: "Up to Reports" }), own)).toBe(true);
    }
    // The breadcrumb names the same folder; only the one under the pointer lights up.
    const isLit = (link: HTMLElement) => link.parentElement?.className.split(" ").includes("ring-2");
    expect([screen.getByRole("link", { name: "Up to Reports" }), breadcrumb.getByRole("link", { name: "Reports" })].map(isLit)).toEqual([true, false]);
    // A link drags its URL unless told not to.
    expect(screen.getByRole("link", { name: "Up to Reports" }).getAttribute("draggable")).toBe("false");
    expect(takes(old, folder)).toBe(false);

    fireEvent.drop(old, { dataTransfer: transfer(file) });
    fireEvent.drop(breadcrumb.getByRole("link", { name: "Artifacts" }), { dataTransfer: transfer(folder) });
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('"Old" moved to Artifacts', withUndo));
    fireEvent.drop(screen.getByRole("link", { name: "Up to Artifacts, the top level" }), { dataTransfer: transfer(file) });
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('"Runbook" moved to Artifacts', withUndo));
    fireEvent.drop(screen.getByRole("link", { name: "Up to Reports" }), { dataTransfer: transfer(folder) });
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('"Old" moved to "Reports"', withUndo));
    expect(mutate.mock.calls).toEqual([
      [batchMove, { items: [{ kind: "artifact", id: "a1", expectedTaskId: null, expectedFolderId: "f2" }], taskId: null, folderId: "f3" }],
      [batchMove, { items: [{ kind: "folder", id: "f3", expectedFolderId: "f2" }], taskId: null, folderId: null }],
      [batchMove, { items: [{ kind: "artifact", id: "a1", expectedTaskId: null, expectedFolderId: "f2" }], taskId: null, folderId: null }],
      [batchMove, { items: [{ kind: "folder", id: "f3", expectedFolderId: "f2" }], taskId: null, folderId: "f1" }],
    ]);

    const fromTask = new Map<string, string>();
    setResourceDragPayload({ setData: (type: string, value: string) => void fromTask.set(type, value) } as unknown as DataTransfer, {
      kind: "artifact",
      projectId: "project_1",
      resourceId: "a9",
      taskId: "task_1",
      taskRef: "WEB-1",
      name: "Spec",
    });
    expect(takes(screen.getByRole("main"), fromTask)).toBe(true);
    fireEvent.drop(screen.getByRole("main"), { dataTransfer: transfer(fromTask) });
    expect(await screen.findByRole("dialog", { name: 'Move "Spec" to "Weekly"?' })).toBeTruthy();

    // The list starts with the way up too, here with a parent named like the root. Shift + arrow stops at the folder's own items.
    cleanup();
    localStorage.setItem("project-artifacts-layout", "list");
    folderPath = [{ _id: "f1", name: "Artifacts" }, { _id: "f2", name: "Weekly" }];
    render(<ProjectArtifactsPage />);
    const main = within(screen.getByRole("main"));
    const [root, parent, first] = main.getAllByRole("link").filter((link) => !link.closest("nav"));
    expect([root, parent, first].map((link) => [link.getAttribute("aria-label"), link.getAttribute("href")])).toEqual([
      ["Up to Artifacts, the top level", "/o/org/WEB/artifacts"],
      ["Up to Artifacts", "/o/org/WEB/artifacts?folder=f1"],
      ["Old, folder", "/o/org/WEB/artifacts?folder=f3"],
    ]);
    for (const [from, key] of [[parent, "ArrowDown"], [first, "ArrowUp"]] as const) {
      act(() => from.focus());
      fireEvent.keyDown(from, { key, shiftKey: true });
      expect(document.activeElement).toBe(from);
      expect(screen.queryByRole("toolbar", { name: "Selection" })).toBeNull();
    }
    fireEvent.keyDown(first, { key: "ArrowDown", shiftKey: true });
    expect(within(screen.getByRole("toolbar", { name: "Selection" })).getByRole("status").textContent).toBe("2 selected");
    fireEvent.drop(parent, { dataTransfer: transfer(dragStart(first)) });
    await waitFor(() => expect(mutate).toHaveBeenLastCalledWith(batchMove, { items: ["f3", "f4"].map((id) => ({ kind: "folder", id, expectedFolderId: "f2" })), taskId: null, folderId: "f1" }));
  });

  // Drags need a mouse; this is the other way, from the ... menu.
  test("Move to… walks the folders from where the item is, and moves it to the one shown", async () => {
    locationSearch = "?folder=f1";
    folderPath = [{ _id: "f1", name: "Reports" }];
    folders = [
      { _id: "f2", name: "Weekly", parentId: "f1", color: "#ef4444" },
      { _id: "f3", name: "Same", parentId: "f1", createdAt: new Date(2026, 2, 5).getTime() },
      { _id: "f4", name: "Same", parentId: "f1", createdAt: new Date(2026, 3, 7).getTime() },
    ];
    results = [artifact("a1", "Runbook", { folderId: "f1" })];
    const { rerender } = render(<ProjectArtifactsPage />);
    const open = async (name: string) => {
      fireEvent.pointerDown(screen.getByRole("button", { name: `Actions for ${name}` }), { button: 0, ctrlKey: false });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Move to…" }));
      return within(await screen.findByRole("dialog", { name: `Move "${name}"` }));
    };
    const moveHere = (dialog: ReturnType<typeof within>) => dialog.getByRole("button", { name: "Move here" }) as HTMLButtonElement;

    const file = await open("Runbook");
    expect(file.getByText("Reports")).toBeTruthy();
    expect(file.getByText("Current location")).toBeTruthy();
    expect(iconColors(file.getByRole("button", { name: "Weekly" }))).toEqual(["#ef4444"]);
    expect(moveHere(file).disabled).toBe(true);
    // A step replaces the focused button, so focus goes on: into the new list, then back to the folder it came from.
    fireEvent.click(file.getByRole("button", { name: "Weekly" }));
    expect(folderArgs).toHaveBeenLastCalledWith({ projectId: "project_1", parentId: "f2" });
    expect(document.activeElement?.textContent).toBe("Weekly");
    expect(file.getByText("Artifacts / Reports")).toBeTruthy();
    // Deeper, the nearest folder above stays in view and the far ones go.
    fireEvent.click(file.getByRole("button", { name: "Weekly" }));
    expect(file.getByText("… / Weekly")).toBeTruthy();
    fireEvent.click(file.getByRole("button", { name: "Back to Weekly" }));
    fireEvent.click(file.getByRole("button", { name: "Back to Reports" }));
    expect(document.activeElement).toBe(file.getByRole("button", { name: "Weekly" }));
    fireEvent.click(file.getByRole("button", { name: "Back to Artifacts" }));
    expect(file.queryByRole("button", { name: /^Back to/ })).toBeNull();
    // A refused move keeps the picker open, to choose another place.
    mutate.mockRejectedValueOnce(new Error("full"));
    fireEvent.click(moveHere(file));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    fireEvent.click(moveHere(file));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mutate).toHaveBeenLastCalledWith(batchMove, { items: [{ kind: "artifact", id: "a1", expectedTaskId: null, expectedFolderId: "f1" }], taskId: null, folderId: null });

    // Two folders of one name: the one picked is the one that gets it. And it moved meanwhile, so the picker
    // closes: it opened from a place the item has left, and would be refused every time.
    const stale = await open("Runbook");
    fireEvent.click(stale.getAllByRole("button", { name: /^Same/ })[1]);
    // What told the two apart in the list still does once one is open.
    expect(stale.getByText(new Date(2026, 3, 7).toLocaleDateString(undefined, { dateStyle: "medium" }), { selector: "[aria-live] *" })).toBeTruthy();
    failures.set("a1", errors.ARTIFACT_MOVED);
    fireEvent.click(moveHere(stale));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mutate.mock.lastCall?.[1]).toMatchObject({ items: [{ expectedFolderId: "f1" }], folderId: "f4" });
    expect(toastError).toHaveBeenLastCalledWith(errors.ARTIFACT_MOVED);

    // A level that loads late takes focus only if nothing else has it: Enter on Move here must not open a folder.
    for (const isWaiting of [true, false]) {
      foldersIn.set("f2", undefined);
      const slow = await open("Runbook");
      fireEvent.click(slow.getByRole("button", { name: "Weekly" }));
      if (!isWaiting) moveHere(slow).focus();
      foldersIn.set("f2", [{ _id: "f5", name: "January", parentId: "f2" }]);
      rerender(<ProjectArtifactsPage />);
      expect(document.activeElement).toBe(isWaiting ? slow.getByRole("button", { name: "January" }) : moveHere(slow));
      fireEvent.click(slow.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }

    // A folder can't be opened as its own destination.
    const folder = await open("Weekly");
    expect((folder.getByRole("button", { name: "Weekly" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(folder.getByRole("button", { name: "Back to Artifacts" }));
    fireEvent.click(moveHere(folder));
    await waitFor(() => expect(mutate).toHaveBeenLastCalledWith(batchMove, { items: [{ kind: "folder", id: "f2", expectedFolderId: "f1" }], taskId: null, folderId: null }));
  });

  // The test above walks level by level; a search goes past the levels.
  test("the picker's search opens a folder at any depth, and leaves out what can't take the item", async () => {
    const at = (_id: string, name: string, visibility: "team" | "private" = "team") => ({ _id, name, visibility });
    const [reports, weekly, mine] = [at("f1", "Reports"), at("f2", "Weekly"), at("f8", "Mine", "private")];
    folders = [reports, weekly, mine];
    viewerId = "user_1";
    results = [artifact("a1", "Runbook", { createdBy: "user_1" })];
    foundFolders = [
      { _id: "f9", name: "Notes", visibility: "private", path: [mine] },
      { _id: "f5", name: "Notes", visibility: "team", path: [reports, weekly] },
      { _id: "f6", name: "Notes", visibility: "team", path: [reports] },
    ];
    const { rerender } = render(<ProjectArtifactsPage />);
    const open = async (name: string) => {
      fireEvent.pointerDown(screen.getByRole("button", { name: `Actions for ${name}` }), { button: 0, ctrlKey: false });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Move to…" }));
      return within(await screen.findByRole("dialog", { name: `Move "${name}"` }));
    };
    const field = (dialog: ReturnType<typeof within>) => dialog.getByRole("searchbox", { name: "Search folders" }) as HTMLInputElement;
    const isDisabled = (dialog: ReturnType<typeof within>, name: string) => (dialog.getByRole("button", { name }) as HTMLButtonElement).disabled;
    const rows = (dialog: ReturnType<typeof within>) => dialog.getAllByRole("listitem").map((row: HTMLElement) => row.textContent);

    const file = await open("Runbook");
    await waitFor(() => expect(document.activeElement).toBe(field(file)));
    expect(folderSearchArgs).not.toHaveBeenCalled();
    fireEvent.change(field(file), { target: { value: " not " } });
    expect(folderSearchArgs).toHaveBeenLastCalledWith({ projectId: "project_1", search: "not" });
    expect(rows(file)).toEqual(["Notesin Mine", "Notesin Weekly", "Notesin Reports"]);
    // Nothing is chosen yet.
    expect([isDisabled(file, "Move here"), isDisabled(file, "New folder")]).toEqual([true, true]);
    // Escape leaves the search, not the picker.
    fireEvent.keyDown(field(file), { key: "Escape" });
    expect(field(file).value).toBe("");
    expect(rows(file)).toEqual(["Reports", "Weekly", "Mine"]);

    // Until the answer to what is typed is there, Enter must not open a folder of the level or of the last results.
    isTyping = true;
    fireEvent.change(field(file), { target: { value: "no" } });
    for (const key of ["ArrowDown", "Enter"]) fireEvent.keyDown(document.activeElement!, { key });
    expect([field(file).value, file.queryAllByRole("listitem").length]).toEqual(["no", 0]);
    isTyping = false;
    rerender(<ProjectArtifactsPage />);
    expect(rows(file)).toHaveLength(3);
    const answer = foundFolders;
    foundFolders = undefined;
    fireEvent.change(field(file), { target: { value: "not" } });
    expect(rows(file)).toHaveLength(3);
    for (const key of ["ArrowDown", "Enter"]) fireEvent.keyDown(document.activeElement!, { key });
    expect(field(file).value).toBe("not");
    foundFolders = answer;
    rerender(<ProjectArtifactsPage />);

    // Arrows and Enter pick one; it opens in its place, and Move here is next.
    for (const key of ["ArrowDown", "ArrowDown", "Enter"]) fireEvent.keyDown(document.activeElement!, { key });
    expect(field(file).value).toBe("");
    expect(file.getByText("… / Weekly")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(file.getByRole("button", { name: "Move here" })));
    fireEvent.click(file.getByRole("button", { name: "Move here" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mutate).toHaveBeenLastCalledWith(batchMove, expect.objectContaining({ folderId: "f5" }));

    // A team folder goes into no private folder, itself, or a folder in it; and the one it is in now says so.
    foundFolders = [...foundFolders, { ...weekly, path: [reports] }];
    const folder = await open("Weekly");
    fireEvent.change(field(folder), { target: { value: "not" } });
    expect(rows(folder)).toEqual(["Notesin Reports"]);
    foundFolders = [];
    fireEvent.change(field(folder), { target: { value: "nothing" } });
    expect(folder.getByText("No folders match")).toBeTruthy();
    // That was the answer to the last search, not to this one.
    foundFolders = undefined;
    fireEvent.change(field(folder), { target: { value: "note" } });
    expect(folder.queryByText("No folders match")).toBeNull();
    expect(folder.getByLabelText("Loading folders")).toBeTruthy();
  });

  // The picker tests above only open folders that are there.
  test("New folder in the picker creates one where it is, with that place's privacy, and opens it to move into", async () => {
    folders = [{ _id: "f1", name: "Reports", createdAt: new Date(2026, 2, 5).getTime() }, { _id: "f8", name: "Mine", visibility: "private" }];
    foldersIn.set("f8", []);
    foldersIn.set("f_new", []);
    viewerId = "user_1";
    results = [artifact("a1", "Runbook", { createdBy: "user_1" })];
    const { rerender } = render(<ProjectArtifactsPage />);
    const create = getFunctionName(api.artifacts.artifactFolders.create);
    const open = async (name: string) => {
      fireEvent.pointerDown(screen.getByRole("button", { name: `Actions for ${name}` }), { button: 0, ctrlKey: false });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Move to…" }));
      return within(await screen.findByRole("dialog", { name: `Move "${name}"` }));
    };
    const button = (dialog: ReturnType<typeof within>, name: string) => dialog.getByRole("button", { name }) as HTMLButtonElement;

    const file = await open("Runbook");
    fireEvent.click(button(file, "New folder"));
    const field = file.getByRole("textbox", { name: "New folder's name" });
    expect(document.activeElement).toBe(field);
    expect([button(file, "Create").disabled, button(file, "Move here").disabled]).toEqual([true, true]);
    // Escape leaves the name, not the picker.
    fireEvent.keyDown(field, { key: "Escape" });
    expect(file.queryByRole("textbox", { name: "New folder's name" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(button(file, "New folder")));

    // A refusal keeps the name, to try again. Opened, the folder is the destination, and nothing else needs a click.
    fireEvent.click(button(file, "New folder"));
    fireEvent.change(file.getByRole("textbox", { name: "New folder's name" }), { target: { value: " Q3 " } });
    mutate.mockRejectedValueOnce(new ConvexError("full"));
    fireEvent.click(button(file, "Create"));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("full"));
    mutate.mockResolvedValueOnce("f_new");
    fireEvent.submit(file.getByRole("textbox", { name: "New folder's name" }));
    await waitFor(() => expect(document.activeElement).toBe(button(file, "Move here")));
    expect(mutate).toHaveBeenLastCalledWith(create, { projectId: "project_1", visibility: "team", name: "Q3" });
    fireEvent.click(button(file, "Move here"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mutate).toHaveBeenLastCalledWith(batchMove, expect.objectContaining({ folderId: "f_new" }));

    // One beside a namesake says which it is, like one picked from the list.
    const namesake = await open("Runbook");
    fireEvent.click(button(namesake, "New folder"));
    fireEvent.change(namesake.getByRole("textbox", { name: "New folder's name" }), { target: { value: "reports" } });
    mutate.mockResolvedValueOnce("f_new");
    fireEvent.click(button(namesake, "Create"));
    await waitFor(() => expect(namesake.getByText(new Date().toLocaleDateString(undefined, { dateStyle: "medium" }), { selector: "[aria-live] *" })).toBeTruthy());
    fireEvent.click(button(namesake, "Cancel"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // In a private folder it is private, and says so; so it is at the root for what only a private folder takes.
    const again = await open("Runbook");
    fireEvent.click(button(again, "MinePrivate"));
    fireEvent.click(button(again, "New folder"));
    fireEvent.change(again.getByRole("textbox", { name: "New private folder's name" }), { target: { value: "Ideas" } });
    mutate.mockResolvedValueOnce("f_new");
    fireEvent.click(button(again, "Create"));
    await waitFor(() => expect(again.getByText(/^Becomes private/)).toBeTruthy());
    expect(mutate).toHaveBeenLastCalledWith(create, { projectId: "project_1", parentId: "f8", visibility: "private", name: "Ideas" });
    fireEvent.click(button(again, "Cancel"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const folder = await open("Mine");
    fireEvent.click(button(folder, "New folder"));
    expect(folder.getByRole("textbox", { name: "New private folder's name" })).toBeTruthy();
    fireEvent.click(button(folder, "Cancel"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // The private folder goes while its new one gets a name. Created at the root, the team would read it.
    results = [artifact("a1", "Runbook", { createdBy: "user_1", folderId: "f8", visibility: "private" })];
    folderPath = [{ _id: "f8", name: "Mine", visibility: "private" }];
    foldersIn.set("f8", undefined);
    rerender(<ProjectArtifactsPage />);
    const inMine = await open("Runbook");
    // Its siblings tell a namesake apart, so they come first.
    expect(button(inMine, "New folder").disabled).toBe(true);
    foldersIn.set("f8", []);
    rerender(<ProjectArtifactsPage />);
    fireEvent.click(button(inMine, "New folder"));
    fireEvent.change(inMine.getByRole("textbox", { name: "New private folder's name" }), { target: { value: "Layoffs" } });
    folderPath = null;
    rerender(<ProjectArtifactsPage />);
    mutate.mockRejectedValueOnce(new ConvexError(errors.ARTIFACT_FOLDER_NOT_FOUND));
    fireEvent.click(button(inMine, "Create"));
    await waitFor(() => expect(toastError).toHaveBeenLastCalledWith(errors.ARTIFACT_FOLDER_NOT_FOUND));
    expect(mutate).toHaveBeenLastCalledWith(create, { projectId: "project_1", parentId: "f8", visibility: "private", name: "Layoffs" });
  });

  // The picker test above leaves the moved item in the list; here it goes, and its menu button with it.
  test("when the item that had focus leaves the page, focus goes to the next one, and never to another folder's", async () => {
    folders = [{ _id: "f1", name: "Reports" }];
    const [one, two, three] = [artifact("a1", "One"), artifact("a2", "Two"), artifact("a3", "Three")];
    results = [one, two, three];
    const { rerender } = render(<ProjectArtifactsPage />);
    const menuButton = screen.getByRole("button", { name: "Actions for Two" });
    menuButton.focus();
    fireEvent.pointerDown(menuButton, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move to…" }));
    const dialog = within(await screen.findByRole("dialog", { name: 'Move "Two"' }));
    fireEvent.click(dialog.getByRole("button", { name: "Reports" }));
    fireEvent.click(dialog.getByRole("button", { name: "Move here" }));
    results = [one, three];
    rerender(<ProjectArtifactsPage />);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("link", { name: /Three/ })));
    // The last one has only the item before it.
    results = [one];
    rerender(<ProjectArtifactsPage />);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("link", { name: /One/ })));

    // Focus that went on to the toolbar stays away, also once it is nowhere.
    results = [one, two];
    rerender(<ProjectArtifactsPage />);
    screen.getByRole("link", { name: /One/ }).focus();
    screen.getByRole("searchbox").focus();
    screen.getByRole("searchbox").blur();
    results = [two];
    rerender(<ProjectArtifactsPage />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.activeElement).toBe(document.body);

    // A confirm that is still fading out holds focus, and drops it when it goes.
    results = [one, two];
    rerender(<ProjectArtifactsPage />);
    const computed = window.getComputedStyle.bind(window);
    const styles = vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
      const style = computed(element, pseudo);
      return element.getAttribute("role") === "alertdialog" ? new Proxy(style, { get: (target, key) => (key === "animationName" ? `fade-${element.getAttribute("data-state")}` : Reflect.get(target, key)) }) : style;
    });
    const oneMenu = screen.getByRole("button", { name: "Actions for One" });
    oneMenu.focus();
    fireEvent.pointerDown(oneMenu, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete…" }));
    const fading = await screen.findByRole("alertdialog");
    const confirmDelete = within(fading).getByRole("button", { name: "Delete" });
    confirmDelete.focus();
    fireEvent.click(confirmDelete);
    results = [two];
    rerender(<ProjectArtifactsPage />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.activeElement).toBe(confirmDelete);
    styles.mockRestore();
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    fireEvent(fading, Object.assign(new Event("animationend"), { animationName: "fade-closed" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("link", { name: /Two/ })));

    // Opening a folder takes the items away too, but that is no removal.
    [folders, results, locationSearch] = [[], [artifact("a4", "Inside")], "?folder=f1"];
    folderPath = [{ _id: "f1", name: "Reports" }];
    rerender(<ProjectArtifactsPage />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.activeElement).toBe(document.body);

    // The empty folder's New folder button goes once there is a folder, so focus goes to the new one, not to a teammate's.
    results = [];
    rerender(<ProjectArtifactsPage />);
    const button = within(screen.getByRole("region", { name: "This folder is empty" })).getByRole("button", { name: "New folder" });
    button.focus();
    fireEvent.click(button);
    const create = within(await screen.findByRole("dialog", { name: "New folder" }));
    fireEvent.change(create.getByRole("textbox"), { target: { value: "First" } });
    mutate.mockImplementationOnce(async () => {
      folders = [{ _id: "f7", name: "Earlier" }, { _id: "f8", name: "First" }];
      return "f8";
    });
    fireEvent.click(create.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("link", { name: "First, folder" })));
  });

  // docs/specs/project-artifacts.md#selecting-several. Every test above acts on one item.
  describe("selecting several", () => {
    const setUp = () => {
      viewerId = "user_me";
      folders = [{ _id: "f1", name: "Reports", visibility: "team" }, { _id: "f2", name: "Mine", visibility: "private" }];
      pinnedIds = ["a1"];
      results = [
        artifact("a1", "One", { projectId: "project_1", createdBy: "user_me", visibility: "team" }),
        artifact("a2", "Two", { projectId: "project_1", createdBy: "user_me", visibility: "private" }),
        artifact("a3", "Three", { projectId: "project_1", createdBy: "user_other", visibility: "team" }),
      ];
      return render(<ProjectArtifactsPage />);
    };
    const link = (name: string) => screen.getByRole("link", { name: new RegExp(`^${name}`) });
    const selected = () =>
      screen
        .getAllByRole("checkbox")
        .filter((box) => box.getAttribute("aria-checked") === "true")
        .map((box) => box.getAttribute("aria-label")?.replace("Select ", ""));
    const toggle = (...names: string[]) => names.forEach((name) => fireEvent.click(screen.getByRole("checkbox", { name: `Select ${name}` })));

    test("a modifier click, a checkbox, the menu and the keyboard select as on the task table; a plain click opens", async () => {
      const { rerender } = setUp();
      fireEvent.click(link("One"));
      expect(selected()).toEqual([]);
      expect(screen.queryByRole("button", { name: "Clear selection" })).toBeNull();

      fireEvent.click(link("Mine"), { metaKey: true });
      fireEvent.click(link("Two"), { shiftKey: true });
      expect(selected()).toEqual(["Mine", "One", "Two"]);
      toggle("One", "Three");
      expect(selected()).toEqual(["Mine", "Two", "Three"]);
      const toolbar = within(screen.getByRole("toolbar", { name: "Selection" }));
      expect(toolbar.getByRole("status").textContent).toBe("3 selected");
      // With a mouse a plain click still opens while something is selected; on touch a tap adds to it.
      let isTouch = false;
      vi.stubGlobal("matchMedia", (query: string) => ({ matches: isTouch && query === "(hover: none)", addEventListener() {}, removeEventListener() {} }));
      fireEvent.click(link("One"));
      expect(selected()).not.toContain("One");
      isTouch = true;
      fireEvent.click(link("One"));
      expect(selected()).toContain("One");

      // Escape in the search field is the field's.
      fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
      expect(selected()).toHaveLength(4);
      // A toolbar button that has focus shows its tooltip, which also closes on Escape.
      const deleteButton = screen.getByRole("button", { name: "Delete selected" });
      act(() => deleteButton.focus());
      await screen.findByRole("tooltip");
      fireEvent.keyDown(deleteButton, { key: "Escape" });
      expect(selected()).toEqual([]);
      await waitFor(() => expect(document.activeElement).toBe(link("Mine")));

      // Shift+arrow grows the selection from the focused item, and shrinks it on the way back.
      link("Reports").focus();
      for (const expected of [["Reports", "Mine"], ["Reports", "Mine", "One"]]) {
        fireEvent.keyDown(document.activeElement!, { key: "ArrowDown", shiftKey: true });
        expect(selected()).toEqual(expected);
      }
      expect(document.activeElement).toBe(link("One"));
      fireEvent.keyDown(document.activeElement!, { key: "ArrowUp", shiftKey: true });
      expect(selected()).toEqual(["Reports", "Mine"]);
      // The button that cleared it is gone, so focus goes back to the list.
      screen.getByRole("button", { name: "Clear selection" }).focus();
      // There, and on an item's own buttons, the keys are not the list's.
      for (const button of [document.activeElement!, screen.getByRole("button", { name: "Actions for Two" })]) {
        act(() => (button as HTMLElement).focus());
        fireEvent.keyDown(button, { key: "ArrowUp", shiftKey: true });
        expect(selected()).toEqual(["Reports", "Mine"]);
      }
      screen.getByRole("button", { name: "Clear selection" }).focus();
      fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
      await waitFor(() => expect(document.activeElement).toBe(link("Reports")));

      // Touch has no checkbox until something is selected.
      fireEvent.pointerDown(screen.getByRole("button", { name: "Actions for Two" }), { button: 0, ctrlKey: false });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Select" }));
      expect(selected()).toEqual(["Two"]);
      // What a search or filter hides is out of the selection for good, once the answer is there.
      toggle("One");
      const all = results;
      const show = (next: unknown[], status: string) => {
        [results, pageStatus] = [next, status];
        rerender(<ProjectArtifactsPage />);
      };
      show([], "LoadingFirstPage");
      // Checked among the last results, while the next load.
      toggle("Three");
      expect(selected()).toEqual(["One", "Two", "Three"]);
      show([all[1]], "Exhausted");
      expect(selected()).toEqual(["Two"]);
      show(all, "Exhausted");
      expect(selected()).toEqual(["Two"]);
      // Another folder starts with nothing selected, also on the way back.
      for (const search of ["?folder=f1", ""]) {
        locationSearch = search;
        folderPath = search ? [{ _id: "f1", name: "Reports" }] : undefined;
        rerender(<ProjectArtifactsPage />);
      }
      expect(selected()).toEqual([]);
    });

    test("Move to… says what turns private and what stays, and leaves selected what the server refused", async () => {
      const { rerender } = setUp();
      pinnedIds = null;
      rerender(<ProjectArtifactsPage />);
      toggle("One", "Two", "Three", "Reports");
      // As a drag of one of them does, its menu takes them all: the toolbar is far away by Tab.
      fireEvent.pointerDown(screen.getByRole("button", { name: "Actions for One" }), { button: 0, ctrlKey: false });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Move 4 selected to…" }));
      const picker = within(await screen.findByRole("dialog", { name: "Move 3 files and 1 folder" }));
      // A selected folder is no destination for the rest.
      expect((picker.getByRole("button", { name: "Reports" }) as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(picker.getByRole("button", { name: /Mine/ }));
      expect(picker.getByText("1 file becomes private: only you and your agents will see it.")).toBeTruthy();
      // The pins load, or a teammate pins one, while the picker is open.
      pinnedIds = ["a1"];
      rerender(<ProjectArtifactsPage />);
      expect(picker.getByText("1 file becomes private, and 1 leaves the team's sidebar: only you and your agents will see it.")).toBeTruthy();
      expect(picker.getByText("1 file and 1 folder can't go into a private folder and stay where they are.")).toBeTruthy();
      failures.set("a3", errors.ARTIFACT_FOLDER_OWNER_ONLY);
      failures.set("f1", errors.ARTIFACT_FOLDER_VISIBILITY);
      fireEvent.click(picker.getByRole("button", { name: "Move here" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(mutate.mock.calls).toEqual([
        [
          batchMove,
          {
            items: [
              { kind: "folder", id: "f1", expectedFolderId: null },
              ...["a1", "a2", "a3"].map((id) => ({ kind: "artifact", id, expectedTaskId: null, expectedFolderId: null })),
            ],
            taskId: null,
            folderId: "f2",
          },
        ],
      ]);
      expect(toastWarning).toHaveBeenCalledWith('2 of 4 moved to "Mine". 1 file now Private, 1 unpinned: only you and your agents can see it', expect.objectContaining({
        action: expect.objectContaining({ label: "Undo" }),
        description: "1 folder left out: team and private folders don't go into each other\n1 file left out: only the owner can move a file into a private folder",
      }));
      expect(selected()).toEqual(["Reports", "Three"]);
    });

    test("dragging one of them onto a folder takes them all; one outside the selection goes alone", async () => {
      setUp();
      toggle("One", "Two");
      const over = (element: HTMLElement, store: Map<string, string>) => ({ dataTransfer: { types: [...store.keys()], getData: (type: string) => store.get(type) ?? "", dropEffect: "none" } });
      // By its checkbox too: that covers the icon, where people grab a file.
      const both = dragStart(screen.getByRole("checkbox", { name: "Select Two" }));
      expect(setDragImage.mock.lastCall?.[0].textContent).toBe("2 items");
      const mine = link("Mine");
      fireEvent.dragOver(mine, over(mine, both));
      expect(screen.getByText("1 file becomes private, 1 leaves the team's sidebar")).toBeTruthy();
      toggle("Three");
      const withTheirs = dragStart(link("Two"));
      fireEvent.dragOver(mine, over(mine, withTheirs));
      expect(screen.getByText("1 file becomes private, 1 leaves the team's sidebar, 1 stays")).toBeTruthy();
      toggle("Three");
      // Nothing turns private, and someone else's file wouldn't go in.
      toggle("One", "Three");
      const neither = dragStart(link("Two"));
      fireEvent.dragOver(mine, over(mine, neither));
      expect(screen.getByText("No file becomes private, 1 stays")).toBeTruthy();
      toggle("One", "Three");
      fireEvent.drop(link("Reports"), over(link("Reports"), both));
      await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('2 files moved to "Reports". 1 file stays private', withUndo));
      expect((mutate.mock.lastCall?.[1] as BatchArgs).items.map((item) => item.id)).toEqual(["a1", "a2"]);
      expect(selected()).toEqual([]);

      toggle("One", "Two");
      const alone = dragStart(link("Three"));
      fireEvent.drop(link("Reports"), over(link("Reports"), alone));
      await waitFor(() => expect(toastSuccess).toHaveBeenLastCalledWith('"Three" moved to "Reports"', withUndo));
      expect(selected()).toEqual(["One", "Two"]);

      // A search shows a folder beside one below it, which can't take it.
      const top = { _id: "f7", name: "Top", visibility: "private" };
      foundFolders = [{ ...top, path: [] }, { _id: "f8", name: "Below", visibility: "private", path: [top] }];
      fireEvent.change(screen.getByRole("searchbox"), { target: { value: "o" } });
      toggle("Top, in Artifacts");
      const withTop = dragStart(link("Two"));
      const below = screen.getByRole("link", { name: /^Below/ });
      fireEvent.dragOver(below, over(below, withTop));
      expect(screen.getByText("1 file becomes private, 1 leaves the team's sidebar, 1 stays")).toBeTruthy();
    });

    test("more than one call takes are neither deleted nor dragged, and it says why", async () => {
      setUp();
      cleanup();
      results = Array.from({ length: 101 }, (_, index) => artifact(`b${index}`, `File ${index}.`, { projectId: "project_1", createdBy: "user_me", visibility: "team" }));
      render(<ProjectArtifactsPage />);
      fireEvent.click(link("File 0."), { metaKey: true });
      fireEvent.click(link("File 100."), { shiftKey: true });
      // Off, but still focusable, so the keyboard gets to the reason too.
      const limit = ["Up to 100 at a time", { id: "artifact-batch-limit" }];
      // Within the bar: a role query over 101 cards takes seconds.
      const bar = within(document.querySelector<HTMLElement>('[data-slot="selection-toolbar"]')!);
      for (const name of ["Move to…", "Delete selected"]) {
        const button = bar.getByRole("button", { name });
        expect(button.getAttribute("aria-disabled")).toBe("true");
        act(() => button.focus());
        await waitFor(() => expect(document.querySelector("[role=tooltip]")?.textContent).toBe("Up to 100 at a time"));
        fireEvent.click(button);
        expect(toastError).toHaveBeenLastCalledWith(...limit);
      }
      fireEvent.keyDown(document.body, { key: "Backspace", metaKey: true });
      expect(toastError).toHaveBeenLastCalledWith(...limit);
      expect(document.querySelector("[role=dialog], [role=alertdialog]")).toBeNull();
      expect(fireEvent.dragStart(link("File 50."), { dataTransfer: { setData() {}, setDragImage } })).toBe(false);
      expect(toastError).toHaveBeenCalledTimes(4);
    });

    test("one confirm deletes them, counts files and folders, and leaves selected what isn't empty", async () => {
      setUp();
      toggle("One", "Reports");
      fireEvent.pointerDown(screen.getByRole("button", { name: "Actions for Reports" }), { button: 0, ctrlKey: false });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Delete 2 selected…" }));
      const confirm = within(await screen.findByRole("alertdialog", { name: "Delete 1 file and 1 folder?" }));
      expect(mutate).not.toHaveBeenCalled();
      failures.set("f1", errors.ARTIFACT_FOLDER_NOT_EMPTY);
      fireEvent.click(confirm.getByRole("button", { name: "Delete" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      expect(mutate.mock.calls).toEqual([[batchRemove, { items: [{ kind: "artifact", id: "a1" }, { kind: "folder", id: "f1" }] }]]);
      expect(toastWarning).toHaveBeenCalledWith("1 of 2 deleted", { description: expect.stringMatching(/^1 folder left out: not empty/) });
      expect(selected()).toEqual(["Reports"]);

      // A search shows a folder next to what is in it, which goes first: the folder is empty by its turn.
      const reports = { _id: "f1", name: "Reports", visibility: "team" };
      foundFolders = [{ ...reports, path: [] }, { _id: "f5", name: "Re-runs", visibility: "team", path: [reports] }];
      fireEvent.change(screen.getByRole("searchbox"), { target: { value: "re" } });
      toggle("Re-runs, in Reports", "Two");
      fireEvent.keyDown(document.body, { key: "Backspace", metaKey: true });
      fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));
      await waitFor(() => expect(mutate).toHaveBeenCalledTimes(2));
      expect((mutate.mock.lastCall?.[1] as BatchArgs).items.map((item) => item.id)).toEqual(["a2", "f5", "f1"]);
    });
  });

  // docs/specs/project-artifacts.md#private-folders. Every folder above is a team one.
  test("private folders carry a lock, start at the root, and take only what can turn private", async () => {
    viewerId = "user_me";
    folders = [
      { _id: "f1", name: "Mine", visibility: "private" },
      { _id: "f2", name: "Reports", visibility: "team" },
    ];
    results = [artifact("a1", "My doc", { createdBy: "user_me", visibility: "team" }), artifact("a2", "Their doc", { createdBy: "user_other", visibility: "team" })];
    const { unmount } = render(<ProjectArtifactsPage />);
    const mine = screen.getByRole("link", { name: "Mine, private folder" });
    expect(within(mine).getByLabelText("Private")).toBeTruthy();
    expect(within(screen.getByRole("link", { name: "Reports, folder" })).queryByLabelText("Private")).toBeNull();

    const takes = (element: HTMLElement, store: Map<string, string>) => !fireEvent.dragOver(element, { dataTransfer: { types: [...store.keys()], dropEffect: "none" } });
    expect(takes(mine, dragStart(screen.getByRole("link", { name: /My doc/ })))).toBe(true);
    expect(takes(mine, dragStart(screen.getByRole("link", { name: /Their doc/ })))).toBe(false);
    expect(takes(mine, dragStart(screen.getByRole("link", { name: "Reports, folder" })))).toBe(false);
    expect(takes(screen.getByRole("link", { name: "Reports, folder" }), dragStart(mine))).toBe(false);

    // The picker offers the same places, and says what a private one does before the move.
    const pick = async (name: string) => {
      fireEvent.pointerDown(screen.getByRole("button", { name: `Actions for ${name}` }), { button: 0, ctrlKey: false });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Move to…" }));
      return within(await screen.findByRole("dialog", { name: `Move "${name}"` }));
    };
    const theirs = await pick("Their doc");
    expect(theirs.queryByRole("button", { name: /Mine/ })).toBeNull();
    expect(theirs.getByRole("button", { name: /Reports/ })).toBeTruthy();
    fireEvent.click(theirs.getByRole("button", { name: "Cancel" }));
    const own = await pick("My doc");
    fireEvent.click(own.getByRole("button", { name: /Mine/ }));
    expect(own.getByText("Becomes private: only you and your agents will see it.")).toBeTruthy();
    fireEvent.click(own.getByRole("button", { name: "Move here" }));
    await waitFor(() => expect(toastSuccess).toHaveBeenLastCalledWith('"My doc" moved to "Mine". Now Private: only you and your agents can see it', withUndo));
    // The team loses a pinned file's shortcut too, which the picker says before the move.
    unmount();
    pinnedIds = ["a1"];
    results = results.map((item) => ({ ...(item as object), projectId: "project_1" }));
    const pinned = render(<ProjectArtifactsPage />);
    const shared = await pick("My doc");
    fireEvent.click(shared.getByRole("button", { name: /Mine/ }));
    const note = "Becomes private and leaves the team's sidebar: only you and your agents will see it.";
    expect(shared.getByText(note)).toBeTruthy();
    // Focus went past the note to the folders, so the button that commits says it too.
    const describedBy = shared.getByRole("button", { name: "Move here" }).getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(describedBy)?.textContent).toBe(note);
    fireEvent.click(shared.getByRole("button", { name: "Cancel" }));
    // A drop has no picker, so the folder under the pointer says it.
    const mineNow = screen.getByRole("link", { name: "Mine, private folder" });
    takes(mineNow, dragStart(screen.getByRole("link", { name: /My doc/ })));
    expect(screen.getByText("Becomes private and leaves the team's sidebar")).toBeTruthy();
    pinnedIds = [];
    pinned.rerender(<ProjectArtifactsPage />);
    takes(mineNow, dragStart(screen.getByRole("link", { name: /My doc/ })));
    expect(screen.getByText("Only you and your agents will see it")).toBeTruthy();
    fireEvent.dragLeave(mineNow);
    // The only private folder has nowhere to go, and says so instead of showing itself as the one disabled choice.
    const only = await pick("Mine");
    expect(only.getByText("No other private folders here")).toBeTruthy();
    fireEvent.click(only.getByRole("button", { name: "Cancel" }));

    const menu = async () => {
      fireEvent.pointerDown(screen.getByRole("button", { name: "More ways to create an artifact" }), { button: 0, ctrlKey: false });
      return (await screen.findAllByRole("menuitem")).map((item) => item.textContent?.trim());
    };
    expect(await menu()).toEqual(["New folder", "Private folder", "Private document", "Upload .md or .html"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Private folder" }));
    const dialog = within(await screen.findByRole("dialog", { name: "New private folder" }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Folder name" }), { target: { value: "Drafts" } });
    fireEvent.click(dialog.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(mutate).toHaveBeenLastCalledWith(getFunctionName(api.artifacts.artifactFolders.create), { projectId: "project_1", visibility: "private", name: "Drafts" }));
    pinned.unmount();

    // Inside one, everything new is private without a choice. A team folder holds no private folder.
    [folders, results, locationSearch] = [[], [], "?folder=f1"];
    folderPath = [{ _id: "f1", name: "Mine", visibility: "private" }];
    const inside = render(<ProjectArtifactsPage />);
    expect(screen.getByText("Only you and your agents can see what is added here.")).toBeTruthy();
    expect(await menu()).toEqual(["New folder", "Upload .md or .html"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "New folder" }));
    expect(await screen.findByRole("dialog", { name: "New private folder" })).toBeTruthy();
    inside.unmount();
    // A folder above it takes a sidebar pin too, and says the same as a folder on the page.
    folderPath = [{ _id: "f1", name: "Mine", visibility: "private" }, { _id: "f3", name: "Ideas", visibility: "private" }];
    const nested = render(<ProjectArtifactsPage />);
    const pinDrag = new Map<string, string>();
    setResourceDragPayload({ setData: (type: string, value: string) => pinDrag.set(type, value) } as unknown as DataTransfer, { kind: "artifact", projectId: "project_1", resourceId: "a1", name: "My doc", isPinned: true });
    expect(takes(screen.getByRole("link", { name: "Mine" }), pinDrag)).toBe(true);
    expect(screen.getByText("Becomes private and leaves the team's sidebar")).toBeTruthy();
    nested.unmount();
    folderPath = [{ _id: "f1", name: "Reports", visibility: "team" }];
    render(<ProjectArtifactsPage />);
    expect(await menu()).toEqual(["New folder", "Private document", "Upload .md or .html"]);
  });

  // The cache outlives a sign-out that doesn't reload the page. The tests around keep one viewer throughout.
  test("the next person to sign in sees nothing of the last one's private folders while theirs load", () => {
    const visit = (path: typeof folderPath, search: string) => {
      locationSearch = search;
      folderPath = path;
      return render(<ProjectArtifactsPage />);
    };
    folders = [{ _id: "f1", name: "Mine", visibility: "private" }];
    results = [artifact("a1", "Secret plan", { visibility: "private" })];
    visit(undefined, "").unmount();
    visit([{ _id: "f1", name: "Mine", visibility: "private" }], "?folder=f1").unmount();

    [folders, results, pageStatus] = [undefined, [], "LoadingFirstPage"];
    // The same viewer still gets the cached page.
    const same = visit(undefined, "");
    expect(screen.getByRole("link", { name: "Mine, private folder" })).toBeTruthy();
    same.unmount();
    authUserId = "auth_2";
    for (const search of ["", "?folder=f1"]) {
      const next = visit(undefined, search);
      expect(screen.queryByText("Mine")).toBeNull();
      expect(screen.queryByText("Secret plan")).toBeNull();
      next.unmount();
    }
  });

  test("a save that finishes after Cancel leaves the next dialog open", async () => {
    folders = [{ _id: "f2", name: "Weekly" }];
    let finish!: () => void;
    mutate.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve(null))));
    render(<ProjectArtifactsPage />);
    const openNew = async () => {
      fireEvent.pointerDown(screen.getByRole("button", { name: "More ways to create an artifact" }), { button: 0, ctrlKey: false });
      fireEvent.click(await screen.findByRole("menuitem", { name: "New folder" }));
      return within(await screen.findByRole("dialog", { name: "New folder" }));
    };
    const first = await openNew();
    fireEvent.change(first.getByRole("textbox"), { target: { value: "One" } });
    fireEvent.click(first.getByRole("button", { name: "Create" }));
    fireEvent.click(first.getByRole("button", { name: "Cancel" }));
    const second = await openNew();
    fireEvent.change(second.getByRole("textbox"), { target: { value: "Two" } });
    finish();
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Folder created"));
    expect((second.getByRole("textbox") as HTMLInputElement).value).toBe("Two");
    expect(screen.getByRole("dialog", { name: "New folder" })).toBeTruthy();
  });

  // The delete tests act on what the page lists, which was never the open folder before folders were searchable.
  test("deleting the open folder from a search leads to the nearest folder left above it", async () => {
    const [top, mid, leaf] = [["f1", "Top"], ["f2", "Mid"], ["f3", "Leaf"]].map(([_id, name]) => ({ _id, name, visibility: "team" as const, projectId: "project_1" }));
    const openLeaf = () => {
      cleanup();
      replace.mockClear();
      locationSearch = "?folder=f3";
      folderPath = [top, mid, leaf];
      foundFolders = [{ ...mid, path: [top] }, { ...leaf, path: [top, mid] }];
      const view = render(<ProjectArtifactsPage />);
      fireEvent.change(screen.getByRole("searchbox"), { target: { value: "e" } });
      return view;
    };
    const confirm = async () => fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    const deleteOne = async (name: string) => {
      fireEvent.pointerDown(screen.getByRole("button", { name: `Actions for ${name}` }), { button: 0, ctrlKey: false });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Delete…" }));
      await confirm();
    };
    openLeaf();
    await deleteOne("Leaf, in Mid");
    await waitFor(() => expect(replace).toHaveBeenCalledExactlyOnceWith(appRoute.projectArtifacts("org", "WEB", "f2")));
    // Another one leaves the page where it is.
    openLeaf();
    await deleteOne("Mid, in Top");
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(2));
    expect(replace).not.toHaveBeenCalled();

    // The server's answer can come before the delete's, and by then the folder has no path.
    const view = openLeaf();
    let answer: (value: null) => void = () => {};
    mutate.mockReturnValueOnce(new Promise((resolve) => void (answer = resolve)));
    await deleteOne("Leaf, in Mid");
    folderPath = null;
    view.rerender(<ProjectArtifactsPage />);
    await act(async () => answer(null));
    expect(replace).toHaveBeenCalledExactlyOnceWith(appRoute.projectArtifacts("org", "WEB", "f2"));

    // Gone to another folder before the answer: it stays there.
    const left = openLeaf();
    mutate.mockReturnValueOnce(new Promise((resolve) => void (answer = resolve)));
    await deleteOne("Leaf, in Mid");
    locationSearch = "?folder=f1";
    folderPath = [top];
    left.rerender(<ProjectArtifactsPage />);
    await act(async () => answer(null));
    expect(replace).not.toHaveBeenCalled();

    // A selection: past the parent that went with it, and not at all when the open one stayed.
    for (const isRefused of [false, true]) {
      openLeaf();
      if (isRefused) failures.set("f3", errors.ARTIFACT_FOLDER_NOT_EMPTY);
      for (const name of ["Leaf, in Mid", "Mid, in Top"]) fireEvent.click(screen.getByRole("checkbox", { name: `Select ${name}` }));
      fireEvent.click(screen.getByRole("button", { name: "Delete selected" }));
      await confirm();
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      if (isRefused) expect(replace).not.toHaveBeenCalled();
      else expect(replace).toHaveBeenCalledExactlyOnceWith(appRoute.projectArtifacts("org", "WEB", "f1"));
    }
  });

  test("list rows of folders stay mounted when the first file arrives", async () => {
    localStorage.setItem("project-artifacts-layout", "list");
    folders = [{ _id: "f1", name: "Reports" }];
    const { rerender } = render(<ProjectArtifactsPage />);
    const row = screen.getByRole("link", { name: "Reports, folder" });
    results = [artifact("a1", "Runbook", { projectId: "project_1" })];
    rerender(<ProjectArtifactsPage />);
    expect(screen.getByRole("link", { name: /Runbook/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Reports, folder" })).toBe(row);
  });

  test.each(["?folder=gone", "?folder="])("a folder link that doesn't resolve (%s) says so and leads back", (bad) => {
    locationSearch = bad;
    folderPath = null;
    render(<ProjectArtifactsPage />);
    expect(screen.getByText("Folder not found")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to artifacts" }).getAttribute("href")).toBe("/o/org/WEB/artifacts");
  });

  test("members create, edit, and delete folders; viewers only copy their link and ID", async () => {
    locationSearch = "?folder=f1";
    folderPath = [{ _id: "f1", name: "Reports" }];
    folders = [{ _id: "f2", name: "Weekly", color: "#ef4444" }, { _id: "f3", name: "Yearly" }];
    render(<ProjectArtifactsPage />);
    expect(["Weekly, folder", "Yearly, folder"].map((name) => iconColors(screen.getByRole("link", { name })))).toEqual([["#ef4444"], []]);
    const openMenu = (name: string) => fireEvent.pointerDown(screen.getByRole("button", { name }), { button: 0, ctrlKey: false });
    const pickColor = async (color: string) => {
      fireEvent.click(screen.getByRole("button", { name: "Folder color" }));
      fireEvent.click(await screen.findByRole("button", { name: colorName(color) }));
      fireEvent.keyDown(screen.getByRole("button", { name: colorName(color) }), { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("button", { name: colorName(color) })).toBeNull());
    };
    const saveFolder = async (title: string, { name, color }: { name?: string; color?: string }, action: string) => {
      const dialog = within(await screen.findByRole("dialog", { name: title }));
      const button = dialog.getByRole("button", { name: action }) as HTMLButtonElement;
      // Nothing typed, or nothing changed.
      expect(button.disabled).toBe(true);
      if (color) await pickColor(color);
      if (name) fireEvent.change(dialog.getByRole("textbox", { name: "Folder name" }), { target: { value: ` ${name} ` } });
      fireEvent.click(button);
      await waitFor(() => expect(screen.queryByRole("dialog", { name: title })).toBeNull());
    };

    openMenu("More ways to create an artifact");
    fireEvent.click(await screen.findByRole("menuitem", { name: "New folder" }));
    await saveFolder("New folder", { name: "Monthly", color: "#3b82f6" }, "Create");
    expect(mutate).toHaveBeenLastCalledWith(getFunctionName(api.artifacts.artifactFolders.create), { projectId: "project_1", parentId: "f1", visibility: "team", name: "Monthly", color: "#3b82f6" });

    openMenu("Actions for Weekly");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit…" }));
    await saveFolder("Edit folder", { name: "Daily" }, "Save");
    // Only what changed is sent, so a teammate's change to the other one stays.
    expect(mutate).toHaveBeenLastCalledWith(getFunctionName(api.artifacts.artifactFolders.update), { folderId: "f2", name: "Daily" });
    openMenu("Actions for Weekly");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit…" }));
    await saveFolder("Edit folder", { color: "No color" }, "Save");
    expect(mutate).toHaveBeenLastCalledWith(getFunctionName(api.artifacts.artifactFolders.update), { folderId: "f2", color: null });

    // Closed before the answer, a refusal still says so.
    let refuse: (error: Error) => void = () => {};
    mutate.mockImplementationOnce(() => new Promise((_resolve, reject) => (refuse = reject)));
    openMenu("Actions for Weekly");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete…" }));
    const waiting = within(await screen.findByRole("alertdialog", { name: "Delete folder?" }));
    fireEvent.click(waiting.getByRole("button", { name: "Delete" }));
    fireEvent.click(waiting.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    refuse(new ConvexError(errors.ARTIFACT_FOLDER_NOT_EMPTY));
    await waitFor(() => expect(toastError).toHaveBeenLastCalledWith(errors.ARTIFACT_FOLDER_NOT_EMPTY));
    toastError.mockClear();

    // A folder that holds something: the dialog stays, and says what to do instead of offering Delete again.
    mutate.mockRejectedValueOnce(new ConvexError(errors.ARTIFACT_FOLDER_NOT_EMPTY));
    openMenu("Actions for Weekly");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete…" }));
    fireEvent.click(within(await screen.findByRole("alertdialog", { name: "Delete folder?" })).getByRole("button", { name: "Delete" }));
    expect(mutate).toHaveBeenLastCalledWith(getFunctionName(api.artifacts.artifactFolders.remove), { folderId: "f2" });
    const refused = within(await screen.findByRole("alertdialog", { name: '"Weekly" isn\'t empty' }));
    // It may look empty: someone's private file is hidden from everyone else.
    expect(refused.getByText(/private files that only their owner sees/)).toBeTruthy();
    expect(refused.queryByRole("button", { name: "Delete" })).toBeNull();
    expect(toastError).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(refused.getByRole("button", { name: "Close" }));
    fireEvent.click(refused.getByRole("button", { name: "Close" }));
    // Any other failure is a toast, as before.
    mutate.mockRejectedValueOnce(new Error("offline"));
    openMenu("Actions for Weekly");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete…" }));
    fireEvent.click(within(await screen.findByRole("alertdialog", { name: "Delete folder?" })).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(toastError).toHaveBeenCalled());

    cleanup();
    role = "viewer";
    render(<ProjectArtifactsPage />);
    expect(dragStart(screen.getByRole("link", { name: "Weekly, folder" })).size).toBe(0);
    openMenu("Actions for Weekly");
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent?.trim())).toEqual(["Copy link", "Copy ID"]);
  });

  test("viewers see no create actions, and can't drag cards to move them", () => {
    role = "viewer";
    results = [artifact("a1", "Runbook")];
    render(<ProjectArtifactsPage />);
    expect(dragStart(screen.getByRole("link", { name: /Runbook/ })).size).toBe(0);
    // Nor select: no checkbox, and a modifier click stays the browser's.
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(fireEvent.click(screen.getByRole("link", { name: /Runbook/ }), { metaKey: true })).toBe(true);
    expect(screen.queryByText(/selected/)).toBeNull();
    expect(screen.queryByRole("button", { name: /New document/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "More ways to create an artifact" })).toBeNull();
    // Pins are a team-wide write (docs/specs/project-artifacts.md#pins).
    expect(screen.queryByRole("button", { name: /sidebar/ })).toBeNull();
    cleanup();
    results = [];
    render(<ProjectArtifactsPage />);
    expect(screen.queryByRole("button", { name: "Write the first document" })).toBeNull();
    cleanup();
    locationSearch = "?folder=f1";
    folderPath = [{ _id: "f1", name: "Reports" }];
    render(<ProjectArtifactsPage />);
    expect(screen.getByText("New documents and folders show up here.")).toBeTruthy();
  });

  test("the first page loads as card-shaped skeletons", () => {
    pageStatus = "LoadingFirstPage";
    render(<ProjectArtifactsPage />);
    expect(screen.getByLabelText("Loading artifacts").children).toHaveLength(12);
    expect(screen.queryByLabelText("Loading folders")).toBeNull();
    cleanup();
    // Folders come first, so until they load their row holds its place.
    folders = undefined;
    clearLastResolvedValueCacheForTests();
    render(<ProjectArtifactsPage />);
    expect(screen.getByLabelText("Loading folders")).toBeTruthy();
    cleanup();
    // In a folder that row also holds the way up, so it waits for the path too.
    locationSearch = "?folder=f1";
    folders = [{ _id: "f2", name: "Weekly" }];
    const { rerender } = render(<ProjectArtifactsPage />);
    expect(screen.getByLabelText("Loading folders")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Weekly, folder" })).toBeNull();
    folderPath = [{ _id: "f1", name: "Reports" }];
    rerender(<ProjectArtifactsPage />);
    expect(screen.queryByLabelText("Loading folders")).toBeNull();
    expect(within(screen.getByRole("group", { name: "Folders" })).getAllByRole("link").map((link) => link.textContent)).toEqual(["Artifacts", "Weekly"]);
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
