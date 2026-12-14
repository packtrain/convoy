/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { CliTypeSelector } from "./cli-type-selector";

// The rest of the selector's behavior is covered against a stubbed menu in
// cli-type-selector.test.tsx. This file keeps the real Radix menu, because the
// section reorder (OS-1899) depends on how Radix mounts and positions it: the
// content is portaled in a commit of its own, so anything that reads the
// resolved side from a mount effect sees no node at all.
vi.mock("@/components/custom/tooltip-ext", () => ({
  TooltipExt: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));

describe("CliTypeSelector menu side", () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  const openMenu = (props: Partial<ComponentProps<typeof CliTypeSelector>> = {}) => {
    window.localStorage.setItem(
      "convoy.remembered-new-thread-cli-models",
      JSON.stringify({
        version: 1,
        modelsByCliType: {},
        combosByCliType: {
          codex: [{ cliModel: "gpt-5.5", cliEffort: "medium" }],
        },
      })
    );

    render(
      <CliTypeSelector
        value="codex"
        cliModel="default"
        onChange={vi.fn()}
        allowedCliTypes={["codex"]}
        favoriteCombos={[
          { cliType: "codex", cliModel: "gpt-5.4", isAvailable: true },
        ]}
        {...props}
      />
    );

    const trigger = document.querySelector<HTMLElement>(
      "[data-slot=dropdown-menu-trigger]"
    );
    if (!trigger) {
      throw new Error("menu trigger did not render");
    }
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });

    const content = document.querySelector<HTMLElement>(
      "[data-slot=dropdown-menu-content]"
    );
    if (!content) {
      throw new Error("menu content did not mount");
    }
    return content;
  };

  const expectOrder = (first: HTMLElement, second: HTMLElement) =>
    expect(
      first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

  test("keeps Favorites and Last used on top while the menu points down", () => {
    const content = openMenu();

    expect(content.dataset.side).toBe("bottom");
    expectOrder(screen.getByText("Favorites"), screen.getByText("Last used"));
    expectOrder(screen.getByText("Last used"), screen.getByText("Reasoning"));
  });

  test("moves Favorites and Last used to the bottom once Radix flips the menu up", async () => {
    const content = openMenu();

    // Radix resolves the side asynchronously and flips `data-side` then; the
    // menu is parked off-screen until that happens.
    await act(async () => {
      content.dataset.side = "top";
    });

    expectOrder(screen.getByText("Reasoning"), screen.getByText("Last used"));
    expectOrder(screen.getByText("Last used"), screen.getByText("Favorites"));
  });

  // Radix clicks the item itself on pointerup when it saw no pointerdown.
  test("clicking a favorite's star toggles it without selecting the row", () => {
    const onChange = vi.fn();
    const onCliModelChange = vi.fn();
    const onCliEffortChange = vi.fn();
    const onToggleFavoriteCombo = vi.fn();
    openMenu({ onChange, onCliModelChange, onCliEffortChange, onToggleFavoriteCombo });

    const star = screen.getByRole("button", { name: "Remove from favorites" });
    fireEvent.pointerDown(star, { button: 0 });
    fireEvent.pointerUp(star, { button: 0 });
    fireEvent.click(star);

    expect(onChange).not.toHaveBeenCalled();
    expect(onCliModelChange).not.toHaveBeenCalled();
    expect(onCliEffortChange).not.toHaveBeenCalled();
    expect(onToggleFavoriteCombo).toHaveBeenCalledTimes(1);
  });

  // Closest test is "filters long model lists" in cli-type-selector.test.tsx; its stubbed menu has no Radix focus or typeahead (OS-1139).
  test("typing anywhere in the menu goes to the model search", () => {
    const onCliModelChange = vi.fn();
    const content = openMenu({ value: "cursor", allowedCliTypes: ["cursor"], onCliModelChange });
    const search = screen.getByPlaceholderText<HTMLInputElement>("Search models…");
    // Hovering a row focuses it; between rows Radix focuses the content.
    const row = screen.getByRole("menuitem", { name: "Anthropic" });
    row.focus();
    fireEvent.keyDown(row, { key: "k" });
    fireEvent.keyDown(content, { key: "i" });
    fireEvent.keyDown(screen.getByRole("menuitem", { name: /^Kimi K2.7 Code$/ }), { key: "m" });
    // A space on a hovered row extends the query; it must not pick the row.
    fireEvent.keyDown(screen.getByRole("menuitem", { name: /^Kimi K2.7 Code$/ }), { key: " " });
    expect(search.value).toBe("kim ");
    expect(document.activeElement).toBe(search);
    expect(onCliModelChange).not.toHaveBeenCalled();
    fireEvent.keyDown(content, { key: "Backspace" });
    expect(search.value).toBe("kim");
  });

  test("arrow keys move from the model search into its results, and Enter picks one", () => {
    const onCliModelChange = vi.fn();
    openMenu({ value: "cursor", allowedCliTypes: ["cursor"], onCliModelChange });
    const search = screen.getByPlaceholderText<HTMLInputElement>("Search models…");
    fireEvent.change(search, { target: { value: "kimi" } });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: /^Kimi K2.7 Code$/ }));
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Enter" });
    expect(onCliModelChange).toHaveBeenCalledWith("kimi-k2.7-code");
    // The pick keeps the menu open for further choices.
    expect(search.isConnected).toBe(true);

    // With no matches nothing takes focus, so Enter picks nothing.
    search.focus();
    fireEvent.change(search, { target: { value: "zzz" } });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(document.activeElement).toBe(search);
    expect(onCliModelChange).toHaveBeenCalledTimes(1);
  });
});
