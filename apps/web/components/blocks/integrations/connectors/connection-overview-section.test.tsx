/** @vitest-environment jsdom */
// New file: gateway-accounts-section.test.tsx is the closest, but it edits accounts and subscribes. This page reads once and changes nothing.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { ConnectionOverviewSection } from "./connection-overview-section";

const { role, query } = vi.hoisted(() => ({ role: vi.fn(), query: vi.fn() }));
const convex = vi.hoisted(() => ({ query }));
vi.mock("convex/react", () => ({ useQuery: role, useConvex: () => convex }));
vi.mock("@/hooks/browser/use-mobile", () => ({ useIsMobile: () => false }));
beforeEach(() => {
  role.mockReturnValue("admin");
  Element.prototype.scrollIntoView = () => {};
  Element.prototype.hasPointerCapture = () => false;
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const web = { projectId: "web", alias: "WEB", name: "Website" };
const shop = { projectId: "shop", alias: "SHOP", name: "Website" };
const production = { gatewayAccountId: "prod", name: "Production" };
const connection = (connectionId: string, over = {}) => ({
  connectionId,
  project: web,
  provider: "linear",
  name: "Issues",
  health: "connected",
  connectedBy: { name: "Ada Lovelace", avatarUrl: null },
  route: production,
  ...over,
});
const rows = [
  connection("a"),
  connection("b", { route: { gatewayAccountId: "test", name: "Experiments" }, health: "expired" }),
  connection("github-7", { provider: "github", name: "acme", health: "failed", route: null }),
  connection("c", { project: shop, provider: "ga4", name: "Traffic", route: null }),
  connection("github-7", { project: shop, provider: "github", name: "acme", health: "retained", route: null, connectedBy: null }),
];
const open = () => render(<ConnectionOverviewSection organizationId={"org" as never} />);
const names = () => screen.queryAllByRole("listitem").map((item) => item.textContent);
async function choose(filter: string, option: string) {
  fireEvent.keyDown(screen.getByRole("combobox", { name: filter }), { key: "Enter" });
  fireEvent.keyDown(await screen.findByRole("option", { name: option }), { key: "Enter" });
}

test("keeps accounts of one service, and projects of one name, apart", async () => {
  query.mockResolvedValue(rows);
  open();
  expect(screen.getByRole("status", { name: "Loading connections" })).toBeDefined();
  const first = within(await screen.findByRole("region", { name: "Website (WEB)" })).getAllByRole("listitem");
  expect(first).toHaveLength(3);
  expect(first[0].textContent).toMatch(/Linear.*Ada Lovelace.*Composio · Production.*Connected/);
  expect(first[1].textContent).toMatch(/Composio · Experiments.*Expired/);
  expect(first[2].textContent).toMatch(/GitHub.*Direct.*Sync failed/);
  const second = within(screen.getByRole("region", { name: "Website (SHOP)" })).getAllByRole("listitem");
  // A service this build doesn't know keeps its own name.
  expect(second.map((item) => item.textContent)).toEqual([expect.stringMatching(/ga4.*Direct/), expect.stringMatching(/Not recorded.*Disconnected/)]);
  // Read-only: nothing on a row can be opened or changed.
  expect(within(first[0]).queryByRole("button")).toBeNull();
  expect(within(first[0]).queryByRole("link")).toBeNull();
  expect(query).toHaveBeenCalledTimes(1);
});

test("filters add up with the search, and clear together", async () => {
  query.mockResolvedValue(rows);
  open();
  await screen.findAllByRole("listitem");
  await choose("Status", "Expired");
  expect(names()).toEqual([expect.stringContaining("Experiments")]);
  await choose("Status", "Any status");
  await choose("Service", "GitHub");
  await choose("Workspace", "Website SHOP");
  expect(names()).toHaveLength(1);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "lovelace" } });
  expect(names()).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(names()).toHaveLength(5);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: " experiments" } });
  expect(names()).toHaveLength(1);
});

// Closest: "keeps accounts of one service" above, whose rows all belong to services people can connect.
test("leaves out the reference connector's test connections", async () => {
  const fixture = (provider: string) => connection(provider, { provider, name: "Fixture", route: null });
  query.mockResolvedValue([connection("a"), fixture("reference")]);
  const { unmount } = open();
  expect(await screen.findAllByRole("listitem")).toHaveLength(1);
  unmount();
  query.mockResolvedValue([fixture("reference"), fixture("reference-native"), fixture("reference-tools")]);
  open();
  expect(await screen.findByText("No workspace connections yet")).toBeDefined();
});

test("asks for nothing without the role, and can retry a failed read", async () => {
  role.mockReturnValue("member");
  const { unmount } = open();
  expect(screen.getByText(/Only organization owners and admins/)).toBeDefined();
  expect(query).not.toHaveBeenCalled();
  unmount();
  role.mockReturnValue("admin");
  query.mockRejectedValueOnce(new ConvexError("Only admins")).mockResolvedValueOnce([]);
  open();
  expect(await screen.findByText("Only admins")).toBeDefined();
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await screen.findByText("No workspace connections yet")).toBeDefined();
});

test("hides loaded rows once the role is lost", async () => {
  query.mockResolvedValue(rows);
  const { rerender } = open();
  await screen.findAllByRole("listitem");
  role.mockReturnValue("member");
  rerender(<ConnectionOverviewSection organizationId={"org" as never} />);
  expect(names()).toEqual([]);
});
