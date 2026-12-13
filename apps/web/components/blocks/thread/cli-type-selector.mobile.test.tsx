/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CliTypeSelector } from "./cli-type-selector";

const isMobileMock = vi.fn(() => true);

vi.mock("@/hooks/browser/use-mobile", () => ({
  useIsMobile: () => isMobileMock(),
  isDesktopViewport: () => !isMobileMock(),
}));

const favorite = { cliType: "codex" as const, cliModel: "gpt-5.5", cliEffort: "high", isAvailable: true };

function renderSelector(props: Partial<React.ComponentProps<typeof CliTypeSelector>> = {}) {
  const handlers = { onChange: vi.fn(), onCliModelChange: vi.fn(), onCliEffortChange: vi.fn() };
  render(<CliTypeSelector value="claude-code" cliModel="default" favoriteCombos={[favorite]} {...handlers} {...props} />);
  return handlers;
}

const openSelector = () => fireEvent.click(screen.getByTitle("Claude Code"));
const sheet = () => document.querySelector('[data-slot="drawer-content"]');
const row = (name: RegExp) => screen.getByRole("button", { name });

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  isMobileMock.mockReturnValue(true);
  // jsdom unmounts without vaul's exit lifecycle, which restores aria-hidden.
  document.querySelectorAll("[data-aria-hidden]").forEach((node) => {
    node.removeAttribute("aria-hidden");
    node.removeAttribute("data-aria-hidden");
  });
});

describe("CliTypeSelector on mobile", () => {
  test("opens favorites and runtimes in a bottom drawer, not a dropdown", () => {
    renderSelector();
    expect(sheet()).toBeNull();

    openSelector();

    expect(sheet()?.getAttribute("data-vaul-drawer-direction")).toBe("bottom");
    expect(document.querySelector('[data-slot="dropdown-menu-content"]')).toBeNull();
    expect(row(/^GPT-5\.5\s?High$/)).toBeDefined();
    expect(row(/^Codex$/)).toBeDefined();
    // Runtime pages stay closed until tapped.
    expect(screen.queryByRole("button", { name: /^Opus 5\.5$/ })).toBeNull();
  });

  test("a runtime row drills into its page and Back returns to the runtime list", () => {
    const { onChange, onCliModelChange } = renderSelector();
    openSelector();

    fireEvent.click(row(/^Codex$/));

    expect(screen.queryByRole("button", { name: /^Claude Code$/ })).toBeNull();
    expect(screen.getByText("Codex", { selector: "[data-slot=sheet-menu-title]" })).toBeDefined();
    fireEvent.click(row(/^GPT-6 Sol$/));
    expect(onChange).toHaveBeenCalledWith("codex");
    expect(onCliModelChange).toHaveBeenCalledWith("gpt-6-sol");
    // Model picks keep the drawer open, like the desktop submenu.
    expect(sheet()?.getAttribute("data-state")).toBe("open");

    fireEvent.click(row(/^Back$/));
    expect(row(/^Claude Code$/)).toBeDefined();
  });

  test("provider groups open as a second page", () => {
    const { onCliModelChange } = renderSelector();
    openSelector();

    fireEvent.click(row(/^Cursor$/));
    expect(screen.queryByRole("button", { name: /^Kimi K2.7 Code$/ })).toBeNull();
    expect(screen.getByPlaceholderText("Search models…")).toBeDefined();
    fireEvent.click(row(/Moonshot AI/));
    // The runtime page's search stays on that page.
    expect(screen.queryByPlaceholderText("Search models…")).toBeNull();
    fireEvent.click(row(/^Kimi K2.7 Code$/));

    expect(onCliModelChange).toHaveBeenCalledWith("kimi-k2.7-code");
  });

  test("a favorite applies its combo and closes the drawer", () => {
    const { onChange, onCliEffortChange } = renderSelector();
    openSelector();

    fireEvent.click(row(/^GPT-5\.5\s?High$/));

    expect(onChange).toHaveBeenCalledWith("codex");
    expect(onCliEffortChange).toHaveBeenCalledWith("high");
    expect(sheet()?.getAttribute("data-state")).toBe("closed");
  });

  test("hosts that add their own menu items keep the dropdown", () => {
    renderSelector({ leadingItems: <span /> });
    openSelector();

    expect(sheet()).toBeNull();
  });
});
