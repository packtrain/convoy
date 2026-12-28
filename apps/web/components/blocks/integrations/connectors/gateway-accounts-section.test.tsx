/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { GatewayAccountsSection } from "./gateway-accounts-section";

const { save, role, list, impact } = vi.hoisted(() => ({ save: vi.fn(), role: vi.fn(), list: vi.fn(), impact: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}), usePathname: () => "/o/acme/settings/gateways" }));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  const { api } = await import("@/convex/_generated/api");
  type Fn = Parameters<typeof getFunctionName>[0];
  const queries = new Map([
    [getFunctionName(api.organizations.members.getMyRole), role],
    [getFunctionName(api.integrations.gateways.list), list],
    [getFunctionName(api.integrations.gateways.impact), impact],
  ]);
  const read = (fn: Fn, args: unknown) => queries.get(getFunctionName(fn))?.(args);
  const useQueries = (requests: Record<string, { query: Fn; args: unknown }>) =>
    Object.fromEntries(Object.entries(requests).map(([key, { query, args }]) => [key, read(query, args)]));
  return { useMutation: () => save, useAction: () => save, useQuery: read, useQueries };
});
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const section = () => <GatewayAccountsSection organizationId={"org" as never} organizationSlug="acme" />;
const project = (projectId: string, name: string, connections: number) => ({ projectId, alias: projectId.toUpperCase(), name, enabled: true, connections });

const account = (over = {}) => ({
  gatewayAccountId: "prod",
  name: "Production",
  provider: "composio",
  identity: "acme",
  keyHint: "1234",
  health: "connected",
  projects: [project("web", "Web", 1), project("api", "API", 2)],
  ...over,
});
const stops = {
  connections: [{ connectionId: "eng", name: "Engineering issues", provider: "linear" }],
  automations: [
    { automationId: "a", name: "Triage", paused: false },
    { automationId: "b", name: "Digest", paused: true },
  ],
};
const target = { organizationId: "org", gatewayAccountId: "prod" };
function open(over = {}) {
  role.mockReturnValue("admin");
  list.mockReturnValue({ available: true, accounts: [account(over)] });
  save.mockReset().mockResolvedValue(null);
  window.history.replaceState(null, "", "/o/acme/settings/gateways?account=prod");
  const view = render(section());
  /** Another admin's change arriving in the open form. */
  return (next: object) => {
    list.mockReturnValue({ available: true, accounts: [account(next)] });
    view.rerender(section());
  };
}
const web = () => screen.getByRole("switch", { name: "Let Web (WEB) use this account" });
const submit = () => screen.getByRole<HTMLButtonElement>("button", { name: "Save changes" });

// Closest: connectors-section.test.tsx, which renders a project's connections; this page belongs to the organization.
test("turning a project off shows what stops first, then sends only what the admin toggled", async () => {
  impact.mockReturnValue(undefined);
  const rerender = open();
  fireEvent.click(web());
  fireEvent.click(submit());
  expect(save).not.toHaveBeenCalled();
  expect(impact).toHaveBeenLastCalledWith({ ...target, projectId: "web" });
  const dialog = within(screen.getByRole("dialog"));
  const confirm = dialog.getByRole<HTMLButtonElement>("button", { name: "Turn off and save" });
  expect(confirm.disabled).toBe(true);
  impact.mockReturnValue(stops);
  rerender({});
  expect(dialog.getByText("Engineering issues")).toBeTruthy();
  expect(dialog.getByText("Web · WEB")).toBeTruthy();
  expect(dialog.getByText("Reads will fail")).toBeTruthy();
  expect(dialog.getByText("Paused, reads fail on resume")).toBeTruthy();
  fireEvent.click(confirm);
  await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith({ ...target, name: undefined, enable: [], disable: ["web"], reviewed: ["eng"] }));
});

// Closest: the test above, which saves its toggle; this one undoes it while another admin edits.
test("an open form never restores what another admin changed", async () => {
  const rerender = open();
  fireEvent.click(web());
  fireEvent.click(web());
  // Typing on after a space keeps it, and a space alone isn't an edit.
  for (const value of ["Mine", "Production "]) fireEvent.change(screen.getByLabelText("Account name"), { target: { value } });
  rerender({ name: "Renamed", projects: [{ ...project("web", "Web", 1), enabled: false }, project("api", "API", 2)] });
  expect(web().getAttribute("aria-checked")).toBe("false");
  expect(screen.getByDisplayValue("Renamed")).toBeTruthy();
  expect(submit().disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Account name"), { target: { value: "Renamed " } });
  expect(screen.getByLabelText<HTMLInputElement>("Account name").value).toBe("Renamed ");
});

// Closest: the first test; it has no key to replace.
test("a new key and access changes are one save, so neither happens alone", async () => {
  impact.mockReturnValue({ connections: [], automations: [] });
  open({ health: "expired", projects: [project("web", "Web", 0)] });
  fireEvent.click(web());
  fireEvent.change(screen.getByLabelText("API key"), { target: { value: "ak_new" } });
  fireEvent.click(submit());
  await waitFor(() =>
    expect(save).toHaveBeenCalledExactlyOnceWith({ ...target, name: undefined, enable: [], disable: ["web"], reviewed: [], gatewayKey: "ak_new" })
  );
});

// Closest: the test above, on a deployment that can store keys.
test("a key can't be replaced where it couldn't be stored or used", () => {
  open();
  expect(screen.getByRole("button", { name: "Replace key" })).toBeTruthy();
  cleanup();
  open({ health: "off" });
  expect(screen.queryByRole("button", { name: "Replace key" })).toBeNull();
  for (const health of ["connected", "expired"]) {
    list.mockReturnValue({ available: false, accounts: [account({ health })] });
    cleanup();
    render(section());
    expect(screen.queryByRole("button", { name: "Replace key" })).toBeNull();
    expect(screen.queryByLabelText("API key")).toBeNull();
    expect(screen.getByText(/isn’t set up to add accounts or replace keys/)).toBeTruthy();
  }
});

// Closest: "a new key and access changes are one save", whose key can still be stored when it is sent.
test("a typed key isn't sent once keys can't be replaced", async () => {
  const change = open();
  fireEvent.click(screen.getByRole("button", { name: "Replace key" }));
  fireEvent.change(screen.getByLabelText("API key"), { target: { value: "demo_acme_2" } });
  expect(submit().disabled).toBe(false);
  change({ health: "off" });
  expect(submit().disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Account name"), { target: { value: "Renamed" } });
  await act(async () => fireEvent.click(submit()));
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.not.objectContaining({ gatewayKey: expect.anything() }));
});

test("disconnecting waits for the list of what stops", async () => {
  impact.mockReturnValue(undefined);
  const rerender = open();
  fireEvent.pointerDown(screen.getByRole("button", { name: "Account actions" }));
  fireEvent.click(await screen.findByText("Disconnect"));
  const confirm = within(screen.getByRole("dialog")).getByRole<HTMLButtonElement>("button", { name: "Disconnect" });
  expect(confirm.disabled).toBe(true);
  impact.mockImplementation(({ projectId }) => ({ connections: [{ connectionId: `in_${projectId}`, name: projectId, provider: "linear" }], automations: [] }));
  rerender({});
  fireEvent.click(confirm);
  await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith({ ...target, reviewed: ["in_web", "in_api"] }));
});

// Closest: the first test; it needs the role that never reaches the list query.
test("a member sees no accounts", () => {
  role.mockReturnValue("member");
  list.mockClear();
  render(section());
  expect(list).toHaveBeenCalledExactlyOnceWith("skip");
  expect(screen.getByText(/Only organization owners and admins/)).toBeTruthy();
});
