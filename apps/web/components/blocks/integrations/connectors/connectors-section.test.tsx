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
test("only Linear and reference connections take a name", async () => {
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
  fireEvent.click(panel.getByRole("switch", { name: /List open issues/ }));
  save.mockReset().mockReturnValue(new Promise(() => undefined));
  fireEvent.click(panel.getByRole("button", { name: "Create connection" }));
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ resourceId: "team_eng", operations: ["linear.list_issues"] }));
  expect(screen.getByRole("dialog", { name: "Review access" })).toBeTruthy();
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
  window.history.replaceState(null, "", "?connection=eng&tab=route&q=eng&filter=Agent+reads+on");
  const from = new URLSearchParams(location.search);
  render(section());
  fireEvent.click(screen.getByLabelText("Switch connection: Engineering issues"));
  fireEvent.click(await screen.findByText("Add another Linear account"));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(Object.fromEntries(new URLSearchParams(location.search))).toEqual(Object.fromEntries(from));
});

// Closest: the reference permissions test, whose connections have no route that can go away.
test("a blocked Linear connection stays visible, names its account and only allows less access", async () => {
  settings.mockReturnValue({ accounts: [linearRow({ health: "blocked" })], sites: null, gateways: [] });
  window.history.replaceState(null, "", "?connection=eng&tab=agent");
  const { rerender } = render(section());
  expect(screen.getByText(/can’t use Production anymore/)).toBeTruthy();
  // The read that is on can go off; the one that is off can't come on.
  const read = (name: RegExp) => screen.getByRole<HTMLButtonElement>("switch", { name });
  expect(read(/List open issues/).disabled).toBe(true);
  save.mockReset().mockResolvedValue(null);
  await act(async () => fireEvent.click(read(/Read an issue/)));
  expect(save).toHaveBeenCalledExactlyOnceWith({
    projectId: "project",
    connectionId: "eng",
    capability: "agent",
    operation: "linear.get_issue",
    enabled: false,
  });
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

// Closest: the reference test that switches connections on its Agent tools tab, which every service has.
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
