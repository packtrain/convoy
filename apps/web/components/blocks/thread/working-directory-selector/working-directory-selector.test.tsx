/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Slot } from "radix-ui";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import { api } from "@/convex/_generated/api";
import type { ManagedSend } from "@/components/blocks/cli/environment-setup";
import { toast } from "sonner";
import { Command } from "@/components/ui/command";
import { WorkingDirectorySelector, type WorkingDirectorySelectorProfile } from ".";

const mutationRefs = vi.hoisted(() => ({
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
const modelSelectorContent = vi.hoisted(() => ({ side: undefined as string | undefined }));
const modelSelectorRoot = vi.hoisted(() => ({ onOpenChange: undefined as ((open: boolean) => void) | undefined }));
const readLoads = vi.hoisted(() => vi.fn<(args: unknown) => Promise<Array<{ _id: string; isOnline: boolean; running: number }>>>(async () => []));
const convexClient = vi.hoisted(() => ({
  query: async (query: { type: string }, args: unknown) => query.type === "listLoads" ? readLoads(args) : query.type === "getLoad" ? { running: 0, queued: 0, projects: [] } : { profileKey: "os", folder: "~/convoy/os" },
}));

vi.mock("@/convex/_generated/api", () => ({
  api: {
    cli: {
      environmentLoad: { listByProject: { type: "listLoads" }, get: { type: "getLoad" } },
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
    mutation === api.cli.setupRequests.create ? createSetupMock : mutation === api.cli.setupRequests.remove ? removeSetupMock : mutation === api.cli.setupRequests.createTeam ? createTeamSetupMock : createManagedSetupMock,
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
  // A real Command: a row reads the highlight from it.
  ModelSelectorDropdownContent: ({ children, side }: { children: ReactNode; side?: string }) => {
    modelSelectorContent.side = side;
    return <Command shouldFilter={false}>{children}</Command>;
  },
  ModelSelectorDropdownInput: ({ value, onValueChange, autoFocus }: { value?: string; onValueChange?: (value: string) => void; autoFocus?: boolean }) => (
    <input aria-label="Search folders and machines" value={value} autoFocus={autoFocus} onChange={(event) => onValueChange?.(event.target.value)} />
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
  ModelSelectorDropdownItem: ({ children, onSelect, value, "aria-describedby": describedBy, ...props }: Omit<ComponentPropsWithoutRef<"div">, "onSelect"> & { onSelect?: () => void; value?: string }) => {
    // Everything but showCheckIcon, which is no DOM attribute.
    const rest = Object.fromEntries(Object.entries(props).filter(([name]) => name !== "showCheckIcon"));
    return <div role="option" aria-selected={false} data-value={value} aria-describedby={describedBy} {...rest} onClick={onSelect}>{children}</div>;
  },
}));

vi.mock("@/components/blocks/user/settings", () => ({
  UserSettingsDialog: ({ section, onOpenChange }: { section: string; onOpenChange: (open: boolean) => void }) => (
    <div role="dialog" aria-label={`Settings: ${section}`}><button type="button" onClick={() => onOpenChange(false)}>Close settings</button></div>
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

  test("names the folder and its machine, and the whole path in the accessible name", () => {
    render(<WorkingDirectorySelector profiles={folderProfiles} profileId="profile_1" pathId="new-app" onChange={vi.fn()} />);
    expect(screen.getByRole("button", { name: "acme / new-app on Default profile" })).toBe(screen.getByTitle("acme / new-app on Default profile"));
  });

  test("a folder's repositories are rows, with one more for all of them", () => {
    const onChange = vi.fn();
    render(<WorkingDirectorySelector profiles={folderProfiles} profileId="profile_1" pathId="new-app" onChange={onChange} />);

    fireEvent.click(screen.getByRole("option", { name: /All 2 repositories/ }));
    expect(onChange).toHaveBeenLastCalledWith("profile_1", "acme");
    fireEvent.click(screen.getByRole("option", { name: /old-app/ }));
    expect(onChange).toHaveBeenLastCalledWith("profile_1", "old-app");
    expect(screen.queryByRole("menuitemradio")).toBeNull();
  });

  test("search finds a folder by its path and machine, and a word that is nowhere finds none", () => {
    render(<WorkingDirectorySelector profiles={folderProfiles} profileId="profile_1" pathId="new-app" onChange={vi.fn()} />);
    const search = (value: string) => fireEvent.change(screen.getByLabelText("Search folders and machines"), { target: { value } });
    search("default code old");
    expect(screen.getAllByRole("option").map((row) => row.dataset.value)).toEqual(["profile_1:old-app"]);
    search("old zzz");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getAllByRole("option")).toHaveLength(3);
  });

  test("a worktree of a repo reads folder / repo / worktree", () => {
    const profiles = [{
      ...folderProfiles[0],
      paths: [...folderProfiles[0].paths, { id: "wt", path: "/code/acme/new-app-worktrees/feat-x", label: "feat/x", kind: "worktree" as const, parentPathId: "new-app" }],
    }];
    const onChange = vi.fn();
    render(<WorkingDirectorySelector profiles={profiles} profileId="profile_1" pathId="wt" onChange={onChange} />);
    expect(screen.getByTitle("acme / new-app / feat/x on Default profile").textContent).toContain("new-app");
    // Its repository is the checked row. Picking that again keeps the worktree.
    const row = screen.getByRole("option", { name: /new-app\s*selected/ });
    expect(row.hasAttribute("data-checked")).toBe(true);
    fireEvent.click(row);
    expect(onChange).not.toHaveBeenCalled();
  });

  test("opening the menu focuses search, so typing and arrows work at once", () => {
    vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    try {
      render(<WorkingDirectorySelector profiles={folderProfiles} profileId="profile_1" pathId="acme" onChange={vi.fn()} />);
      expect(document.activeElement).toBe(screen.getByLabelText("Search folders and machines"));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("picking a row does not pop the profile card when focus returns to the trigger", () => {
    vi.useFakeTimers();
    try {
      render(<WorkingDirectorySelector profiles={folderProfiles} profileId="profile_1" pathId="acme" onChange={vi.fn()} />);
      const trigger = screen.getByTitle("acme on Default profile");
      fireEvent.click(screen.getByRole("option", { name: /old-app/ }));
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
    const trigger = screen.getByTitle("acme on Default profile");
    // A composer near the bottom of the window: more room above.
    trigger.getBoundingClientRect = () => ({ top: window.innerHeight - 40, bottom: window.innerHeight - 10 }) as DOMRect;
    act(() => modelSelectorRoot.onOpenChange?.(true));
    expect(modelSelectorContent.side).toBe("top");
    trigger.getBoundingClientRect = () => ({ top: 10, bottom: 40 }) as DOMRect;
    act(() => modelSelectorRoot.onOpenChange?.(false));
    act(() => modelSelectorRoot.onOpenChange?.(true));
    expect(modelSelectorContent.side).toBe("bottom");
  });

  test("a pointer resting on the trigger through a pick does not pop the card; moving away and back does", () => {
    vi.useFakeTimers();
    try {
      render(<WorkingDirectorySelector profiles={folderProfiles} profileId="profile_1" pathId="acme" onChange={vi.fn()} />);
      const trigger = screen.getByTitle("acme on Default profile");
      fireEvent.click(screen.getByRole("option", { name: /old-app/ }));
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

    const trigger = screen.getByTitle("project on Default profile");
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
    expect(within(screen.getByTitle(`${label} on Default profile`)).getByText(label)).toBeDefined();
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

    const trigger = screen.getByTitle("project on Default profile");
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

    const trigger = screen.getByTitle("project on Default profile");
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

    const trigger = screen.getByTitle("project on Default profile");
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

    const trigger = screen.getByTitle("project on Default profile");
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

    const trigger = screen.getByTitle("project on Default profile");
    expect(trigger.textContent).toContain("project");
  });

  // Closest is the locked-trigger test above; counts are read only when the menu opens, so this one opens it (OS-2672).
  test("reads running threads once per open, and says how loaded the selected environment is", async () => {
    const spare = (state: object) => ({ projectName: "Alpha", projectAlias: "OS", environments: [{ _id: "env_2", name: "Spare", mode: "shared", scope: "user", isOnline: true, request: null, ...state }] });
    offered.value = spare({});
    readLoads.mockResolvedValue([{ _id: "env_1", isOnline: true, running: 3 }, { _id: "env_2", isOnline: true, running: 0 }]);
    // This member's worker is down; the machine and its other threads are not.
    const profile = { ...singleOptionProfiles[0], isOnline: false, environmentId: "env_1" as Id<"environments">, environment: { name: "Box", mode: "shared" as const, isOnline: true, loadLevel: "busy" as const } };
    const selector = () => <WorkingDirectorySelector projectId={"project_1" as Id<"projects">} profiles={[profile]} profileId="profile_1" pathId="path_1" onChange={vi.fn()} />;
    const view = render(selector());
    expect(screen.getByRole("button", { name: "project on Box (busy)" })).toBeDefined();
    expect(readLoads).not.toHaveBeenCalled();
    await act(async () => modelSelectorRoot.onOpenChange?.(true));
    expect(readLoads.mock.calls).toEqual([[{ projectId: "project_1" }]]);
    expect(screen.getByRole("option", { name: /project/, description: "Busy · 3 running" })).toBeTruthy();
    // For screen readers only: an unmeasured or calm machine says nothing on its row.
    expect(screen.getByText("Not measured · 0 running").hidden).toBe(true);
    // The level is live and the count isn't, so a first sample shows at once (CR UX fixes round 1 #2).
    offered.value = spare({ loadLevel: "calm" });
    view.rerender(selector());
    expect(screen.getByText("0 running").hidden).toBe(true);
    offered.value = spare({ isOnline: false });
    view.rerender(selector());
    expect(screen.queryByText(/0 running/)).toBeNull();
    offered.value = undefined;
    // A machine that hasn't measured yet has its card too.
    cleanup();
    render(<WorkingDirectorySelector projectId={"project_1" as Id<"projects">} profiles={[{ ...profile, environment: { ...profile.environment, loadLevel: undefined } }]} profileId="profile_1" pathId="path_1" onChange={vi.fn()} />);
    fireEvent.pointerEnter(screen.getByRole("button", { name: "project on Box" }));
    expect(await screen.findByText(/^Not measured yet/)).toBeDefined();
  });

  test("drops the machine in a narrow composer bar (OS-2144)", () => {
    render(
      <WorkingDirectorySelector
        profiles={singleOptionProfiles}
        profileId="profile_1"
        pathId="path_1"
        onChange={vi.fn()}
        disabled
      />
    );

    const trigger = screen.getByTitle("project on Default profile");
    const machine = trigger.querySelector('[data-slot="working-directory-machine"]');
    expect(machine?.textContent).toContain("Default profile");
    expect(machine?.className).toContain("@max-lg/composer-bar:hidden");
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

    const trigger = screen.getByTitle("project on Default profile");
    expect(trigger.textContent).toContain("project");
  });

  test("Manage machines closes the menu and opens Settings → Environments; a locked thread can't", async () => {
    render(<WorkingDirectorySelector profiles={singleOptionProfiles} profileId="profile_1" pathId="path_1" onChange={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /options/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Manage machines" }));
    expect(await screen.findByRole("dialog", { name: "Settings: environments" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  const machine = (name: string, isOnline: boolean, paths = [{ id: "workspace", path: "/workspace", label: "workspace" }]) =>
    ({ _id: `profile_${name}` as Id<"cliProfiles">, name, isOnline, paths });

  test("folders of offline machines wait under a count, open when the selected one is offline, and turn up in search (OS-3341)", () => {
    const profiles = [machine("air", false), machine("box", true)];
    const onChange = vi.fn();
    render(<WorkingDirectorySelector profiles={profiles} profileId="profile_box" pathId="workspace" onChange={onChange} />);
    const names = () => screen.getAllByRole("option").map((row) => row.dataset.value);
    expect(names()).toEqual(["profile_box:workspace", "offline"]);
    const offline = screen.getByRole("option", { name: /^Offline \(1\)\s*collapsed$/ });
    fireEvent.click(offline);
    expect(names()).toEqual(["profile_box:workspace", "offline", "profile_air:workspace"]);
    expect(screen.getByRole("option", { name: /^Offline \(1\)\s*expanded$/ })).toBe(offline);
    fireEvent.click(offline);
    fireEvent.change(screen.getByLabelText("Search folders and machines"), { target: { value: "air" } });
    expect(names()).toEqual(["profile_air:workspace"]);
    fireEvent.click(screen.getByRole("option", { name: /workspace/ }));
    expect(onChange).toHaveBeenCalledWith("profile_air", "workspace");

    cleanup();
    render(<WorkingDirectorySelector profiles={profiles} profileId="profile_air" pathId="workspace" onChange={vi.fn()} />);
    expect(names()).toEqual(["profile_box:workspace", "offline", "profile_air:workspace"]);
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

  test("an environment's profile reads as the environment on its row and trigger, even with the selector locked (CR #9, #11)", () => {
    render(<WorkingDirectorySelector profiles={[environmentProfile]} profileId="profile_env" pathId="env_path" onChange={vi.fn()} projectId={projectId} disabled />);

    expect(screen.getByRole("button", { name: "os on devbox" })).toBeDefined();
    expect(screen.queryByText("shared")).toBeNull();
    expect(screen.queryByText("Alpha")).toBeNull();
    expect(screen.queryByText(/Not set up in/)).toBeNull();
  });

  test("Set up from its row submits the popup and selects the new working directory once it registers", async () => {
    offered.value = { projectName: "Alpha", environments: [environment] };
    const onChange = vi.fn();
    const view = render(<WorkingDirectorySelector profiles={singleOptionProfiles} profileId="profile_1" pathId="path_1" onChange={onChange} projectId={projectId} />);

    expect(screen.queryByText(/Not set up in/)).toBeNull();
    fireEvent.click(screen.getByText("Set up"));
    const folder = await screen.findByLabelText("Workspace folder");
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
    expect(screen.getByText("Team machines")).toBeDefined();
    await act(async () => { fireEvent.click(screen.getByText("Build box")); });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(createTeamSetupMock).toHaveBeenCalledWith({ environmentId: "env_team", projectId: "project_1" });
    expect(screen.queryByLabelText("Workspace folder")).toBeNull();

    offered.value = { projectName: "Alpha", environments: [] };
    const teamProfile = { ...environmentProfile, _id: "profile_team" as Id<"cliProfiles">, environmentId: "env_team" as Id<"environments">, environment: { name: "Build box", mode: "isolated" as const } };
    view.rerender(<WorkingDirectorySelector profiles={[...singleOptionProfiles, teamProfile]} profileId="profile_1" pathId="path_1" onChange={onChange} projectId={projectId} />);
    expect(onChange).toHaveBeenCalledWith("profile_team", "env_path");
  });

  // New case: the two tests above register a folder whose repositories never arrive.
  test.each([
    ["one repository", ["api"], "api"],
    ["several, which leaves the choice open", ["api", "web"], ""],
  ])("a new Space selects %s once they are reported, unless another folder was picked meanwhile (OS-3393)", async (_case, repos, pathId) => {
    const team = { ...environment, _id: "env_team" as Id<"environments">, name: "Build box", mode: "isolated", scope: "team" as const };
    const space = (...labels: string[]) => ({
      ...environmentProfile, _id: "profile_team" as Id<"cliProfiles">, environmentId: team._id, environment: { name: "Build box", mode: "isolated" as const, scope: "team" as const },
      paths: [...environmentProfile.paths, ...labels.map((label) => ({ id: label, path: `/home/me/convoy/os/${label}`, label, kind: "repo" as const, parentPathId: "env_path" }))],
    });
    for (const picksAnother of [false, true]) {
      offered.value = { projectName: "Alpha", environments: [team] };
      const onChange = vi.fn();
      const element = (profiles: WorkingDirectorySelectorProfile[], profileId = "profile_1", selected = "path_1") => (
        // Inline, as some composers pass it: a new function each render must not select again.
        <WorkingDirectorySelector profiles={[...singleOptionProfiles, ...profiles]} profileId={profileId} pathId={selected} onChange={(...picked) => onChange(...picked)} projectId={projectId} />
      );
      const view = render(element([]));
      await act(async () => { fireEvent.click(screen.getByText("Build box")); });
      offered.value = { projectName: "Alpha", environments: [] };
      view.rerender(element([space()]));
      view.rerender(element([space()], "profile_team", "env_path"));
      expect(onChange.mock.calls).toEqual([["profile_team", "env_path"]]);
      if (picksAnother) fireEvent.click(screen.getByText("project"));
      onChange.mockClear();
      view.rerender(element([space(...repos)], ...(picksAnother ? ["profile_1", "path_1"] as const : ["profile_team", "env_path"] as const)));
      expect(onChange.mock.calls).toEqual(picksAnother ? [] : [["profile_team", pathId]]);
      cleanup();
    }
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
      const dialog = screen.getByRole("dialog", { name: "Space on CI runner" });
      expect(dialog.getAttribute("data-slot")).toBe(slot);
      expect(screen.getByText("Preparing your space…")).toBeTruthy();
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
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("project on Default profile"));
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

  // A Space's folder is named by its profile key, so its row and the search use its team and machine.
  test("a Space's folder sits under Team machines and is found by team", () => {
    const space = { ...environmentProfile, environment: { name: "Build box", mode: "isolated" as const, scope: "team" as const } };
    render(<WorkingDirectorySelector profiles={[space, ...singleOptionProfiles]} profileId="profile_1" pathId="path_1" onChange={vi.fn()} projectId={projectId} />);
    expect(screen.getByText("Team machines")).toBeDefined();
    fireEvent.change(screen.getByLabelText("Search folders and machines"), { target: { value: "team" } });
    expect(screen.getAllByRole("option").map((row) => row.dataset.value)).toEqual(["profile_env:env_path"]);
    // Named after its repository to screen readers too, not after the folder, which is its profile key.
    cleanup();
    const paths = [{ ...space.paths[0], gitRemoteUrl: "https://github.com/acme/ml-models.git" }];
    render(<WorkingDirectorySelector profiles={[{ ...space, paths }]} profileId="profile_env" pathId="env_path" onChange={vi.fn()} projectId={projectId} />);
    expect(screen.getByRole("button", { name: "ml-models on Build box" }).textContent).toContain("ml-models");
  });

  test("a setup that failed no longer switches the composer when that machine registers later (CR #12)", async () => {
    offered.value = { projectName: "Alpha", environments: [environment] };
    const onChange = vi.fn();
    const view = render(<WorkingDirectorySelector profiles={singleOptionProfiles} profileId="profile_1" pathId="path_1" onChange={onChange} projectId={projectId} />);
    fireEvent.click(screen.getByText("Set up"));
    const folder = await screen.findByLabelText("Workspace folder");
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
    const folder = await screen.findByLabelText("Workspace folder");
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

  test("a setup's state is on its one-line row; a failed row opens the popup with its error, Retry and Discard (OS-2298)", async () => {
    offered.value = { projectName: "Alpha", environments: [
      { ...environment, isOnline: false, request: { _id: "r1", status: "pending", profileKey: "os", folder: "~/convoy/os" } },
      { ...environment, _id: "env_2", name: "laptop", request: { _id: "r2", status: "failed", error: "git clone failed", profileKey: "lap", folder: "/srv/lap" } },
    ] };
    render(<WorkingDirectorySelector profiles={singleOptionProfiles} profileId="profile_1" pathId="path_1" onChange={vi.fn()} projectId={projectId} />);

    // Offline, but its setup is under way, so it isn't folded away.
    expect(screen.getByRole("option", { name: /devbox.*Waiting/ })).toBeDefined();
    expect(screen.getByRole("option", { name: /laptop.*Setup failed/ })).toBeDefined();
    expect(screen.queryByText("git clone failed")).toBeNull();
    fireEvent.click(screen.getByText("laptop"));
    expect(((await screen.findByLabelText("Workspace folder")) as HTMLInputElement).value).toBe("/srv/lap");
    expect(screen.getByRole("alert").textContent).toContain("git clone failed");
    expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Discard setup" })); });
    expect(removeSetupMock).toHaveBeenLastCalledWith({ requestId: "r2" });
  });

  test("a pending row opens its state, where Cancel stops it with an Undo toast that sets it up again (UX rounds 1, 2)", async () => {
    // A clone, so Undo shows it resends the URL too (OS-2299).
    offered.value = { projectName: "Alpha", environments: [{ ...environment, request: { _id: "r1", status: "pending", profileKey: "os", folder: "~/convoy/os", cloneUrl: "https://github.com/acme/os.git" } }] };
    render(<WorkingDirectorySelector profiles={singleOptionProfiles} profileId="profile_1" pathId="path_1" onChange={vi.fn()} projectId={projectId} />);
    fireEvent.click(screen.getByText("Setting up…"));
    expect(screen.getByRole("dialog", { name: "Setup on devbox" })).toBeDefined();
    expect(removeSetupMock).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Cancel" })); });
    expect(removeSetupMock).toHaveBeenCalledWith({ requestId: "r1" });
    const [message, options] = vi.mocked(toast.message).mock.calls.at(-1)! as [string, { action: { label: string; onClick: () => void } }];
    expect(message).toBe("Canceled setup on devbox");
    expect(options.action.label).toBe("Undo");
    options.action.onClick();
    expect(createSetupMock).toHaveBeenCalledWith({ environmentId: "env_1", projectId: "project_1", folder: "~/convoy/os", profileKey: "os", cloneUrl: "https://github.com/acme/os.git" });
  });

  // The team test above retries at once; a personal setup has values to correct first.
  test("a personal setup that fails while its state is open says so, and Retry opens the filled-in form", async () => {
    const offer = (state: object) => { offered.value = { projectName: "Alpha", environments: [{ ...environment, request: { _id: "r1", profileKey: "os", folder: "/srv/os", ...state } }] }; };
    offer({ status: "pending" });
    const view = render(selector());
    fireEvent.click(screen.getByText("Setting up…"));
    offer({ status: "failed", error: "Disk full" });
    view.rerender(selector());
    expect(within(screen.getByRole("dialog", { name: "Setup on devbox" })).getByText("Disk full")).toBeDefined();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry" })); });
    expect(((await screen.findByLabelText("Workspace folder")) as HTMLInputElement).value).toBe("/srv/os");
    expect(createSetupMock).not.toHaveBeenCalled();
  });

  test("closing the Set up popup returns focus to the working-directory trigger (UX round 1)", async () => {
    offered.value = { projectName: "Alpha", environments: [environment] };
    render(<WorkingDirectorySelector profiles={singleOptionProfiles} profileId="profile_1" pathId="path_1" onChange={vi.fn()} projectId={projectId} />);
    fireEvent.click(screen.getByText("Set up"));
    await screen.findByLabelText("Workspace folder");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Cancel" })); });
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("project on Default profile"));
  });

  test("a personal profile omits its isolation mode from its row and search", () => {
    render(<WorkingDirectorySelector profiles={[environmentProfile]} profileId="profile_env" pathId="env_path" onChange={vi.fn()} projectId={projectId} />);
    expect(screen.queryByText(/^shared$/i)).toBeNull();
    fireEvent.change(screen.getByLabelText("Search folders and machines"), { target: { value: "shared" } });
    expect(screen.queryAllByRole("option")).toHaveLength(0);
  });

  test("the trigger's profile card stays closed over the Set up popup and when focus returns from it (UX round 2)", async () => {
    offered.value = { projectName: "Alpha", environments: [environment] };
    render(<WorkingDirectorySelector profiles={singleOptionProfiles} profileId="profile_1" pathId="path_1" onChange={vi.fn()} projectId={projectId} />);
    const trigger = screen.getByRole("button", { name: "project on Default profile" });
    fireEvent.click(screen.getByText("Set up"));
    await screen.findByLabelText("Workspace folder");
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
    const folder = await screen.findByLabelText("Workspace folder");
    await vi.waitFor(() => expect((folder as HTMLInputElement).value).toBe("~/convoy/os"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Set up" })); });

    const pending = { ...environment, request: { _id: "r1", status: "pending", profileKey: "os", folder: "~/convoy/os" } };
    offered.value = { projectName: "Alpha", environments: [pending] };
    rerender();
    fireEvent.click(screen.getByText("Setting up…"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Cancel" })); });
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

  // The menu tests above always have a folder to pick, so they pass no onSetUp.
  test("with nothing to pick the button asks for setup, but this computer keeps its menu (OS-3404)", () => {
    const onSetUp = vi.fn();
    const element = () => <WorkingDirectorySelector profiles={[]} profileId="" pathId="" onChange={vi.fn()} projectId={projectId} onSetUp={onSetUp} />;
    offered.value = { projectName: "Alpha", environments: [{ ...mac, managed: undefined }] };
    const view = render(element());
    expect(screen.getByRole("button", { name: "Select working directory" }).getAttribute("aria-haspopup")).toBe("dialog");
    act(() => modelSelectorRoot.onOpenChange?.(true));
    expect(onSetUp).toHaveBeenCalledTimes(1);

    offered.value = { projectName: "Alpha", environments: [mac] };
    view.rerender(element());
    expect(screen.getByRole("button", { name: "Set up mac" }).hasAttribute("aria-haspopup")).toBe(false);
    act(() => modelSelectorRoot.onOpenChange?.(true));
    expect(onSetUp).toHaveBeenCalledTimes(1);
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

  // New case: the test below has a folder selected; here only the machine is.
  test("a computer to set up doesn't take over a team machine that needs a repository (OS-3393)", async () => {
    const team: WorkingDirectorySelectorProfile = {
      ...macProfile, _id: "profile_team" as Id<"cliProfiles">, environmentId: "env_team" as Id<"environments">, environment: { name: "Build box", mode: "isolated", scope: "team" },
      paths: [{ id: "acme", path: "/acme", label: "acme" }, ...["api", "web"].map((label) => ({ id: label, path: `/acme/${label}`, label, kind: "repo" as const, parentPathId: "acme" }))],
    };
    const { update, hold } = mount([mac], [team]);
    update([mac], { profileId: "profile_team", pathId: "" });
    expect(screen.getByRole("button", { name: "Choose a repository on Build box" })).toBeDefined();
    expect(await hold()).toBe(false);
  });

  test("a selected directory sends as before, whatever computers are offered", async () => {
    const { update, hold } = mount([mac], singleOptionProfiles);
    update([mac], { profileId: "profile_1", pathId: "path_1" });
    expect(screen.getByRole("button", { name: "project on Default profile" })).toBeDefined();
    expect(await hold()).toBe(false);
  });
});
