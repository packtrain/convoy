/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ConnectorsSection } from "./connectors-section";
import { MobileNavBarProvider, useMobileNavBarState } from "@/components/blocks/mobile/mobile-nav-context";

const { save, settings } = vi.hoisted(() => ({ save: vi.fn(), settings: vi.fn() }));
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
vi.mock("convex/react", () => ({
  useMutation: () => save,
  useQuery: settings,
}));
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
