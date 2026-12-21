/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import {
  buildQuestionKey,
  preservePreviewIndent,
  QuestionOptionList,
  QuestionOptionRow,
} from "./question-option-list";

vi.mock("@/components/ai-elements/message", () => ({
  MessageResponse: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const OPTIONS = [
  { label: "Comments", description: "Someone posts a comment on a posting." },
  { label: "Candidates" },
];

afterEach(cleanup);

describe("buildQuestionKey", () => {
  test("namespaces by prompt identity and strips id-unsafe characters", () => {
    expect(buildQuestionKey("toolu_ask 1", 2)).toBe("toolu_ask-1-question-2");
  });

  test("keeps two prompts' controls from sharing a radio group", () => {
    expect(buildQuestionKey("req_a", 0)).not.toBe(buildQuestionKey("req_b", 0));
  });
});

describe("QuestionOptionList", () => {
  test("renders each option's label and description", () => {
    render(
      <QuestionOptionList
        name="q"
        options={OPTIONS}
        multiSelect={false}
        selectedLabels={[]}
        onToggle={vi.fn()}
      />
    );

    expect(screen.getByText("Comments")).toBeTruthy();
    expect(
      screen.getByText("Someone posts a comment on a posting.")
    ).toBeTruthy();
    // An option without a description renders just its label.
    expect(screen.getByText("Candidates")).toBeTruthy();
    // No option has a preview, so there is no preview box (OS-3132).
    expect(screen.queryByRole("region")).toBeNull();
  });

  test("single-select renders a radio group of radios", () => {
    const onToggle = vi.fn();
    render(
      <QuestionOptionList
        name="q"
        options={OPTIONS}
        multiSelect={false}
        selectedLabels={["Comments"]}
        onToggle={onToggle}
      />
    );

    const group = screen.getByRole("radiogroup");
    const radios = within(group).getAllByRole("radio", {
      hidden: true,
    }) as HTMLInputElement[];
    expect(radios).toHaveLength(2);
    expect(radios[0]?.checked).toBe(true);
    // Every radio in one question shares the group name, so the browser
    // enforces "pick one" instead of the component doing it by hand.
    expect(radios.every((radio) => radio.name === "q")).toBe(true);

    fireEvent.click(screen.getByLabelText("Candidates"));
    expect(onToggle).toHaveBeenCalledWith("Candidates");
  });

  test("multi-select renders checkboxes and no radio group", () => {
    const onToggle = vi.fn();
    render(
      <QuestionOptionList
        name="q"
        options={OPTIONS}
        multiSelect
        selectedLabels={["Candidates"]}
        onToggle={onToggle}
      />
    );

    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    expect(
      screen.getByRole("checkbox", { name: "Candidates" }).getAttribute("data-state")
    ).toBe("checked");

    fireEvent.click(screen.getByLabelText("Comments"));
    expect(onToggle).toHaveBeenCalledWith("Comments");
  });

  test("disabled options do not report toggles", () => {
    const onToggle = vi.fn();
    render(
      <QuestionOptionList
        name="q"
        options={OPTIONS}
        multiSelect
        selectedLabels={[]}
        disabled
        onToggle={onToggle}
      />
    );

    fireEvent.click(screen.getByLabelText("Comments"));
    expect(onToggle).not.toHaveBeenCalled();
  });

  test("children render as an extra row inside the same group", () => {
    render(
      <QuestionOptionList
        name="q"
        options={OPTIONS}
        multiSelect={false}
        selectedLabels={[]}
        onToggle={vi.fn()}
      >
        <p>Other row</p>
      </QuestionOptionList>
    );

    expect(within(screen.getByRole("radiogroup")).getByText("Other row")).toBeTruthy();
  });
});

// New block: no existing test renders options with previews or drives hover/focus.
describe("QuestionOptionList previews (OS-3132)", () => {
  const PREVIEWS = [
    { label: "Two columns", preview: "two-col mockup" },
    { label: "Drawer", preview: "drawer mockup" },
    { label: "Plain" },
  ];

  function renderPreviews(selectedLabels: string[] = [], multiSelect = false) {
    render(
      <QuestionOptionList name="q" options={PREVIEWS} multiSelect={multiSelect}
        selectedLabels={selectedLabels} onToggle={vi.fn()} />
    );
    return () => screen.getByRole("region", { name: /^Preview of / });
  }

  test("shows the selected option's preview, else the first", () => {
    expect(renderPreviews()().getAttribute("aria-label")).toBe("Preview of Two columns");
    cleanup();
    expect(renderPreviews(["Drawer"])().getAttribute("aria-label")).toBe("Preview of Drawer");
    cleanup();
    // Multi-select: the latest pick wins, not the bottommost checked row.
    expect(renderPreviews(["Drawer", "Two columns"], true)().getAttribute("aria-label"))
      .toBe("Preview of Two columns");
  });

  test("follows hover and returns to the selected option when the mouse leaves", () => {
    const box = renderPreviews(["Drawer"]);
    fireEvent.mouseOver(screen.getByText("Plain"));
    expect(box().getAttribute("aria-label")).toBe("Preview of Plain");
    expect(box().textContent).toContain("No preview for this option.");
    // Crossing the gap between rows lands on the list itself.
    fireEvent.mouseOver(screen.getByRole("radiogroup"));
    expect(box().getAttribute("aria-label")).toBe("Preview of Plain");
    fireEvent.mouseLeave(screen.getByRole("radiogroup"));
    expect(box().getAttribute("aria-label")).toBe("Preview of Drawer");
  });

  test("follows keyboard focus, keeps it while the preview itself is focused", () => {
    const box = renderPreviews();
    act(() => screen.getByLabelText("Drawer").focus());
    expect(box().getAttribute("aria-label")).toBe("Preview of Drawer");
    const scroller = within(box()).getByText("drawer mockup").closest("[tabindex='0']") as HTMLElement;
    act(() => scroller.focus());
    expect(box().getAttribute("aria-label")).toBe("Preview of Drawer");
    act(() => scroller.blur());
    expect(box().getAttribute("aria-label")).toBe("Preview of Two columns");
  });

  test("keeps a focused preview visible while the pointer moves", () => {
    const box = renderPreviews();
    act(() => screen.getByLabelText("Two columns").focus());
    fireEvent.mouseOver(screen.getByText("Drawer"));
    const scroller = within(box()).getByText("drawer mockup").closest("[tabindex='0']") as HTMLElement;
    act(() => scroller.focus());
    fireEvent.mouseLeave(screen.getByRole("radiogroup"));
    fireEvent.mouseOver(screen.getByText("Plain"));
    expect(box().getAttribute("aria-label")).toBe("Preview of Drawer");
    expect(document.activeElement?.closest("[aria-hidden='true']")).toBeNull();
  });

  test("keeps leading spaces of unfenced mockups through the real renderer", async () => {
    const { MessageResponse } = await vi.importActual<typeof import("@/components/ai-elements/message")>(
      "@/components/ai-elements/message"
    );
    const source = "Root\n  |-- Child\n      |-- Grandchild\n\n```\n  fenced\n```";
    const { container } = render(<MessageResponse>{preservePreviewIndent(source)}</MessageResponse>);
    const text = container.textContent?.replace(/\u00a0/g, " ") ?? "";
    expect(text).toContain("Root\n  |-- Child\n      |-- Grandchild");
    // Fences already keep their indentation and must not gain no-break spaces.
    expect(container.querySelector("pre")?.textContent).toContain("  fenced");
    expect(container.querySelector("pre")?.textContent).not.toContain("\u00a0");
  }, 30_000); // The first import of the real renderer takes seconds.

  test("keeps the box out of the radio group and hides the other previews", () => {
    const box = renderPreviews();
    expect(screen.getByRole("radiogroup").contains(box())).toBe(false);
    // Every preview stays mounted so the box keeps the tallest one's height.
    const hidden = within(box()).getByText("drawer mockup").closest("[aria-hidden='true']");
    expect(hidden).toBeTruthy();
    expect(hidden?.querySelector("[tabindex='0']")).toBeNull();
  });
});

describe("QuestionOptionRow", () => {
  function renderRow(children: React.ReactNode) {
    return render(
      <QuestionOptionRow
        id="other"
        name="q"
        label="Other…"
        multiSelect={false}
        checked
        onToggle={vi.fn()}
      >
        {children}
      </QuestionOptionRow>
    );
  }

  test("keeps a revealed field inside the row's selected surface", () => {
    const { container } = renderRow(<input placeholder="Type a custom answer" />);

    // The highlight has to live on the wrapper that holds *both* the label and
    // the field, or the field hangs off the bottom of the highlighted box.
    const surface = container.querySelector(".bg-muted");
    expect(surface).toBeTruthy();
    expect(
      surface?.contains(screen.getByPlaceholderText("Type a custom answer"))
    ).toBe(true);
  });

  test("keeps a revealed field outside the label", () => {
    renderRow(<input placeholder="Type a custom answer" />);

    // Nested in the label, every click into the field would re-toggle the row.
    const label = screen.getByText("Other…").closest("label");
    expect(label).toBeTruthy();
    expect(
      label?.contains(screen.getByPlaceholderText("Type a custom answer"))
    ).toBe(false);
  });
});
