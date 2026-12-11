/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { AgentForm, EMPTY_AGENT_FORM_VALUES } from "./agent-form";

vi.mock("next/dynamic", () => ({
  default: () =>
    function MockMdxEditor({ value, onChange, ariaLabel }: { value: string; onChange: (value: string) => void; ariaLabel?: string }) {
      return <textarea aria-label={ariaLabel} value={value} onChange={(event) => onChange(event.target.value)} />;
    },
}));

describe("AgentForm", () => {
  beforeAll(() => {
    class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }

    vi.stubGlobal("ResizeObserver", ResizeObserver);
  });

  afterEach(() => {
    cleanup();
  });

  test("side-by-side Details fields stay top-aligned when one shows a validation error", async () => {
    render(
      <AgentForm
        mode="create"
        layout="settings-page"
        initialValues={EMPTY_AGENT_FORM_VALUES}
        canManage
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    expect(await screen.findByText("Name is required")).toBeDefined();
    // The name error grows the grid row; a stretched field would sink its label.
    expect(screen.getByLabelText("Agent name").closest("[data-slot='form-item']")?.className).toContain("content-start");
    expect(screen.getByLabelText("Category").closest("[data-slot='form-item']")?.className).toContain("content-start");
  });

  test("the settings page tags the prompt AGENTS.md, as Memory is tagged MEMORY.md", () => {
    const props = { mode: "create" as const, initialValues: EMPTY_AGENT_FORM_VALUES, canManage: true, onSubmit: vi.fn(), onCancel: vi.fn() };
    const { unmount } = render(<AgentForm {...props} layout="settings-page" />);
    expect(screen.getByText("Prompt")).toBeDefined();
    expect(screen.getByText("AGENTS.md").className).toContain("font-mono");
    // The tag replaces the "Content" label, so the editor is named after its section, as Memory's is.
    expect(screen.getByRole("textbox", { name: "Prompt" })).toBeDefined();
    unmount();

    render(<AgentForm {...props} layout="compact" />);
    expect(screen.queryByText("AGENTS.md")).toBeNull();
  });

  test("with a files section, the prompt editor moves into it, and the section hears when the prompt has unsaved edits", () => {
    const filesSection = vi.fn((prompt: { editor: React.ReactNode; dirty: boolean }) => <div data-testid="files">{prompt.editor}</div>);
    render(
      <AgentForm
        mode="edit"
        layout="settings-page"
        initialValues={{ ...EMPTY_AGENT_FORM_VALUES, name: "Reviewer", prompt: "Review" }}
        canManage
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
        filesSection={filesSection}
      />
    );

    // No Prompt section of its own: the files section shows it as AGENTS.md.
    expect(screen.queryByRole("heading", { name: "Prompt" })).toBeNull();
    const editor = within(screen.getByTestId("files")).getByRole("textbox", { name: "Prompt" });
    expect(filesSection).toHaveBeenLastCalledWith(expect.objectContaining({ dirty: false }));

    fireEvent.change(editor, { target: { value: "Review carefully" } });
    expect(filesSection).toHaveBeenLastCalledWith(expect.objectContaining({ dirty: true }));
  });
});
