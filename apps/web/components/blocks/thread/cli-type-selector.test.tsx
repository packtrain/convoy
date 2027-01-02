/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi, onTestFinished } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { CliTypeSelector } from "./cli-type-selector";

vi.mock("@/components/custom/tooltip-ext", () => ({
  TooltipExt: ({ children, content }: { children: ReactNode; content: string }) => (
    <span data-tooltip-content={content}>{children}</span>
  ),
}));

vi.mock("@/components/ui/dropdown-menu", async () => {
  const { useEffect } = await import("react");
  return {
    // Opens once on mount and reflects the controlled open state, so tests can
    // observe whether a pick closes the menu (Radix itself can't open in jsdom).
    DropdownMenu: ({
      children,
      open,
      onOpenChange,
    }: {
      children: ReactNode;
      open?: boolean;
      onOpenChange?: (open: boolean) => void;
    }) => {
      // eslint-disable-next-line react-hooks/exhaustive-deps
      useEffect(() => onOpenChange?.(true), []);
      return (
        <div data-testid="dropdown-menu-root" data-open={String(open ?? false)}>
          {children}
        </div>
      );
    },
    DropdownMenuTrigger: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({
    children,
    className,
  }: {
    children: ReactNode;
    className?: string;
  }) => (
    <div className={className} data-testid="dropdown-menu-content">
      {children}
    </div>
  ),
  DropdownMenuItem: ({
    children,
    disabled,
    onClick,
    title,
    "aria-label": ariaLabel,
    ...aria
  }: {
    children: ReactNode;
    disabled?: boolean;
    onClick?: () => void;
    title?: string;
    "aria-label"?: string;
    role?: string;
    "aria-checked"?: boolean;
    "aria-describedby"?: string;
  }) => (
    <button
      type="button"
      disabled={disabled}
      title={title}
      aria-label={ariaLabel}
      role={aria.role}
      aria-checked={aria["aria-checked"]}
      aria-describedby={aria["aria-describedby"]}
      data-testid={`item-${typeof children === "string" ? children : "custom"}`}
      onClick={onClick}
    >
      {children}
    </button>
  ),
  DropdownMenuLabel: ({ children, id }: { children: ReactNode; id?: string }) => (
    <div id={id}>{children}</div>
  ),
  DropdownMenuSeparator: () => <div />,
  DropdownMenuPortal: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuSub: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuSubTrigger: ({
    children,
    disabled,
    "aria-label": ariaLabel,
  }: {
    children: ReactNode;
    disabled?: boolean;
    "aria-label"?: string;
  }) => (
    <button type="button" disabled={disabled} aria-label={ariaLabel}>
      {children}
    </button>
  ),
    DropdownMenuSubContent: ({ children, ...props }: { children: ReactNode; "aria-describedby"?: string }) => (
      <div aria-describedby={props["aria-describedby"]}>{children}</div>
    ),
  };
});

describe("CliTypeSelector", () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  test("locked selector skips the cli-type list and shows current runtime options directly", () => {
    render(
      <CliTypeSelector
        value="claude-code"
        cliModel="default"
        onChange={vi.fn()}
        allowedCliTypes={["claude-code"]}
      />
    );

    // Other CLI types are not listed at all.
    expect(screen.queryByText("Codex")).toBeNull();
    expect(screen.queryByText("OpenCode")).toBeNull();
    // The active runtime's model options are the top-level menu.
    expect(screen.getByRole("button", { name: /^Opus 5\.5$/i })).toBeDefined();
  });

  test("names the AWS provider, Region and limits for Codex on Mantle (OS-2105)", () => {
    render(
      <CliTypeSelector
        value="codex"
        cliModel="default"
        onChange={vi.fn()}
        allowedCliTypes={["codex"]}
        availableClis={[{ type: "codex", version: "0.156.1", provider: "mantle", region: "us-east-1" }]}
      />
    );

    expect(screen.getByText("AWS Bedrock (Mantle) · us-east-1")).toBeDefined();
    expect(screen.getByText(/No Fast mode or image generation/)).toBeDefined();
    expect(screen.getByText(/Select a supported model/)).toBeDefined();
    // Only the Reasoning "Default" remains; the machine-default model is hidden.
    expect(screen.getAllByRole("button", { name: /^Default$/ })).toHaveLength(1);
    expect(screen.getByRole("button", { name: /^GPT-6 Sol$/ })).toBeDefined();
  });

  test("offers a native Codex connection's AWS keys and names the selected key's provider (OS-2845)", () => {
    const onCliModelChange = vi.fn();
    render(
      <CliTypeSelector
        value="codex"
        cliModel="gpt-6-sol@work-mantle"
        onChange={vi.fn()}
        onCliModelChange={onCliModelChange}
        allowedCliTypes={["codex"]}
        availableClis={[{ type: "codex", version: "0.169.0", keys: [{ name: "work-mantle", provider: "mantle", region: "us-east-1" }] }]}
      />
    );

    expect(screen.getByText("AWS Bedrock (Mantle) · us-east-1")).toBeDefined();
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Default key" }));
    expect(onCliModelChange).toHaveBeenLastCalledWith("gpt-6-sol");
    // The Mantle key has no machine-default model, so a pick of it runs on the connection.
    fireEvent.click(screen.getByRole("button", { name: /^Default.*model info/ }));
    expect(onCliModelChange).toHaveBeenLastCalledWith("default");
  });

  test("a key without the selected model picks its default model instead of staying disabled (OS-2845)", () => {
    const onCliModelChange = vi.fn();
    render(
      <CliTypeSelector
        value="codex"
        cliModel="default"
        onChange={vi.fn()}
        onCliModelChange={onCliModelChange}
        allowedCliTypes={["codex"]}
        availableClis={[{ type: "codex", version: "0.169.0", keys: [{ name: "work-mantle", provider: "mantle", region: "us-east-1" }] }]}
      />
    );

    const row = screen.getByRole("menuitemradio", { name: "work-mantle key" }) as HTMLButtonElement;
    expect(row.disabled).toBe(false);
    expect(row.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("menuitemradio", { name: "Default key", description: "This machine's Codex sign-in" })).toBeDefined();
    fireEvent.click(row);
    expect(onCliModelChange).toHaveBeenLastCalledWith("gpt-6-sol@work-mantle");
  });

  test("a key row in another runtime's submenu switches to that runtime's default model (OS-2845)", () => {
    // The last key sent on Codex, remembered with its model.
    window.localStorage.setItem(
      "convoy.remembered-new-thread-cli-models",
      JSON.stringify({ version: 1, modelsByCliType: { codex: "gpt-6-luna@aws-k" } })
    );
    const onChange = vi.fn();
    const onCliModelChange = vi.fn();
    render(
      <CliTypeSelector
        value="claude-code"
        cliModel="opus-5-5"
        onChange={onChange}
        onCliModelChange={onCliModelChange}
        favoriteCombos={[{ cliType: "codex", cliModel: "gpt-6-sol", isAvailable: true }]}
        availableClis={[
          { type: "claude-code", version: "2.1.325", provider: "anthropic" },
          { type: "codex", version: "0.169.0", provider: "bedrock", region: "us-east-1", keys: [{ name: "aws-k", provider: "mantle", region: "us-east-1" }] },
        ]}
      />
    );

    // Nothing is selected in a submenu the composer isn't on, so no key reads as checked.
    expect(screen.getByRole("menuitemradio", { name: "Default key" }).getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "aws-k key" }));
    expect(onChange).toHaveBeenLastCalledWith("codex");
    expect(onCliModelChange).toHaveBeenLastCalledWith("gpt-6-sol@aws-k");

    // Off Codex, a model or favorite pick runs on Codex's last-used key.
    fireEvent.click(screen.getByRole("button", { name: /^GPT-6\.3 Astra$/ }));
    expect(onCliModelChange).toHaveBeenLastCalledWith("gpt-6.3-astra@aws-k");
    fireEvent.click(within(screen.getByTestId("dropdown-menu-content")).getAllByRole("button", { name: /^GPT-6 Sol$/ })[0]!);
    expect(onCliModelChange).toHaveBeenLastCalledWith("gpt-6-sol@aws-k");
  });

  test("keeps the login notice inside the runtime's submenu, one line with a copy action (OS-2654)", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(
      <CliTypeSelector
        value="codex"
        cliModel="default"
        onChange={vi.fn()}
        availableClis={[
          { type: "claude-code", version: "2.1.52", provider: "anthropic", login: "signed-out" },
          { type: "codex", version: "0.156.1" },
        ]}
      />
    );

    // The list row stays one line: no caption, so it matches the other rows' height.
    expect(screen.getByRole("button", { name: /^Claude Code$/ })).toBeDefined();
    // The submenu header: the state in the warning token, then the command.
    const notice = screen.getByText("Not logged in");
    expect(notice.className).toContain("text-warning");
    const header = notice.closest("[id]");
    expect(header?.textContent).toBe("Not logged in · claude auth login");
    // Keyboard entry into the submenu reads the header.
    expect(document.querySelector(`[aria-describedby~="${header?.id}"]`)).not.toBeNull();
    // The worker reports a new login on its own: no reload command anywhere.
    expect(screen.queryByText(/convoy service reload/)).toBeNull();
    expect(screen.queryByText("codex login --device-auth")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Copy claude auth login" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("claude auth login"));
    // Sending stays allowed: the runtime is still selectable.
    expect(screen.getByRole("button", { name: /^Claude Code$/ }).hasAttribute("disabled")).toBe(false);
    // The closed trigger is unmarked: Codex is selected.
    expect(screen.getByTitle(/^Codex|^GPT|^Default/).textContent).not.toContain("Not logged in");
  });

  // Closest is the login notice above; this one marks model rows, and its runtime is logged in (OS-3488).
  test("says which models work best with a newer Claude Code, and how to update it (OS-3488)", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const onCliModelChange = vi.fn();
    const props = { value: "claude-code" as const, cliModel: "default", onChange: vi.fn(), onCliModelChange, allowedCliTypes: ["claude-code" as const] };
    const { rerender } = render(<CliTypeSelector {...props} availableClis={[{ type: "claude-code", version: "2.1.340" }]} />);

    expect(screen.getAllByText("Works best with Claude Code 2.1.354 or later.")).toHaveLength(2);
    expect(screen.getByRole("button", { name: /^Opus 5\.5$/ })).toBeDefined();
    // The model still runs there, so the row stays selectable.
    fireEvent.click(screen.getByRole("button", { name: /^Opus 5\.6\s?Works best/ }));
    expect(onCliModelChange).toHaveBeenLastCalledWith("opus-5-6");
    fireEvent.click(screen.getByRole("button", { name: /^Copy command\.\s?This machine has Claude Code 2\.1\.340\.\s?Run claude update, then reconnect it\.$/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("claude update"));
    // A refused write, then no clipboard at all, as on a plain-HTTP install.
    const copyFailed = vi.spyOn(toast, "error");
    writeText.mockRejectedValueOnce(new Error("denied"));
    fireEvent.click(screen.getByRole("button", { name: /Run claude update/ }));
    await waitFor(() => expect(copyFailed).toHaveBeenCalledWith("Could not copy. Run: claude update"));
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    fireEvent.click(screen.getByRole("button", { name: /Run claude update/ }));
    await waitFor(() => expect(copyFailed).toHaveBeenCalledTimes(2));

    // A search keeps the command while a match has the note, and only then.
    const search = screen.getByPlaceholderText("Search models…");
    fireEvent.change(search, { target: { value: "opus 5.6" } });
    expect(screen.getByRole("button", { name: /Run claude update/ })).toBeDefined();
    fireEvent.change(search, { target: { value: "opus 4.7" } });
    expect(screen.queryByRole("button", { name: /Run claude update/ })).toBeNull();
    fireEvent.change(search, { target: { value: "" } });

    rerender(<CliTypeSelector {...props} availableClis={[{ type: "claude-code", version: "2.1.354" }]} />);
    expect(screen.queryByText(/Works best with/)).toBeNull();
    expect(screen.queryByRole("button", { name: /claude update/ })).toBeNull();
  });

  test("marks the closed trigger when the selected runtime is logged out (OS-2654)", () => {
    render(
      <CliTypeSelector
        value="claude-code"
        cliModel="default"
        onChange={vi.fn()}
        availableClis={[{ type: "claude-code", version: "2.1.52", login: "signed-out" }]}
      />
    );

    const trigger = screen.getByTitle(/· Not logged in$/);
    // Read after the runtime, and drawn as a warning dot on its icon.
    expect(trigger.textContent).toMatch(/Claude Code.* \(not logged in\)/);
    // A ring cuts the dot out of the runtime's own logo.
    expect(trigger.querySelector(".bg-warning")?.className).toContain("ring-background");
  });

  test("notes the missing hosted web search on Bedrock Runtime (OS-2105)", () => {
    render(
      <CliTypeSelector
        value="codex"
        cliModel="gpt-6-sol"
        onChange={vi.fn()}
        allowedCliTypes={["codex"]}
        availableClis={[{ type: "codex", version: "0.156.1", provider: "bedrock", region: "us-west-2" }]}
      />
    );

    expect(screen.getByText("AWS Bedrock · us-west-2")).toBeDefined();
    expect(screen.getByText(/hosted web search/)).toBeDefined();
    expect(screen.queryByText(/Select a supported model/)).toBeNull();
  });

  test("locked model selector is wide enough for model and effort labels", () => {
    render(
      <CliTypeSelector
        value="codex"
        cliModel="gpt-5.6-luna"
        cliEffort="high"
        onChange={vi.fn()}
        allowedCliTypes={["codex"]}
      />
    );

    // Grows from 224px to 320px to fit its rows (OS-3165).
    expect([...screen.getByTestId("dropdown-menu-content").classList]).toEqual(
      expect.arrayContaining(["w-max", "min-w-56", "max-w-80"]),
    );
  });

  test("locked selector still changes the model without firing a type change", () => {
    const onChange = vi.fn();
    const onCliModelChange = vi.fn();

    render(
      <CliTypeSelector
        value="claude-code"
        cliModel="default"
        onChange={onChange}
        onCliModelChange={onCliModelChange}
        allowedCliTypes={["claude-code"]}
      />
    );

    fireEvent.click(screen.getAllByRole("button", { name: /^Opus 5\.5$/i })[0]);

    expect(onChange).not.toHaveBeenCalled();
    expect(onCliModelChange).toHaveBeenCalledWith("opus-5-5");
  });

  test.each([
    ["claude-code", "opus-5-5"],
    ["cursor", "claude-opus-5-5"],
  ] as const)("selects Opus 5.5 for %s", (cliType, model) => {
    const onCliModelChange = vi.fn();
    render(<CliTypeSelector value={cliType} cliModel="default" onChange={vi.fn()}
      onCliModelChange={onCliModelChange} allowedCliTypes={[cliType]} />);
    fireEvent.click(screen.getAllByRole("button", { name: /^Opus 5\.5$/i })[0]);
    expect(onCliModelChange).toHaveBeenCalledWith(model);
  });

  test("uses pointer cursor when enabled", () => {
    render(<CliTypeSelector value="claude-code" onChange={vi.fn()} />);

    const trigger = screen.getByTitle("Claude Code");
    expect(trigger.classList.contains("cursor-pointer")).toBe(true);
  });

  test("uses default cursor when disabled", () => {
    render(<CliTypeSelector value="claude-code" onChange={vi.fn()} disabled />);

    const trigger = screen.getByTitle("Claude Code");
    expect(trigger.classList.contains("cursor-default")).toBe(true);
  });

  test("trigger label truncates instead of widening a narrow footer (OS-2144)", () => {
    render(<CliTypeSelector value="claude-code" cliModel="opus" cliEffort="high" onChange={vi.fn()} />);

    const trigger = screen.getByTitle("Opus");
    expect(trigger.classList.contains("min-w-0")).toBe(true);
    expect(trigger.classList.contains("shrink")).toBe(true);
    expect(trigger.classList.contains("shrink-0")).toBe(false);
    // A space between them, so the button's accessible name isn't "OpusHigh".
    expect(trigger.textContent).toBe("Opus High");
    expect(trigger.querySelector("span.truncate")?.textContent).toContain("Opus");
  });

  test("shows the selected Claude model in the trigger label", () => {
    render(
      <CliTypeSelector
        value="claude-code"
        cliModel="opus"
        onChange={vi.fn()}
      />
    );

    expect(screen.getByTitle("Opus")).toBeDefined();
  });

  test.each([
    ["claude-code", "opus", "Opus", /^Opus(?: \(1M\))?$/i],
    ["cursor", "claude-opus-4-8", "Opus 4.8", /^Opus 4\.8$/i],
  ] as const)("keeps the stored %s model label without offering Opus 4.8", (cliType, cliModel, label, retiredLabel) => {
    render(
      <CliTypeSelector value={cliType} cliModel={cliModel} onChange={vi.fn()}
        allowedCliTypes={[cliType]} />
    );
    expect(screen.getByTitle(label)).toBeDefined();
    const modelRows = screen.getAllByTestId("item-custom");
    expect(modelRows.some((row) => retiredLabel.test(row.textContent ?? ""))).toBe(false);
  });

  test("shows explicit Opus 4.7 labels when that model is selected", () => {
    render(
      <CliTypeSelector
        value="claude-code"
        cliModel="opus-4-7"
        onChange={vi.fn()}
      />
    );

    expect(screen.getByTitle("Opus 4.7")).toBeDefined();
  });

  test("uses provider-aware labels from the selected Claude runtime when available", () => {
    render(
      <CliTypeSelector
        value="claude-code"
        cliModel="sonnet-1m"
        availableClis={[
          {
            type: "claude-code",
            version: "2.1.52",
            provider: "bedrock",
          },
        ]}
        onChange={vi.fn()}
      />
    );

    expect(screen.getByTitle("Sonnet 5 (1M)")).toBeDefined();
  });

  test("selecting a model on the current cli keeps the type change silent", () => {
    const onChange = vi.fn();
    const onCliModelChange = vi.fn();

    render(
      <CliTypeSelector
        value="claude-code"
        cliModel="default"
        onChange={onChange}
        onCliModelChange={onCliModelChange}
      />
    );

    fireEvent.click(screen.getAllByRole("button", { name: /^Opus 5\.5$/i })[0]);

    // Re-firing the type change would reset model/effort to defaults.
    expect(onChange).not.toHaveBeenCalled();
    expect(onCliModelChange).toHaveBeenCalledWith("opus-5-5");
  });

  test("selecting a model on another cli switches the type first", () => {
    const onChange = vi.fn();
    const onCliModelChange = vi.fn();

    render(
      <CliTypeSelector
        value="codex"
        cliModel="default"
        onChange={onChange}
        onCliModelChange={onCliModelChange}
      />
    );

    fireEvent.click(screen.getAllByRole("button", { name: /^Opus 5\.5$/i })[0]);

    expect(onChange).toHaveBeenCalledWith("claude-code");
    expect(onCliModelChange).toHaveBeenCalledWith("opus-5-5");
  });

  test("selecting the Fable 5 submenu model updates both cli type and model", () => {
    const onChange = vi.fn();
    const onCliModelChange = vi.fn();

    render(
      <CliTypeSelector
        value="claude-code"
        cliModel="default"
        onChange={onChange}
        onCliModelChange={onCliModelChange}
        availableClis={[
          {
            type: "claude-code",
            version: "2.1.52",
            provider: "bedrock",
          },
        ]}
      />
    );

    // Cursor's model list also offers a "Fable 5"; Claude's submenu entry
    // renders first (CLI_TYPE_SELECTOR_ORDER).
    fireEvent.click(screen.getAllByRole("button", { name: /^Fable 5$/i })[0]);

    expect(onChange).not.toHaveBeenCalled();
    expect(onCliModelChange).toHaveBeenCalledWith("fable");
  });

  test("cursor groups models into provider submenus with per-group reasoning", () => {
    const onChange = vi.fn();
    const onCliModelChange = vi.fn();
    const onCliEffortChange = vi.fn();

    render(
      <CliTypeSelector
        value="claude-code"
        cliModel="default"
        onChange={onChange}
        onCliModelChange={onCliModelChange}
        onCliEffortChange={onCliEffortChange}
      />
    );

    // Provider headers render as submenu triggers.
    expect(
      screen.getByRole("button", { name: /Moonshot AI/i }),
    ).toBeDefined();

    // Reasoning inside the Anthropic group ("Thinking" exists only there).
    fireEvent.click(screen.getByRole("button", { name: /^Thinking$/i }));
    expect(onChange).toHaveBeenCalledWith("cursor");
    expect(onCliEffortChange).toHaveBeenCalledWith("thinking");

    // Model selection still works from a provider group.
    fireEvent.click(screen.getByRole("button", { name: /^Kimi K2.7 Code$/i }));
    expect(onCliModelChange).toHaveBeenCalledWith("kimi-k2.7-code");
  });

  test("filters long model lists through the search input", () => {
    render(
      <CliTypeSelector
        value="cursor"
        cliModel="default"
        onChange={vi.fn()}
        onCliModelChange={vi.fn()}
        allowedCliTypes={["cursor"]}
      />
    );

    // Cursor's catalog exceeds the threshold, so its list has a filter.
    const search = screen.getByPlaceholderText("Search models…");
    expect(search.closest("[data-slot=dropdown-search-input-wrapper]")).not.toBeNull();
    fireEvent.change(search, { target: { value: "kimi" } });

    expect(
      screen.getByRole("button", { name: /^Kimi K2.7 Code$/i }),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: /^Composer 2.5$/i })).toBeNull();
    // The grouped list turning into flat results must not remount the field, or focus drops after one character (OS-2802).
    expect(screen.getByPlaceholderText("Search models…")).toBe(search);
  });

  // Closest test is Cursor's provider groups; keys are Claude-only (OS-2802).
  test("picks the key in its own section and keeps the model", () => {
    // Last used lists a model once, whatever key it ran on.
    window.localStorage.setItem(
      "convoy.remembered-new-thread-cli-models",
      JSON.stringify({
        version: 1,
        modelsByCliType: {},
        combosByCliType: {
          "claude-code": [
            { cliModel: "opus-5-5@work", cliEffort: "high" },
            { cliModel: "opus-5-5", cliEffort: "high" },
          ],
        },
      })
    );
    const onCliModelChange = vi.fn();
    const props = {
      value: "claude-code" as const,
      allowedCliTypes: ["claude-code" as const],
      onChange: vi.fn(),
      onCliModelChange,
      availableClis: [{ type: "claude-code" as const, version: "2.1.325", provider: "anthropic" as const, keys: [{ name: "work", provider: "bedrock" as const }] }],
    };
    const { rerender } = render(<CliTypeSelector {...props} cliModel="opus-5-5" />);

    // Each model shows once in the menu; keys are rows of their own, not submenus.
    expect(within(screen.getByTestId("dropdown-menu-content")).getAllByRole("button", { name: /^Opus 5\.5$/ })).toHaveLength(1);
    expect(screen.getByText("Key")).toBeDefined();
    // Each row's icon names the key's type on hover, and the row says it to screen readers.
    expect(within(screen.getByRole("menuitemradio", { name: "work key" })).getByTitle("AWS Bedrock")).toBeDefined();
    expect(within(screen.getByRole("menuitemradio", { name: "Default key" })).getByTitle("This machine's Claude sign-in")).toBeDefined();
    expect(screen.getByRole("menuitemradio", { name: "work key", description: "AWS Bedrock" })).toBeDefined();
    expect(screen.getByRole("menuitemradio", { name: "Default key" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "work key" }));
    expect(onCliModelChange).toHaveBeenLastCalledWith("opus-5-5@work");

    rerender(<CliTypeSelector {...props} cliModel="opus-5-5@work" />);
    fireEvent.click(screen.getByRole("button", { name: /^Sonnet 5\.5$/ }));
    expect(onCliModelChange).toHaveBeenLastCalledWith("sonnet-5-5@work");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Default key" }));
    expect(onCliModelChange).toHaveBeenLastCalledWith("opus-5-5");

    // A Last used row keeps the selected key, like a model pick.
    fireEvent.click(screen.getByRole("button", { name: /^Opus 5\.5\s?High$/ }));
    expect(onCliModelChange).toHaveBeenLastCalledWith("opus-5-5@work");

    // A known usage limit adds a line to its key's row for the selected model; the row stays enabled (OS-2974).
    // Only Date is faked, so the menu's own timers still run.
    const now = 1_800_000_000_000;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    onTestFinished(() => void vi.useRealTimers());
    const keyUsageLimits = [
      { cliType: "claude-code" as const, key: "work", recordedAt: now },
      { cliType: "claude-code" as const, model: "sonnet-5-5", resetsAt: now + 90 * 60_000, recordedAt: now },
    ];
    rerender(<CliTypeSelector {...props} cliModel="opus-5-5@work" keyUsageLimits={keyUsageLimits} />);
    const workRow = screen.getByRole("menuitemradio", { name: "work key", description: "AWS Bedrock. Recent usage limit" }) as HTMLButtonElement;
    expect(workRow.disabled).toBe(false);
    expect(within(workRow).getByText("Recent usage limit")).toBeDefined();
    expect(screen.getByRole("menuitemradio", { name: "Default key", description: "This machine's Claude sign-in" })).toBeDefined();
    rerender(<CliTypeSelector {...props} cliModel="sonnet-5-5@work" keyUsageLimits={keyUsageLimits} />);
    // A model-only limit names its model.
    expect(screen.getByRole("menuitemradio", { name: "Default key", description: "This machine's Claude sign-in. Sonnet 5.5 limit · resets in\u00a01h\u00a030m" })).toBeDefined();

    // So does a favorite, which stores no key; it reads as selected on any key.
    rerender(
      <CliTypeSelector
        {...props}
        cliModel="sonnet-5-5@work"
        cliEffort="high"
        favoriteCombos={[{ cliType: "claude-code", cliModel: "sonnet-5-5", cliEffort: "high", isAvailable: true }]}
      />
    );
    const favorite = within(screen.getByTestId("dropdown-menu-content")).getByRole("button", { name: /^Sonnet 5\.5\s?High$/ });
    expect(favorite.querySelector(".lucide-check")).not.toBeNull();
    fireEvent.click(favorite);
    expect(onCliModelChange).toHaveBeenLastCalledWith("sonnet-5-5@work");

    // A retired slot the key has no option for leaves the key disabled.
    rerender(<CliTypeSelector {...props} cliModel="opus" />);
    // The reason is text, not only a hover title, so keyboard and screen-reader users get it.
    const disabledRow = screen.getByRole("menuitemradio", { name: "work key", description: "AWS Bedrock. This key doesn't offer the selected model" }) as HTMLButtonElement;
    expect(disabledRow.disabled).toBe(true);
  });

  test("model search sits flush with the menu rows below it", () => {
    render(
      <CliTypeSelector
        value="cursor"
        cliModel="default"
        onChange={vi.fn()}
        onCliModelChange={vi.fn()}
        allowedCliTypes={["cursor"]}
      />
    );

    // The menu already pads p-1 and rows are 28px; the search must not add its own inset.
    const search = screen.getByPlaceholderText("Search models…");
    const wrapper = search.closest("[data-slot=dropdown-search-input-wrapper]");
    const frame = search.closest("[data-slot=input-group]");
    expect(wrapper?.className).toContain("p-0");
    expect(wrapper?.className).toContain("pb-1");
    expect(frame?.className).toContain("h-7");
  });

  test("selecting a reasoning effort updates cli type and effort", () => {
    const onChange = vi.fn();
    const onCliEffortChange = vi.fn();

    render(
      <CliTypeSelector
        value="claude-code"
        cliModel="default"
        cliEffort="default"
        onChange={onChange}
        onCliEffortChange={onCliEffortChange}
      />
    );

    // First "High" entry belongs to the Claude submenu (selector order).
    fireEvent.click(screen.getAllByRole("button", { name: /^High$/ })[0]);

    // Same-cli effort selection must not re-fire the type change (it would
    // reset the selected model to default).
    expect(onChange).not.toHaveBeenCalled();
    expect(onCliEffortChange).toHaveBeenCalledWith("high");
  });

  test("shows the effort suffix in the trigger for non-default effort", () => {
    render(
      <CliTypeSelector
        value="codex"
        cliModel="gpt-5.5"
        cliEffort="xhigh"
        onChange={vi.fn()}
      />
    );

    const trigger = screen.getByTitle("GPT-5.5");
    expect(trigger.textContent).toContain("Extra high");
  });

  test("shows no effort suffix for the default effort", () => {
    render(
      <CliTypeSelector
        value="codex"
        cliModel="gpt-5.5"
        cliEffort="default"
        onChange={vi.fn()}
      />
    );

    expect(screen.getByTitle("GPT-5.5").textContent).not.toContain("Default");
  });

  test("shows tooltip affordance for the Claude default model option", () => {
    render(
      <CliTypeSelector
        value="claude-code"
        cliModel="default"
        onChange={vi.fn()}
      />
    );

    // One affordance per runtime with a "default" model (Claude + Codex + OpenCode + Cursor).
    expect(screen.getAllByLabelText("Default model info")).toHaveLength(4);
    expect(
      screen.getByText((_, element) =>
        element?.getAttribute("data-tooltip-content") ===
        "This is the default that the user has set up in the Claude Code CLI."
      )
    ).toBeDefined();
  });

  test("shows remembered last-used combos and applies model + effort together", () => {
    window.localStorage.setItem(
      "convoy.remembered-new-thread-cli-models",
      JSON.stringify({
        version: 1,
        modelsByCliType: {},
        combosByCliType: {
          codex: [
            { cliModel: "gpt-5.5", cliEffort: "medium" },
            { cliModel: "gpt-5.4", cliEffort: "default" },
          ],
        },
      })
    );

    const onChange = vi.fn();
    const onCliModelChange = vi.fn();
    const onCliEffortChange = vi.fn();

    render(
      <CliTypeSelector
        value="claude-code"
        cliModel="default"
        onChange={onChange}
        onCliModelChange={onCliModelChange}
        onCliEffortChange={onCliEffortChange}
      />
    );

    expect(screen.getByText("Last used")).toBeDefined();
    // Only combo rows carry a combined "model + effort" label.
    fireEvent.click(screen.getByRole("button", { name: /^GPT-5\.5\s?Medium$/ }));

    expect(onChange).toHaveBeenCalledWith("codex");
    expect(onCliModelChange).toHaveBeenCalledWith("gpt-5.5");
    expect(onCliEffortChange).toHaveBeenCalledWith("medium");
  });

  test.each([
    ["claude-code", "opus", "Opus"],
    ["cursor", "claude-opus-4-8", "Opus 4.8"],
  ] as const)("preserves the label and selection of retired %s recents", (cliType, cliModel, label) => {
    window.localStorage.setItem(
      "convoy.remembered-new-thread-cli-models",
      JSON.stringify({
        version: 1,
        modelsByCliType: {},
        combosByCliType: { [cliType]: [{ cliModel, cliEffort: "default" }] },
      }),
    );
    const onCliModelChange = vi.fn();
    render(
      <CliTypeSelector
        value={cliType}
        allowedCliTypes={[cliType]}
        onChange={vi.fn()}
        onCliModelChange={onCliModelChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(onCliModelChange).toHaveBeenCalledWith(cliModel);
  });

  test("shows no last-used section without remembered combos", () => {
    render(<CliTypeSelector value="claude-code" onChange={vi.fn()} />);

    expect(screen.queryByText("Last used")).toBeNull();
  });

  test("renders favorites and applies cli + model + effort", () => {
    const onChange = vi.fn();
    const onCliModelChange = vi.fn();
    const onCliEffortChange = vi.fn();

    render(
      <CliTypeSelector
        value="claude-code"
        cliModel="default"
        onChange={onChange}
        onCliModelChange={onCliModelChange}
        onCliEffortChange={onCliEffortChange}
        favoriteCombos={[
          {
            cliType: "codex",
            cliModel: "gpt-5.5",
            cliEffort: "high",
            isAvailable: true,
          },
        ]}
      />
    );

    expect(screen.getByText("Favorites")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: /^GPT-5\.5\s?High$/ }));

    expect(onChange).toHaveBeenCalledWith("codex");
    expect(onCliModelChange).toHaveBeenCalledWith("gpt-5.5");
    expect(onCliEffortChange).toHaveBeenCalledWith("high");
  });

  test("favorites are sorted by cli, then by model label", () => {
    render(
      <CliTypeSelector
        value="claude-code"
        cliModel="default"
        onChange={vi.fn()}
        favoriteCombos={[
          { cliType: "codex", cliModel: "gpt-5.5", isAvailable: true },
          { cliType: "claude-code", cliModel: "sonnet", isAvailable: true },
          { cliType: "claude-code", cliModel: "opus", isAvailable: true },
        ]}
      />
    );

    // Favorites render first in a downward menu, ahead of the runtime list.
    const rows = Array.from(
      screen.getByTestId("dropdown-menu-content").querySelectorAll("button")
    )
      .map((button) => button.textContent ?? "")
      .filter((text) => /^(Opus|Sonnet|GPT-5\.5)$/.test(text));

    expect(rows.slice(0, 3)).toEqual(["Opus", "Sonnet", "GPT-5.5"]);
  });

  test("shows no favorites section without favorite combos", () => {
    render(
      <CliTypeSelector
        value="claude-code"
        onChange={vi.fn()}
        favoriteCombos={[]}
        onToggleFavoriteCombo={vi.fn()}
      />
    );

    expect(screen.queryByText("Favorites")).toBeNull();
  });

  test("star on a last-used row toggles the favorite without selecting it", () => {
    window.localStorage.setItem(
      "convoy.remembered-new-thread-cli-models",
      JSON.stringify({
        version: 1,
        modelsByCliType: {},
        combosByCliType: {
          codex: [{ cliModel: "gpt-5.5", cliEffort: "medium" }],
        },
      })
    );

    const onChange = vi.fn();
    const onCliModelChange = vi.fn();
    const onToggleFavoriteCombo = vi.fn();

    render(
      <CliTypeSelector
        value="claude-code"
        cliModel="default"
        onChange={onChange}
        onCliModelChange={onCliModelChange}
        favoriteCombos={[]}
        onToggleFavoriteCombo={onToggleFavoriteCombo}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Add to favorites" }));

    expect(onToggleFavoriteCombo).toHaveBeenCalledWith({
      cliType: "codex",
      cliModel: "gpt-5.5",
      cliEffort: "medium",
    });
    expect(onChange).not.toHaveBeenCalled();
    expect(onCliModelChange).not.toHaveBeenCalled();
  });

  test("star on a favorite row removes it without selecting it", () => {
    const onCliModelChange = vi.fn();
    const onToggleFavoriteCombo = vi.fn();
    const combo = {
      cliType: "codex" as const,
      cliModel: "gpt-5.5",
      cliEffort: "high",
      isAvailable: true,
    };

    render(
      <CliTypeSelector
        value="claude-code"
        cliModel="default"
        onChange={vi.fn()}
        onCliModelChange={onCliModelChange}
        favoriteCombos={[combo]}
        onToggleFavoriteCombo={onToggleFavoriteCombo}
      />
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Remove from favorites" })
    );

    expect(onToggleFavoriteCombo).toHaveBeenCalledWith(combo);
    expect(onCliModelChange).not.toHaveBeenCalled();
  });

  test("locked selector only shows favorites for the locked runtime", () => {
    render(
      <CliTypeSelector
        value="claude-code"
        cliModel="default"
        onChange={vi.fn()}
        allowedCliTypes={["claude-code"]}
        favoriteCombos={[
          { cliType: "claude-code", cliModel: "opus", isAvailable: true },
          {
            cliType: "codex",
            cliModel: "gpt-5.5",
            cliEffort: "high",
            isAvailable: true,
          },
        ]}
      />
    );

    expect(screen.getByText("Favorites")).toBeDefined();
    expect(screen.queryByText("GPT-5.5")).toBeNull();
  });

  test("unavailable favorite is disabled but can still be unpinned", () => {
    const onChange = vi.fn();
    const onCliModelChange = vi.fn();
    const onToggleFavoriteCombo = vi.fn();
    const combo = {
      cliType: "codex" as const,
      cliModel: "retired-model",
      cliEffort: "high",
      isAvailable: false,
    };

    render(
      <CliTypeSelector
        value="claude-code"
        cliModel="default"
        onChange={onChange}
        onCliModelChange={onCliModelChange}
        favoriteCombos={[combo]}
        onToggleFavoriteCombo={onToggleFavoriteCombo}
      />
    );

    // Clicking the row applies nothing.
    fireEvent.click(
      screen.getByRole("button", { name: /retired-model\s?high/i })
    );
    expect(onChange).not.toHaveBeenCalled();
    expect(onCliModelChange).not.toHaveBeenCalled();

    // The explanatory tooltip is present, and the unpin star still works.
    expect(
      screen.getByTitle(/no longer available for Codex/i)
    ).toBeDefined();
    fireEvent.click(
      screen.getByRole("button", { name: "Remove from favorites" })
    );
    expect(onToggleFavoriteCombo).toHaveBeenCalledWith(combo);
  });

  test("disables a runtime the selected machine does not advertise, and its favorite", () => {
    const onChange = vi.fn();
    const onToggleFavoriteCombo = vi.fn();
    const combo = { cliType: "github-copilot" as const, cliModel: "gpt-6-sol", isAvailable: true };
    render(
      <CliTypeSelector
        value="claude-code"
        onChange={onChange}
        availableClis={[{ type: "claude-code", version: "2.1.329" }]}
        favoriteCombos={[combo]}
        onToggleFavoriteCombo={onToggleFavoriteCombo}
      />
    );
    fireEvent.click(screen.getByTitle("Copilot isn't available on the selected machine."));
    fireEvent.click(screen.getByRole("button", { name: "Remove from favorites" }));
    expect(onToggleFavoriteCombo).toHaveBeenCalledWith(combo);

    for (const name of [/Antigravity/, /Copilot/]) {
      const runtime = screen.getByRole("button", { name });
      expect(runtime.hasAttribute("disabled")).toBe(true);
      fireEvent.click(runtime);
    }
    expect(onChange).not.toHaveBeenCalled();
  });

  test("keeps every runtime enabled while the machine's runtimes are unknown", () => {
    const onChange = vi.fn();
    render(<CliTypeSelector value="claude-code" onChange={onChange} availableClis={[]} favoriteCombos={[{ cliType: "github-copilot", cliModel: "gpt-6-sol", isAvailable: true }]} />);
    fireEvent.click(screen.getByRole("button", { name: "gpt-6-sol" }));
    expect(onChange).toHaveBeenCalledWith("github-copilot");
    expect(screen.getByRole("button", { name: /Antigravity/ }).hasAttribute("disabled")).toBe(false);
    expect(screen.getByRole("button", { name: /Copilot/ }).hasAttribute("disabled")).toBe(false);
  });

  test("omits not-yet-selectable runtimes from the selector list", () => {
    render(<CliTypeSelector value="claude-code" onChange={vi.fn()} />);

    for (const name of ["Gemini CLI", "Amp", "Droid", "CodeRabbit"]) {
      expect(screen.queryByText(name)).toBeNull();
    }
    expect(screen.queryByText("Soon")).toBeNull();
  });

  test("selecting an advertised OpenCode model switches the type and model", () => {
    const onChange = vi.fn();
    const onCliModelChange = vi.fn();

    render(
      <CliTypeSelector
        value="claude-code"
        cliModel="default"
        onChange={onChange}
        onCliModelChange={onCliModelChange}
        availableClis={[
          {
            type: "opencode",
            version: "1.17.13",
            models: [
              {
                slug: "anthropic/claude-sonnet-5",
                name: "Claude Sonnet 5",
              },
            ],
          },
        ]}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /^Claude Sonnet 5$/i }));

    expect(onChange).toHaveBeenCalledWith("opencode");
    expect(onCliModelChange).toHaveBeenCalledWith("anthropic/claude-sonnet-5");
  });

  test("OpenCode shows a Reasoning section from the selected model's variants", () => {
    const onCliEffortChange = vi.fn();

    render(
      <CliTypeSelector
        value="opencode"
        cliModel="anthropic/claude-sonnet-5"
        cliEffort="default"
        onChange={vi.fn()}
        onCliEffortChange={onCliEffortChange}
        availableClis={[
          {
            type: "opencode",
            version: "1.17.13",
            models: [
              {
                slug: "anthropic/claude-sonnet-5",
                name: "Claude Sonnet 5",
                variants: ["low", "high"],
              },
            ],
          },
        ]}
      />
    );

    // High buttons render per runtime in selector order: Claude, Codex, then
    // the OpenCode variant entry.
    fireEvent.click(screen.getAllByRole("button", { name: /^High$/ })[2]);

    expect(onCliEffortChange).toHaveBeenCalledWith("high");
  });

  test("OpenCode shows only the default slot when nothing is advertised", () => {
    render(
      <CliTypeSelector
        value="opencode"
        cliModel="default"
        onChange={vi.fn()}
        availableClis={[{ type: "opencode", version: "1.17.13" }]}
      />
    );

    const trigger = screen.getByTitle("OpenCode");
    expect(trigger).toBeDefined();
    expect(screen.queryByText("Claude Sonnet 5")).toBeNull();
  });

  // The lane-settings menu's props (OS-1813). The stub in its test file only
  // asserts they are passed; the real menu behavior is covered here.
  test("runtime submenu picks keep the menu open; a favorite closes it unless keepOpenOnSelect", () => {
    window.localStorage.setItem(
      "convoy.remembered-new-thread-cli-models",
      JSON.stringify({
        version: 1,
        modelsByCliType: {},
        combosByCliType: { codex: [{ cliModel: "gpt-5.5", cliEffort: "medium" }] },
      })
    );
    const favorite = { cliType: "codex" as const, cliModel: "gpt-5.5", cliEffort: "high", isAvailable: true };
    const open = () => screen.getByTestId("dropdown-menu-root").getAttribute("data-open");
    const { unmount } = render(
      <CliTypeSelector
        value="claude-code"
        cliModel="default"
        onChange={vi.fn()}
        onCliModelChange={vi.fn()}
        onCliEffortChange={vi.fn()}
        favoriteCombos={[favorite]}
        keepOpenOnSelect
      />
    );
    expect(open()).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /^GPT-5\.5\s?High$/ }));
    expect(open()).toBe("true");
    unmount();

    render(
      <CliTypeSelector
        value="claude-code"
        cliModel="default"
        onChange={vi.fn()}
        onCliModelChange={vi.fn()}
        onCliEffortChange={vi.fn()}
        favoriteCombos={[favorite]}
      />
    );
    fireEvent.click(screen.getAllByRole("button", { name: /^Opus 5\.5$/i })[0]);
    expect(open()).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /^GPT-5\.5\s?Medium$/ }));
    expect(open()).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /^GPT-5\.5\s?High$/ }));
    expect(open()).toBe("false");
  });

  test("leadingItems render above the runtime list and trailingItems below it", () => {
    render(
      <CliTypeSelector
        value="claude-code"
        cliModel="default"
        onChange={vi.fn()}
        leadingItems={<div data-testid="leading-marker" />}
        trailingItems={<div data-testid="trailing-marker" />}
      />
    );

    const codexItem = screen.getByText("Codex");
    const leading = screen.getByTestId("leading-marker");
    const trailing = screen.getByTestId("trailing-marker");
    expect(leading.compareDocumentPosition(codexItem) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(trailing.compareDocumentPosition(codexItem) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  test("triggerAriaLabel names the trigger for callers whose label is not the runtime", () => {
    render(
      <CliTypeSelector
        value="claude-code"
        cliModel="default"
        onChange={vi.fn()}
        triggerAriaLabel="Lane Build settings"
      />
    );

    expect(screen.getByRole("button", { name: "Lane Build settings" })).toBeDefined();
  });

  test("an undefined value renders no runtime as selected", () => {
    const { container, unmount } = render(<CliTypeSelector value={undefined} onChange={vi.fn()} />);
    expect(container.querySelectorAll('[class*="lucide-check"]')).toHaveLength(0);
    unmount();

    const selected = render(<CliTypeSelector value="codex" onChange={vi.fn()} />);
    expect(selected.container.querySelectorAll('[class*="lucide-check"]').length).toBeGreaterThan(0);
  });
});
