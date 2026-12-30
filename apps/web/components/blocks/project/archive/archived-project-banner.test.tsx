/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ArchivedProjectBanner, ProjectArchiveDialog } from "./index";

const setArchivedMock = vi.hoisted(() => vi.fn());
const useQueryMock = vi.hoisted(() => vi.fn());

vi.mock("convex/react", () => ({
  useMutation: () => setArchivedMock,
  useQuery: useQueryMock,
}));

vi.mock("@/convex/_generated/api", () => ({
  api: { projects: { core: { setArchived: "setArchived", hasPausedRecurringTasks: "hasPausedRecurringTasks" } } },
}));

const PAUSED_LINE = "Its Recurring tasks stay paused";

const PROJECT = { _id: "p_1", name: "Website", isArchived: true };

describe("ArchivedProjectBanner", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  test("renders nothing for an active project", () => {
    const { container } = render(
      <ArchivedProjectBanner project={{ ...PROJECT, isArchived: false } as never} canUnarchive />
    );
    expect(container.textContent).toBe("");
  });

  test("hides Unarchive from callers who cannot archive", () => {
    render(<ArchivedProjectBanner project={PROJECT as never} canUnarchive={false} />);

    expect(screen.getByRole("status").textContent).toContain("This workspace is archived.");
    expect(screen.queryByRole("button", { name: "Unarchive" })).toBeNull();
  });

  test("unarchives after confirmation", async () => {
    setArchivedMock.mockResolvedValue(null);
    useQueryMock.mockReturnValue(false);
    render(<ArchivedProjectBanner project={PROJECT as never} canUnarchive />);

    fireEvent.click(screen.getByRole("button", { name: "Unarchive" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Unarchive workspace" }));
    });

    expect(setArchivedMock).toHaveBeenCalledWith({ id: "p_1", isArchived: false });
  });

  test("Unarchive cannot be confirmed until the paused-task answer loads", () => {
    useQueryMock.mockReturnValue(undefined);
    const view = render(<ArchivedProjectBanner project={PROJECT as never} canUnarchive />);
    fireEvent.click(screen.getByRole("button", { name: "Unarchive" }));
    // Busy swaps the confirm label for a spinner, so find it by its submit type.
    const confirm = () => screen.getByRole("dialog").querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(confirm()?.disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Cancel" }).hasAttribute("disabled")).toBe(false);

    useQueryMock.mockReturnValue(false);
    view.rerender(<ArchivedProjectBanner project={PROJECT as never} canUnarchive />);
    expect(confirm()?.disabled).toBe(false);
  });

  test("the confirmation says Recurring tasks stay paused only when the project has a paused one", () => {
    useQueryMock.mockReturnValue(true);
    render(<ArchivedProjectBanner project={PROJECT as never} canUnarchive />);
    expect(useQueryMock).toHaveBeenLastCalledWith("hasPausedRecurringTasks", "skip");

    fireEvent.click(screen.getByRole("button", { name: "Unarchive" }));
    expect(useQueryMock).toHaveBeenLastCalledWith("hasPausedRecurringTasks", { id: "p_1" });
    expect(screen.getByRole("dialog").textContent).toContain(PAUSED_LINE);

    cleanup();
    useQueryMock.mockReturnValue(false);
    render(<ArchivedProjectBanner project={PROJECT as never} canUnarchive />);
    fireEvent.click(screen.getByRole("button", { name: "Unarchive" }));
    expect(screen.getByRole("dialog").textContent).not.toContain(PAUSED_LINE);
  });

  test("the Archive confirmation says Recurring tasks are paused", () => {
    render(<ProjectArchiveDialog project={{ ...PROJECT, isArchived: false } as never} onClose={() => {}} />);
    expect(screen.getByRole("dialog").textContent).toContain("Any Recurring tasks and Automations in it are paused");
  });
});
