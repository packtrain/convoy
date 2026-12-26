/**
 * @vitest-environment jsdom
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "@/convex/_generated/api";
import { NEW_THREAD_HOTKEY } from "@/lib/browser/hotkeys";
import type { ProjectRole } from "@/lib/authz/roles";
import { withProjectRole } from "@/test-utils/project-role";
import ThreadLayout from "./layout";

const useQueryMock = vi.fn();
const replaceMock = vi.fn();
const useRouteParamsMock = vi.fn<() => { threadId?: string }>(() => ({}));
const managedComputer = vi.hoisted(() => ({ offered: false }));
const useCliProfilesMock = vi.fn(() => ({ isLoading: false, hasProfiles: false }));
const hotkeyOptions = new Map<string, { enabled?: boolean } | undefined>();

vi.mock("convex/react", () => ({
  useQuery: (...args: unknown[]) => useQueryMock(...args),
}));

vi.mock("@tanstack/react-hotkeys", () => ({
  useHotkey: (hotkey: string, _callback: unknown, options?: { enabled?: boolean }) => {
    hotkeyOptions.set(hotkey, options);
  },
}));

vi.mock("@/lib/auth/hooks", () => ({
  useAppAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user-1" }),
  useAppConvexAuth: () => ({ isLoading: false, isAuthenticated: true }),
}));

vi.mock("@/lib/navigation", async (importOriginal) => {
  const actual = (await importOriginal()) as typeof import("@/lib/navigation");
  return {
    ...actual,
    useNavigation: () => ({
      location: { pathname: "/o/acme/WEB/threads", search: "", hash: "" },
      push: vi.fn(),
      replace: replaceMock,
    }),
    useRouteParams: () => useRouteParamsMock(),
  };
});

vi.mock("@/lib/threads/hooks/use-cli-profiles", () => ({
  useCliProfiles: () => useCliProfilesMock(),
  useManagedComputerOffered: (_projectId: unknown, enabled: boolean) => ({ isLoading: false, offered: enabled && managedComputer.offered }),
}));

vi.mock("@/components/blocks/thread/workspace/thread-workspace-host", () => ({
  ThreadWorkspaceHost: () => <div data-testid="thread-workspace-host" />,
}));

vi.mock("@/components/blocks/thread/no-profiles-state", () => ({
  NoProfilesState: () => <div>CLI setup</div>,
}));

const orgQuery = getFunctionName(api.organizations.core.getBySlug);
const projectQuery = getFunctionName(api.projects.core.getByAlias);

function renderLayout(role: ProjectRole | undefined) {
  useQueryMock.mockImplementation(
    withProjectRole(role, (query) => {
      const name = getFunctionName(query as FunctionReference<"query">);
      if (name === orgQuery) return { _id: "org-1" };
      if (name === projectQuery) return { _id: "project-1", name: "Web", alias: "WEB" };
      return undefined;
    })
  );
  return render(
    <ThreadLayout params={Promise.resolve({ organizationSlug: "acme", projectAlias: "WEB" })}>
      <div />
    </ThreadLayout>
  );
}

describe("ThreadLayout for project viewers", () => {
  beforeEach(() => {
    hotkeyOptions.clear();
    useRouteParamsMock.mockReturnValue({});
    useCliProfilesMock.mockReturnValue({ isLoading: false, hasProfiles: false });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    managedComputer.offered = false;
  });

  test("a viewer is sent to the task view and never sees the threads screen", async () => {
    await act(async () => {
      renderLayout("viewer");
    });

    expect(replaceMock).toHaveBeenCalledWith(expect.objectContaining({ pathname: "/o/acme/WEB" }));
    expect(screen.queryByText("CLI setup")).toBeNull();
    expect(hotkeyOptions.get(NEW_THREAD_HOTKEY)?.enabled).toBe(false);
  });

  test("waits for the role before rendering anything thread-shaped", async () => {
    await act(async () => {
      renderLayout(undefined);
    });

    expect(replaceMock).not.toHaveBeenCalled();
    expect(screen.queryByText("CLI setup")).toBeNull();
  });

  test("a member gets the threads area and the new-thread hotkey", async () => {
    await act(async () => {
      renderLayout("member");
    });

    expect(replaceMock).not.toHaveBeenCalled();
    expect(screen.getByText("CLI setup")).toBeTruthy();
    expect(hotkeyOptions.get(NEW_THREAD_HOTKEY)?.enabled).toBe(true);
  });

  test("with no profile, a computer Convoy Desktop connected opens the composer instead of the CLI setup (OS-3155)", async () => {
    managedComputer.offered = true;
    await act(async () => {
      renderLayout("member");
    });

    expect(screen.queryByText("CLI setup")).toBeNull();
    // Not behind the thread list on a phone: with no profile that list is empty.
    expect(screen.getByTestId("thread-workspace-host").closest(".max-md\\:hidden")).toBeNull();
  });

  test("mounts ThreadWorkspaceHost on a thread URL without waiting for profiles or a separate role query (OS-3193)", async () => {
    useRouteParamsMock.mockReturnValue({ threadId: "thread_1" });
    useCliProfilesMock.mockReturnValue({ isLoading: true, hasProfiles: false });
    const roleQuery = getFunctionName(api.projects.members.getMyRole);
    const queriedRoleArgs: unknown[] = [];

    useQueryMock.mockImplementation((query: FunctionReference<"query">, args: unknown) => {
      const name = getFunctionName(query);
      if (name === roleQuery) queriedRoleArgs.push(args);
      if (name === orgQuery) return { _id: "org-1" };
      if (name === projectQuery) return { _id: "project-1", name: "Web", alias: "WEB", myRole: "member" };
      return undefined;
    });

    await act(async () => {
      render(
        <ThreadLayout params={Promise.resolve({ organizationSlug: "acme", projectAlias: "WEB" })}>
          <div />
        </ThreadLayout>
      );
    });

    expect(screen.getByTestId("thread-workspace-host")).toBeTruthy();
    expect(queriedRoleArgs).toEqual(["skip"]);
  });
});
