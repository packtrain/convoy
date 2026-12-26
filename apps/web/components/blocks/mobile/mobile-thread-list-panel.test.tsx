/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import type { ThreadSidebarView } from "@/lib/threads/hooks/use-sidebar-view-threads";
import { MobileThreadListPanel } from "./mobile-thread-list-panel";

const threadsState = vi.hoisted(() => ({ isLoading: false }));

vi.mock("@/lib/threads/hooks/use-cli-threads", () => ({
  useCliThreads: () => ({
    threads: [],
    doneThreads: [],
    pinnedThreads: [],
    isLoading: threadsState.isLoading,
    hasMore: false,
    isLoadingMore: false,
    loadMore: vi.fn(),
    hasMoreDone: false,
    isLoadingMoreDone: false,
    loadMoreDone: vi.fn(),
    removeThread: vi.fn(),
    markRead: vi.fn(),
    markUnread: vi.fn(),
    renameThread: vi.fn(),
    pinThread: vi.fn(),
    unpinThread: vi.fn(),
  }),
}));

vi.mock("@/lib/preferences/use-user-preferences", () => ({
  useUserPreferences: () => ({
    threadSortBy: "updatedAt",
    threadCompactLayout: false,
    threadGroupDone: false,
    threadShowOfflineClis: true,
    isLoading: false,
    setThreadSortBy: vi.fn(),
    setThreadCompactLayout: vi.fn(),
    setThreadGroupDone: vi.fn(),
    setThreadShowOfflineClis: vi.fn(),
  }),
}));

const viewThreads = vi.hoisted(() => ({ views: [] as (string | null)[] }));

vi.mock("@/lib/threads/hooks/use-sidebar-view-threads", () => ({
  useSidebarViewThreads: (_projectId: unknown, view: string | null) => {
    viewThreads.views.push(view);
    return { threads: [], isLoading: false, isLoadingMore: false, hasMore: false, loadMore: vi.fn() };
  },
}));

vi.mock("@/components/blocks/thread/thread-sidebar-settings", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ThreadSidebarSettings: ({ onOpenView }: { onOpenView?: (view: "shared" | "background") => void }) => (
    <div>
      Settings
      {onOpenView ? <button onClick={() => onOpenView("background")}>Open Background threads</button> : null}
    </div>
  ),
}));

vi.mock("@/components/blocks/thread/thread-list-sections", () => ({
  ThreadListSections: () => <div>Thread sections</div>,
}));

vi.mock("@/components/blocks/thread/thread-connected-clis-section", () => ({
  ThreadConnectedClisSection: ({ projectName }: { projectName: string }) => (
    <div>Connected CLIs for {projectName}</div>
  ),
}));

vi.mock("@/components/blocks/thread/rename-thread-dialog", () => ({
  RenameThreadDialog: () => null,
}));

vi.mock("@/components/blocks/thread/delete-thread-dialog", () => ({
  DeleteThreadDialog: () => null,
}));

describe("MobileThreadListPanel", () => {
  afterEach(() => {
    cleanup();
    threadsState.isLoading = false;
    viewThreads.views = [];
  });

  test("opens the Background threads view in place of the list, and X leaves it (OS-3110)", () => {
    function Panel() {
      const [view, setView] = useState<ThreadSidebarView | null>(null);
      return (
        <MobileThreadListPanel
          projectId={"project_1" as Id<"projects">}
          projectName="Project Alpha"
          organizationSlug="org"
          projectAlias="ABC"
          currentThreadId={undefined}
          onClose={() => {}}
          view={view}
          onViewChange={setView}
        />
      );
    }
    render(<Panel />);
    expect(viewThreads.views.at(-1)).toBeNull();

    fireEvent.click(screen.getByText("Open Background threads"));
    expect(viewThreads.views.at(-1)).toBe("background");
    expect(screen.getByText("Background threads")).toBeTruthy();
    expect(screen.getByText("No background threads")).toBeTruthy();
    expect(screen.queryByText("Thread sections")).toBeNull();
    expect(screen.queryByText("Settings")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Exit background threads" }));
    expect(screen.getByText("Thread sections")).toBeTruthy();
    expect(screen.queryByText("No background threads")).toBeNull();
  });

  test("skeletons the thread rows while the list loads", () => {
    threadsState.isLoading = true;
    render(
      <MobileThreadListPanel
        projectId={"project_1" as Id<"projects">}
        projectName="Project Alpha"
        organizationSlug="org"
        projectAlias="ABC"
        currentThreadId={undefined}
        onClose={() => {}}
        view={null}
        onViewChange={() => {}}
      />
    );

    expect(screen.getByLabelText("Loading threads").querySelector('[data-slot="skeleton"]')).not.toBeNull();
    expect(screen.queryByText(/Loading/)).toBeNull();
  });

  test("shows Connected CLIs above the thread sections (OS-1993)", () => {
    render(
      <MobileThreadListPanel
        projectId={"project_1" as Id<"projects">}
        projectName="Project Alpha"
        organizationSlug="org"
        projectAlias="ABC"
        currentThreadId={undefined}
        onClose={() => {}}
        view={null}
        onViewChange={() => {}}
      />
    );

    const text = document.body.textContent ?? "";
    expect(text.indexOf("Connected CLIs for Project Alpha")).toBeGreaterThan(-1);
    expect(text.indexOf("Connected CLIs")).toBeLessThan(text.indexOf("Thread sections"));
  });
});
