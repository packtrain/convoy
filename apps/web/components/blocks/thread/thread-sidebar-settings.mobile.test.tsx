/**
 * @vitest-environment jsdom
 */
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ThreadSidebarSettings } from "./thread-sidebar-settings";

vi.mock("@/hooks/browser/use-mobile", () => ({ useIsMobile: () => true, isDesktopViewport: () => false }));

afterEach(() => {
  cleanup();
  // jsdom unmounts without vaul's exit lifecycle, which restores aria-hidden.
  document.querySelectorAll("[data-aria-hidden]").forEach((node) => {
    node.removeAttribute("aria-hidden");
    node.removeAttribute("data-aria-hidden");
  });
});

test("on mobile, the settings open in a bottom drawer, and a view or sort pick closes it (OS-3110)", () => {
  const onOpenView = vi.fn();
  const onSortByChange = vi.fn();
  const onCompactLayoutChange = vi.fn();
  render(
    <ThreadSidebarSettings
      sortBy="lastActivity"
      compactLayout={false}
      groupDone={false}
      showOfflineClis
      onSortByChange={onSortByChange}
      onCompactLayoutChange={onCompactLayoutChange}
      onGroupDoneChange={vi.fn()}
      onShowOfflineClisChange={vi.fn()}
      onOpenView={onOpenView}
    />
  );

  const trigger = screen.getByRole("button", { name: "Thread list settings" });
  fireEvent.click(trigger);
  const sheet = document.querySelector('[data-slot="drawer-content"]');
  expect(sheet?.getAttribute("data-vaul-drawer-direction")).toBe("bottom");

  // A switch flips in place and leaves the drawer open.
  fireEvent.click(screen.getByRole("switch", { name: "Compact layout" }));
  expect(onCompactLayoutChange).toHaveBeenCalledWith(true);
  expect(sheet?.getAttribute("data-state")).toBe("open");

  fireEvent.click(screen.getByRole("radio", { name: /Created/ }));
  expect(onSortByChange).toHaveBeenCalledWith("created");
  expect(sheet?.getAttribute("data-state")).toBe("closed");

  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("menuitem", { name: /Background threads/ }));
  expect(onOpenView).toHaveBeenCalledWith("background");
  expect(document.querySelector('[data-slot="drawer-content"]')?.getAttribute("data-state")).toBe("closed");
});
