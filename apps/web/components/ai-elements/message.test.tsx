/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MessageResponse } from "./message";

const { useThemeMock, createCodePluginSpy, streamdownPropsSpy, toastError } = vi.hoisted(() => ({
  toastError: vi.fn(),
  useThemeMock: vi.fn((): { resolvedTheme?: string } => ({ resolvedTheme: "dark" })),
  createCodePluginSpy: vi.fn(),
  streamdownPropsSpy: vi.fn(),
}));

vi.mock("next-themes", () => ({ useTheme: useThemeMock }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: toastError } }));
vi.mock("@streamdown/code", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@streamdown/code")>();
  return {
    ...actual,
    createCodePlugin: (options: Parameters<typeof actual.createCodePlugin>[0]) => {
      createCodePluginSpy(options);
      return actual.createCodePlugin(options);
    },
  };
});

vi.mock("streamdown", async (importOriginal) => {
  const actual = await importOriginal<typeof import("streamdown")>();
  const Spy = (props: Parameters<typeof actual.Streamdown>[0]) => {
    streamdownPropsSpy(props);
    return <actual.Streamdown {...props} />;
  };
  return { ...actual, Streamdown: Spy };
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  createCodePluginSpy.mockClear();
  useThemeMock.mockReturnValue({ resolvedTheme: "dark" });
});

describe("MessageResponse code theme", () => {
  test("keeps one light/dark highlighter while the app theme resolves and shares it across instances", () => {
    useThemeMock.mockReturnValue({ resolvedTheme: undefined });
    const { rerender } = render(<MessageResponse>{"```ts\nconst a = 1;\n```"}</MessageResponse>);

    useThemeMock.mockReturnValue({ resolvedTheme: "dark" });
    rerender(<MessageResponse>{"```ts\nconst b = 2;\n```"}</MessageResponse>);
    render(<MessageResponse>{"```ts\nconst c = 3;\n```"}</MessageResponse>);

    expect(createCodePluginSpy).toHaveBeenCalledTimes(1);
    expect(createCodePluginSpy).toHaveBeenCalledWith({
      themes: ["github-light", "github-dark-high-contrast"],
    });
  });

  test("follows the code diff theme preset", () => {
    window.localStorage.setItem("convoy.code-diff-theme", "catppuccin");
    render(<MessageResponse>{"```ts\nconst a = 1;\n```"}</MessageResponse>);

    expect(createCodePluginSpy).toHaveBeenCalledWith({
      themes: ["catppuccin-latte", "catppuccin-mocha"],
    });
  });

  test("skips heavy plugins on plain text without code fences, math, or CJK (OS-3193)", () => {
    render(<MessageResponse>{"Plain reply with `inline` code."}</MessageResponse>);

    expect(createCodePluginSpy).not.toHaveBeenCalled();
    expect(streamdownPropsSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ plugins: undefined })
    );
  });
});

describe("MessageResponse mermaid theme", () => {
  // mermaid.initialize is global: without an explicit theme, chat inherits
  // whichever theme the artifact editor initialized last.
  test.each([
    ["dark", "dark"],
    ["light", "neutral"],
  ])("app theme %s renders diagrams with mermaid theme %s", (appTheme, mermaidTheme) => {
    useThemeMock.mockReturnValue({ resolvedTheme: appTheme });
    render(<MessageResponse>{"text"}</MessageResponse>);

    expect(streamdownPropsSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ mermaid: { config: { theme: mermaidTheme } } })
    );
  });
});

describe("MessageResponse mermaid fences", () => {
  // Streamdown draws a diagram once it scrolls into view; jsdom has no observer.
  beforeEach(() => void vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} }));
  afterEach(() => void vi.unstubAllGlobals());

  // Own remark plugins replace Streamdown's defaults, as GithubMarkdown's do.
  test.each([
    ["mermaid", undefined],
    ["Mermaid", undefined],
    ["MERMAID", undefined],
    ["Mermaid", []],
  ])("a %s fence renders as a diagram (remark plugins: %j)", async (language, remarkPlugins) => {
    const { container } = render(
      <MessageResponse remarkPlugins={remarkPlugins}>{`- item\n\n  \`\`\`${language}\n  graph TD; A-->B\n  \`\`\``}</MessageResponse>
    );

    await waitFor(() => expect(container.querySelector('[data-streamdown="mermaid-block"]')).not.toBeNull());
  });
});

describe("MessageResponse streaming animation", () => {
  test("drops the animation when streaming ends, even if the text is unchanged", () => {
    const { rerender } = render(<MessageResponse isAnimating>{"a b"}</MessageResponse>);
    rerender(<MessageResponse isAnimating={false}>{"a b"}</MessageResponse>);

    expect(streamdownPropsSpy).toHaveBeenLastCalledWith(expect.objectContaining({ isAnimating: false }));
  });
});

describe("MessageResponse link safety", () => {
  test("keeps rejected link labels as text without adding a warning", () => {
    const { container } = render(
      <MessageResponse>
        {"[Episodes](file:///tmp/videos) and [Copy](sandbox:/mnt/data/copy.md) and [Unsafe](javascript:alert(1))"}
      </MessageResponse>
    );

    expect(container.textContent).toBe("Episodes and Copy and Unsafe");
    expect(container.querySelector("a, button, [data-href]")).toBeNull();
  });

  test("portals the confirm dialog out of the message container (OS-2047)", async () => {
    const { container } = render(<MessageResponse>{"[docs](https://example.com/a)"}</MessageResponse>);

    fireEvent.click(await screen.findByRole("button", { name: "docs" }));

    const dialog = await screen.findByRole("dialog");
    expect(container.contains(dialog)).toBe(false);
    expect(dialog.textContent).toContain("https://example.com/a");
  });

  test("opens the link and closes the dialog on confirm", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    render(<MessageResponse>{"[docs](https://example.com/a)"}</MessageResponse>);

    fireEvent.click(await screen.findByRole("button", { name: "docs" }));
    fireEvent.click(await screen.findByRole("button", { name: /open link/i }));

    expect(open).toHaveBeenCalledWith("https://example.com/a", "_blank", "noreferrer");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("MessageResponse components", () => {
  test("uses a caller's component override (OS-2403)", () => {
    const { container } = render(
      <MessageResponse components={{ img: (props) => <i data-testid="caller-img" title={props.alt} /> }}>
        {"![Ready](https://example.com/ready.svg)"}
      </MessageResponse>
    );

    expect(screen.getByTestId("caller-img").title).toBe("Ready");
    expect(container.querySelector('[data-streamdown="image-wrapper"]')).toBeNull();
  });
});

describe("MessageResponse table copy (OS-2885)", () => {
  test("copies a table as aligned text from its copy menu", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("ClipboardItem", class { constructor(readonly items: Record<string, Blob>) {} });
    Object.defineProperty(navigator, "clipboard", { value: { write }, configurable: true });
    render(<MessageResponse>{"| Name | Status |\n| --- | --- |\n| OS-1 | Done |"}</MessageResponse>);

    fireEvent.keyDown(screen.getByRole("button", { name: "Copy table" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy as aligned text" }));

    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    const blob = (write.mock.calls[0][0][0] as { items: Record<string, Blob> }).items["text/plain"];
    const text = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsText(blob);
    });
    expect(text).toBe("Name  Status\n----  ------\nOS-1  Done");
    vi.unstubAllGlobals();
  });

  test("names the size limit when a table is too large for an image", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("ClipboardItem", class { constructor(readonly items: Record<string, unknown>) {} });
    Object.defineProperty(navigator, "clipboard", { value: { write }, configurable: true });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      measureText: () => ({ width: 40 }),
    } as never);
    const rows = Array.from({ length: 1100 }, (_, i) => `| OS-${i} | Done |`).join("\n");
    render(<MessageResponse>{`| Task | Status |\n| --- | --- |\n${rows}`}</MessageResponse>);

    fireEvent.keyDown(screen.getByRole("button", { name: "Copy table" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy as image" }));

    await vi.waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Table is too large for an image. Copy it as HTML or aligned text.")
    );
    expect(write).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
});
