/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { AttachmentDropZone } from "./attachment-drop-zone";

afterEach(cleanup);

const drag = (types: string[]) => ({ dataTransfer: { types, files: [] } });

// No test covered this zone before. An inner target that takes a drop (an artifact on Resources) stops it.
describe("AttachmentDropZone", () => {
  test("a drag an inner target takes leaves no stuck overlay for the next file drag", () => {
    render(
      <AttachmentDropZone onDrop={vi.fn()}>
        <div data-testid="inner" onDrop={(event) => event.stopPropagation()} />
      </AttachmentDropZone>
    );
    const inner = screen.getByTestId("inner");

    fireEvent.dragEnter(inner, drag(["application/x-convoy-resource"]));
    fireEvent.drop(inner, drag(["application/x-convoy-resource"]));
    expect(screen.queryByText("Drop files to attach")).toBeNull();

    fireEvent.dragEnter(inner, drag(["Files"]));
    expect(screen.getByText("Drop files to attach")).toBeTruthy();
    fireEvent.dragLeave(inner, drag(["Files"]));
    expect(screen.queryByText("Drop files to attach")).toBeNull();
  });

  test("a zone turned read-only mid-drag shows no overlay, and none sticks once it is editable again", () => {
    const zone = (disabled: boolean) => (
      <AttachmentDropZone onDrop={vi.fn()} disabled={disabled}>
        <div data-testid="inner" />
      </AttachmentDropZone>
    );
    const { rerender } = render(zone(false));
    const inner = screen.getByTestId("inner");

    fireEvent.dragEnter(inner, drag(["Files"]));
    rerender(zone(true));
    expect(screen.queryByText("Drop files to attach")).toBeNull();
    fireEvent.dragLeave(inner, drag(["Files"]));

    rerender(zone(false));
    fireEvent.dragEnter(inner, drag(["Files"]));
    fireEvent.dragLeave(inner, drag(["Files"]));
    expect(screen.queryByText("Drop files to attach")).toBeNull();
  });
});
