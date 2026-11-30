/** @vitest-environment jsdom */
import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import * as buttonExt from "./button-ext";
import { ActionButton } from "./action-button";

afterEach(cleanup);

describe("ActionButton", () => {
  test("renders through ui/button, so variants match every other button", () => {
    render(createElement(ActionButton, { variant: "outline" }, "Save"));
    const button = screen.getByRole("button", { name: "Save" });

    expect(button.getAttribute("data-slot")).toBe("button");
    // ui/button's outline hover; the old copy used `hover:bg-accent`.
    expect(button.classList.contains("hover:bg-muted")).toBe(true);
    expect(button.classList.contains("hover:bg-accent")).toBe(false);
  });

  test("busy disables the button even when the caller passes disabled={false} (OS-2668 UX round 1)", () => {
    render(createElement(ActionButton, { busy: true, disabled: false }, "Save"));
    const button = screen.getByRole("button") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
  });

  test("button-ext no longer declares its own variant table", () => {
    expect("buttonVariants" in buttonExt).toBe(false);
  });
});
