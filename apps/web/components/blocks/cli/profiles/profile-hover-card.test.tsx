/**
 * @vitest-environment jsdom
 */
import { describe, expect, test, vi } from "vitest";
import { act, createEvent, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { ProfileHoverCard } from "./profile-hover-card";

type RootProps = { open?: boolean; onOpenChange?: (open: boolean) => void; openDelay?: number; closeDelay?: number };
const rootProps = vi.hoisted(() => ({ current: null as RootProps | null }));
const contentProps = vi.hoisted(() => ({ current: null as { side?: string } | null }));

vi.mock("@/components/ui/hover-card", () => ({
  HoverCard: ({ children, ...props }: RootProps & { children: ReactNode }) => {
    rootProps.current = props;
    return <div>{children}</div>;
  },
  HoverCardTrigger: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  HoverCardContent: ({ children, side, onTouchMove, onWheel }: ComponentProps<"div"> & { side?: string }) => {
    contentProps.current = { side };
    return <div data-testid="card" onTouchMove={onTouchMove} onWheel={onWheel}>{children}</div>;
  },
}));

describe("ProfileHoverCard", () => {
  test("uses the specified delay and renders profile connection details", () => {
    render(
      <ProfileHoverCard
        profile={{
          name: "Local Dev",
          profileKey: "os-devcontainer",
          hostname: "workstation.local",
          isOnline: true,
          createdAt: new Date("2026-07-10T10:00:00Z").getTime(),
          sessionStartedAt: Date.now() - 60_000,
          runtimes: [{ type: "codex", version: "0.9.0" }],
          paths: [{ id: "path-1", label: "workspace", path: "/workspace" }],
        }}
      >
        <span>Local Dev</span>
      </ProfileHoverCard>
    );

    expect(rootProps.current).toMatchObject({ openDelay: 500, closeDelay: 120 });
    expect(screen.getByText("workstation.local")).toBeDefined();
    expect(screen.getByText("Codex")).toBeDefined();
    expect(screen.getByText("/workspace")).toBeDefined();
  });

  test("stays closed after being disabled while open (OS-2253)", () => {
    const profile = { name: "Local Dev", isOnline: true, runtimes: [], paths: [] };
    const { rerender } = render(
      <ProfileHoverCard profile={profile}>
        <span>Local Dev</span>
      </ProfileHoverCard>
    );
    act(() => rootProps.current?.onOpenChange?.(true));
    expect(rootProps.current?.open).toBe(true);

    rerender(
      <ProfileHoverCard profile={profile} disabled>
        <span>Local Dev</span>
      </ProfileHoverCard>
    );
    rerender(
      <ProfileHoverCard profile={profile}>
        <span>Local Dev</span>
      </ProfileHoverCard>
    );
    expect(rootProps.current?.open).toBe(false);
  });

  // Closest is the delay test above; hover and focus are Radix's, a tap is ours.
  test("a tap opens it, and a mouse click doesn't (UXR OS-2648 slices 6–9.5 round 1)", () => {
    render(<ProfileHoverCard profile={{ name: "Tapped", isOnline: true, runtimes: [], paths: [] }}><span>Tapped</span></ProfileHoverCard>);
    const release = (pointerType: string) => {
      const trigger = screen.getByLabelText("Details for Tapped");
      const event = createEvent.pointerUp(trigger);
      Object.defineProperty(event, "pointerType", { value: pointerType });
      fireEvent(trigger, event);
    };
    release("mouse");
    expect(rootProps.current?.open).toBe(false);
    release("touch");
    expect(rootProps.current?.open).toBe(true);
  });

  // Closest is the tap test above. An open sheet blocks scrolling outside itself from the document, and the card is outside it.
  test("scrolling inside it never reaches a sheet's scroll lock (UXR OS-2648 slices 6–9.5 round 2)", () => {
    render(<ProfileHoverCard profile={{ name: "Tall", isOnline: true, runtimes: [], paths: [] }}><span>Tall</span></ProfileHoverCard>);
    const lock = vi.fn();
    document.addEventListener("touchmove", lock);
    document.addEventListener("wheel", lock);
    fireEvent.touchMove(screen.getByTestId("card"));
    fireEvent.wheel(screen.getByTestId("card"));
    document.removeEventListener("touchmove", lock);
    document.removeEventListener("wheel", lock);
    expect(lock).not.toHaveBeenCalled();
  });

  test("lists a folder's repos under it (OS-2647)", () => {
    render(
      <ProfileHoverCard
        profile={{
          name: "Local Dev",
          isOnline: true,
          runtimes: [],
          paths: [
            { id: "acme", label: "acme", path: "/code/acme" },
            { id: "r1", label: "new-app", path: "/code/acme/new-app", kind: "repo", parentPathId: "acme" },
            { id: "r2", label: "packages/api", path: "/code/acme/packages/api", kind: "repo", parentPathId: "acme" },
          ],
        }}
      >
        <span>Local Dev</span>
      </ProfileHoverCard>
    );

    expect(screen.getByRole("list", { name: "Repos in acme" }).textContent).toBe("new-apppackages/api");
    expect(screen.queryByText("2 repos")).toBeNull();
  });

  test("opens below its trigger on a phone, where there is no room beside it", () => {
    const width = window.innerWidth;
    window.innerWidth = 390;
    try {
      render(
        <ProfileHoverCard profile={{ name: "Local Dev", isOnline: true, runtimes: [], paths: [] }}>
          <span>Local Dev</span>
        </ProfileHoverCard>
      );
      expect(contentProps.current?.side).toBe("bottom");
    } finally {
      window.innerWidth = width;
    }
  });

  test("nests a repo's worktrees under it and counts one worktree in the singular", () => {
    render(
      <ProfileHoverCard
        profile={{
          name: "Local Dev",
          isOnline: true,
          runtimes: [],
          paths: [
            { id: "acme", label: "acme", path: "/code/acme" },
            { id: "r1", label: "new-app", path: "/code/acme/new-app", kind: "repo", parentPathId: "acme" },
            { id: "w1", label: "feat/x", path: "/code/acme/new-app-worktrees/feat-x", kind: "worktree", parentPathId: "r1" },
          ],
          selectedPathId: "w1",
        }}
      >
        <span>Local Dev</span>
      </ProfileHoverCard>
    );

    expect(screen.getByRole("list", { name: "Worktrees of new-app" }).textContent).toBe("feat/x");
    expect(screen.getByText("1 + 1 worktree")).toBeDefined();
  });

  test("shows only the selected worktree under a single-repo path, never the rest", () => {
    render(
      <ProfileHoverCard
        profile={{
          name: "Local Dev",
          isOnline: true,
          runtimes: [],
          paths: [
            { id: "ws", label: "workspace", path: "/workspace" },
            { id: "w1", label: "epic/os-3173", path: "/workspace-worktrees/epic-os-3173", kind: "worktree", parentPathId: "ws" },
            { id: "w2", label: "feat/other", path: "/workspace-worktrees/feat-other", kind: "worktree", parentPathId: "ws" },
          ],
          selectedPathId: "w1",
        }}
      >
        <span>Local Dev</span>
      </ProfileHoverCard>
    );

    expect(screen.getByRole("list", { name: "Worktrees of workspace" }).textContent).toBe("epic/os-3173");
    expect(screen.getByText("1 + 2 worktrees")).toBeDefined();
  });

  test("lists no worktrees when none is selected", () => {
    render(
      <ProfileHoverCard
        profile={{
          name: "Local Dev",
          isOnline: true,
          runtimes: [],
          paths: [
            { id: "ws", label: "workspace", path: "/workspace" },
            { id: "w1", label: "epic/os-3173", path: "/workspace-worktrees/epic-os-3173", kind: "worktree", parentPathId: "ws" },
          ],
          selectedPathId: "ws",
        }}
      >
        <span>Local Dev</span>
      </ProfileHoverCard>
    );

    expect(screen.queryByText("epic/os-3173")).toBeNull();
  });

  test("marks a logged-out runtime on its one row (OS-2654)", () => {
    render(
      <ProfileHoverCard
        profile={{
          name: "Mac",
          hostname: "pavlo-mac.local",
          profileKey: "pavlo-mac",
          isOnline: true,
          runtimes: [{ type: "claude-code", version: "2.1.52", provider: "anthropic", login: "signed-out" }, { type: "codex", version: "0.9.0" }],
          paths: [],
        }}
      >
        <span>Mac</span>
      </ProfileHoverCard>
    );
    act(() => rootProps.current?.onOpenChange?.(true));
    const state = screen.getByText("Not logged in");
    // The state leads, then the version, in the provider's place; the picker's submenu carries the command.
    expect(state.className).toContain("text-warning");
    expect(state.parentElement?.textContent).toBe("Not logged in · 2.1.52");
    expect(screen.queryByText(/claude auth login|convoy service reload/)).toBeNull();
    expect(screen.getByText("0.9.0")).toBeDefined();
  });
});
