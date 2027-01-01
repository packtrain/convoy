/**
 * @vitest-environment jsdom
 */
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ThreadAgentSelector } from "./thread-agent-selector";

vi.mock("@/hooks/browser/use-mobile", () => ({ useIsMobile: () => true, isDesktopViewport: () => false }));

// cmdk measures and scrolls its list; jsdom has neither API.
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
Element.prototype.scrollIntoView = () => {};

afterEach(() => {
  cleanup();
  // jsdom unmounts without vaul's exit lifecycle, which restores aria-hidden.
  document.querySelectorAll("[data-aria-hidden]").forEach((node) => {
    node.removeAttribute("aria-hidden");
    node.removeAttribute("data-aria-hidden");
  });
});

test("on mobile, agents open in a bottom drawer and a pick closes it", () => {
  const onChange = vi.fn();
  const agents = [{ _id: "agent-1", name: "Implementer", appearance: { color: "#3b82f6" } }];
  render(<ThreadAgentSelector agents={agents} value={undefined} onChange={onChange} />);

  fireEvent.click(screen.getByRole("button", { name: "Agent: No agent" }));
  const sheet = document.querySelector('[data-slot="drawer-content"]');
  expect(sheet?.getAttribute("data-vaul-drawer-direction")).toBe("bottom");

  fireEvent.click(screen.getByRole("option", { name: /Implementer/ }));
  expect(onChange).toHaveBeenCalledWith("agent-1");
  expect(sheet?.getAttribute("data-state")).toBe("closed");
});
