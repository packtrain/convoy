/**
 * @vitest-environment jsdom
 */
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ModeSelector } from "./mode-selector";

vi.mock("@/hooks/browser/use-mobile", () => ({ useIsMobile: () => true, isDesktopViewport: () => false }));

afterEach(() => {
  cleanup();
  // jsdom unmounts without vaul's exit lifecycle, which restores aria-hidden.
  document.querySelectorAll("[data-aria-hidden]").forEach((node) => {
    node.removeAttribute("aria-hidden");
    node.removeAttribute("data-aria-hidden");
  });
});

test("on mobile, modes open in a bottom drawer and a pick closes it", () => {
  const onChange = vi.fn();
  render(<ModeSelector cliType="codex" value="agent" onChange={onChange} />);

  fireEvent.click(screen.getByTitle("Act"));
  const sheet = document.querySelector('[data-slot="drawer-content"]');
  expect(sheet?.getAttribute("data-vaul-drawer-direction")).toBe("bottom");
  expect(screen.getByRole("radio", { name: /Act/ }).getAttribute("aria-checked")).toBe("true");

  fireEvent.click(screen.getByRole("radio", { name: /Plan/ }));
  expect(onChange).toHaveBeenCalledWith("plan");
  expect(sheet?.getAttribute("data-state")).toBe("closed");
});
