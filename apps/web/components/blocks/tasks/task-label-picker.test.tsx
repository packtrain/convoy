/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import { TaskLabelPicker } from "./task-label-picker";

if (!globalThis.ResizeObserver) {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

const createLabelMock = vi.fn();
vi.mock("convex/react", () => ({ useMutation: () => createLabelMock }));

vi.mock("@/components/blocks/tasks/create-task-label-dialog", () => ({
  CreateTaskLabelDialog: () => null,
}));

const labels = [
  { _id: "label_1" as Id<"projectLabels">, name: "Q1", color: "#ef4444", rank: "0|a" },
];

describe("TaskLabelPicker", () => {
  afterEach(() => {
    cleanup();
    createLabelMock.mockReset();
  });

  test("opens in the same dropdown menu container as the other property pickers", async () => {
    render(
      <TaskLabelPicker
        labels={labels}
        value={null}
        onChange={vi.fn()}
        trigger={() => <button type="button">Open label</button>}
      />
    );
    const trigger = screen.getByRole("button", { name: "Open label" });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);

    const input = await screen.findByPlaceholderText("Search labels...");
    expect(input.closest('[data-slot="dropdown-menu-content"]')).not.toBeNull();
  });

  test("a controlled open prop opens the picker without a click", async () => {
    const onChange = vi.fn();
    render(
      <TaskLabelPicker
        open
        onOpenChange={vi.fn()}
        labels={labels}
        value={null}
        onChange={onChange}
        trigger={() => <button type="button">Open label</button>}
      />
    );
    fireEvent.click(await screen.findByRole("button", { name: /Q1/ }));
    expect(onChange).toHaveBeenCalledWith("label_1");
  });

  test("Enter on a new name creates the label and selects it, but not while an IME is composing", async () => {
    createLabelMock.mockResolvedValue("label_new");
    const onChange = vi.fn();
    render(
      <TaskLabelPicker
        open
        projectId={"project_1" as Id<"projects">}
        labels={labels}
        value={null}
        onChange={onChange}
        trigger={() => <button type="button">Open label</button>}
      />
    );
    const input = await screen.findByPlaceholderText("Search labels...");
    fireEvent.change(input, { target: { value: "  Some label " } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(createLabelMock).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter" });

    expect(createLabelMock).toHaveBeenCalledWith({ projectId: "project_1", name: "Some label" });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith("label_new"));
  });

  test("Enter on an existing name selects that label instead of creating one", async () => {
    const onChange = vi.fn();
    render(
      <TaskLabelPicker
        open
        projectId={"project_1" as Id<"projects">}
        labels={labels}
        value={null}
        onChange={onChange}
        trigger={() => <button type="button">Open label</button>}
      />
    );
    const input = await screen.findByPlaceholderText("Search labels...");
    fireEvent.change(input, { target: { value: "q1" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(createLabelMock).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledWith("label_1");
  });

  test("Enter on a new name shows the label in the trigger before the server answers", async () => {
    createLabelMock.mockReturnValue(new Promise(() => {}));
    render(
      <TaskLabelPicker
        open
        projectId={"project_1" as Id<"projects">}
        labels={labels}
        value={null}
        onChange={vi.fn()}
        trigger={(label) => <button type="button">{label ? label.name : "Open label"}</button>}
      />
    );
    const input = await screen.findByPlaceholderText("Search labels...");
    fireEvent.change(input, { target: { value: "Some label" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(await screen.findByRole("button", { name: "Some label" })).not.toBeNull();
  });
});
