/**
 * @vitest-environment jsdom
 */
import type { ReactNode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Doc } from "@/convex/_generated/dataModel";
import { setStoredDevSetting } from "@/lib/dev-mode/storage";
import { GeneralSection } from "./general-section";

const updateProjectMock = vi.fn();
const setDefaultsMock = vi.fn();

vi.mock("convex/react", () => ({
  useMutation: (mutation: FunctionReference<"mutation">) =>
    getFunctionName(mutation) === "tasks/lists:setDefaults" ? setDefaultsMock : updateProjectMock,
  usePaginatedQuery: () => ({ results: [{ _id: "list_inbox", name: "Inbox" }, { _id: "list_sprint", name: "Sprint 1" }], status: "Exhausted", loadMore: vi.fn() }),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

// Radix Select is not pointer-drivable in jsdom: each Select becomes a box
// named by its trigger, holding its value and one button per item.
vi.mock("@/components/ui/select", async () => {
  const { createContext, useContext } = await import("react");
  const SelectContext = createContext<(value: string) => void>(() => {});
  return {
    Select: ({ value, onValueChange, children }: { value: string; onValueChange: (value: string) => void; children: ReactNode }) => (
      <SelectContext.Provider value={onValueChange}>
        <div data-value={value}>{children}</div>
      </SelectContext.Provider>
    ),
    SelectTrigger: ({ "aria-label": label }: { "aria-label": string }) => <span>{label}</span>,
    SelectValue: () => null,
    SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
    SelectItem: ({ value, children }: { value: string; children: ReactNode }) => {
      const onValueChange = useContext(SelectContext);
      return <button type="button" onClick={() => onValueChange(value)}>{children}</button>;
    },
  };
});

const project = {
  _id: "project_1",
  name: "Project",
  alias: "PR",
  defaultViewMode: "list",
  defaultListGroupBy: "status",
  defaultBoardGroupBy: "assignee",
  defaultBoardRowGroupBy: "priority",
} as unknown as Doc<"projects">;

// The row label repeats the trigger's name; the trigger is the one inside a Select.
const field = (label: string) =>
  screen.getAllByText(label).map((element) => element.closest<HTMLElement>("[data-value]")).find(Boolean)!;

describe("GeneralSection default view", () => {
  // Radix Switch measures itself.
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  test("shows the view, list grouping and both board axes separately", () => {
    render(<GeneralSection project={project} />);
    expect(field("Default view").dataset.value).toBe("list");
    expect(field("Default list grouping").dataset.value).toBe("status");
    expect(field("Default board columns").dataset.value).toBe("assignee");
    expect(field("Default board rows").dataset.value).toBe("priority");
    // Rows never repeat the columns.
    expect(within(field("Default board rows")).queryByRole("button", { name: "Assignee" })).toBeNull();
  });

  test("picking the rows dimension as columns swaps the axes, and Save sends every field", async () => {
    updateProjectMock.mockResolvedValue(null);
    render(<GeneralSection project={project} />);
    fireEvent.click(within(field("Default board columns")).getByRole("button", { name: "Priority" }));
    expect(field("Default board columns").dataset.value).toBe("priority");
    expect(field("Default board rows").dataset.value).toBe("assignee");

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(updateProjectMock).toHaveBeenCalled());
    expect(updateProjectMock).toHaveBeenCalledWith(expect.objectContaining({
      defaultViewMode: "list",
      defaultListGroupBy: "status",
      defaultBoardGroupBy: "priority",
      defaultBoardRowGroupBy: "assignee",
    }));
  });

  // Closest: the test above, whose fields all go out in one project update.
  test("each default list saves on its own, to a List or Backlog", async () => {
    // No defaultViewListId, like a project from before the split: both rows show the one default.
    render(<GeneralSection project={{ ...project, defaultListId: "list_inbox" } as unknown as Doc<"projects">} />);
    expect(screen.getByText("New tasks go here when no list is chosen.")).toBeTruthy();
    expect(screen.getByText("The list you see when you open the workspace.")).toBeTruthy();
    expect(field("Default task list").dataset.value).toBe("list_inbox");
    expect(field("Default view list").dataset.value).toBe("list_inbox");

    const save = async (row: string, name: string) => {
      fireEvent.click(within(field(row)).getByRole("button", { name }));
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(setDefaultsMock).toHaveBeenCalled());
      return setDefaultsMock.mock.lastCall?.[0];
    };
    expect(await save("Default view list", "Sprint 1")).toEqual({ projectId: "project_1", defaultViewListId: "list_sprint" });
    cleanup();
    setDefaultsMock.mockClear();

    render(<GeneralSection project={{ ...project, defaultListId: "list_inbox", defaultViewListId: "list_sprint" } as unknown as Doc<"projects">} />);
    expect(await save("Default task list", "Backlog")).toEqual({ projectId: "project_1", defaultListId: "backlog" });
  });

  test("the auto-close stub shows only with the Extra project settings dev setting", () => {
    render(<GeneralSection project={project} />);
    expect(screen.queryByText("Auto-close stale tasks")).toBeNull();
    cleanup();

    setStoredDevSetting("extraProjectSettings", true);
    try {
      render(<GeneralSection project={project} />);
      // Stubs keep local state only: changing one leaves Save disabled.
      fireEvent.click(screen.getByRole("switch", { name: "Auto-close stale tasks" }));
      expect(screen.queryByLabelText("Close stale tasks after")).toBeNull();
      expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
    } finally {
      setStoredDevSetting("extraProjectSettings", false);
    }
  });

  // Closest: the default view Save test above, whose selects have no free-form value.
  describe("auto-archive", () => {
    const autoArchive = () => field("Auto-archive closed tasks after");
    const pick = (name: string) => fireEvent.click(within(autoArchive()).getByRole("button", { name }));
    const save = () => fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const withDays = (autoArchiveDays?: number) => ({ ...project, autoArchiveDays }) as Doc<"projects">;

    test("shows the saved interval, Never by default", () => {
      render(<GeneralSection project={project} />);
      expect(autoArchive().dataset.value).toBe("never");
      cleanup();
      render(<GeneralSection project={withDays(90)} />);
      expect(autoArchive().dataset.value).toBe("90");
      expect(screen.queryByLabelText("Days before closed tasks are archived")).toBeNull();
      cleanup();
      render(<GeneralSection project={withDays(45)} />);
      expect(autoArchive().dataset.value).toBe("custom");
      expect(screen.getByLabelText("Days before closed tasks are archived")).toHaveProperty("value", "45");
    });

    test("saves a preset, and Never as null", async () => {
      updateProjectMock.mockResolvedValue(null);
      render(<GeneralSection project={withDays(90)} />);
      pick("30 days");
      save();
      await waitFor(() => expect(updateProjectMock).toHaveBeenCalledWith(expect.objectContaining({ autoArchiveDays: 30 })));
      pick("Never");
      save();
      await waitFor(() => expect(updateProjectMock).toHaveBeenLastCalledWith(expect.objectContaining({ autoArchiveDays: null })));
    });

    test("Custom starts from the picked interval and saves only a whole number of days", async () => {
      updateProjectMock.mockResolvedValue(null);
      render(<GeneralSection project={withDays(90)} />);
      pick("Custom");
      const days = screen.getByLabelText("Days before closed tasks are archived");
      expect(days).toHaveProperty("value", "90");

      for (const invalid of ["", "0", "1.5", "-3", "soon", "99999999999999999999"]) {
        fireEvent.change(days, { target: { value: invalid } });
        save();
        expect(await screen.findByText("Enter a whole number of days, 1 or more.")).toBeTruthy();
      }
      expect(updateProjectMock).not.toHaveBeenCalled();

      fireEvent.change(days, { target: { value: "45" } });
      save();
      await waitFor(() => expect(updateProjectMock).toHaveBeenCalledWith(expect.objectContaining({ autoArchiveDays: 45 })));
    });

    // Another admin's newer interval must survive a save of an unrelated field.
    test("a save that leaves the interval alone does not send it", async () => {
      updateProjectMock.mockResolvedValue(null);
      render(<GeneralSection project={withDays(90)} />);
      fireEvent.change(screen.getByDisplayValue("Project"), { target: { value: "Renamed" } });
      save();
      await waitFor(() => expect(updateProjectMock).toHaveBeenCalledWith(expect.objectContaining({ name: "Renamed" })));
      expect(updateProjectMock.mock.calls[0][0].autoArchiveDays).toBeUndefined();
    });

    test("Custom and back to the saved interval leaves nothing to save", () => {
      render(<GeneralSection project={withDays(90)} />);
      pick("Custom");
      pick("90 days");
      expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
      cleanup();

      render(<GeneralSection project={withDays(45)} />);
      pick("30 days");
      pick("Custom");
      expect(screen.getByLabelText("Days before closed tasks are archived")).toHaveProperty("value", "30");
    });

    test("is read-only without edit rights", () => {
      render(<GeneralSection project={withDays(45)} canEdit={false} />);
      expect(screen.getByLabelText("Days before closed tasks are archived")).toHaveProperty("disabled", true);
    });
  });

  test("renders no page heading of its own, since the page shell owns it", () => {
    render(<GeneralSection project={project} />);
    expect(screen.queryByRole("heading", { name: "General" })).toBeNull();
  });

  test("one Save row saves a changed project key", async () => {
    updateProjectMock.mockResolvedValue(null);
    const onAliasChanged = vi.fn();
    render(<GeneralSection project={project} onAliasChanged={onAliasChanged} />);

    expect(screen.queryByRole("button", { name: /Update project key/i })).toBeNull();
    fireEvent.change(screen.getByLabelText("Workspace key"), { target: { value: "new" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(onAliasChanged).toHaveBeenCalledWith("NEW"));
    expect(updateProjectMock).toHaveBeenCalledWith({ id: "project_1", alias: "NEW" });
    // Only the key changed, so the other fields are not re-sent.
    expect(updateProjectMock).toHaveBeenCalledTimes(1);
  });
});
