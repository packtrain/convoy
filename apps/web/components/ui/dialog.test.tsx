/** @vitest-environment jsdom */
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ConfirmDialog, Dialog, DialogContent, DialogTitle, TitledDialog } from "./dialog";

afterEach(cleanup);

describe("TitledDialog", () => {
  test("renders its title and description in the shared dialog header", () => {
    render(
      <TitledDialog open title="Rename list" description="Pick a new name.">
        <p>Body</p>
      </TitledDialog>
    );

    const dialog = screen.getByRole("dialog", { name: "Rename list" });
    expect(dialog.getAttribute("data-slot")).toBe("dialog-content");
    expect(screen.getByText("Pick a new name.").closest('[data-slot="dialog-header"]')).not.toBeNull();
  });
});

describe("ConfirmDialog", () => {
  test("puts Cancel and Confirm in the shared dialog footer and closes on confirm", () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    render(
      <ConfirmDialog
        open
        title="Delete list?"
        text="This cannot be undone."
        onClose={onClose}
        confirm={{ label: "Delete", variant: "destructive", onClick: onConfirm }}
      />
    );

    const confirm = screen.getByRole("button", { name: "Delete" });
    expect(confirm.closest('[data-slot="dialog-footer"]')).not.toBeNull();
    expect(screen.getByRole("button", { name: "Cancel" }).closest('[data-slot="dialog-footer"]')).not.toBeNull();
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

// Closest: the ConfirmDialog test above, which never checks focus.
describe("DialogContent", () => {
  test("a dialog opened without a trigger returns focus to what opened it, even when a child takes focus on mount", async () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>Open</button>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent>
              <DialogTitle>Pick one</DialogTitle>
              <input aria-label="Search" autoFocus />
            </DialogContent>
          </Dialog>
        </>
      );
    }
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "Open" });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog", { name: "Pick one" });
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });
});
