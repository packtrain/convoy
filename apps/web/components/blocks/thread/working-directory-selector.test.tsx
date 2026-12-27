/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Slot } from "radix-ui";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import { api } from "@/convex/_generated/api";
import { POPOVER_SURFACE_CLASS } from "@/components/ui/popover";
import type { ManagedSend } from "@/components/blocks/cli/environment-setup";
import { toast } from "sonner";
import { WorkingDirectorySelector, type WorkingDirectorySelectorProfile } from "./working-directory-selector";

type ModelSelectorContentHandlers = {
  side?: string;
  onOpenChange?: (open: boolean) => void;
  onFocusOutside?: (event: {
    target: EventTarget | null;
    preventDefault: () => void;
  }) => void;
  onInteractOutside?: (event: {
    target: EventTarget | null;
    preventDefault: () => void;
  }) => void;
};

const mutationRefs = vi.hoisted(() => ({
  rename: { type: "rename" },
  remove: { type: "remove" },
  setupCreate: { type: "setupCreate" },
  setupRemove: { type: "setupRemove" },
  setupCreateTeam: { type: "setupCreateTeam" },
  setupCreateManaged: { type: "setupCreateManaged" },
}));
const offered = vi.hoisted(() => ({ value: undefined as unknown }));
const createSetupMock = vi.hoisted(() => vi.fn(async () => "request_1"));
const removeSetupMock = vi.hoisted(() => vi.fn(async () => null));
const createTeamSetupMock = vi.hoisted(() => vi.fn(async () => "request_team"));
const createManagedSetupMock = vi.hoisted(() => vi.fn(async () => "request_managed"));
const modelSelectorContentHandlers = vi.hoisted(
  () =>
    ({
      current: null as ModelSelectorContentHandlers | null,
    }) satisfies { current: ModelSelectorContentHandlers | null }
);
const modelSelectorRoot = vi.hoisted(() => ({ onOpenChange: undefined as ((open: boolean) => void) | undefined }));
const readLoads = vi.hoisted(() => vi.fn<(args: unknown) => Promise<Array<{ _id: string; isOnline: boolean; running: number }>>>(async () => []));
const convexClient = vi.hoisted(() => ({
  query: async (query: { type: string }, args: unknown) => query.type === "listLoads" ? readLoads(args) : query.type === "getLoad" ? { running: 0, queued: 0, projects: [] } : { profileKey: "os", folder: "~/convoy/os" },
}));
const renameProfileMock = vi.fn();
const renameEnvironmentMock = vi.fn();
const deleteProfileMock = vi.fn();

vi.mock("@/convex/_generated/api", () => ({
  api: {
    cli: {
      environments: { rename: { type: "renameEnvironment" } },
      environmentLoad: { listByProject: { type: "listLoads" }, get: { type: "getLoad" } },
      profiles: {
        rename: mutationRefs.rename,
        remove: mutationRefs.remove,
      },
      setupRequests: {
        listOffered: { type: "listOffered" },
        defaults: { type: "defaults" },
        create: mutationRefs.setupCreate,
        createTeam: mutationRefs.setupCreateTeam,
        createManaged: mutationRefs.setupCreateManaged,
        remove: mutationRefs.setupRemove,
      },
    },
  },
}));

vi.mock("convex/react", () => ({
  useMutation: (mutation: unknown) =>
    mutation === api.cli.profiles.rename ? renameProfileMock : mutation === api.cli.environments.rename ? renameEnvironmentMock : mutation === api.cli.setupRequests.create ? createSetupMock : mutation === api.cli.setupRequests.remove ? removeSetupMock : mutation === api.cli.setupRequests.createTeam ? createTeamSetupMock : mutation === api.cli.setupRequests.createManaged ? createManagedSetupMock : deleteProfileMock,
  useQuery: (_query: unknown, args: unknown) => (args === "skip" ? undefined : offered.value),
  useConvex: () => convexClient,
}));

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
  },
}));

vi.mock("@/components/ai-elements/model-selector-dropdown", () => ({
  ModelSelectorDropdown: ({ children, onOpenChange }: { children: ReactNode; onOpenChange?: (open: boolean) => void }) => {
    modelSelectorRoot.onOpenChange = onOpenChange;
    return <div>{children}</div>;
  },
  ModelSelectorDropdownTrigger: ({
    children,
    asChild = false,
    ...props
  }: ComponentPropsWithoutRef<"button"> & { asChild?: boolean }) =>
    asChild ? (
      <Slot.Root {...props}>{children}</Slot.Root>
    ) : (
      <button type="button" {...props}>{children}</button>
    ),
  ModelSelectorDropdownContent: ({
    children,
    onFocusOutside,
    onInteractOutside,
    side,
  }: {
    children: ReactNode;
    side?: string;
    onFocusOutside?: ModelSelectorContentHandlers["onFocusOutside"];
    onInteractOutside?: ModelSelectorContentHandlers["onInteractOutside"];
  }) => {
    modelSelectorContentHandlers.current = {
      side,
      onFocusOutside,
      onInteractOutside,
    };
    return <div>{children}</div>;
  },
  ModelSelectorDropdownInput: ({ value, onValueChange, autoFocus }: { value?: string; onValueChange?: (value: string) => void; autoFocus?: boolean }) => (
    <input aria-label="Search working directories" value={value} autoFocus={autoFocus} onChange={(event) => onValueChange?.(event.target.value)} />
  ),
  ModelSelectorDropdownList: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  ModelSelectorDropdownEmpty: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  ModelSelectorDropdownGroup: ({
    children,
    heading,
  }: {
    children: ReactNode;
    heading: ReactNode;
  }) => (
    <div>
      <div>{heading}</div>
      {children}
    </div>
  ),
  ModelSelectorDropdownItem: ({
    children,
    onSelect,
    onPointerDown,
    keywords,
    "aria-describedby": describedBy,
  }: {
    children: ReactNode;
    onSelect?: () => void;
    onPointerDown?: () => void;
    keywords?: string[];
    "aria-describedby"?: string;
  }) => (
    // A click here is cmdk's keyboard select; tests add pointerDown for a pointer pick.
    <button type="button" onClick={onSelect} onPointerDown={onPointerDown} data-keywords={keywords?.join(" ")} aria-describedby={describedBy}>
      {children}
    </button>
  ),
  ModelSelectorDropdownName: ({ children }: { children: ReactNode }) => (
    <span>{children}</span>
  ),
}));

vi.mock("./rename-profile-dialog", () => ({
  RenameProfileDialog: ({
    open,
    profileId,
    currentName,
    onRename,
  }: {
    open: boolean;
    profileId?: Id<"cliProfiles">;
    currentName: string;
    onRename: (profileId: Id<"cliProfiles">, name: string) => Promise<void>;
  }) =>
    open ? (
      <div>
        <p>Rename profile dialog ({currentName})</p>
        <button
          type="button"
          onClick={() => {
            if (profileId) {
              void onRename(profileId, "Renamed profile");
            }
          }}
        >
          Confirm rename
        </button>
      </div>
    ) : null,
}));

vi.mock("@/components/ui/alert-dialog", () => ({
  AlertDialog: ({
    open,
    children,
  }: {
    open: boolean;
    children: ReactNode;
  }) => (open ? <div>{children}</div> : null),
  AlertDialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AlertDialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AlertDialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  AlertDialogDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  AlertDialogFooter: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AlertDialogCancel: ({ children }: { children: ReactNode }) => (
    <button type="button">{children}</button>
  ),
  AlertDialogAction: ({
    children,
    onClick,
    disabled,
  }: {
    children: ReactNode;
    onClick?: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" onClick={onClick} disabled={disabled}>
      {children}
    </button>
  ),
}));

const singleOptionProfiles = [
  {
    _id: "profile_1" as Id<"cliProfiles">,
    name: "Default profile",
    profileKey: "os-local",
    hostname: "machine-a",
    isOnline: true,
    paths: [{ id: "path_1", path: "/tmp/project", label: "project" }],
  },
];

const folderProfiles = [
  {
    _id: "profile_1" as Id<"cliProfiles">,
    name: "Default profile",
    isOnline: true,
    paths: [
      { id: "acme", path: "/code/acme", label: "acme" },
      { id: "new-app", path: "/code/acme/new-app", label: "new-app", kind: "repo" as const, parentPathId: "acme" },
      { id: "old-app", path: "/code/acme/old-app", label: "old-app", kind: "repo" as const, parentPathId: "acme" },
    ],
  },
];

describe("WorkingDirectorySelector repos of a folder (OS-2647)", () => {
  afterEach(() => {
    cleanup();
  });

  test("reads a picked repo as folder / repo in the trigger", () => {
    render(<WorkingDirectorySelector profiles={folderProfiles} profileId="profile_1" pathId="new-app" onChange={vi.fn()} />);
    expect(screen.getByTitle("Default profile / acme / new-app")).toBeDefined();
  });

  test("clicking the folder picks it; its repos are rows under it on a wide screen too", () => {
    const onChange = vi.fn();
    render(<WorkingDirectorySelector profiles={folderProfiles} profileId="profile_1" pathId="acme" onChange={onChange} />);

    fireEvent.click(screen.getByRole("button", { name: /^acme\// }));
    expect(onChange).toHaveBeenLastCalledWith("profile_1", "acme");
    fireEvent.click(screen.getByRole("button", { name: /^acme \/\s*old-app$/ }));
    expect(onChange).toHaveBeenLastCalledWith("profile_1", "old-app");
    expect(screen.queryByRole("menuitemradio")).toBeNull();
  });

  test("searching keeps the matching repo row and shows its folder, since the folder row may be filtered out", () => {
    const onChange = vi.fn();
    render(<WorkingDirectorySelector profiles={folderProfiles} profileId="profile_1" pathId="acme" onChange={onChange} />);
    expect(screen.getAllByText("acme /", { exact: false, selector: ".sr-only" })).toHaveLength(2);
    fireEvent.change(screen.getByLabelText("Search working directories"), { target: { value: "old" } });
    expect(screen.queryAllByText("acme /", { exact: false, selector: ".sr-only" })).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: /^acme \/\s*old-app$/ }));
    expect(onChange).toHaveBeenLastCalledWith("profile_1", "old-app");
  });

  test("a worktree of a repo reads folder / repo / worktree", () => {
    const profiles = [{
      ...folderProfiles[0],
      paths: [...folderProfiles[0].paths, { id: "wt", path: "/code/acme/new-app-worktrees/feat-x", label: "feat/x", kind: "worktree" as const, parentPathId: "new-app" }],
    }];
    render(<WorkingDirectorySelector profiles={profiles} profileId="profile_1" pathId="wt" onChange={vi.fn()} />);
    expect(screen.getByTitle("Default profile / acme / new-app / feat/x")).toBeDefined();
  });

  test("names the whole path in the trigger's accessible name, and shows the repo when only one segment fits", () => {
    render(<WorkingDirectorySelector profiles={folderProfiles} profileId="profile_1" pathId="new-app" onChange={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: "Default profile / acme / new-app" });
    // The narrow composer bar shows the repo instead of the profile name.
    expect(trigger.querySelector("[data-narrow-label]")?.textContent).toBe("new-app");
    expect(trigger.textContent).toContain("acme / ");
    cleanup();
    // A Space has one folder, named after the environment, which would only push the environment's name out.
    const space = { ...folderProfiles[0], environment: { name: "Build box", mode: "isolated" as const, scope: "team" as const } };
    render(<WorkingDirectorySelector profiles={[space]} profileId="profile_1" pathId="new-app" onChange={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Build box / acme / new-app" }).textContent).not.toContain("acme");
  });

  test("opening the menu focuses search, so typing and arrows work at once", () => {
    vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    try {
      render(<WorkingDirectorySelector profiles={folderProfiles} profileId="profile_1" pathId="acme" onChange={vi.fn()} />);
      expect(document.activeElement).toBe(screen.getByLabelText("Search working directories"));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("picking a row does not pop the profile card when focus returns to the trigger", () => {
    vi.useFakeTimers();
    try {
      render(<WorkingDirectorySelector profiles={folderProfiles} profileId="profile_1" pathId="acme" onChange={vi.fn()} />);
      const trigger = screen.getByTitle("Default profile / acme");
      fireEvent.click(screen.getByRole("button", { name: /^acme \/\s*old-app$/ }));
      act(() => {
        fireEvent.focus(trigger);
        vi.advanceTimersByTime(1000);
      });
      expect(screen.queryByText("CLI profile")).toBeNull();
      // A later, deliberate focus still opens it.
      act(() => {
        fireEvent.blur(trigger);
      });
      act(() => {
        fireEvent.focus(trigger);
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByText("CLI profile")).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  test("keeps the menu on the side it opened on, so a search that shrinks the list doesn't flip it", () => {
    render(<WorkingDirectorySelector profiles={folderProfiles} profileId="profile_1" pathId="acme" onChange={vi.fn()} />);
    const trigger = screen.getByTitle("Default profile / acme");
    // A composer near the bottom of the window: more room above.
    trigger.getBoundingClientRect = () => ({ top: window.innerHeight - 40, bottom: window.innerHeight - 10 }) as DOMRect;
    act(() => modelSelectorRoot.onOpenChange?.(true));
    expect(modelSelectorContentHandlers.current?.side).toBe("top");
    trigger.getBoundingClientRect = () => ({ top: 10, bottom: 40 }) as DOMRect;
    act(() => modelSelectorRoot.onOpenChange?.(false));
    act(() => modelSelectorRoot.onOpenChange?.(true));
    expect(modelSelectorContentHandlers.current?.side).toBe("bottom");
  });

  test("a pointer resting on the trigger through a pick does not pop the card; moving away and back does", () => {
    vi.useFakeTimers();
    try {
      render(<WorkingDirectorySelector profiles={folderProfiles} profileId="profile_1" pathId="acme" onChange={vi.fn()} />);
      const trigger = screen.getByTitle("Default profile / acme");
      fireEvent.click(screen.getByRole("button", { name: /^acme \/\s*old-app$/ }));
      // The relabelled trigger re-lays out under a still pointer: Chromium fires leave, then enter.
      act(() => {
        fireEvent.pointerLeave(trigger, { pointerType: "mouse" });
      });
      act(() => {
        fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
        fireEvent.focus(trigger);
        vi.advanceTimersByTime(1000);
      });
      expect(screen.queryByText("CLI profile")).toBeNull();
      act(() => {
        fireEvent.pointerLeave(trigger, { pointerType: "mouse" });
        fireEvent.pointerMove(document.body, { pointerType: "mouse" });
        vi.advanceTimersByTime(1000);
      });
      act(() => {
        fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByText("CLI profile")).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("WorkingDirectorySelector", () => {
  afterEach(() => {
    cleanup();
    renameProfileMock.mockReset();
    deleteProfileMock.mockReset();
    modelSelectorContentHandlers.current = null;
  });

  test("uses pointer cursor when enabled", () => {
    render(
      <WorkingDirectorySelector
        profiles={singleOptionProfiles}
        profileId="profile_1"
        pathId="path_1"
        onChange={vi.fn()}
      />
    );

    const trigger = screen.getByTitle("Default profile / project");
    expect(trigger.classList.contains("cursor-pointer")).toBe(true);
  });

  test("middle-truncates a long path label so its end stays visible", () => {
    const label = "feat/os-2289-evidence-tab-with-agent-attached";
    render(
      <WorkingDirectorySelector
        profiles={[{ ...singleOptionProfiles[0], paths: [{ id: "path_1", path: `/tmp/${label}`, label }] }]}
        profileId="profile_1"
        pathId="path_1"
        onChange={vi.fn()}
      />
    );

    // One run of text; MiddleTruncate's own test cuts it.
    expect(within(screen.getByTitle(`Default profile / ${label}`)).getByText(label)).toBeDefined();
  });

  test("uses default cursor when disabled", () => {
    render(
      <WorkingDirectorySelector
        profiles={singleOptionProfiles}
        profileId="profile_1"
        pathId="path_1"
        onChange={vi.fn()}
        disabled
      />
    );

    const trigger = screen.getByTitle("Default profile / project");
    expect(trigger.classList.contains("cursor-default")).toBe(true);
  });

  test("shows profile details from the locked selector trigger", () => {
    render(
      <WorkingDirectorySelector
        profiles={singleOptionProfiles}
        profileId="profile_1"
        pathId="path_1"
        onChange={vi.fn()}
        disabled
      />
    );

    const trigger = screen.getByTitle("Default profile / project");
    expect(trigger.hasAttribute("data-profile-hover-card-trigger")).toBe(true);
  });

  test("shows profile details from the editable selector trigger (OS-2253)", () => {
    render(
      <WorkingDirectorySelector
        profiles={singleOptionProfiles}
        profileId="profile_1"
        pathId="path_1"
        onChange={vi.fn()}
      />
    );

    const trigger = screen.getByTitle("Default profile / project");
    expect(trigger.hasAttribute("data-profile-hover-card-trigger")).toBe(true);
  });

  test("shows selected path for locked single-option context", () => {
    render(
      <WorkingDirectorySelector
        profiles={singleOptionProfiles}
        profileId="profile_1"
        pathId="path_1"
        onChange={vi.fn()}
        disabled
      />
    );

    const trigger = screen.getByTitle("Default profile / project");
    expect(trigger.textContent).toContain("project");
  });

  test("shows selected path for editable single-option context", () => {
    render(
      <WorkingDirectorySelector
        profiles={singleOptionProfiles}
        profileId="profile_1"
        pathId="path_1"
        onChange={vi.fn()}
      />
    );

    const trigger = screen.getByTitle("Default profile / project");
    expect(trigger.textContent).toContain(" / project");
  });

  test("shows profile key in the group heading", () => {
    const view = render(
      <WorkingDirectorySelector
        profiles={singleOptionProfiles}
        profileId="profile_1"
        pathId="path_1"
        onChange={vi.fn()}
      />
    );

    expect(screen.getByText("os-local")).toBeDefined();
    const profileKey = "desktop-d4224319189e56f87d6a01a422fd";
    view.rerender(
      <WorkingDirectorySelector
        profiles={[{ ...singleOptionProfiles[0], profileKey }]}
        profileId="profile_1"
        pathId="path_1"
        onChange={vi.fn()}
      />
    );
    expect(screen.getByText("422fd")).toBeDefined();
    // The trigger's and the heading's.
    const statusTexts = screen.getAllByText("online");
    expect(statusTexts).toHaveLength(2);
    expect(statusTexts.every((text) => text.classList.contains("sr-only"))).toBe(true);
    expect(screen.queryByText("offline")).toBeNull();
  });

  // Closest is the heading test above; counts are read only when the menu opens, so this one opens it (OS-2672).
  test("reads running threads once per open, and says how loaded the selected environment is", async () => {
    const spare = (state: object) => ({ projectName: "Alpha", projectAlias: "OS", environments: [{ _id: "env_2", name: "Spare", mode: "shared", scope: "user", isOnline: true, request: null, ...state }] });
    offered.value = spare({});
    readLoads.mockResolvedValue([{ _id: "env_1", isOnline: true, running: 3 }, { _id: "env_2", isOnline: true, running: 0 }]);
    // This member's worker is down; the machine and its other threads are not.
    const profile = { ...singleOptionProfiles[0], isOnline: false, environmentId: "env_1" as Id<"environments">, environment: { name: "Box", mode: "shared" as const, isOnline: true, loadLevel: "busy" as const } };
    const selector = () => <WorkingDirectorySelector projectId={"project_1" as Id<"projects">} profiles={[profile]} profileId="profile_1" pathId="path_1" onChange={vi.fn()} />;
    const view = render(selector());
    expect(screen.getByRole("button", { name: /^Box \/ .* \(busy\)$/ })).toBeDefined();
    expect(readLoads).not.toHaveBeenCalled();
    await act(async () => modelSelectorRoot.onOpenChange?.(true));
    expect(readLoads.mock.calls).toEqual([[{ projectId: "project_1" }]]);
    const options = screen.getByRole("button", { name: "Profile options for Box" });
    const load = document.getElementById(options.getAttribute("aria-describedby") ?? "");
    expect(load?.textContent).toBe("Busy · 3 running");
    expect(load?.hidden).toBe(true);
    expect(screen.getByRole("button", { name: /^project/, description: "Busy · 3 running" })).toBeTruthy();
    // Its dot is green, as a calm one's is.
    expect(screen.getByText("Not measured · 0 running")).toBeDefined();
    // The level is live and the count isn't, so a first sample shows at once (CR UX fixes round 1 #2).
    offered.value = spare({ loadLevel: "calm" });
    view.rerender(selector());
    expect(screen.getByText("0 running")).toBeDefined();
    offered.value = spare({ isOnline: false });
    view.rerender(selector());
    expect(screen.queryByText(/0 running/)).toBeNull();
    offered.value = undefined;
    // A machine that hasn't measured yet has its card too.
    cleanup();
    render(<WorkingDirectorySelector projectId={"project_1" as Id<"projects">} profiles={[{ ...profile, environment: { ...profile.environment, loadLevel: undefined } }]} profileId="profile_1" pathId="path_1" onChange={vi.fn()} />);
    fireEvent.pointerEnter(screen.getByRole("button", { name: /^Box \// }));
    expect(await screen.findByText(/^Not measured yet/)).toBeDefined();
  });

  test("drops the path suffix in a narrow composer bar (OS-2144)", () => {
    render(
      <WorkingDirectorySelector
        profiles={singleOptionProfiles}
        profileId="profile_1"
        pathId="path_1"
        onChange={vi.fn()}
        disabled
      />
    );

    const trigger = screen.getByTitle("Default profile / project");
    const suffix = [...trigger.querySelectorAll("span")].find((span) => span.textContent === " / project");
    expect(suffix?.className).toContain("@max-lg/composer-bar:hidden");
    expect(trigger.className).toContain("@max-lg/composer-bar:max-w-36");

    // Without a profile the placeholder keeps its full width until the bar runs out of room.
    cleanup();
    render(<WorkingDirectorySelector profiles={singleOptionProfiles} profileId="gone" pathId="path_1" onChange={vi.fn()} />);
    expect(screen.getByTitle("Select working directory").className).not.toContain("max-w-36");
  });

  test("keeps path visible in editable multi-option context", () => {
    render(
      <WorkingDirectorySelector
        profiles={[
          {
            _id: "profile_1" as Id<"cliProfiles">,
            name: "Default profile",
            profileKey: "os-local",
            hostname: "machine-a",
            isOnline: true,
            paths: [
              { id: "path_1", path: "/tmp/project", label: "project" },
              { id: "path_2", path: "/tmp/project-two", label: "project-two" },
            ],
          },
        ]}
        profileId="profile_1"
        pathId="path_1"
        onChange={vi.fn()}
      />
    );

    const trigger = screen.getByTitle("Default profile / project");
    expect(trigger.textContent).toContain("project");
  });

  test("shows rename action in enabled state", () => {
    render(
      <WorkingDirectorySelector
        profiles={singleOptionProfiles}
        profileId="profile_1"
        pathId="path_1"
        onChange={vi.fn()}
      />
    );

    expect(
      screen.getByRole("button", { name: "Profile options for Default profile" })
    ).toBeDefined();
  });

  test("opens profile options menu from keyboard", () => {
    render(
      <WorkingDirectorySelector
        profiles={singleOptionProfiles}
        profileId="profile_1"
        pathId="path_1"
        onChange={vi.fn()}
      />
    );

    fireEvent.keyDown(
      screen.getByRole("button", { name: "Profile options for Default profile" }),
      { key: "Enter" }
    );

    expect(screen.getByRole("menuitem", { name: "Rename" })).toBeDefined();
  });

  test("renders profile options menu with the overlay marker", () => {
    render(
      <WorkingDirectorySelector
        profiles={singleOptionProfiles}
        profileId="profile_1"
        pathId="path_1"
        onChange={vi.fn()}
      />
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Profile options for Default profile" })
    );

    const menu = document.getElementById("profile-options-menu-profile_1");
    expect(menu).not.toBeNull();
    expect(menu?.hasAttribute("data-profile-options-menu")).toBe(true);
    for (const token of POPOVER_SURFACE_CLASS.split(" ")) expect(menu?.classList).toContain(token);
  });

  test("renders the profile options menu as a clickable overlay", () => {
    render(
      <WorkingDirectorySelector
        profiles={singleOptionProfiles}
        profileId="profile_1"
        pathId="path_1"
        onChange={vi.fn()}
      />
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Profile options for Default profile" })
    );

    const menu = document.getElementById("profile-options-menu-profile_1");
    expect(menu?.classList.contains("pointer-events-auto")).toBe(true);
  });

  test("closes the profile options menu when the trigger is clicked again", () => {
    render(
      <WorkingDirectorySelector
        profiles={singleOptionProfiles}
        profileId="profile_1"
        pathId="path_1"
        onChange={vi.fn()}
      />
    );

    const trigger = screen.getByRole("button", {
      name: "Profile options for Default profile",
    });

    fireEvent.click(trigger);
    expect(document.getElementById("profile-options-menu-profile_1")).not.toBeNull();

    fireEvent.click(trigger);
    expect(document.getElementById("profile-options-menu-profile_1")).toBeNull();
  });

  test("keeps the parent selector open for profile options overlay interactions", () => {
    render(
      <WorkingDirectorySelector
        profiles={singleOptionProfiles}
        profileId="profile_1"
        pathId="path_1"
        onChange={vi.fn()}
      />
    );

    const preventDefault = vi.fn();
    const target = document.createElement("div");
    target.setAttribute("data-profile-options-menu", "");

    modelSelectorContentHandlers.current?.onFocusOutside?.({
      target,
      preventDefault,
    });

    expect(preventDefault).toHaveBeenCalledOnce();
  });

  test("hides rename action in locked state", () => {
    render(
      <WorkingDirectorySelector
        profiles={singleOptionProfiles}
        profileId="profile_1"
        pathId="path_1"
        onChange={vi.fn()}
        disabled
      />
    );

    expect(
      screen.queryByRole("button", { name: "Profile options for Default profile" })
    ).toBeNull();
  });

  test("opens rename dialog and submits rename mutation", async () => {
    renameProfileMock.mockResolvedValue(undefined);
    const onChange = vi.fn();

    render(
      <WorkingDirectorySelector
        profiles={singleOptionProfiles}
        profileId="profile_1"
        pathId="path_1"
        onChange={onChange}
      />
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Profile options for Default profile" })
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    expect(screen.getByText("Rename profile dialog (Default profile)")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Confirm rename" }));

    await vi.waitFor(() =>
      expect(renameProfileMock).toHaveBeenCalledWith({
        profileId: "profile_1",
        name: "Renamed profile",
      })
    );
    expect(onChange).not.toHaveBeenCalled();
  });

  test("removes the Info item and keeps Delete available", () => {
    render(
      <WorkingDirectorySelector
        profiles={singleOptionProfiles}
        profileId="profile_1"
        pathId="path_1"
        onChange={vi.fn()}
      />
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Profile options for Default profile" })
    );

    expect(screen.queryByRole("menuitem", { name: "Info" })).toBeNull();
    expect(
      screen.getByRole("menuitem", { name: "Delete" }).getAttribute("aria-disabled")
    ).toBeNull();
  });

  test("opens delete dialog and submits delete mutation", async () => {
    deleteProfileMock.mockResolvedValue(undefined);
    const onChange = vi.fn();

    render(
      <WorkingDirectorySelector
        profiles={singleOptionProfiles}
        profileId="profile_1"
        pathId="path_1"
        onChange={onChange}
      />
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Profile options for Default profile" })
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));

    expect(screen.getByText("Delete profile?")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Delete profile" }));

    await vi.waitFor(() =>
      expect(deleteProfileMock).toHaveBeenCalledWith({
        profileId: "profile_1",
      })
    );
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("WorkingDirectorySelector environments (OS-2298)", () => {
  afterEach(() => {
    cleanup();
    offered.value = undefined;
    createSetupMock.mockClear();
    createTeamSetupMock.mockClear();
    removeSetupMock.mockClear();
  });
  const environment = { _id: "env_1" as Id<"environments">, name: "devbox", mode: "shared", scope: "user" as const, isOnline: true, request: null };
  const environmentProfile = {
    _id: "profile_env" as Id<"cliProfiles">,
    name: "Alpha",
    profileKey: "os",
    isOnline: true,
    environmentId: "env_1" as Id<"environments">,
    environment: { name: "devbox", mode: "shared" as const },
    paths: [{ id: "env_path", path: "/home/me/convoy/os", label: "os" }],
  };
  const projectId = "project_1" as Id<"projects">;

  test("an environment's profile reads as the environment in its heading and trigger, even with the selector locked (CR #9, #11)", () => {
    render(<WorkingDirectorySelector profiles={[environmentProfile]} profileId="profile_env" pathId="env_path" onChange={vi.fn()} projectId={projectId} disabled />);

    expect(screen.getByRole("button", { name: "devbox / os" })).toBeDefined();
    expect(screen.queryByText("shared")).toBeNull();
    expect(screen.queryByText("Alpha")).toBeNull();
    expect(screen.queryByText(/Not set up in/)).toBeNull();
  });

  test("an environment's profile offers Rename, which renames the environment, and Delete", async () => {
    render(<WorkingDirectorySelector profiles={[environmentProfile]} profileId="profile_env" pathId="env_path" onChange={vi.fn()} projectId={projectId} />);
    fireEvent.click(screen.getByRole("button", { name: "Profile options for devbox" }));
    expect(screen.getByRole("menuitem", { name: "Delete" })).toBeDefined();
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    const name = await screen.findByLabelText("Name");
    expect((name as HTMLInputElement).value).toBe("devbox");
    fireEvent.change(name, { target: { value: "work-mac" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
    expect(renameEnvironmentMock).toHaveBeenCalledWith({ environmentId: "env_1", name: "work-mac" });
    expect(renameProfileMock).not.toHaveBeenCalled();
  });

  test("Set up from the Not set up group submits the popup and selects the new working directory once it registers", async () => {
    offered.value = { projectName: "Alpha", environments: [environment] };
    const onChange = vi.fn();
    const view = render(<WorkingDirectorySelector profiles={singleOptionProfiles} profileId="profile_1" pathId="path_1" onChange={onChange} projectId={projectId} />);

    // No heading: the rows sit under the profile groups on their own.
    expect(screen.queryByText(/Not set up in/)).toBeNull();
    fireEvent.click(screen.getByText("Set up"));
    const folder = await screen.findByLabelText("Project folder");
    await vi.waitFor(() => expect((folder as HTMLInputElement).value).toBe("~/convoy/os"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Set up" })); });
    expect(createSetupMock).toHaveBeenCalledWith({ environmentId: "env_1", projectId: "project_1", folder: "~/convoy/os", profileKey: "os" });

    offered.value = { projectName: "Alpha", environments: [] };
    view.rerender(<WorkingDirectorySelector profiles={[...singleOptionProfiles, environmentProfile]} profileId="profile_1" pathId="path_1" onChange={onChange} projectId={projectId} />);
    expect(onChange).toHaveBeenCalledWith("profile_env", "env_path");
  });

  test("Selecting a fresh Team row starts the member's workspace without a folder form, then selects it (OS-2685)", async () => {
    const team = { ...environment, _id: "env_team" as Id<"environments">, name: "Build box", mode: "isolated", scope: "team" as const };
    offered.value = { projectName: "Alpha", environments: [team] };
    const onChange = vi.fn();
    const view = render(<WorkingDirectorySelector profiles={singleOptionProfiles} profileId="profile_1" pathId="path_1" onChange={onChange} projectId={projectId} />);
    expect(screen.getByText("Team")).toBeDefined();
    expect(screen.queryByText("Use")).toBeNull();
    await act(async () => { fireEvent.click(screen.getByText("Build box")); });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(createTeamSetupMock).toHaveBeenCalledWith({ environmentId: "env_team", projectId: "project_1" });
    expect(screen.queryByLabelText("Project folder")).toBeNull();

    offered.value = { projectName: "Alpha", environments: [] };
    const teamProfile = { ...environmentProfile, _id: "profile_team" as Id<"cliProfiles">, environmentId: "env_team" as Id<"environments">, environment: { name: "Build box", mode: "isolated" as const } };
    view.rerender(<WorkingDirectorySelector profiles={[...singleOptionProfiles, teamProfile]} profileId="profile_1" pathId="path_1" onChange={onChange} projectId={projectId} />);
    expect(onChange).toHaveBeenCalledWith("profile_team", "env_path");
  });

  const teamRunner = { ...environment, name: "CI runner", mode: "isolated", scope: "team" };
  const pending = { _id: "r1", status: "pending", profileKey: "os-1" };
  const selector = () => <WorkingDirectorySelector profiles={singleOptionProfiles} profileId="profile_1" pathId="path_1" onChange={vi.fn()} projectId={projectId} />;

  test.each([[1024, "dialog-content"], [390, "drawer-content"]] as const)("at %i px a preparing team row opens %s without canceling", async (width, slot) => {
    const previousWidth = window.innerWidth;
    vi.stubGlobal("innerWidth", width);
    try {
      offered.value = { projectName: "Alpha", environments: [{ ...teamRunner, request: pending }] };
      render(selector());
      fireEvent.click(screen.getByText("CI runner"));
      const dialog = screen.getByRole("dialog", { name: "Workspace on CI runner" });
      expect(dialog.getAttribute("data-slot")).toBe(slot);
      expect(screen.getByText("Preparing your workspace…")).toBeTruthy();
      expect(removeSetupMock).not.toHaveBeenCalled();
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Cancel" })); });
      expect(removeSetupMock).toHaveBeenCalledWith({ requestId: "r1" });
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      vi.stubGlobal("innerWidth", previousWidth);
    }
  });

  test("team status follows a failure, offers Retry and Discard, and closes when the request goes away", async () => {
    const offer = (request: unknown) => { offered.value = { projectName: "Alpha", environments: [{ ...teamRunner, request }] }; };
    offer(pending);
    const view = render(selector());
    fireEvent.click(screen.getByText("CI runner"));
    offer({ ...pending, status: "failed" });
    view.rerender(selector());
    expect(within(screen.getByRole("dialog")).getByText("Setup failed")).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Default profile / project"));
    expect(removeSetupMock).not.toHaveBeenCalled();
    expect(createTeamSetupMock).not.toHaveBeenCalled();
    offer({ ...pending, status: "failed", error: "Clone failed" });
    view.rerender(selector());
    fireEvent.click(screen.getByText("CI runner"));
    expect(screen.getByText("Clone failed")).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry" })); });
    expect(createTeamSetupMock).toHaveBeenCalledWith({ environmentId: "env_1", projectId });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByText("CI runner"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Discard" })); });
    expect(removeSetupMock).toHaveBeenCalledWith({ requestId: "r1" });
    fireEvent.click(screen.getByText("CI runner"));
    offer(null);
    view.rerender(selector());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  // The Rename test above covers a user environment; a Space's name is the team environment's (CR round 1 #12).
  test("a Space's profile keeps the Team badge and offers Delete but no Rename", () => {
    const space = { ...environmentProfile, environment: { name: "Build box", mode: "isolated" as const, scope: "team" as const } };
    render(<WorkingDirectorySelector profiles={[space]} profileId="profile_env" pathId="env_path" onChange={vi.fn()} projectId={projectId} />);
    expect(screen.getByText("Team")).toBeDefined();
    expect(document.querySelector('[data-keywords~="Team"]')).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Profile options for Build box" }));
    expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Delete" })).toBeDefined();
  });

  test("a setup that failed no longer switches the composer when that machine registers later (CR #12)", async () => {
    offered.value = { projectName: "Alpha", environments: [environment] };
    const onChange = vi.fn();
    const view = render(<WorkingDirectorySelector profiles={singleOptionProfiles} profileId="profile_1" pathId="path_1" onChange={onChange} projectId={projectId} />);
    fireEvent.click(screen.getByText("Set up"));
    const folder = await screen.findByLabelText("Project folder");
    await vi.waitFor(() => expect((folder as HTMLInputElement).value).toBe("~/convoy/os"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Set up" })); });

    offered.value = { projectName: "Alpha", environments: [{ ...environment, request: { _id: "r1", status: "failed", error: "boom", profileKey: "os", folder: "~/convoy/os" } }] };
    view.rerender(<WorkingDirectorySelector profiles={singleOptionProfiles} profileId="profile_1" pathId="path_1" onChange={onChange} projectId={projectId} />);
    offered.value = { projectName: "Alpha", environments: [] };
    view.rerender(<WorkingDirectorySelector profiles={[...singleOptionProfiles, environmentProfile]} profileId="profile_1" pathId="path_1" onChange={onChange} projectId={projectId} />);
    expect(onChange).not.toHaveBeenCalled();
  });

  test("a canceled setup no longer switches the composer when that machine registers later (CR round 2 #1)", async () => {
    offered.value = { projectName: "Alpha", environments: [environment] };
    const onChange = vi.fn();
    const view = render(<WorkingDirectorySelector profiles={singleOptionProfiles} profileId="profile_1" pathId="path_1" onChange={onChange} projectId={projectId} />);
    fireEvent.click(screen.getByText("Set up"));
    const folder = await screen.findByLabelText("Project folder");
    await vi.waitFor(() => expect((folder as HTMLInputElement).value).toBe("~/convoy/os"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Set up" })); });

    const rerender = () => view.rerender(<WorkingDirectorySelector profiles={singleOptionProfiles} profileId="profile_1" pathId="path_1" onChange={onChange} projectId={projectId} />);
    offered.value = { projectName: "Alpha", environments: [{ ...environment, request: { _id: "r1", status: "pending", profileKey: "os", folder: "~/convoy/os" } }] };
    rerender();
    offered.value = { projectName: "Alpha", environments: [environment] };
    rerender();
    offered.value = { projectName: "Alpha", environments: [] };
    view.rerender(<WorkingDirectorySelector profiles={[...singleOptionProfiles, environmentProfile]} profileId="profile_1" pathId="path_1" onChange={onChange} projectId={projectId} />);
    expect(onChange).not.toHaveBeenCalled();
  });

  test("a setup's state is an icon on a one-line row; a failed row opens the popup with its error, Retry and Discard (OS-2298)", async () => {
    offered.value = { projectName: "Alpha", environments: [
      { ...environment, isOnline: false, request: { _id: "r1", status: "pending", profileKey: "os", folder: "~/convoy/os" } },
      { ...environment, _id: "env_2", name: "laptop", request: { _id: "r2", status: "failed", error: "git clone failed", profileKey: "lap", folder: "/srv/lap" } },
    ] };
    render(<WorkingDirectorySelector profiles={singleOptionProfiles} profileId="profile_1" pathId="path_1" onChange={vi.fn()} projectId={projectId} />);

    expect(document.querySelector('[title="Waiting for devbox"]')).not.toBeNull();
    expect(document.querySelector('[title="git clone failed"]')).not.toBeNull();
    // Enter on a row action runs it, not the row (CR #10).
    fireEvent.keyDown(screen.getByRole("button", { name: "Cancel setup on devbox" }), { key: "Enter" });
    expect(removeSetupMock).toHaveBeenCalledWith({ requestId: "r1" });
    // No inline Retry or Dismiss: the row opens the popup, which has both.
    expect(screen.queryByRole("button", { name: "Retry setup on laptop" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss setup error on laptop" })).toBeNull();
    fireEvent.click(screen.getByText("laptop"));
    expect(((await screen.findByLabelText("Project folder")) as HTMLInputElement).value).toBe("/srv/lap");
    expect(screen.getByRole("alert").textContent).toContain("git clone failed");
    expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Discard setup" })); });
    expect(removeSetupMock).toHaveBeenLastCalledWith({ requestId: "r2" });
  });

  test("Enter on a pending row cancels it, its only action, with an Undo toast that sets it up again (UX rounds 1, 2)", async () => {
    // A clone, so Undo shows it resends the URL too (OS-2299).
    offered.value = { projectName: "Alpha", environments: [{ ...environment, request: { _id: "r1", status: "pending", profileKey: "os", folder: "~/convoy/os", cloneUrl: "https://github.com/acme/os.git" } }] };
    render(<WorkingDirectorySelector profiles={singleOptionProfiles} profileId="profile_1" pathId="path_1" onChange={vi.fn()} projectId={projectId} />);
    await act(async () => { fireEvent.click(screen.getByText("Setting up…")); });
    expect(removeSetupMock).toHaveBeenCalledWith({ requestId: "r1" });
    const [message, options] = vi.mocked(toast.message).mock.calls.at(-1)! as [string, { action: { label: string; onClick: () => void } }];
    expect(message).toBe("Canceled setup on devbox");
    expect(options.action.label).toBe("Undo");
    options.action.onClick();
    expect(createSetupMock).toHaveBeenCalledWith({ environmentId: "env_1", projectId: "project_1", folder: "~/convoy/os", profileKey: "os", cloneUrl: "https://github.com/acme/os.git" });
  });

  test("closing the Set up popup returns focus to the working-directory trigger (UX round 1)", async () => {
    offered.value = { projectName: "Alpha", environments: [environment] };
    render(<WorkingDirectorySelector profiles={singleOptionProfiles} profileId="profile_1" pathId="path_1" onChange={vi.fn()} projectId={projectId} />);
    fireEvent.click(screen.getByText("Set up"));
    await screen.findByLabelText("Project folder");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Cancel" })); });
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Default profile / project"));
  });

  test("a personal profile omits its isolation mode from the heading and search", () => {
    render(<WorkingDirectorySelector profiles={[environmentProfile]} profileId="profile_env" pathId="env_path" onChange={vi.fn()} projectId={projectId} />);
    expect(document.querySelector('[data-keywords~="shared"]')).toBeNull();
    expect(screen.queryByText(/^shared$/i)).toBeNull();
  });

  test("a pointer on a pending row's name doesn't cancel it; only Enter or Cancel does (UX round 2)", () => {
    offered.value = { projectName: "Alpha", environments: [{ ...environment, request: { _id: "r1", status: "pending", profileKey: "os", folder: "~/convoy/os" } }] };
    render(<WorkingDirectorySelector profiles={singleOptionProfiles} profileId="profile_1" pathId="path_1" onChange={vi.fn()} projectId={projectId} />);
    const row = screen.getByText("Setting up…");
    fireEvent.pointerDown(row);
    fireEvent.click(row);
    expect(removeSetupMock).not.toHaveBeenCalled();
    fireEvent.click(row);
    expect(removeSetupMock).toHaveBeenCalledWith({ requestId: "r1" });
  });

  test("the trigger's profile card stays closed over the Set up popup and when focus returns from it (UX round 2)", async () => {
    offered.value = { projectName: "Alpha", environments: [environment] };
    render(<WorkingDirectorySelector profiles={singleOptionProfiles} profileId="profile_1" pathId="path_1" onChange={vi.fn()} projectId={projectId} />);
    const trigger = screen.getByRole("button", { name: "Default profile / project" });
    fireEvent.click(screen.getByText("Set up"));
    await screen.findByLabelText("Project folder");
    vi.useFakeTimers();
    try {
      act(() => {
        fireEvent.pointerMove(document.body, { pointerType: "mouse" });
        fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
        vi.advanceTimersByTime(1000);
      });
      expect(screen.queryByText("CLI profile")).toBeNull();
      act(() => {
        fireEvent.pointerLeave(trigger, { pointerType: "mouse" });
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        vi.advanceTimersByTime(1000);
      });
      act(() => {
        fireEvent.focus(trigger);
        vi.advanceTimersByTime(1000);
      });
      expect(screen.queryByText("CLI profile")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test("Undo after a cancel still selects the new working directory once it registers (CR round 3)", async () => {
    offered.value = { projectName: "Alpha", environments: [environment] };
    const onChange = vi.fn();
    const view = render(<WorkingDirectorySelector profiles={singleOptionProfiles} profileId="profile_1" pathId="path_1" onChange={onChange} projectId={projectId} />);
    const rerender = (profiles: ComponentPropsWithoutRef<typeof WorkingDirectorySelector>["profiles"] = singleOptionProfiles) => view.rerender(<WorkingDirectorySelector profiles={profiles} profileId="profile_1" pathId="path_1" onChange={onChange} projectId={projectId} />);
    fireEvent.click(screen.getByText("Set up"));
    const folder = await screen.findByLabelText("Project folder");
    await vi.waitFor(() => expect((folder as HTMLInputElement).value).toBe("~/convoy/os"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Set up" })); });

    const pending = { ...environment, request: { _id: "r1", status: "pending", profileKey: "os", folder: "~/convoy/os" } };
    offered.value = { projectName: "Alpha", environments: [pending] };
    rerender();
    await act(async () => { fireEvent.click(screen.getByText("Setting up…")); });
    offered.value = { projectName: "Alpha", environments: [environment] };
    rerender();
    const [, options] = vi.mocked(toast.message).mock.calls.at(-1)! as unknown as [string, { action: { onClick: () => void } }];
    await act(async () => { options.action.onClick(); });
    offered.value = { projectName: "Alpha", environments: [pending] };
    rerender();
    offered.value = { projectName: "Alpha", environments: [] };
    rerender([...singleOptionProfiles, environmentProfile]);
    expect(onChange).toHaveBeenCalledWith("profile_env", "env_path");
  });
});

// The environments tests above select a finished setup; none holds a message or shows a state on the trigger.
describe("WorkingDirectorySelector on a computer Convoy Desktop connected (OS-3155)", () => {
  const projectId = "project_1" as Id<"projects">;
  const mac = { _id: "env_mac" as Id<"environments">, name: "mac", mode: "shared", scope: "user" as const, managed: true as const, isOnline: true, request: null };
  const request = (status: "pending" | "failed", error?: string) => ({ ...mac, request: { _id: "r1", status, error, profileKey: "desktop" } });
  const macProfile = {
    _id: "profile_mac" as Id<"cliProfiles">, name: "Alpha", profileKey: "desktop-1", isOnline: true, environmentId: mac._id,
    environment: { name: "mac", mode: "shared" as const }, paths: [{ id: "mac_path", path: "/Users/me/Documents/Convoy/Alpha", label: "Alpha" }],
  };
  afterEach(() => {
    cleanup();
    offered.value = undefined;
    createManagedSetupMock.mockClear();
    vi.mocked(toast.error).mockClear();
  });

  /** A composer with one draft: `hold` is its Send, `send` what it does once the computer is ready. */
  function mount(environments: unknown[], profiles: WorkingDirectorySelectorProfile[] = []) {
    const ref: ManagedSend["ref"] = { current: null };
    const send = vi.fn(() => { ref.current?.hold(); });
    const onChange = vi.fn();
    let state = { profiles, profileId: "", pathId: "", scope: "draft-1", send: send as (() => void) | undefined };
    const element = () => (
      <WorkingDirectorySelector profiles={state.profiles} profileId={state.profileId} pathId={state.pathId} onChange={onChange} projectId={projectId}
        managedSend={{ ref, send: state.send, scope: state.scope }} />
    );
    offered.value = { projectName: "Alpha", environments };
    const view = render(element());
    const update = (next: unknown[], patch: Partial<typeof state> = {}) => {
      offered.value = { projectName: "Alpha", environments: next };
      state = { ...state, ...patch };
      view.rerender(element());
    };
    const hold = async () => {
      let held: boolean | undefined;
      await act(async () => { held = ref.current?.hold(); });
      return held;
    };
    return { update, hold, send, onChange, edit: () => act(() => ref.current?.drop()) };
  }
  const ready = { profiles: [macProfile], profileId: "profile_mac", pathId: "mac_path" };

  test("Send asks once, waits for the setup, then sends once to the computer's folder", async () => {
    const { update, hold, send, onChange } = mount([mac]);
    expect(screen.getByRole("button", { name: "Set up mac" })).toBeDefined();
    expect(await hold()).toBe(true);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Set up" })); });
    expect(createManagedSetupMock).toHaveBeenCalledWith({ environmentId: "env_mac", projectId });

    update([request("pending")]);
    expect(screen.getByRole("button", { name: "Sends when mac is ready" })).toBeDefined();
    update([{ ...request("pending"), isOnline: false }]);
    expect(screen.getByRole("button", { name: "Sends when mac is online" })).toBeDefined();
    expect(send).not.toHaveBeenCalled();

    update([], { profiles: [macProfile] });
    expect(onChange).toHaveBeenCalledWith("profile_mac", "mac_path");
    expect(send).not.toHaveBeenCalled();
    update([], ready);
    update([], ready);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await hold()).toBe(false);
  });

  test("a setup already pending is waited for with no question, and its message waits for a running upload", async () => {
    const { update, hold, send } = mount([request("pending")]);
    expect(screen.getByRole("button", { name: "Setting up mac…" })).toBeDefined();
    expect(await hold()).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    update([], { ...ready, send: undefined });
    expect(send).not.toHaveBeenCalled();
    update([], { ...ready, send });
    expect(send).toHaveBeenCalledTimes(1);
  });

  test("a failed setup sends nothing, says so, and Retry holds the message again", async () => {
    const { update, hold, send } = mount([request("pending")]);
    await hold();
    update([request("failed", "Disk full.")]);
    expect(screen.getByRole("button", { name: "Setup failed on mac" })).toBeDefined();
    const [message, options] = vi.mocked(toast.error).mock.calls.at(-1)! as unknown as [string, { description: string; action: { onClick: () => void } }];
    expect([message, options.description]).toEqual(["Setup failed on mac", "Disk full. Your message was not sent."]);

    // The popup reads its suggested folder first.
    await act(async () => { options.action.onClick(); });
    // As in Convex, the query shows the retried request before the mutation resolves.
    createManagedSetupMock.mockImplementationOnce(async () => {
      update([request("pending")]);
      return "request_managed";
    });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry" })); });
    expect(screen.getByRole("button", { name: "Sends when mac is ready" })).toBeDefined();
    update([], ready);
    expect(send).toHaveBeenCalledTimes(1);
  });

  test.each(["canceled", "another draft", "edited"] as const)("%s: the held message is dropped", async (reason) => {
    const { update, hold, send, edit } = mount([request("pending")]);
    await hold();
    if (reason === "edited") {
      edit();
      expect(screen.getByRole("button", { name: "Setting up mac…" })).toBeDefined();
    } else if (reason === "canceled") update([mac]);
    else update([request("pending")], { scope: "draft-2" });
    update([], ready);
    expect(send).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  test("picking another directory while the computer is set up keeps the pick", async () => {
    const { update, hold, send, onChange } = mount([request("pending")], singleOptionProfiles);
    await hold();
    fireEvent.click(screen.getByText("project"));
    expect(onChange).toHaveBeenLastCalledWith("profile_1", "path_1");
    update([], { profiles: [...singleOptionProfiles, macProfile], profileId: "profile_1", pathId: "path_1" });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });

  // CR round 1 #3: the Mac took a message meant for the team workspace.
  test("a team workspace being prepared is not replaced by a computer that is also set up", async () => {
    const team = { ...mac, _id: "env_team" as Id<"environments">, name: "Build box", mode: "isolated", scope: "team" as const, managed: undefined };
    const { update, hold } = mount([team, request("pending")]);
    await act(async () => { fireEvent.click(screen.getByText("Build box")); });
    update([{ ...team, request: { _id: "r2", status: "pending", profileKey: "alpha" } }, request("pending")]);
    expect(screen.getByRole("button", { name: "Select working directory" })).toBeDefined();
    expect(await hold()).toBe(false);
  });

  // CR round 1 #4.
  test("a confirmation canceled while it was being sent holds nothing", async () => {
    const { update, hold, send } = mount([mac]);
    let resolve: (id: string) => void = () => {};
    createManagedSetupMock.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    await hold();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Set up" })); });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await act(async () => { resolve("request_managed"); });
    update([request("pending")]);
    expect(screen.getByRole("button", { name: "Setting up mac…" })).toBeDefined();
    update([], ready);
    expect(send).not.toHaveBeenCalled();
  });

  test("a selected directory sends as before, whatever computers are offered", async () => {
    const { update, hold } = mount([mac], singleOptionProfiles);
    update([mac], { profileId: "profile_1", pathId: "path_1" });
    expect(screen.getByRole("button", { name: "Default profile / project" })).toBeDefined();
    expect(await hold()).toBe(false);
  });
});
