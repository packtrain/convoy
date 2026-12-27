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

const linearRow = (over = {}) => ({
  connectionId: "eng",
  provider: "linear",
  name: "Engineering issues",
  kind: "oauth",
  resources: ["team_eng"],
  resourceNames: ["Engineering"],
  identity: "acme",
  native: null,
  agent: true,
  operations: ["linear.get_issue"],
  identityId: "w_acme",
  health: "connected",
  options: [{ id: "team_eng", name: "Engineering" }],
  route: { gatewayAccountId: "prod", name: "Production" },
  ...over,
});

test("the reference connector's test service and rows are never shown", async () => {
  const sites = [{ id: "north", name: "North" }];
  const fixture = { provider: "reference", name: "Team", kind: "oauth", resources: ["north"], native: true, agent: true, health: "connected", route: null };
  settings.mockReturnValue({ accounts: [{ ...fixture, connectionId: "id" }], sites: { oauth: sites, apiKey: sites }, gateways: [] });
  const { rerender } = render(<ConnectorsSection projectId={null} organizationSlug="acme" projectAlias="OS" />);
  expect(screen.getByRole("status", { name: "Loading connections" })).toBeTruthy();
  expect(settings).toHaveBeenLastCalledWith(expect.anything(), "skip");
  rerender(section());
  const empty = within(screen.getByRole("region", { name: "No project connections yet" }));
  expect(empty.getByRole("button", { name: /GitHub/ })).toBeTruthy();
  expect(empty.getByRole("button", { name: /Linear/ })).toBeTruthy();
  fireEvent.click(screen.getByText("Add connection"));
  const catalog = within(screen.getByRole("dialog"));
  expect(catalog.getAllByRole("option").map((item) => item.getAttribute("data-value"))).toEqual(["GitHub", "Linear", "Sentry"]);
  expect(catalog.queryByText("Testing")).toBeNull();
  cleanup();
  window.history.replaceState(null, "", "?connection=id");
  render(section());
  expect(screen.getByRole("region", { name: "Connection unavailable" })).toBeTruthy();
});

test("opening, switching and searching connections keeps the search, the tab and a free phone screen", async () => {
  settings.mockReturnValue({ accounts: [linearRow({ connectionId: "id", name: "Team" })], sites: null, gateways: [] });
  // An address from when the list had a filter: it hid this row.
  window.history.replaceState(null, "", "?filter=Native+viewing+on");
  const { rerender } = render(section());
  expect(screen.getByText("Team")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /viewing on|All connections/ })).toBeNull();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Team" } });
  fireEvent.click(screen.getByText("Team"));
  expect(location.search).toBe("?connection=id&q=Team");
  expect(screen.queryByLabelText(/Switch connection/)).toBeNull();
  fireEvent.click(screen.getByText("Connections"));
  expect(screen.getByDisplayValue("Team")).toBeTruthy();
  settings.mockReturnValue({
    accounts: [linearRow({ connectionId: "id", name: "Team" }), linearRow({ connectionId: "second", name: "Other" })],
    sites: null,
    gateways: [],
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
  fireEvent.click(screen.getByText("Connections"));
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "missing" } });
  const noMatches = within(screen.getByRole("region", { name: "No matching connections" }));
  fireEvent.click(noMatches.getByText("Clear search"));
  expect(screen.getByText("Other")).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "missing" } });
  fireEvent.click(screen.getByText("Add connection"));
  expect(screen.getByRole("dialog").getAttribute("data-vaul-drawer-direction")).toBe("bottom");
  expect(screen.queryByText("Floating navigation")).toBeNull();
  fireEvent.click(within(screen.getByRole("dialog")).getByText("Linear"));
  expect(screen.getByRole("dialog", { name: "Connect Linear" }).getAttribute("data-vaul-drawer-direction")).toBe("bottom");
  fireEvent.click(screen.getByText("Close"));
  expect(screen.getByDisplayValue("missing")).toBeTruthy();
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
  const cell = (row: string) => screen.getByRole("link", { name: new RegExp(row) }).textContent;
  expect(cell("acme")).toContain("2 repositories");
  expect(cell("convoy-labs")).toContain("convoy-labs/cli");
  expect(cell("gone")).toContain("0 repositories");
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
    accounts: [
      linearRow({ name: "Team" }),
      // The server sends the ID when it has no name for it.
      linearRow({ connectionId: "unnamed", name: "Unnamed", resources: ["team_old"], resourceNames: ["team_old"] }),
    ],
    sites: null,
  });
  github.mockReturnValue(githubStatus({ setupId: "setup_1", status: "authorized", expiresAt: 3 }));
  window.history.replaceState(null, "", "?setup=setup_1&q=a");
  render(section());
  expect(screen.getByText("Engineering")).toBeTruthy();
  expect(screen.getByText("1 team")).toBeTruthy();
  expect(screen.queryByText("team_old")).toBeNull();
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

// Closest: the returned GitHub setup test. Linear's panel has its own URL state and never picks an installation.
test("a cancelled Linear sign-in keeps its account, and a revoked one is never replaced", async () => {
  const [prod, staging, beta] = ["Production", "Staging", "Beta"].map((name) => ({ gatewayAccountId: name.toLowerCase(), name }));
  const show = (gateways: unknown[]) => settings.mockReturnValue({ accounts: [], sites: null, gateways });
  show([prod, staging, beta]);
  save.mockReset().mockResolvedValue({ gateway: staging, workspace: null });
  window.history.replaceState(null, "", "?service=linear&gateway=staging&setup=setup_1&state=secret");
  const { rerender } = render(section());
  const panel = within(screen.getByRole("dialog", { name: "Connect Linear" }));
  expect(await panel.findByText(/wasn’t finished/)).toBeTruthy();
  expect(save).toHaveBeenCalledExactlyOnceWith({ projectId: "project", setupId: "setup_1", service: "linear", state: "secret" });
  expect(panel.getByRole("combobox", { name: "Connect via" }).textContent).toContain("Staging");
  // Back from Linear's own page restores this one with its state; `pageshow` marks the return.
  save.mockResolvedValue({ url: "#linear" });
  const connect = panel.getByRole<HTMLButtonElement>("button", { name: /Connect Linear/ });
  await act(async () => fireEvent.click(connect));
  expect(connect.disabled).toBe(true);
  fireEvent(window, new Event("pageshow"));
  expect(connect.disabled).toBe(false);
  expect(panel.getByRole("combobox", { name: "Connect via" }).textContent).toContain("Staging");
  show([prod, beta]);
  rerender(section());
  expect(panel.getByRole("combobox", { name: "Connect via" }).textContent).toContain("Choose an account");
  expect(panel.getByRole<HTMLButtonElement>("button", { name: /Connect Linear/ }).disabled).toBe(true);
  show([prod]);
  rerender(section());
  expect(panel.getByRole<HTMLButtonElement>("button", { name: /Connect Linear/ }).disabled).toBe(true);
});

// Closest: the test above, which starts with an account already in the address.
test("Sentry asks which of several accounts to use, and takes the only one without asking", async () => {
  const [prod, staging] = ["Production", "Staging"].map((name) => ({ gatewayAccountId: name.toLowerCase(), name }));
  const show = (gateways: unknown) => settings.mockReturnValue({ accounts: [], sites: null, gateways });
  show([prod, staging]);
  const { unmount } = render(section());
  fireEvent.click(screen.getByText("Add connection"));
  fireEvent.click(within(screen.getByRole("dialog")).getByText("Sentry"));
  expect(location.search).toBe("?service=sentry");
  const connect = () => screen.getByRole<HTMLButtonElement>("button", { name: /Connect Sentry/ });
  expect(connect().disabled).toBe(true);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText(/org:read, event:read/)).toBeTruthy();
  fireEvent.keyDown(screen.getByRole("combobox", { name: "Connect via" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: /Staging/ }));
  save.mockReset().mockResolvedValue({ url: "#sentry" });
  await act(async () => fireEvent.click(connect()));
  expect(save).toHaveBeenCalledExactlyOnceWith({ projectId: "project", gatewayAccountId: "staging", service: "sentry" });
  unmount();
  window.history.replaceState(null, "", "?service=sentry");
  show([prod]);
  const only = render(section());
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.getByText("Composio · Production")).toBeTruthy();
  expect(connect().disabled).toBe(false);
  // Nobody picked it, but the panel showed it: another account never takes its place.
  show([staging]);
  only.rerender(section());
  expect(connect().disabled).toBe(true);
  expect(screen.getByRole("alert")).toBeTruthy();
  only.unmount();
  // Without gateway calls the catalog keeps the native services only.
  window.history.replaceState(null, "", "?");
  show(null);
  render(section());
  fireEvent.click(screen.getByText("Add connection"));
  const catalog = within(screen.getByRole("dialog"));
  expect(catalog.getByText("GitHub")).toBeTruthy();
  expect(catalog.queryByText("Sentry")).toBeNull();
  expect(catalog.queryByText("Linear")).toBeNull();
});

// Closest: the test above, whose sign-in ends in a workspace choice instead of a taken name.
test("a new connection takes a name no other has, and starts with the reads the admin turned on", async () => {
  const gateway = { gatewayAccountId: "prod", name: "Production" };
  settings.mockReturnValue({ accounts: [linearRow({ name: "Other" })], sites: null, gateways: [gateway] });
  github.mockReturnValue(githubStatus());
  save.mockReset().mockResolvedValue({ gateway, workspace: { identity: { id: "w", name: "acme" }, resources: [{ id: "team_eng", name: "Engineering" }] } });
  window.history.replaceState(null, "", "?service=linear&gateway=prod&setup=setup_1&state=secret");
  render(section());
  const panel = within(await screen.findByRole("dialog", { name: "Review access" }));
  expect(panel.getByText(/^OS · /)).toBeTruthy();
  expect(panel.queryByText("Another connection has this name.")).toBeNull();
  fireEvent.change(panel.getByLabelText("Connection name"), { target: { value: "other" } });
  expect(panel.getByText("Another connection has this name.")).toBeTruthy();

  // While the connection is being created, nothing closes the panel or cancels the setup it uses.
  fireEvent.change(panel.getByDisplayValue("other"), { target: { value: "Engineering" } });
  fireEvent.keyDown(panel.getByRole("combobox"), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "Engineering" }));
  for (const read of panel.getAllByRole("switch")) expect(read.getAttribute("aria-checked")).toBe("false");
  // The shortcut follows the single switches: on only while every read is.
  const read = (name: RegExp) => panel.getByRole("switch", { name });
  const on = () => panel.getAllByRole("switch").map((item) => item.getAttribute("aria-checked") === "true");
  fireEvent.click(read(/All tools/));
  expect(on()).toEqual([true, true, true]);
  fireEvent.click(read(/Read an issue/));
  expect(on()).toEqual([false, false, true]);
  fireEvent.click(read(/All tools/));
  fireEvent.click(read(/All tools/));
  expect(on()).toEqual([false, false, false]);
  fireEvent.click(read(/List open issues/));
  const pending = Promise.withResolvers<string>();
  save.mockReset().mockReturnValue(pending.promise);
  fireEvent.click(panel.getByRole("button", { name: "Create connection" }));
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ resourceId: "team_eng", operations: ["linear.list_issues"] }));
  expect(screen.getByRole("dialog", { name: "Review access" })).toBeTruthy();
  for (const role of ["textbox", "switch", "combobox"]) {
    for (const control of panel.getAllByRole(role)) expect.soft(control.matches(":disabled")).toBe(true);
  }
  await act(async () => pending.resolve("new-id"));
  expect(location.search).toBe("?connection=new-id");
});

// Closest: the test above, whose existing connection reaches another workspace.
test("an account that is already connected needs a confirmation, whatever it is called", async () => {
  const gateway = { gatewayAccountId: "prod", name: "Production" };
  settings.mockReturnValue({
    accounts: [
      linearRow({ identity: "Old name" }),
      linearRow({ connectionId: "des", name: "Same name, other workspace", identityId: "w_other" }),
      linearRow({ connectionId: "web", name: "Same ID, other service", provider: "sentry" }),
    ],
    sites: null,
    gateways: [gateway],
  });
  save.mockReset().mockResolvedValue({ gateway, workspace: { identity: { id: "w_acme", name: "acme" }, resources: [{ id: "team_eng", name: "Engineering" }] } });
  window.history.replaceState(null, "", "?service=linear&gateway=prod&setup=setup_1&state=secret");
  render(section());
  const panel = within(await screen.findByRole("dialog", { name: "Review access" }));
  const warning = within(panel.getByRole("alert"));
  expect(warning.getByText("Engineering issues · Composio · Production")).toBeTruthy();
  expect(warning.queryByText(/other workspace|other service/)).toBeNull();
  fireEvent.keyDown(panel.getByRole("combobox"), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "Engineering" }));
  const create = panel.getByRole<HTMLButtonElement>("button", { name: "Create connection" });
  expect(create.disabled).toBe(true);
  fireEvent.click(warning.getByRole("checkbox"));
  expect(create.disabled).toBe(false);
});

// Closest: the two tests above, whose accounts have something to grant.
test("an account with nothing to grant says so", async () => {
  const gateway = { gatewayAccountId: "prod", name: "Production" };
  settings.mockReturnValue({ accounts: [], sites: null, gateways: [gateway] });
  save.mockReset().mockResolvedValue({ gateway, workspace: { identity: { id: "o", name: "acme" }, resources: [] } });
  window.history.replaceState(null, "", "?service=sentry&gateway=prod&setup=setup_1&state=secret");
  render(section());
  const panel = within(await screen.findByRole("dialog", { name: "Review access" }));
  expect(panel.getByRole("alert").textContent).toContain("acme has no Sentry project");
});

// Closest: the cancelled sign-in test, whose return address is complete.
test("an incomplete return offers another sign-in, and Cancel goes back to the page it opened on", async () => {
  const gateway = { gatewayAccountId: "prod", name: "Production" };
  settings.mockReturnValue({ accounts: [linearRow(), linearRow({ connectionId: "des", name: "Design issues" })], sites: null, gateways: [gateway] });
  save.mockReset().mockResolvedValue(null);
  window.history.replaceState(null, "", "?service=linear&gateway=prod&setup=setup_1&state=");
  const { unmount } = render(section());
  expect(screen.getByText(/came back incomplete/)).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /Connect Linear/ }).disabled).toBe(false);
  unmount();
  window.history.replaceState(null, "", "?connection=eng&tab=route&q=eng");
  const from = new URLSearchParams(location.search);
  render(section());
  fireEvent.click(screen.getByLabelText("Switch connection: Engineering issues"));
  fireEvent.click(await screen.findByText("Add another Linear account"));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(Object.fromEntries(new URLSearchParams(location.search))).toEqual(Object.fromEntries(from));
});

// Closest: the switching test near the top, whose connections all work.
test("a blocked Linear connection stays visible, names its account and only allows less access", async () => {
  settings.mockReturnValue({ accounts: [linearRow({ health: "blocked" })], sites: null, gateways: [] });
  window.history.replaceState(null, "", "?connection=eng&tab=agent");
  const { rerender } = render(section());
  expect(screen.getByText(/can’t use Production anymore/)).toBeTruthy();
  // The read that is on can go off; the one that is off can't come on.
  const read = (name: RegExp) => screen.getByRole<HTMLButtonElement>("switch", { name });
  expect(read(/List open issues/).disabled).toBe(true);
  expect(read(/All tools/).disabled).toBe(true);
  save.mockReset().mockResolvedValue(null);
  await act(async () => fireEvent.click(read(/Read an issue/)));
  expect(save).toHaveBeenCalledExactlyOnceWith({
    projectId: "project",
    connectionId: "eng",
    capability: "agent",
    operations: ["linear.get_issue"],
    enabled: false,
  });
  const both = ["linear.get_issue", "linear.list_issues"];
  settings.mockReturnValue({ accounts: [linearRow({ health: "blocked", operations: both })], sites: null, gateways: [] });
  rerender(section());
  save.mockClear();
  await act(async () => fireEvent.click(read(/All tools/)));
  expect(save).toHaveBeenCalledExactlyOnceWith({ projectId: "project", connectionId: "eng", capability: "agent", operations: both, enabled: false });
  settings.mockReturnValue({ accounts: [linearRow({ health: "blocked", agent: false, operations: [] })], sites: null, gateways: [] });
  rerender(section());
  expect(read(/Read an issue/).disabled).toBe(true);
  settings.mockReturnValue({ accounts: [linearRow({ health: "disconnected" })], sites: null, gateways: [] });
  rerender(section());
  expect(screen.getByText(/Production was disconnected/)).toBeTruthy();
  settings.mockReturnValue({ accounts: [linearRow({ health: "off" })], sites: null, gateways: null });
  rerender(section());
  expect(screen.getByText(/Gateway calls are off/)).toBeTruthy();
  fireEvent.pointerDown(screen.getByRole("button", { name: "Connection actions" }));
  fireEvent.click(await screen.findByText("Disconnect"));
  expect(screen.getByText(/remove the sign-in in Composio/)).toBeTruthy();
});

// Closest: the blocked connection above, which can't turn anything on.
test("All tools turns on every listed read in one save, and is on only when all are", async () => {
  settings.mockReturnValue({ accounts: [linearRow()], sites: null, gateways: [] });
  window.history.replaceState(null, "", "?connection=eng&tab=agent");
  const { rerender } = render(section());
  const all = () => screen.getByRole<HTMLButtonElement>("switch", { name: /All tools/ });
  expect(all().getAttribute("aria-checked")).toBe("false");
  save.mockReset().mockResolvedValue(null);
  await act(async () => fireEvent.click(all()));
  const both = ["linear.get_issue", "linear.list_issues"];
  expect(save).toHaveBeenCalledExactlyOnceWith({ projectId: "project", connectionId: "eng", capability: "agent", operations: both, enabled: true });
  settings.mockReturnValue({ accounts: [linearRow({ operations: both })], sites: null, gateways: [] });
  rerender(section());
  expect(all().getAttribute("aria-checked")).toBe("true");
});

// Closest: the All tools test above, on the other tab. This one also has a state where the grant left the list.
test("Refresh reads the teams again, and says when the allowed one is gone", async () => {
  settings.mockReturnValue({ accounts: [linearRow()], sites: null, gateways: [] });
  window.history.replaceState(null, "", "?connection=eng");
  const { rerender } = render(section());
  const refresh = () => screen.getByRole<HTMLButtonElement>("button", { name: "Refresh" });
  let finish = () => {};
  save.mockReset().mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
  fireEvent.click(refresh());
  expect(save).toHaveBeenCalledExactlyOnceWith({ projectId: "project", connectionId: "eng" });
  expect(refresh().disabled).toBe(true);
  await act(async () => finish());
  expect(refresh().disabled).toBe(false);
  expect(screen.queryByRole("alert")).toBeNull();
  // A failure keeps the list and waits for the admin.
  save.mockReset().mockRejectedValue(new Error("down"));
  await act(async () => fireEvent.click(refresh()));
  expect(save).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("radio", { name: "Engineering" })).toBeTruthy();
  expect(refresh().disabled).toBe(false);

  const show = (over: object) => {
    settings.mockReturnValue({ accounts: [linearRow(over)], sites: null, gateways: [] });
    rerender(section());
  };
  show({ options: [{ id: "team_des", name: "Design" }], resourceNames: ["team_eng"] });
  expect(screen.getByRole("alert").textContent).toMatch(/allowed team is no longer in the list/);
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Design" }).checked).toBe(false);
  show({ options: [], resourceNames: ["team_eng"] });
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(screen.queryByRole("radiogroup")).toBeNull();
  const full = Array.from({ length: 100 }, (_, index) => ({ id: `team_${index}`, name: `Team ${index}` }));
  show({ options: [...full, { id: "team_eng", name: "Engineering" }] });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText(/Only the first 100 teams/)).toBeTruthy();
  show({ health: "blocked" });
  expect(refresh().disabled).toBe(true);
});

// Closest: the switching test near the top, which stays on the Agent tools tab.
test("switching between Linear connections stays on the Connection tab", async () => {
  settings.mockReturnValue({ accounts: [linearRow(), linearRow({ connectionId: "des", name: "Design issues" })], sites: null, gateways: [] });
  window.history.replaceState(null, "", "?connection=eng&tab=route");
  const { rerender } = render(section());
  fireEvent.click(screen.getByLabelText("Switch connection: Engineering issues"));
  expect(await screen.findByText("Add another Linear account")).toBeTruthy();
  fireEvent.click(screen.getByText("Design issues"));
  expect(location.search).toBe("?connection=des&tab=route");
  settings.mockReturnValue({ ...settings(), gateways: null });
  rerender(section());
  fireEvent.click(screen.getByLabelText("Switch connection: Design issues"));
  await screen.findByText("Engineering issues");
  expect(screen.queryByText("Add another Linear account")).toBeNull();
});
