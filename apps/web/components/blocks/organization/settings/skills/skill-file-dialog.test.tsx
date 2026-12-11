/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SkillFileDialog } from "./skill-file-dialog";

vi.mock("next/dynamic", () => ({
  default: () =>
    function MockMdxEditor({ value, onChange }: { value: string; onChange: (value: string) => void }) {
      return <textarea aria-label="File content" value={value} onChange={(event) => onChange(event.target.value)} />;
    },
}));

describe("SkillFileDialog", () => {
  afterEach(() => {
    cleanup();
  });

  test("add mode collects the path and markdown content, then hands the file back", () => {
    const onSave = vi.fn();

    render(<SkillFileDialog file={null} takenPaths={[]} onSave={onSave} onClose={vi.fn()} />);

    expect(screen.getByRole("heading", { name: "Create file" })).toBeDefined();
    fireEvent.change(screen.getByLabelText("Path"), { target: { value: " references/fields.md " } });
    fireEvent.change(screen.getByLabelText("File content"), { target: { value: "# Fields" } });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));

    expect(onSave).toHaveBeenCalledWith({ path: "references/fields.md", content: "# Fields" });
  });

  test("rejects a path with no file name", () => {
    const onSave = vi.fn();

    render(<SkillFileDialog file={null} takenPaths={[]} onSave={onSave} onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Path"), { target: { value: "references/" } });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));

    expect(screen.getByText("Include a file name in the path, like references/fields.md")).toBeDefined();
    expect(onSave).not.toHaveBeenCalled();
  });

  test("rejects a path another draft file already uses", () => {
    const onSave = vi.fn();

    render(<SkillFileDialog file={null} takenPaths={["notes.md"]} onSave={onSave} onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Path"), { target: { value: "notes.md" } });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));

    expect(screen.getByText("A file with this path already exists")).toBeDefined();
    expect(onSave).not.toHaveBeenCalled();
  });

  test("a path another section owns, in any case, is named at Path and the message clears once the path changes", () => {
    const onSave = vi.fn();

    render(<SkillFileDialog file={null} takenPaths={[]} sectionPaths={["MEMORY.md"]} onSave={onSave} onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Path"), { target: { value: "memory.md" } });
    screen.getByRole("button", { name: "Done" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));

    const message = screen.getByText("MEMORY.md has its own section on this page. Choose another path.");
    expect(screen.getByLabelText("Path").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByLabelText("Path").getAttribute("aria-describedby")).toBe(message.id);
    expect(onSave).not.toHaveBeenCalled();
    // Focus moves to the field, so a keyboard user hears the message and can fix it.
    expect(document.activeElement).toBe(screen.getByLabelText("Path"));

    fireEvent.change(screen.getByLabelText("Path"), { target: { value: "runbooks/deploy.md" } });
    expect(screen.queryByText("MEMORY.md has its own section on this page. Choose another path.")).toBeNull();
    expect(screen.getByLabelText("Path").getAttribute("aria-invalid")).toBeNull();
  });

  test("a reserved path, in any case, is refused at Path", () => {
    const onSave = vi.fn();

    render(<SkillFileDialog file={null} takenPaths={[]} reservedPaths={["SOUL.md", "AGENTS.md"]} onSave={onSave} onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Path"), { target: { value: "agents.md" } });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));

    expect(screen.getByText("AGENTS.md is reserved. Choose another path.")).toBeDefined();
    expect(onSave).not.toHaveBeenCalled();
  });

  test("closing with unsaved edits asks first, and Keep editing keeps the draft", async () => {
    const onClose = vi.fn();

    render(<SkillFileDialog file={null} takenPaths={[]} onSave={vi.fn()} onClose={onClose} />);

    fireEvent.change(screen.getByLabelText("Path"), { target: { value: "runbooks/release.md" } });
    screen.getByLabelText("File content").focus();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(await screen.findByText("Discard changes?")).toBeDefined();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect((screen.getByLabelText("Path") as HTMLInputElement).value).toBe("runbooks/release.md");
    // Typing resumes where it stopped.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("File content")));

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    expect(onClose).toHaveBeenCalled();
  });

  test("closing with no edits closes at once", () => {
    const onClose = vi.fn();

    render(<SkillFileDialog file={{ path: "notes.md", content: "x" }} takenPaths={[]} onSave={vi.fn()} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onClose).toHaveBeenCalled();
    expect(screen.queryByText("Discard changes?")).toBeNull();
  });

  test("edit mode seeds from the file and returns the renamed draft", () => {
    const onSave = vi.fn();

    render(
      <SkillFileDialog
        file={{ path: "references/fields.md", content: "# Fields" }}
        takenPaths={[]}
        onSave={onSave}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByRole("heading", { name: "Edit file" })).toBeDefined();
    expect((screen.getByLabelText("Path") as HTMLInputElement).value).toBe("references/fields.md");
    expect((screen.getByLabelText("File content") as HTMLTextAreaElement).value).toBe("# Fields");

    fireEvent.change(screen.getByLabelText("Path"), { target: { value: "references/renamed.md" } });
    // Content edited in the wide view stays in the draft once that view closes.
    fireEvent.click(screen.getByRole("button", { name: "Open file editor wide view" }));
    const wide = screen.getByRole("dialog", { name: "references/renamed.md" });
    fireEvent.change(within(wide).getByLabelText("File content"), { target: { value: "# Fields\n\nMore" } });
    fireEvent.keyDown(within(wide).getByLabelText("File content"), { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "references/renamed.md" })).toBeNull();
    expect(screen.queryByText("Discard changes?")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));

    expect(onSave).toHaveBeenCalledWith({ path: "references/renamed.md", content: "# Fields\n\nMore" });
  });

  test("while a save is pending, Done and the fields are disabled", () => {
    render(<SkillFileDialog file={{ path: "notes.md", content: "x" }} takenPaths={[]} pending onSave={vi.fn()} onClose={vi.fn()} />);

    expect(screen.getByRole("button", { name: "Done" })).toHaveProperty("disabled", true);
    expect(screen.getByLabelText("Path")).toHaveProperty("disabled", true);
  });

  test("read-only shows the file with no way to save it", () => {
    render(<SkillFileDialog file={{ path: "notes.md", content: "x" }} takenPaths={[]} readOnly onSave={vi.fn()} onClose={vi.fn()} />);

    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
    expect(screen.getByLabelText("Path")).toHaveProperty("disabled", true);
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open file editor wide view" }));
    expect(within(screen.getByRole("dialog", { name: "notes.md" })).getByLabelText("File content")).toHaveProperty("value", "x");
  });
});
