/**
 * @vitest-environment jsdom
 */
import type { ReactNode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ThreadSidebarSettings } from "./thread-sidebar-settings";

vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuItem: ({
    children,
    onClick,
  }: {
    children: ReactNode;
    onClick?: () => void;
  }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
  DropdownMenuLabel: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuRadioGroup: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuRadioItem: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuSeparator: () => <hr />,
}));

function renderSettings(
  callbacks: {
    onEnableMultiSelect?: () => void;
    onOpenView?: (view: "shared" | "background") => void;
    onHideList?: () => void;
    onShowOfflineClisChange?: (show: boolean) => void;
  } = {}
) {
  return render(
    <ThreadSidebarSettings
      sortBy="created"
      compactLayout={false}
      groupDone={false}
      showOfflineClis
      onSortByChange={vi.fn()}
      onCompactLayoutChange={vi.fn()}
      onGroupDoneChange={vi.fn()}
      onShowOfflineClisChange={callbacks.onShowOfflineClisChange ?? vi.fn()}
      onEnableMultiSelect={callbacks.onEnableMultiSelect}
      onOpenView={callbacks.onOpenView}
      onHideList={callbacks.onHideList}
    />
  );
}

describe("ThreadSidebarSettings", () => {
  afterEach(() => {
    cleanup();
  });

  test("the trigger is named and each switch is labelled", () => {
    const onShowOfflineClisChange = vi.fn();
    renderSettings({ onShowOfflineClisChange });

    expect(screen.getByRole("button", { name: "Thread list settings" })).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Compact layout" })).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Group done threads" })).toBeTruthy();

    fireEvent.click(screen.getByRole("switch", { name: "Show offline CLIs" }));
    expect(onShowOfflineClisChange).toHaveBeenCalledWith(false);
  });

  test("omits Select multiple when no enable callback is provided (mobile)", () => {
    renderSettings();

    expect(screen.queryByText("Select multiple")).toBeNull();
  });

  test("shows Select multiple and invokes the callback", () => {
    const onEnableMultiSelect = vi.fn();
    renderSettings({ onEnableMultiSelect });

    fireEvent.click(screen.getByText("Select multiple"));

    expect(onEnableMultiSelect).toHaveBeenCalledTimes(1);
  });

  test("omits the views when no callback is provided (mobile)", () => {
    renderSettings();

    expect(screen.queryByText("Shared threads")).toBeNull();
    expect(screen.queryByText("Background threads")).toBeNull();
  });

  test("opens the Shared and Background threads views (OS-1576, OS-2513)", () => {
    const onOpenView = vi.fn();
    renderSettings({ onOpenView });

    fireEvent.click(screen.getByText("Shared threads"));
    fireEvent.click(screen.getByText("Background threads"));

    expect(onOpenView.mock.calls).toEqual([["shared"], ["background"]]);
  });

  test("omits Hide thread list when no callback is provided (mobile)", () => {
    renderSettings();

    expect(screen.queryByText("Hide thread list")).toBeNull();
  });

  test("Hide thread list is the first entry and invokes the callback", () => {
    const onHideList = vi.fn();
    renderSettings({ onHideList, onEnableMultiSelect: vi.fn() });

    const items = screen.getAllByRole("button").filter((b) => b.getAttribute("aria-label") !== "Thread list settings");
    expect(items[0]?.textContent).toContain("Hide thread list");
    fireEvent.click(items[0]!);

    expect(onHideList).toHaveBeenCalledTimes(1);
  });

  test("Hide thread list shows its shortcut as a keycap", () => {
    renderSettings({ onHideList: vi.fn() });

    const item = screen.getByText("Hide thread list").closest("button");
    expect(item?.querySelector("[data-slot=kbd]")?.textContent).toBe("[");
  });
});
