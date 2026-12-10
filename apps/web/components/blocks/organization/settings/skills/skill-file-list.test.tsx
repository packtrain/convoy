/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { SkillFile } from "@/convex/lib/contracts/skills";
import { SkillFileList } from "./skill-file-list";
import { expectEmptyState } from "@/test-utils/empty-state";

vi.mock("./skill-file-dialog", () => ({
  SkillFileDialog: ({
    file,
    takenPaths,
    pending,
    readOnly,
    onSave,
    onClose,
  }: {
    onClose: () => void;
    file: SkillFile | null;
    takenPaths: string[];
    pending?: boolean;
    readOnly?: boolean;
    onSave: (file: SkillFile) => void;
  }) => (
    <div data-testid="skill-file-dialog" data-pending={String(Boolean(pending))} data-read-only={String(Boolean(readOnly))} data-taken={takenPaths.join(",")}>
      {file ? `${file.path}:${file.content}` : "new-file"}
      <button type="button" onClick={() => onSave({ path: "saved.md", content: "saved" })}>
        Save from dialog
      </button>
      <button type="button" onClick={onClose}>
        Close dialog
      </button>
    </div>
  ),
}));

const fields: SkillFile = { path: "references/fields.md", content: "# Fields" };
const noop = () => undefined;

describe("SkillFileList", () => {
  afterEach(() => {
    cleanup();
  });

  test("deleting a file asks for confirmation first", async () => {
    const onDelete = vi.fn();

    render(<SkillFileList files={[fields]} onSave={noop} onDelete={onDelete} />);

    fireEvent.click(screen.getByRole("button", { name: "Delete references/fields.md" }));
    expect(onDelete).not.toHaveBeenCalled();

    expect(await screen.findByText("Delete references/fields.md?")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    expect(onDelete).toHaveBeenCalledWith("references/fields.md");
  });

  test("an empty file set offers the add dialog from the empty state", () => {
    const onSave = vi.fn();

    const { container } = render(<SkillFileList files={[]} onSave={onSave} onDelete={noop} />);

    expectEmptyState("No additional files", {
      boundary: container.firstElementChild as HTMLElement,
      action: { role: "button", name: "Add file" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add file" }));

    expect(screen.getByTestId("skill-file-dialog").textContent).toContain("new-file");
    fireEvent.click(screen.getByRole("button", { name: "Save from dialog" }));

    expect(onSave).toHaveBeenCalledWith({ path: "saved.md", content: "saved" }, null);
    expect(screen.queryByTestId("skill-file-dialog")).toBeNull();
  });

  test("editing a file hands back its original path, so a rename is not an add", () => {
    const onSave = vi.fn();

    render(<SkillFileList files={[fields, { path: "notes.md", content: "keep" }]} reservedPaths={["SOUL.md"]} onSave={onSave} onDelete={noop} />);

    fireEvent.click(screen.getByRole("button", { name: "references/fields.md" }));
    expect(screen.getByTestId("skill-file-dialog").dataset.taken).toBe("notes.md,SOUL.md");
    fireEvent.click(screen.getByRole("button", { name: "Save from dialog" }));

    expect(onSave).toHaveBeenCalledWith({ path: "saved.md", content: "saved" }, "references/fields.md");
  });

  test("an async save holds the dialog pending, and a failed one keeps it open so the typed file is not lost", async () => {
    let reject: (error: Error) => void = noop;
    const onSave = vi.fn(() => new Promise<void>((_, rejectSave) => (reject = rejectSave)));

    render(<SkillFileList files={[]} onSave={onSave} onDelete={noop} />);
    fireEvent.click(screen.getByRole("button", { name: "Add file" }));
    fireEvent.click(screen.getByRole("button", { name: "Save from dialog" }));

    expect(screen.getByTestId("skill-file-dialog").dataset.pending).toBe("true");
    // A pending save owns the dialog: it cannot be dismissed, so its result never lands on another one.
    fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));
    expect(screen.getByTestId("skill-file-dialog")).toBeDefined();
    reject(new Error("Agent file path must be ..."));
    await waitFor(() => expect(screen.getByTestId("skill-file-dialog").dataset.pending).toBe("false"));
  });

  test("a list of paths loads a file's content when it opens, and nothing else opens meanwhile", async () => {
    let resolve: (file: SkillFile) => void = noop;
    const loadFile = vi.fn((path: string) => new Promise<SkillFile>((resolveLoad) => (resolve = () => resolveLoad({ path, content: "loaded" }))));

    render(<SkillFileList files={[{ path: "notes.md" }]} loadFile={loadFile} onSave={noop} onDelete={noop} />);
    fireEvent.click(screen.getByRole("button", { name: "notes.md" }));
    expect(screen.getByRole("button", { name: "Add file" })).toHaveProperty("disabled", true);
    resolve({ path: "notes.md", content: "loaded" });

    expect((await screen.findByTestId("skill-file-dialog")).textContent).toContain("notes.md:loaded");
    expect(loadFile).toHaveBeenCalledWith("notes.md");
  });

  test("read-only opens files to read, with no add or delete", async () => {
    render(<SkillFileList files={[fields]} readOnly onSave={noop} onDelete={noop} />);

    expect(screen.queryByRole("button", { name: "Add file" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete references/fields.md" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "references/fields.md" }));
    expect(screen.getByTestId("skill-file-dialog").dataset.readOnly).toBe("true");
  });
});
