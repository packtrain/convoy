/** @vitest-environment jsdom */
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogTitle } from "./alert-dialog";
import { ConfirmDialog, Dialog, DialogContent, DialogTitle, TitledDialog } from "./dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "./dropdown-menu";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.removeAttribute("style");
});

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

/** jsdom runs no CSS animations; this gives menus an exit animation, so a closed one stays mounted until `finish`. */
function animateMenuExit() {
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
    const styles = real(element, pseudo);
    if (element.getAttribute("role") !== "menu") return styles;
    return new Proxy(styles, {
      get: (target, key) => (key === "animationName" ? (element.getAttribute("data-state") === "closed" ? "exit" : "enter") : Reflect.get(target, key, target)),
    });
  });
  return () => {
    const menu = document.querySelector('[role="menu"]')!;
    fireEvent(menu, Object.assign(new Event("animationend", { bubbles: true }), { animationName: "exit" }));
  };
}

function openMenu(name: string) {
  const trigger = screen.getByRole("button", { name });
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
  return trigger;
}

// Closest: the DialogContent test above, whose opener is a plain button that outlives the dialog (OS-3340).
describe("a dialog opened from a menu item", () => {
  test("leaves the page clickable when it goes before the menu has finished closing", async () => {
    const finishMenuExit = animateMenuExit();
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <DropdownMenu>
            <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem onSelect={() => setOpen(true)}>Edit</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {/* Mounted only while open, so it has no exit animation. */}
          {open && (
            <Dialog open onOpenChange={setOpen}>
              <DialogContent>
                <DialogTitle>Edit</DialogTitle>
              </DialogContent>
            </Dialog>
          )}
        </>
      );
    }
    render(<Harness />);
    openMenu("Actions");
    expect(document.body.style.pointerEvents).toBe("none");
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
    fireEvent.keyDown(await screen.findByRole("dialog", { name: "Edit" }), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    finishMenuExit();
    await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
    expect(document.body.style.pointerEvents).toBe("");
  });

  test.each(["dialog", "alertdialog"] as const)("returns focus to the menu's trigger when a %s closes", async (role) => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <DropdownMenu>
            <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuSub open>
                <DropdownMenuSubTrigger>More</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <DropdownMenuItem onSelect={() => setOpen(true)}>Delete</DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            </DropdownMenuContent>
          </DropdownMenu>
          {role === "dialog" ? (
            <Dialog open={open} onOpenChange={setOpen}>
              <DialogContent>
                <DialogTitle>Delete</DialogTitle>
              </DialogContent>
            </Dialog>
          ) : (
            <AlertDialog open={open} onOpenChange={setOpen}>
              <AlertDialogContent>
                <AlertDialogTitle>Delete</AlertDialogTitle>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </>
      );
    }
    render(<Harness />);
    const trigger = openMenu("Actions");
    const item = await screen.findByRole("menuitem", { name: "Delete" });
    item.focus();
    fireEvent.click(item);
    const dialog = await screen.findByRole(role, { name: "Delete" });
    await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});
