/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ConnectorsSection } from "./connectors-section";
import { MobileNavBarProvider, useMobileNavBarState } from "@/components/blocks/mobile/mobile-nav-context";

const { save, settings, github, mine, list } = vi.hoisted(() => ({
  save: vi.fn(),
  settings: vi.fn(),
  github: vi.fn(),
  mine: vi.fn(),
  list: vi.fn(() => Promise.resolve({ repositories: [], nextCursor: null, installationIds: [77, 88] })),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({}), usePathname: () => "/o/acme/OS/settings/integrations" }));
const section = () => <ConnectorsSection projectId={"project" as never} organizationSlug="acme" projectAlias="OS" />;
beforeEach(() => {
  window.history.replaceState(null, "", "/o/acme/OS/settings/integrations");
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  Element.prototype.scrollIntoView = vi.fn();
});
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  const { api } = await import("@/convex/_generated/api");
  const name = (fn: Parameters<typeof getFunctionName>[0]) => getFunctionName(fn);
  return {
    useMutation: () => save,
    useAction: (fn: Parameters<typeof getFunctionName>[0]) => (name(fn) === name(api.integrations.github.setup.listSetupRepositories) ? list : save),
    useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) =>
      name(fn) === name(api.integrations.github.core.get)
        ? github(args)
        : name(fn) === name(api.integrations.github.accounts.listMine)
          ? mine()
          : settings(fn, args),
  };
});
beforeEach(() => {
  github.mockReturnValue(null);
  mine.mockReturnValue({ organizations: [] });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("the submitted grant stays fixed until save finishes", async () => {
  settings.mockReturnValue({ accounts: [], sites: { oauth: [{ id: "south", name: "South" }], apiKey: [] } });
  const pending = Promise.withResolvers<string>();
  save.mockReturnValue(pending.promise);
  const { rerender } = render(<ConnectorsSection projectId={null} organizationSlug="acme" projectAlias="OS" />);
  expect(screen.getByRole("status", { name: "Loading connections" })).toBeTruthy();
  expect(settings).toHaveBeenLastCalledWith(expect.anything(), "skip");
  rerender(section());
  const empty = within(screen.getByRole("region", { name: "No project connections yet" }));
  expect(empty.getByRole("button", { name: /GitHub/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Reference/ }));
  expect(screen.getByRole("dialog", { name: "Connect Reference" })).toBeTruthy();
  fireEvent.click(screen.getByText("Cancel"));
  fireEvent.click(screen.getByText("Add connection"));
  fireEvent.click(screen.getByText("Testing"));
  expect(within(screen.getByRole("dialog")).queryByText("GitHub")).toBeNull();
  fireEvent.change(screen.getByPlaceholderText("Search services…"), { target: { value: "Reference" } });
  fireEvent.click(within(screen.getByRole("dialog")).getByText("Reference"));
  fireEvent.click(screen.getByLabelText("Back to services"));
  fireEvent.click(within(screen.getByRole("dialog")).getByText("Reference"));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Team" } });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByText("Save connection"));
  expect(save).toHaveBeenCalledOnce();
  for (const role of ["textbox", "radio", "checkbox"]) {
    for (const control of screen.getAllByRole(role)) expect.soft(control.matches(":disabled")).toBe(true);
  }
  await act(async () => pending.resolve("new-id"));
  expect(location.search).toBe("?connection=new-id");
  const unavailable = within(screen.getByRole("region", { name: "Connection unavailable" }));
  expect(unavailable.getByRole("button", { name: /Reference/ })).toBeTruthy();
  settings.mockReturnValue({ accounts: [], sites: null });
  rerender(section());
  expect(screen.queryByRole("button", { name: /Reference/ })).toBeNull();
  expect(screen.getByRole("button", { name: /GitHub/ })).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(screen.getByText("Add connection"));
  expect(screen.getByPlaceholderText("Search services…")).toBeTruthy();
});

test("only supported permissions appear and a native result disappears on revocation", async () => {
  const account = { connectionId: "id", provider: "reference", name: "Team", kind: "oauth", resources: ["north"] };
  const show = (native: boolean | null, agent: boolean | null) =>
    settings.mockReturnValue({ accounts: [{ ...account, native, agent }], sites: { oauth: [{ id: "north", name: "North" }], apiKey: [] } });
  show(true, null);
  const { rerender } = render(section());
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Team" } });
  fireEvent.click(screen.getByText("Team"));
  expect(location.search).toBe("?connection=id&q=Team");
  expect(screen.queryByText("Agent tools")).toBeNull();
  expect(screen.queryByLabelText(/Switch connection/)).toBeNull();
  expect(screen.queryByText("Agent reads")).toBeNull();
  save.mockResolvedValue({ count: 12 });
  fireEvent.click(screen.getByText("View North"));
  await screen.findByText("North: 12");
  show(false, null);
  rerender(section());
  expect(screen.queryByText("North: 12")).toBeNull();
  show(true, false);
  rerender(section());
  expect(screen.queryByText(/Automation/)).toBeNull();
  fireEvent.mouseDown(screen.getByText("Agent tools"), { button: 0 });
  fireEvent.click(screen.getByText("Agent reads"));
  expect(save).toHaveBeenLastCalledWith({ projectId: "project", connectionId: "id", capability: "agent", enabled: true });
  show(null, true);
  rerender(section());
  fireEvent.mouseDown(screen.getByText("Sites"), { button: 0 });
  expect(screen.queryByText("Native viewing")).toBeNull();
  expect(screen.queryByText("North: 12")).toBeNull();
  fireEvent.click(screen.getByText("Connections"));
  expect(screen.getByDisplayValue("Team")).toBeTruthy();
  settings.mockReturnValue({
    accounts: [
      { ...account, native: true, agent: true },
      { ...account, connectionId: "second", name: "Other", native: false, agent: false },
    ],
    sites: { oauth: [], apiKey: [] },
  });
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  function NavProbe() {
    return useMobileNavBarState().hiddenCount ? null : <div>Floating navigation</div>;
  }
  rerender(
    <MobileNavBarProvider>
      {section()}
      <NavProbe />
    </MobileNavBarProvider>
  );
  fireEvent.click(screen.getByText("Team"));
  fireEvent.mouseDown(screen.getByText("Agent tools"), { button: 0 });
  fireEvent.click(screen.getByLabelText("Switch connection: Team"));
  await screen.findByText("Other");
  expect(screen.queryByText("Floating navigation")).toBeNull();
  fireEvent.click(screen.getByText("Other"));
  expect(location.search).toBe("?connection=second&tab=agent&q=Team");
  expect(screen.getByText("Floating navigation")).toBeTruthy();
  fireEvent.mouseDown(screen.getByText("Sites"), { button: 0 });
  fireEvent.click(screen.getByText("Choose sites"));
  expect(screen.getByRole("dialog").getAttribute("data-vaul-drawer-direction")).toBe("bottom");
  fireEvent.click(screen.getByText("Cancel"));
  fireEvent.click(screen.getByText("Connections"));
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "missing" } });
  const noMatches = within(screen.getByRole("region", { name: "No matching connections" }));
  expect(noMatches.getByText("Clear filters")).toBeTruthy();
  fireEvent.click(noMatches.getByRole("button", { name: /Reference/ }));
  expect(screen.getByRole("dialog", { name: "Connect Reference" })).toBeTruthy();
  fireEvent.click(screen.getByText("Cancel"));
  expect(screen.getByDisplayValue("missing")).toBeTruthy();
  fireEvent.click(screen.getByText("Add connection"));
  expect(screen.getByRole("dialog").getAttribute("data-vaul-drawer-direction")).toBe("bottom");
  expect(screen.queryByText("Floating navigation")).toBeNull();
  fireEvent.click(within(screen.getByRole("dialog")).getByText("Reference"));
  expect(screen.getByRole("dialog", { name: "Connect Reference" }).getAttribute("data-vaul-drawer-direction")).toBe("bottom");
});

const link = (id: number, installationId: number, owner: string, name: string, status = "active", sync = {}) => ({
  repositoryLinkId: `link_${id}`,
  repositoryId: `repo_${id}`,
  status,
  installationId,
  accountLogin: owner,
  connectedAt: 1,
  deleteAfter: status === "active" ? undefined : 2,
  repository: { providerRepositoryId: id, owner, name, isPrivate: false, htmlUrl: "", syncStatus: "synced", lastSuccessAt: 1, ...sync },
});
const githubStatus = (setup: unknown = null) => ({
  configured: true,
  installUrl: "https://github.com/apps/convoy/installations/new",
  canManage: true,
  connections: [link(1, 77, "acme", "web"), link(2, 77, "acme", "api"), link(3, 88, "convoy-labs", "cli"), link(4, 99, "gone", "old", "disconnected")],
  setup,
});

test("each GitHub installation is its own row and detail, isolated from the others", async () => {
  settings.mockReturnValue({ accounts: [], sites: null });
  github.mockReturnValue(githubStatus());
  save.mockReset().mockResolvedValue(null);
  const { rerender } = render(section());
  expect(screen.queryByRole("region", { name: "No project connections yet" })).toBeNull();
  expect(screen.queryByText("Manage GitHub repositories")).toBeNull();
  expect(screen.getByText("2 repositories")).toBeTruthy();
  expect(screen.getByText("Disconnected")).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "gone/old" } });
  expect(screen.getByText("gone")).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "cli" } });
  expect(screen.queryByText("acme")).toBeNull();
  fireEvent.click(screen.getByText("convoy-labs"));
  expect(location.search).toBe("?connection=github-88&q=cli");
  const repositories = () => within(screen.getByRole("list", { name: "Repositories" }));
  expect(repositories().getByText("convoy-labs/cli")).toBeTruthy();
  expect(repositories().queryByText("acme/web")).toBeNull();
  fireEvent.click(screen.getByLabelText("Switch connection: convoy-labs"));
  fireEvent.click(await screen.findByText("acme"));
  expect(location.search).toBe("?connection=github-77&q=cli");
  expect(repositories().queryByText("convoy-labs/cli")).toBeNull();
  fireEvent.pointerDown(screen.getByRole("button", { name: "acme/web actions" }));
  fireEvent.click(await screen.findByText("Disconnect repository"));
  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Disconnect" }));
  expect(save).toHaveBeenCalledExactlyOnceWith({ projectId: "project", repositoryLinkId: "link_1" });
  save.mockReset().mockReturnValue(new Promise(() => {}));
  fireEvent.click(screen.getByRole("button", { name: /Add repositories/ }));
  expect(save).toHaveBeenCalledExactlyOnceWith({ projectId: "project", returnTo: "/o/acme/OS/settings/integrations?connection=github-77&q=cli" });
  fireEvent.click(screen.getByText("Connections"));
  expect(screen.getByDisplayValue("cli")).toBeTruthy();
  window.history.replaceState(null, "", "?connection=github-12");
  rerender(section());
  expect(screen.getByRole("region", { name: "Connection unavailable" })).toBeTruthy();
});

test("a mixed project lists both services, and a returned GitHub setup opens the picker over the directory", async () => {
  settings.mockReturnValue({
    accounts: [{ connectionId: "id", provider: "reference", name: "Team", kind: "oauth", resources: ["north"], native: false, agent: null }],
    sites: { oauth: [], apiKey: [] },
  });
  github.mockReturnValue(githubStatus({ setupId: "setup_1", status: "authorized", expiresAt: 3 }));
  window.history.replaceState(null, "", "?setup=setup_1&q=a");
  render(section());
  expect(github).toHaveBeenLastCalledWith({ projectId: "project", setupId: "setup_1" });
  expect(screen.getByText("Team")).toBeTruthy();
  expect(screen.getByText("acme")).toBeTruthy();
  const picker = within(await screen.findByRole("dialog", { name: "Choose repositories" }));
  expect(await picker.findByRole("checkbox", { name: /acme\/web/ })).toBeTruthy();
  save.mockReset().mockResolvedValue(null);
  fireEvent.click(picker.getByRole("button", { name: "Cancel" }));
  expect(location.search).toBe("?q=a");
  save.mockReset().mockReturnValue(new Promise(() => {}));
  fireEvent.click(screen.getByText("Add connection"));
  fireEvent.click(within(screen.getByRole("dialog")).getByText("GitHub"));
  expect(save).toHaveBeenCalledExactlyOnceWith({ projectId: "project", returnTo: "/o/acme/OS/settings/integrations?q=a" });
});

test("a setup returned to an installation's page edits only that installation, then closes back to it", async () => {
  settings.mockReturnValue({ accounts: [], sites: null });
  github.mockReturnValue(githubStatus({ setupId: "setup_1", status: "authorized", expiresAt: 3 }));
  save.mockReset().mockResolvedValue(null);
  list.mockClear();
  window.history.replaceState(null, "", "?connection=github-88&q=c&setup=setup_1");
  render(section());
  const picker = within(await screen.findByRole("dialog", { name: "Choose repositories" }));
  expect(await picker.findByRole("checkbox", { name: /convoy-labs\/cli/ })).toBeTruthy();
  expect(list).toHaveBeenCalledExactlyOnceWith({ setupId: "setup_1", cursor: undefined, installationId: 88 });
  expect(picker.queryByText(/acme\/web/)).toBeNull();
  fireEvent.click(picker.getByRole("button", { name: "Cancel" }));
  expect(location.search).toBe("?connection=github-88&q=c");
});

test("without the App configured, an installation is Unavailable and keeps only Convoy-side actions", () => {
  settings.mockReturnValue({ accounts: [], sites: null });
  const status = githubStatus();
  github.mockReturnValue({
    ...status,
    configured: false,
    installUrl: null,
    connections: [link(1, 77, "acme", "web", "active", { syncStatus: "error", error: "Sync failed" }), link(2, 77, "acme", "api")],
  });
  mine.mockReturnValue({ organizations: [{ organizationId: "org", organizationSlug: "acme", organizationName: "Acme", account: null }] });
  window.history.replaceState(null, "", "?connection=github-77");
  render(section());
  expect(screen.queryByRole("button", { name: "Sync again" })).toBeNull();
  expect(screen.queryByRole("img", { name: "Connected" })).toBeNull();
  expect(screen.queryByText("Your GitHub account")).toBeNull();
  expect(screen.getByText("Unavailable")).toBeTruthy();
  expect(screen.getByText(/GitHub isn’t set up on this deployment/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Add repositories/ })).toBeNull();
  expect(screen.queryByText("Manage on GitHub")).toBeNull();
  expect(screen.getByRole("button", { name: "acme/web actions" })).toBeTruthy();
});

test("the sync line counts only importing repositories, and a failed first import says so", () => {
  settings.mockReturnValue({ accounts: [], sites: null });
  const status = githubStatus();
  github.mockReturnValue({
    ...status,
    connections: [
      link(1, 77, "acme", "web", "active", { importedCount: 100 }),
      link(2, 77, "acme", "api", "active", { syncStatus: "importing", importedCount: 2, lastSuccessAt: undefined }),
      link(3, 88, "convoy-labs", "cli", "active", { syncStatus: "error", lastSuccessAt: undefined }),
    ],
  });
  window.history.replaceState(null, "", "?connection=github-77");
  const { rerender } = render(section());
  expect(screen.getByText("Importing open pull requests… 2 so far")).toBeTruthy();
  window.history.replaceState(null, "", "?connection=github-88");
  rerender(section());
  expect(screen.getByText("Sync failed before the first import finished")).toBeTruthy();
});
