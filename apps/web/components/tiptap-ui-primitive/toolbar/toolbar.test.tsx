/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test } from "vitest"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { Toolbar } from "./toolbar"

describe("Toolbar", () => {
  afterEach(() => {
    cleanup()
  })

  test("does not hijack arrow-key navigation from focused inputs", () => {
    render(
      <Toolbar>
        <button type="button">Bold</button>
        <input aria-label="Link URL" defaultValue="https://example.com" />
        <button type="button">Alignment</button>
      </Toolbar>
    )

    const input = screen.getByRole("textbox", { name: "Link URL" })

    input.focus()
    fireEvent.keyDown(input, { key: "ArrowRight" })

    expect(document.activeElement).toBe(input)
  })

  test("is one Tab stop: its first button is tabbable, arrows move along it, and Tab leaves it", () => {
    render(
      <Toolbar aria-label="Formatting">
        <button type="button" tabIndex={-1}>Bold</button>
        <button type="button" tabIndex={-1}>Italic</button>
      </Toolbar>
    )
    const bold = screen.getByRole("button", { name: "Bold" })
    const italic = screen.getByRole("button", { name: "Italic" })

    expect(screen.getByRole("toolbar", { name: "Formatting" })).toBeTruthy()
    expect([bold.tabIndex, italic.tabIndex]).toEqual([0, -1])
    act(() => bold.focus())
    fireEvent.keyDown(bold, { key: "ArrowRight" })
    expect(document.activeElement).toBe(italic)
    expect([bold.tabIndex, italic.tabIndex]).toEqual([-1, 0])

    const tab = fireEvent.keyDown(italic, { key: "Tab" })
    expect(tab).toBe(true)

    // Tabbing back in lands on the button focused last.
    const outside = document.createElement("button")
    document.body.append(outside)
    act(() => outside.focus())
    expect([bold.tabIndex, italic.tabIndex]).toEqual([-1, 0])
    outside.remove()
  })

  test("a non-button item marked data-toolbar-item shares the one Tab stop", () => {
    render(
      <Toolbar aria-label="Formatting">
        <button type="button" tabIndex={-1}>Bold</button>
        <span data-toolbar-item tabIndex={0} aria-label="Ola" />
        <span data-toolbar-item tabIndex={0} aria-label="Bob" />
      </Toolbar>
    )
    const bold = screen.getByRole("button", { name: "Bold" })
    const [ola, bob] = [screen.getByLabelText("Ola"), screen.getByLabelText("Bob")]

    expect([bold.tabIndex, ola.tabIndex, bob.tabIndex]).toEqual([0, -1, -1])
    act(() => bold.focus())
    fireEvent.keyDown(bold, { key: "ArrowRight" })
    expect(document.activeElement).toBe(ola)
    fireEvent.keyDown(ola, { key: "ArrowRight" })
    expect(document.activeElement).toBe(bob)
    expect([bold.tabIndex, ola.tabIndex, bob.tabIndex]).toEqual([-1, -1, 0])
  })

  test("a DOM change that keeps the same buttons leaves the item list alone", async () => {
    render(
      <Toolbar aria-label="Formatting">
        <button type="button">Bold</button>
      </Toolbar>
    )
    const bold = screen.getByRole("button", { name: "Bold" })
    // A sentinel the Tab-stop effect would overwrite if the item list changed.
    bold.tabIndex = 5

    act(() => void screen.getByRole("toolbar").append(document.createElement("span")))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(bold.tabIndex).toBe(5)
  })

  test("keeps exactly one Tab stop when a button is disabled or enabled in place", async () => {
    const renderToolbar = (boldDisabled: boolean) => (
      <Toolbar aria-label="Formatting">
        <button type="button" tabIndex={-1} disabled={boldDisabled}>Bold</button>
        <button type="button" tabIndex={-1}>Italic</button>
      </Toolbar>
    )
    const { rerender } = render(renderToolbar(false))
    const bold = screen.getByRole("button", { name: "Bold" })
    const italic = screen.getByRole("button", { name: "Italic" })
    act(() => bold.focus())

    rerender(renderToolbar(true))
    await waitFor(() => expect(italic.tabIndex).toBe(0))
    expect(bold.tabIndex).toBe(-1)

    rerender(renderToolbar(false))
    await waitFor(() => expect([bold.tabIndex, italic.tabIndex].filter((index) => index === 0)).toHaveLength(1))
  })
})
