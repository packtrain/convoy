/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConnectorsSection } from "./connectors-section";
import { MobileNavBarProvider, useMobileNavBarState } from "@/components/blocks/mobile/mobile-nav-context";

const { save, settings, github, mine, list, remote } = vi.hoisted(() => ({
  /** The actions that ask a gateway. */
  remote: { catalog: vi.fn(), describe: vi.fn(), tools: vi.fn(), allow: vi.fn(), preset: vi.fn(), update: vi.fn() },
  save: vi.fn(),
  settings: vi.fn(),
  github: vi.fn(),
  mine: vi.fn(),
  list: vi.fn(() => Promise.resolve({ repositories: [], nextCursor: null, installationIds: [77, 88] })),
}));
// The second that a confirmation waits is tested with the cards (interaction-request-cards.test.tsx).
vi.mock("../approvals/use-settled", () => ({ useSettled: () => true }));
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
  const { catalog, tools, github: { setup } } = api.integrations;
  const actions = new Map<string, unknown>([
    [name(setup.listSetupRepositories), list],
    [name(catalog.list), remote.catalog],
    [name(catalog.describe), remote.describe],
    [name(tools.list), remote.tools],
    [name(tools.allow), remote.allow],
    [name(tools.preset), remote.preset],
    [name(tools.update), remote.update],
  ]);
  return {
    useMutation: () => save,
    useAction: (fn: Parameters<typeof getFunctionName>[0]) => actions.get(name(fn)) ?? save,
    useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) =>
      name(fn) === name(api.integrations.github.core.get)
        ? github(args)
        : name(fn) === name(api.integrations.github.accounts.listMine)
          ? mine()
          : name(fn) === name(api.integrations.events.usage)
            ? null
            : settings(fn, args),
  };
});
beforeEach(() => {
  github.mockReturnValue(null);
  mine.mockReturnValue({ organizations: [] });
  remote.catalog.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const control = () => screen.getByRole("combobox", { name: "Tools agents can use" });
/** Opens the control above a connection's tools with the keyboard, and gives its options by name. */
function openPresets() {
  fireEvent.keyDown(control(), { key: "ArrowDown" });
  const options = screen.getAllByRole("option");
  const names = options.map((item) => /^(None|Read-only|All tools, ask first|All tools, always allow)?/.exec(item.textContent!)![0]);
  expect(names).toEqual(["None", "Read-only", "All tools, ask first", "All tools, always allow"]);
  return new Map(names.map((name, index) => [name, options[index]!]));
}
/** What the control shows, the line that explains it, what can be picked, and what the first All option says. */
function presets() {
  const says = document.getElementById(control().getAttribute("aria-describedby")!)!.textContent;
  const shown = { shows: control().textContent, says };
  if (control().getAttribute("aria-disabled") === "true") {
    fireEvent.keyDown(control(), { key: "ArrowDown" });
    expect(screen.queryByRole("listbox")).toBeNull();
    return { ...shown, usable: [], all: null };
  }
  const options = openPresets();
  const usable = [...options].filter(([, item]) => item.getAttribute("aria-disabled") !== "true").map(([name]) => name);
  const all = options.get("All tools, ask first")!.textContent!.slice("All tools, ask first".length);
  fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
  return { ...shown, usable, all };
}
async function choosePreset(name: string) {
  const option = openPresets().get(name)!;
  await act(async () => fireEvent.keyDown(option, { key: "Enter" }));
  return within(await screen.findByRole("dialog"));
}
async function pick(name: string) {
  const dialog = await choosePreset(name);
  await act(async () => fireEvent.click(dialog.getByRole("button", { name: /^(Enable|Disable|Use read-only)/ })));
}
/** Picks what a changing tool does, and gives the options that can be picked. */
async function permit(name: string, option?: string) {
  const select = screen.getByRole("combobox", { name });
  fireEvent.keyDown(select, { key: "ArrowDown" });
  const options = screen.getAllByRole("option");
  const usable = options.filter((item) => item.getAttribute("aria-disabled") !== "true").map((item) => item.textContent);
  if (option) await act(async () => fireEvent.keyDown(options.find((item) => item.textContent === option)!, { key: "Enter" }));
  else fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
  return usable;
}
const means = {
  None: "Agents can’t use any tool.",
  "Read-only": "Allow all read-only tools.",
  "All tools, ask first": "Each change needs approval.",
  "All tools, always allow": "Changes run without approval. Tools that can delete ask first, unless you include them.",
  Custom: "Your own mix, from the settings below.",
  Unknown: "The list of tools isn’t there, so you can only turn all of them off.",
};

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
  writes: [],
  always: [],
  identityId: "w_acme",
  health: "connected",
  options: [{ id: "team_eng", name: "Engineering" }],
  route: { gatewayAccountId: "prod", name: "Production" },
  access: null,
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
  const empty = within(screen.getByRole("region", { name: "No workspace connections yet" }));
  expect(empty.getByRole("button", { name: /GitHub/ })).toBeTruthy();
  expect(empty.getByRole("button", { name: /Linear/ })).toBeTruthy();
  fireEvent.click(screen.getByText("Add connection"));
  const catalog = within(screen.getByRole("dialog"));
  expect(catalog.getAllByRole("option").map((item) => item.getAttribute("data-value"))).toEqual(["GitHub github", "Linear linear", "Sentry sentry"]);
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
  expect(screen.queryByRole("region", { name: "No workspace connections yet" })).toBeNull();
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
  // Composio adds a scope to every sign-in by now. The server refuses, and the panel reads again what the sign-in would ask for.
  save.mockReset().mockRejectedValueOnce(new Error("refused"));
  remote.describe.mockReset().mockResolvedValue({ name: "Sentry", signIn: true, readOnly: false, limited: true, tools: 1, allTools: 1, writes: 1, scopes: ["org:read", "event:read", "org:admin"] });
  await act(async () => fireEvent.click(connect()));
  expect(remote.describe).toHaveBeenCalledExactlyOnceWith({ projectId: "project", gatewayAccountId: "production", service: "sentry" });
  expect(screen.getByText(/Composio adds more to it now, so Convoy doesn’t start it: org:admin\./)).toBeTruthy();
  // Nobody picked it, but the panel showed it: another account never takes its place.
  show([staging]);
  only.rerender(section());
  expect(connect().disabled).toBe(true);
  expect(screen.getByText(/can’t use the account shown before/)).toBeTruthy();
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
  save.mockReset().mockResolvedValue({ gateway, access: { readOnly: true }, workspace: { identity: { id: "w", name: "acme" }, resources: [{ id: "team_eng", name: "Engineering" }] } });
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
  save.mockReset().mockResolvedValue({ gateway, access: { readOnly: true }, workspace: { identity: { id: "w_acme", name: "acme" }, resources: [{ id: "team_eng", name: "Engineering" }] } });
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
  save.mockReset().mockResolvedValue({ gateway, access: { readOnly: true }, workspace: { identity: { id: "o", name: "acme" }, resources: [] } });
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
test("an old Connection link opens the gateway details alongside the Linear team and tools tabs", async () => {
  settings.mockReturnValue({ accounts: [linearRow(), linearRow({ connectionId: "des", name: "Design issues" })], sites: null, gateways: [] });
  window.history.replaceState(null, "", "?connection=eng&tab=route");
  const { rerender } = render(section());
  fireEvent.click(screen.getByLabelText("Switch connection: Engineering issues"));
  expect(await screen.findByText("Add another Linear account")).toBeTruthy();
  fireEvent.click(screen.getByText("Design issues"));
  expect(location.search).toBe("?connection=des&tab=route");
  expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Linear team", "Agent tools"]);
  expect(screen.getByText(/Issues pass through Composio/)).toBeTruthy();
  settings.mockReturnValue({ ...settings(), gateways: null });
  rerender(section());
  fireEvent.click(screen.getByLabelText("Switch connection: Design issues"));
  await screen.findByText("Engineering issues");
  expect(screen.queryByText("Add another Linear account")).toBeNull();
});

const service = (slug: string, name: string, over = {}) => ({ slug, name, description: `${name} things`, category: "Planning", keywords: "", signIn: true, ...over });
const notionRow = (over = {}) =>
  linearRow({
    connectionId: "notes",
    provider: "notion",
    service: "Notion",
    name: "Team wiki",
    identity: null,
    identityId: null,
    resources: ["account"],
    resourceNames: ["Whole account"],
    options: [{ id: "account", name: "Whole account" }],
    operations: ["NOTION_GET_PAGE"],
    access: { name: "Notion", version: "v1", scopes: [], readOnly: false },
    ...over,
  });

// Closest: the Sentry test, whose picker has only services made by hand.
test("the picker finds any catalog service by name or category, and its panel warns before the sign-in", async () => {
  const gateway = { gatewayAccountId: "prod", name: "Production" };
  settings.mockReturnValue({ accounts: [], sites: null, gateways: [gateway] });
  const some = { services: [service("typeform", "Typeform", { category: "Files & documents", keywords: "forms surveys" })], complete: false };
  remote.catalog.mockReset().mockImplementationOnce(() => Promise.reject(new Error("down"))).mockResolvedValueOnce(some).mockResolvedValue({ complete: true, services: [
    service("typeform", "Typeform", { category: "Files & documents", keywords: "forms surveys" }),
    service("notion", "Notion", { category: "Files & documents" }),
    service("linear", "Linear"),
    service("hackernews", "Hacker News", { category: "Other", signIn: false }),
  ] });
  render(<ConnectorsSection projectId={"catalog" as never} organizationSlug="acme" projectAlias="OS" />);
  fireEvent.click(screen.getByText("Add connection"));
  const picker = within(screen.getByRole("dialog"));
  const names = () => picker.getAllByRole("option").map((item) => item.querySelector(".font-medium")?.textContent);
  expect(picker.getByRole("status", { name: "Loading services" })).toBeTruthy();
  fireEvent.click(await picker.findByRole("button", { name: "Try again" }));
  // One of two accounts answered: its services show, and the rest can be asked for again.
  await picker.findByText("Typeform");
  expect(names()).toEqual(["GitHub", "Linear", "Sentry", "Typeform"]);
  fireEvent.click(await picker.findByRole("button", { name: "Try again" }));
  await picker.findByText("Notion");
  expect(picker.queryByRole("button", { name: "Try again" })).toBeNull();
  // One entry each: the ones made by hand stay first.
  expect(names()).toEqual(["GitHub", "Linear", "Sentry", "Hacker News", "Notion", "Typeform"]);
  fireEvent.change(picker.getByPlaceholderText("Search services…"), { target: { value: "surveys" } });
  expect(names()).toEqual(["Typeform"]);
  fireEvent.change(picker.getByPlaceholderText("Search services…"), { target: { value: "" } });
  fireEvent.click(picker.getByRole("button", { name: "Files & documents" }));
  expect(names()).toEqual(["Notion", "Typeform"]);

  const plan = Promise.withResolvers<object>();
  remote.describe.mockReset().mockReturnValue(plan.promise);
  fireEvent.click(picker.getByText("Notion"));
  expect(location.search).toBe("?service=notion");
  const connect = () => screen.getByRole<HTMLButtonElement>("button", { name: /Connect Notion/ });
  expect(connect().disabled).toBe(true);
  await act(async () => plan.resolve({ name: "Notion", signIn: true, readOnly: false, tools: 12, allTools: 12, writes: 1, limited: false, scopes: null }));
  expect(screen.getByRole("alert").textContent).toMatch(/read and change data.*read everything this account can.*separate account/);
  expect(screen.getByText("Composio stores your sign-in and may log tool calls.")).toBeTruthy();
  expect(screen.getByText("Connecting leaves all tools off")).toBeTruthy();
  expect(screen.getByText("12 read-only tools").closest("div")?.textContent).toContain("No approval needed");
  expect(screen.getByText("1 tool that changes data").closest("div")?.textContent).toContain("Ask each time by default");
  fireEvent.click(screen.getByRole("button", { name: "Why does this sign-in allow changes?" }));
  expect(await screen.findByText(/Notion has no read-only sign-in/)).toBeTruthy();
  // It has one sign-in, so there is nothing to choose.
  expect(screen.queryByRole("radio")).toBeNull();
  expect(connect().disabled).toBe(false);
  // Read once for the whole session.
  expect(remote.catalog).toHaveBeenCalledTimes(3);
});

// Closest: "a new connection takes a name no other has", which picks a team and reads before it saves.
test("a whole account is saved with every tool off, with or without a sign-in", async () => {
  const gateway = { gatewayAccountId: "prod", name: "Production" };
  settings.mockReturnValue({ accounts: [notionRow({ name: "Hacker News" })], sites: null, gateways: [gateway] });
  remote.catalog.mockResolvedValue({ complete: true, services: [service("hackernews", "Hacker News", { signIn: false })] });
  remote.describe.mockReset().mockResolvedValue({ name: "Hacker News", signIn: false, readOnly: true, tools: 0, allTools: 0, writes: 0, limited: false, scopes: null });
  window.history.replaceState(null, "", "?service=hackernews");
  const panel = <ConnectorsSection projectId={"news" as never} organizationSlug="acme" projectAlias="OS" />;
  const { unmount } = render(panel);
  const connect = await screen.findByRole<HTMLButtonElement>("button", { name: /Connect Hacker News/ });
  expect((await screen.findByRole("alert")).textContent).toContain("no tools for Hacker News");
  expect(connect.disabled).toBe(true);
  unmount();
  remote.describe.mockResolvedValue({ name: "Hacker News", signIn: false, readOnly: true, tools: 3, allTools: 3, writes: 0, limited: false, scopes: null });
  save.mockReset().mockResolvedValueOnce({ url: null, setupId: "setup_9" }).mockResolvedValueOnce("new-id");
  render(panel);
  await screen.findByText("No sign-in needed");
  expect(screen.getByText("Composio may log tool calls.")).toBeTruthy();
  expect(screen.queryByText(/stores your sign-in/)).toBeNull();
  expect(screen.getByText("3 read-only tools")).toBeTruthy();
  // It holds nothing of the team's, so there is nothing to warn about.
  expect(screen.queryByRole("alert")).toBeNull();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: /Connect Hacker News/ })));
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Connection name" }).value).toBe("Hacker News 2");
  expect(screen.queryByText(/can’t see which account/)).toBeNull();
  expect(screen.queryByRole("switch")).toBeNull();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create connection" })));
  expect(save).toHaveBeenLastCalledWith({ projectId: "news", setupId: "setup_9", name: "Hacker News 2", resourceId: "account", operations: [] });
  expect(location.search).toBe("?connection=new-id");
  cleanup();

  // Convoy only knows whose account it is for its own services.
  remote.catalog.mockResolvedValue({ complete: true, services: [service("notion", "Notion")] });
  save.mockReset().mockResolvedValue({ gateway, access: { readOnly: false }, workspace: { identity: { id: "ca_1", name: "Notion" }, resources: [] } });
  window.history.replaceState(null, "", "?service=notion&gateway=prod&setup=setup_2&state=secret");
  render(<ConnectorsSection projectId={"unknown" as never} organizationSlug="acme" projectAlias="OS" />);
  expect((await screen.findByText(/can’t see which account/)).textContent).toContain("Notion");
  cleanup();

  // Linear offers its teams and the whole workspace; choosing that one drops the reads.
  window.history.replaceState(null, "", "?service=linear");
  render(section());
  expect((await screen.findByRole("dialog")).textContent).toMatch(/whole workspace, agents can read everything this account can.*separate account/i);
  cleanup();
  save.mockReset().mockResolvedValue({ gateway, access: { readOnly: true }, workspace: { identity: { id: "w", name: "acme" }, resources: [{ id: "team_eng", name: "Engineering" }] } });
  window.history.replaceState(null, "", "?service=linear&gateway=prod&setup=setup_1&state=secret");
  render(section());
  const review = within(await screen.findByRole("dialog", { name: "Review access" }));
  fireEvent.click(review.getByRole("switch", { name: /All tools/ }));
  fireEvent.keyDown(review.getByRole("combobox"), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: /Whole workspace/ }));
  expect(review.getByRole("alert").textContent).toContain("read everything this account can");
  expect(review.queryByRole("switch")).toBeNull();
  await act(async () => fireEvent.click(review.getByRole("button", { name: "Create connection" })));
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ resourceId: "account", operations: [] }));
});

// Closest: "All tools turns on every listed read in one save", whose reads are fixed in code.
test("a catalog connection's tools are searched, turned on by name and updated only after a review", { timeout: 15_000 }, async () => {
  const tool = (operation: string, over = {}) => ({ operation, name: operation.replace("NOTION_", "").toLowerCase(), description: "", effect: "read", problem: null, offered: true, ...over });
  const many = Array.from({ length: 60 }, (_, index) => tool(`NOTION_LIST_${index}`));
  settings.mockReturnValue({ accounts: [notionRow({ operations: ["NOTION_GET_PAGE", "NOTION_OLD"] })], sites: null, gateways: [] });
  const loaded = { version: "v1", latest: "v2", review: "v1.seen", locked: 0, tools: [...many, tool("NOTION_GET_PAGE", { description: "Retrieve page content" }), tool("NOTION_OLD", { problem: "gone", offered: false })] };
  remote.tools.mockReset().mockRejectedValueOnce(new Error("down")).mockResolvedValue(loaded);
  window.history.replaceState(null, "", "?connection=notes");
  const { unmount, rerender } = render(section());
  expect(screen.getByText("Notion · Whole account")).toBeTruthy();
  expect(screen.queryByRole("tablist")).toBeNull();
  const route = screen.getByRole("button", { name: /Composio · Production/ });
  expect(route.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(route);
  expect(screen.getByText(/stores the Notion sign-in/)).toBeTruthy();
  fireEvent.click(route);
  expect(screen.queryByText(/stores the Notion sign-in/)).toBeNull();
  // Without the list, what is on can still go off, and nothing else can go on.
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(screen.getAllByRole<HTMLButtonElement>("switch").map((item) => [item.getAttribute("aria-label"), item.disabled])).toEqual([["NOTION_GET_PAGE", false], ["NOTION_OLD", false]]);
  // Nobody knows if these are all that read, so no preset is named.
  expect(presets()).toEqual({ shows: "Unknown", says: means.Unknown, usable: ["None"], all: means["All tools, ask first"] });
  fireEvent.click(retry);
  await screen.findByRole("switch", { name: "list_0" });
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  const names = () => screen.getAllByRole("switch").map((item) => item.getAttribute("aria-label"));
  expect(names().slice(0, 2)).toEqual(["get_page", "old"]);
  expect(names()).toHaveLength(50);
  expect(screen.queryByText("NOTION_GET_PAGE")).toBeNull();
  const details = screen.getByRole("button", { name: "get_page" });
  fireEvent.click(details);
  expect(screen.getByText("NOTION_GET_PAGE")).toBeTruthy();
  expect(screen.getByText("Retrieve page content")).toBeTruthy();
  expect(screen.getByRole("switch", { name: "get_page" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(details);
  expect(screen.queryByText("Retrieve page content")).toBeNull();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "NOTION_GET_PAGE" } });
  expect(names()).toEqual(["get_page"]);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
  // Nothing here changes data, so All would be the same as Read-only.
  expect(presets()).toEqual({ shows: "Custom", says: means.Custom, usable: ["None", "Read-only"], all: "No tool here changes data." });
  remote.preset.mockReset();
  save.mockReset();
  // A letter on the closed control must not open a confirmation.
  for (const key of ["n", "r"]) fireEvent.keyDown(control(), { key });
  // The browser's own shortcuts still work there.
  expect(fireEvent.keyDown(control(), { key: "r", ctrlKey: true })).toBe(true);
  expect(screen.getByText(/newest version of these tools doesn’t have this one/)).toBeTruthy();
  // A preset covers every tool, not only what a search left. One save, and everything is locked and shows where it's going until it's done.
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "list_5" } });
  expect(names()).toHaveLength(11);
  let saved = () => {};
  expect(remote.preset).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  remote.preset.mockReset().mockReturnValue(new Promise<void>((resolve) => (saved = resolve)));
  save.mockReset().mockResolvedValue(null);
  const confirmation = await choosePreset("Read-only");
  expect(remote.preset).not.toHaveBeenCalled();
  expect(confirmation.getByRole("button", { name: "Enable 60 tools" })).toBeTruthy();
  expect(confirmation.getByText(/without approval.*hidden by filters/)).toBeTruthy();
  fireEvent.click(confirmation.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(document.activeElement === control()).toBe(true));
  expect(remote.preset).not.toHaveBeenCalled();
  expect(control().textContent).toBe("Custom");
  await pick("Read-only");
  expect(remote.preset).toHaveBeenCalledExactlyOnceWith({ projectId: "project", connectionId: "notes", preset: "readOnly", review: "v1.seen" });
  expect(presets()).toEqual({ shows: "Read-only", says: means["Read-only"], usable: [], all: null });
  expect(screen.getAllByRole<HTMLButtonElement>("switch").every((item) => item.disabled && item.getAttribute("aria-checked") === "true")).toBe(true);
  // Someone on the keyboard stays where they were.
  await waitFor(() => expect(document.activeElement).toBe(control()));
  // The answer can come before the page hears of the change. What was on before never shows in between.
  await act(async () => saved());
  expect(presets()).toEqual({ shows: "Read-only", says: means["Read-only"], usable: [], all: null });
  settings.mockReturnValue({ accounts: [notionRow({ operations: loaded.tools.map((item) => item.operation) })], sites: null, gateways: [] });
  rerender(section());
  expect(presets()).toEqual({ shows: "Read-only", says: means["Read-only"], usable: ["None", "Read-only"], all: "No tool here changes data." });
  // None needs no list and also covers one that can't run right now: its mark could come back.
  await pick("None");
  expect(save).toHaveBeenCalledExactlyOnceWith({ projectId: "project", connectionId: "notes", capability: "agent", enabled: false });
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
  settings.mockReturnValue({ accounts: [notionRow({ operations: ["NOTION_GET_PAGE", "NOTION_OLD"] })], sites: null, gateways: [] });
  rerender(section());
  save.mockClear();
  await act(async () => fireEvent.click(screen.getByRole("switch", { name: "old" })));
  expect(save).toHaveBeenCalledExactlyOnceWith({ projectId: "project", connectionId: "notes", capability: "agent", operations: ["NOTION_OLD"], enabled: false });

  remote.update.mockReset().mockResolvedValue({ review: "v2.abc", version: "v1", latest: "v3", changed: [tool("NOTION_GET_PAGE", { effect: "destructive" })], removed: [tool("NOTION_OLD", { problem: "gone" })], asking: ["NOTION_GET_PAGE"], added: 3 });
  // Another version came out while the page was open.
  const newer = { ...(await remote.update()), latest: "v3" };
  remote.update.mockReset().mockResolvedValue(newer);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Review update" })));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText("v1 → v3")).toBeTruthy();
  expect(dialog.getByText(/Turned off/).nextSibling?.textContent).toMatch(/^old.*newest version/);
  expect(dialog.getByText(/3 new tools, off/)).toBeTruthy();
  expect(dialog.getByText("Back to Ask first, because they can delete or overwrite data now").nextSibling?.textContent).toMatch(/^get_page/);
  expect(dialog.getByText(/^Still on/).nextSibling?.textContent).toBe("get_pageCan delete or overwriteNOTION_GET_PAGE");
  expect(screen.getByText(/^v1 → v3. Nothing changes/)).toBeTruthy();
  await act(async () => fireEvent.click(dialog.getByRole("button", { name: "Cancel" })));
  expect(screen.getByText(/^v1 → v3. Nothing changes/)).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Review update" })));
  await act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Update tools" })));
  expect(remote.update.mock.calls.map(([args]) => args.accept)).toEqual([undefined, undefined, "v2.abc"]);
  // Another version reloads the list, whoever moved it.
  expect(remote.tools).toHaveBeenCalledTimes(2);
  settings.mockReturnValue({ accounts: [notionRow({ access: { name: "Notion", version: "v2", scopes: [], readOnly: false } })], sites: null, gateways: [] });
  remote.tools.mockRejectedValueOnce(new Error("down"));
  settings.mockReturnValue({ accounts: [notionRow({ operations: ["NOTION_NEW"], access: { name: "Notion", version: "v2", scopes: [], readOnly: false } })], sites: null, gateways: [] });
  await act(async () => rerender(section()));
  expect(remote.tools).toHaveBeenCalledTimes(3);
  // The list of the old version says nothing about the new one.
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(names()).toEqual(["NOTION_NEW"]);

  // Blocked: the gateway isn't asked, and tools can only go off.
  remote.tools.mockClear();
  settings.mockReturnValue({ accounts: [notionRow({ health: "addedInTest" })], sites: null, gateways: [] });
  unmount();
  render(section());
  expect(screen.getByText(/was added in test mode/)).toBeTruthy();
  expect(remote.tools).not.toHaveBeenCalled();
  expect(screen.getByRole<HTMLButtonElement>("switch").disabled).toBe(false);
  // A search that matches nothing anymore stays in reach, also when the list got short.
  const blocked = (count: number) => settings.mockReturnValue({ accounts: [notionRow({ health: "addedInTest", operations: many.slice(0, count).map((item) => item.operation) })], sites: null, gateways: [] });
  cleanup();
  blocked(9);
  const page = render(section());
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "list_8" } });
  blocked(8);
  page.rerender(section());
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
  expect(screen.getAllByRole("switch")).toHaveLength(8);
  // Without a search box too, None still works.
  blocked(1);
  page.rerender(section());
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(presets()).toEqual({ shows: "Unknown", says: means.Unknown, usable: ["None"], all: means["All tools, ask first"] });
});

// Closest: the test above, whose tools only read. These can only be asked for, and need a sign-in that allows it.
test("the control above the tools says what is on, and a read-only sign-in offers one with more access", { timeout: 15_000 }, async () => {
  const gateway = { gatewayAccountId: "prod", name: "Production" };
  const tool = (operation: string, effect: string, problem: string | null = null) => ({ operation, name: operation.toLowerCase(), description: "", effect, problem, offered: true });
  const show = (over: object) => settings.mockReturnValue({ accounts: [notionRow(over)], sites: null, gateways: [gateway] });
  show({ operations: ["GET", "LOST", "SEARCH"], writes: ["SEARCH"] });
  // SEARCH was turned on when it changed data. LOST was turned on as a read, and changes data now.
  remote.tools.mockReset().mockResolvedValue({ version: "v1", latest: "v1", review: "v1.seen", locked: 0, tools: [tool("GET", "read"), tool("LIST", "read"), tool("CREATE", "write"), tool("TRASH", "destructive"), tool("LOST", "write", "unmarked"), tool("SEARCH", "read")] });
  window.history.replaceState(null, "", "?connection=notes");
  const { unmount, rerender } = render(section());
  const heading = await screen.findByRole("button", { name: /^Read-only.*No approval needed/ });
  fireEvent.click(heading);
  expect(screen.queryByRole("switch", { name: "get" })).toBeNull();
  fireEvent.click(heading);
  // LOST is on, but it runs neither way.
  expect(screen.getByRole("heading", { name: "Agent tools" })).toBeTruthy();
  expect(screen.getByText("3 of 6 tools enabled")).toBeTruthy();
  expect(screen.getByText("1 without approval · 1 requiring approval · 1 can’t run")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Enabled only" }));
  const rows = (inside: Pick<typeof screen, "queryAllByRole"> = screen) => [...inside.queryAllByRole("switch"), ...inside.queryAllByRole("combobox").filter((item) => item !== control())].map((item) => item.getAttribute("aria-label"));
  const setting = (name: string) => screen.getByRole("combobox", { name }).textContent;
  expect(rows()).toEqual(["get", "lost", "search"]);
  fireEvent.click(screen.getByRole("button", { name: "Enabled only" }));
  const reads = within(screen.getByRole("group", { name: "Tools that only read" }));
  const changes = within(screen.getByRole("group", { name: "Tools that change data" }));
  // A read is on or off. What changes data also says if it asks.
  expect(rows(reads)).toEqual(["get", "list"]);
  expect(changes.queryByRole("switch")).toBeNull();
  expect(rows(changes).map((name) => [name, setting(name!)])).toEqual([["lost", "On"], ["search", "Ask first"], ["create", "Off"], ["trash", "Off"]]);
  expect(changes.getByText("Can delete or overwrite").closest("li")?.textContent).toContain("trash");
  expect(changes.getByText(/doesn’t run\. Choose Ask first/)).toBeTruthy();
  // Off, or on again as its row says.
  show({ operations: ["GET", "SEARCH"], writes: ["SEARCH"] });
  rerender(section());
  expect(changes.queryByText(/doesn’t run\. Choose Ask first/)).toBeNull();
  expect(await permit("lost")).toEqual(["Off", "Ask first", "Always allow"]);
  show({ operations: ["GET", "SEARCH", "LOST"], writes: ["SEARCH", "LOST"] });
  rerender(section());
  expect(changes.queryByText(/doesn’t run\. Choose Ask first/)).toBeNull();
  show({ operations: ["GET", "SEARCH"], writes: ["SEARCH"] });
  rerender(section());
  expect(screen.getByText(/Each change needs approval/)).toBeTruthy();

  // Worked out from what is on. LOST was turned on as a read, so with All it still has to go on as a change.
  const all = ["GET", "LIST", "CREATE", "TRASH", "LOST", "SEARCH"];
  for (const [operations, writes, shows, always] of [
    [[], [], "None"],
    [["GET", "LIST"], [], "Custom"],
    [["GET", "LIST", "SEARCH"], [], "Read-only"],
    [["GET", "LIST", "SEARCH"], ["SEARCH"], "Read-only"],
    [["GET", "LIST", "SEARCH", "TRASH"], ["TRASH"], "Custom"],
    [all, ["CREATE", "TRASH"], "Custom"],
    [all, ["CREATE", "TRASH", "LOST"], "All tools, ask first"],
    [all, ["CREATE", "TRASH", "LOST"], "Custom", ["CREATE"]],
    // The ones that delete are the admin's choice, so it is the same preset with and without them.
    [all, ["CREATE", "TRASH", "LOST"], "All tools, always allow", ["CREATE", "LOST"]],
    [all, ["CREATE", "TRASH", "LOST"], "All tools, always allow", ["CREATE", "LOST", "TRASH"]],
  ] as const) {
    show({ operations, writes, always: always?.map((operation) => ({ operation, destructive: operation === "TRASH" })) ?? [] });
    rerender(section());
    expect([operations, presets()]).toEqual([operations, { shows, says: means[shows], usable: ["None", "Read-only", "All tools, ask first", "All tools, always allow"], all: means["All tools, ask first"] }]);
  }
  // SEARCH only reads by now. Read-only keeps it on, with its approval, and its row says so.
  show({ operations: ["GET", "SEARCH", "TRASH"], writes: ["SEARCH", "TRASH"] });
  rerender(section());
  expect(changes.getByText(/Only reads now.*still needs approval/).closest("li")?.textContent).toContain("search");
  let refused: (error: Error) => void = () => {};
  remote.preset.mockReset().mockReturnValue(new Promise((_, reject) => (refused = reject)));
  const changePreset = await choosePreset("Read-only");
  expect(changePreset.getByText(/Disable 1 tool and enable 1 tool.*without approval, except with tools that already need it/)).toBeTruthy();
  await act(async () => fireEvent.click(changePreset.getByRole("button", { name: "Use read-only access" })));
  const on = () => rows().filter((name) => (screen.queryByRole("switch", { name: name! })?.getAttribute("aria-checked") ?? setting(name!)) !== (screen.queryByRole("switch", { name: name! }) ? "false" : "Off")).sort();
  expect(on()).toEqual(["get", "list", "search"]);
  // The list was old, so nothing was saved. It's read again, or the next try would fail too.
  remote.tools.mockClear();
  await act(async () => refused(new Error("changed")));
  expect(on()).toEqual(["get", "search", "trash"]);
  expect(presets().shows).toBe("Custom");
  expect(remote.tools).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("status", { name: "Loading tools" })).toBeNull();
  remote.preset.mockReset().mockResolvedValue(null);
  const allTools = await choosePreset("All tools, ask first");
  expect(allTools.getByText(/without approval, except with tools that already need it\. Each change needs approval\..*delete or overwrite/)).toBeTruthy();
  await act(async () => fireEvent.click(allTools.getByRole("button", { name: "Enable 3 tools" })));
  expect(remote.preset).toHaveBeenCalledExactlyOnceWith({ projectId: "project", connectionId: "notes", preset: "all", review: "v1.seen", permission: "ask" });
  show({ operations: ["GET", "SEARCH"], writes: ["SEARCH"] });
  rerender(section());
  remote.allow.mockReset().mockResolvedValue(null);
  await permit("trash", "Ask first");
  const target = { projectId: "project", connectionId: "notes" };
  expect(remote.allow).toHaveBeenCalledExactlyOnceWith({ ...target, version: "v1", changes: true, operations: ["TRASH"], permission: "ask" });

  // Always allow asks the admin first, and says so when the tool can delete.
  show({ operations: ["GET", "SEARCH", "CREATE", "TRASH"], writes: ["SEARCH", "CREATE", "TRASH"] });
  rerender(section());
  remote.allow.mockClear();
  await permit("create", "Always allow");
  const one = within(await screen.findByRole("dialog", { name: "Always allow “create”?" }));
  expect(one.getByText("Agents in this workspace will make these changes in Team wiki without asking anyone. In threads that an automation starts, they still ask.")).toBeTruthy();
  fireEvent.click(one.getByRole("button", { name: "Cancel" }));
  expect([remote.allow.mock.calls.length, setting("create")]).toEqual([0, "Ask first"]);
  for (const [name, sent] of [["create", {}], ["trash", { destructive: true }]] as const) {
    remote.allow.mockClear();
    await permit(name, "Always allow");
    const dialog = within(await screen.findByRole("dialog"));
    expect(!!dialog.queryByText(/can delete or overwrite data/)).toBe(name === "trash");
    let saved = () => {};
    remote.allow.mockReturnValueOnce(new Promise<null>((resolve) => (saved = () => resolve(null))));
    await act(async () => fireEvent.click(dialog.getByRole("button", { name: "Always allow" })));
    // The keyboard stays on the setting while it saves, which can't open until then.
    const select = screen.getByRole("combobox", { name });
    await waitFor(() => expect(document.activeElement).toBe(select));
    expect(select.getAttribute("aria-disabled")).toBe("true");
    for (const key of ["ArrowDown", "o"]) fireEvent.keyDown(select, { key });
    expect([screen.queryByRole("listbox"), setting(name)]).toEqual([null, "Always allow"]);
    await act(async () => saved());
    expect(remote.allow).toHaveBeenCalledExactlyOnceWith({ ...target, version: "v1", changes: true, operations: [name.toUpperCase()], permission: "always", ...sent });
    // It shows where it's going, also when the answer comes before the page hears of it.
    expect(setting(name)).toBe("Always allow");
    show({ operations: ["GET", "SEARCH", "CREATE", "TRASH"], writes: ["SEARCH", "CREATE", "TRASH"], always: [{ operation: "CREATE", destructive: false }, { operation: "TRASH", destructive: name === "trash" }] });
    rerender(section());
  }
  expect(screen.getByText("4 of 6 tools enabled")).toBeTruthy();
  expect(screen.getByText("3 without approval · 1 requiring approval")).toBeTruthy();
  expect(changes.getByRole("button", { name: /^Changes.*2 without approval/ })).toBeTruthy();
  // A tool that became destructive since asks again, whatever is stored.
  show({ operations: ["GET", "TRASH"], writes: ["TRASH"], always: [{ operation: "TRASH", destructive: false }] });
  rerender(section());
  expect(setting("trash")).toBe("Ask first");
  // Back to asking, and off, take no question.
  show({ operations: ["GET", "CREATE"], writes: ["CREATE"], always: [{ operation: "CREATE", destructive: false }] });
  rerender(section());
  remote.allow.mockClear();
  save.mockReset().mockResolvedValue(null);
  await permit("create", "Ask first");
  expect(remote.allow).toHaveBeenCalledExactlyOnceWith({ ...target, version: "v1", changes: true, operations: ["CREATE"], permission: "ask" });
  show({ operations: ["GET", "CREATE"], writes: ["CREATE"] });
  rerender(section());
  await permit("create", "Off");
  expect(save).toHaveBeenCalledExactlyOnceWith({ ...target, capability: "agent", operations: ["CREATE"], enabled: false });

  // All of them at once. The ones that delete stay behind unless the admin ticks them.
  show({ operations: ["GET"], writes: [] });
  rerender(section());
  for (const include of [false, true]) {
    remote.preset.mockReset().mockResolvedValue(null);
    const every = await choosePreset("All tools, always allow");
    expect(every.getByText(/will make changes in Team wiki without asking anyone.*automation/)).toBeTruthy();
    const box = every.getByRole("checkbox", { name: "Include the tool that can delete or overwrite data. Otherwise it asks first." });
    expect(box.getAttribute("aria-checked")).toBe("false");
    if (include) fireEvent.click(box);
    await act(async () => fireEvent.click(every.getByRole("button", { name: "Always allow" })));
    expect(remote.preset).toHaveBeenCalledExactlyOnceWith({ ...target, preset: "all", review: "v1.seen", permission: "always", destructive: include });
    expect(["create", "lost", "trash"].map(setting)).toEqual(["Always allow", "Always allow", include ? "Always allow" : "Ask first"]);
    expect(presets().shows).toBe("All tools, always allow");
    show({ operations: ["GET", include ? "LIST" : "GET"], writes: [] });
    rerender(section());
  }
  // Without the gateway nothing can go on, so a question about that goes away and doesn't come back.
  show({ operations: ["GET", "TRASH"], writes: ["TRASH"] });
  rerender(section());
  remote.preset.mockReset();
  const confirming = () => screen.queryByRole("dialog") !== null;
  await choosePreset("Read-only");
  show({ operations: ["GET"], health: "addedInTest" });
  rerender(section());
  expect(confirming()).toBe(false);
  show({ operations: ["GET", "TRASH"], writes: ["TRASH"], always: [{ operation: "TRASH", destructive: true }], health: "addedInTest" });
  rerender(section());
  expect([setting("TRASH"), await permit("TRASH")]).toEqual(["Always allow", ["Off"]]);
  show({ operations: ["GET"], health: "addedInTest" });
  rerender(section());
  await choosePreset("None");
  rerender(section());
  expect(confirming()).toBe(true);
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  show({ operations: ["GET"] });
  rerender(section());
  expect(confirming()).toBe(false);
  expect(remote.preset).not.toHaveBeenCalled();
  unmount();

  show({ operations: [], access: { name: "Notion", version: "v1", scopes: ["read"], readOnly: true } });
  remote.tools.mockResolvedValue({ version: "v1", latest: "v1", review: "v1.seen", locked: 4, tools: [tool("GET", "read")] });
  remote.catalog.mockResolvedValue({ complete: true, services: [service("notion", "Notion")] });
  remote.describe.mockReset().mockResolvedValue({
    name: "Notion", signIn: true, readOnly: true, tools: 1, allTools: 3, writes: 4, limited: true, scopes: ["read"],
    available: [
      { ...tool("GET", "read"), requiresWrite: false },
      { ...tool("DRAFTS", "read"), requiresWrite: true },
      { ...tool("LIST", "read"), requiresWrite: true },
      ...["CREATE", "EDIT", "MOVE", "COPY"].map((id) => ({ ...tool(id, "write"), description: "Change pages", requiresWrite: true })),
    ],
  });
  save.mockReset().mockReturnValue(new Promise(() => {}));
  render(<ConnectorsSection projectId={"wider" as never} organizationSlug="acme" projectAlias="OS" />);
  expect(await screen.findByText("4 more tools change data")).toBeTruthy();
  expect(presets()).toEqual({ shows: "None", says: means.None, usable: ["None", "Read-only"], all: "This sign-in can only read." });
  fireEvent.click(screen.getByRole("button", { name: "Connect with write access" }));
  expect(location.search).toBe("?connection=notes&service=notion&access=write");
  const panel = within(await screen.findByRole("dialog", { name: "Connect Notion" }));
  expect((await panel.findByRole<HTMLInputElement>("radio", { name: /Read and change/ })).checked).toBe(true);
  expect(panel.getByRole("alert").textContent).toContain("read and change data");
  expect(panel.queryByRole("button", { name: "Why does this sign-in allow changes?" })).toBeNull();
  expect(remote.describe).toHaveBeenCalledWith(expect.objectContaining({ service: "notion", includeTools: true }));
  expect(panel.queryByRole("searchbox")).toBeNull();
  const connection = () => panel.getByRole("tab", { name: "Connection" });
  expect(connection().getAttribute("aria-selected")).toBe("true");
  fireEvent.mouseDown(panel.getByRole("tab", { name: "Tools (7)" }), { button: 0 });
  expect(panel.queryByRole("radio")).toBeNull();
  expect(panel.getByRole("button", { name: "Connect Notion" })).toBeTruthy();
  expect(panel.getByText("drafts")).toBeTruthy();
  expect(panel.queryByRole("switch")).toBeNull();
  const search = panel.getByRole("searchbox", { name: "Search tools" });
  fireEvent.change(search, { target: { value: "PAGES cre" } });
  expect(panel.queryByText("edit")).toBeNull();
  fireEvent.click(panel.getByText("create"));
  expect(panel.getByText("Change pages")).toBeTruthy();
  fireEvent.change(search, { target: { value: "" } });
  fireEvent.mouseDown(connection(), { button: 0 });
  fireEvent.click(panel.getByRole("radio", { name: /Read only/ }));
  fireEvent.mouseDown(panel.getByRole("tab", { name: "Tools (1)" }), { button: 0 });
  expect(panel.queryByText("drafts")).toBeNull();
  expect(panel.queryByText("create")).toBeNull();
  expect(panel.getByText("get")).toBeTruthy();
  fireEvent.mouseDown(connection(), { button: 0 });
  expect(panel.getByRole("alert").textContent).toContain("Read-only sign-in");
  expect(panel.getByText("1 read-only tool")).toBeTruthy();
  expect(panel.queryByText("Ask each time by default")).toBeNull();
  fireEvent.click(panel.getByRole("radio", { name: /Read and change/ }));
  // The wider sign-in also reads more.
  expect(panel.getByText("3 read-only tools")).toBeTruthy();
  expect(panel.getByText("4 tools that change data")).toBeTruthy();
  await act(async () => fireEvent.click(panel.getByRole("button", { name: /Connect Notion/ })));
  expect(save).toHaveBeenCalledExactlyOnceWith({ projectId: "wider", gatewayAccountId: "prod", service: "notion", write: true });
  cleanup();

  // Composio adds access to this sign-in that Convoy didn't ask for. Nothing on the connection can use it.
  remote.describe.mockResolvedValue({ name: "Notion", signIn: true, readOnly: false, tools: 1, allTools: 3, writes: 4, limited: true, scopes: ["read"] });
  save.mockReset().mockRejectedValue(new Error("What this sign-in asks for changed in the meantime."));
  window.history.replaceState(null, "", "?service=notion");
  render(<ConnectorsSection projectId={"wider" as never} organizationSlug="acme" projectAlias="OS" />);
  const extra = within(await screen.findByRole("dialog", { name: "Connect Notion" }));
  expect((await extra.findByRole("alert")).textContent).toMatch(/Notion may grant more than read access.*This connection still only reads/);
  expect(extra.queryByText("Ask each time by default")).toBeNull();
  remote.describe.mockClear();
  await act(async () => fireEvent.click(extra.getByRole("button", { name: /Connect Notion/ })));
  expect(save).toHaveBeenCalledExactlyOnceWith({ projectId: "wider", gatewayAccountId: "prod", service: "notion", shown: { readOnly: false, scopes: ["read"] } });
  // What it asks for may have changed, so the panel reads it again.
  expect(remote.describe).toHaveBeenCalledTimes(1);
  cleanup();

  // Linear can keep to one team only while it just reads.
  save.mockReset().mockResolvedValue({ gateway, access: { readOnly: false }, workspace: { identity: { id: "w", name: "acme" }, resources: [{ id: "team_eng", name: "Engineering" }] } });
  window.history.replaceState(null, "", "?service=linear&gateway=prod&setup=setup_1&state=secret");
  render(section());
  const review = within(await screen.findByRole("dialog", { name: "Review access" }));
  expect(review.queryByRole("combobox")).toBeNull();
  await act(async () => fireEvent.click(review.getByRole("button", { name: "Create connection" })));
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ resourceId: "account", operations: [] }));
});
