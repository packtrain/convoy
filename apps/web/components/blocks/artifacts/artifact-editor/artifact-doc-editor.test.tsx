/**
 * @vitest-environment jsdom
 */

import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { ReactNode } from "react";
import type { JSONContent } from "@tiptap/core";
import type { Editor } from "@tiptap/react";
import type { Id } from "@/convex/_generated/dataModel";
import { artifactContentCodec } from "@/convex/lib/contracts/taskDescription";
import { ArtifactDocEditor } from "./index";

const mocks = vi.hoisted(() => ({
  collaborativeDoc: vi.fn(),
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
  sync: null as { content: JSONContent; extensions: [] } | null,
  isMobile: false,
  loading: false,
}));
const mutation = (name: string) => {
  if (!mocks.mutations.has(name)) mocks.mutations.set(name, vi.fn());
  return mocks.mutations.get(name)!;
};

vi.mock("convex/react", () => ({ useMutation: (ref: FunctionReference<"mutation">) => mutation(getFunctionName(ref)) }));
vi.mock("@/hooks/browser/use-mobile", () => ({ useIsMobile: () => mocks.isMobile }));
// No live doc to join unless a test sets `mocks.sync`: the editor renders the read copy, read-only.
vi.mock("@/components/blocks/collaboration", () => ({
  CollaborativeDoc: (props: { readOnly: boolean; loading: ReactNode; children: (synced: typeof mocks.sync) => ReactNode }) => {
    mocks.collaborativeDoc(props);
    return <>{mocks.loading ? props.loading : props.children(mocks.sync)}</>;
  },
}));

beforeAll(() => {
  // Radix Select uses pointer capture and scrollIntoView, which jsdom lacks.
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.scrollIntoView ??= () => {};
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(() => {
  cleanup();
  mocks.sync = null;
  mocks.isMobile = false;
  mocks.loading = false;
  window.history.replaceState(null, "", "/");
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ArtifactDocEditor", () => {
  test("shows the read copy, hands its editor to the host, with a table of contents from its non-empty headings, and leaves Download to the stored string", async () => {
    const markdownRef = { current: null as (() => string) | null };
    const onEditor = vi.fn();
    const renderEditor = (sourceMode: boolean) => (
      <ArtifactDocEditor
        artifactId={"artifact_1" as Id<"artifacts">}
        projectId={"project_1" as Id<"projects">}
        content={"# Goals\n\nShip it.\n\n## \n\n## Steps\n\n- one"}
        title="Plan"
        readOnly
        fullWidth={false}
        scrollContainerRef={{ current: null }}
        markdownRef={markdownRef}
        onEditor={onEditor}
        sourceMode={sourceMode}
      />
    );
    const { rerender } = render(renderEditor(false));

    const editor = await screen.findByRole("textbox", { name: "Artifact editor" });
    expect(editor.getAttribute("contenteditable")).toBe("false");
    expect(within(editor).getByText("Ship it.")).toBeDefined();
    expect(mocks.collaborativeDoc).toHaveBeenCalledWith(expect.objectContaining({ readOnly: true }));

    const toc = await screen.findByRole("navigation", { name: "Plan" });
    expect(within(toc).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Goals", "Steps"]);
    // The blank heading has no entry and no id, so "Steps" still points at its own heading.
    await waitFor(() => expect(document.getElementById("mdx-heading-steps")?.textContent).toBe("Steps"));
    expect(document.getElementById("mdx-heading-goals")?.textContent).toBe("Goals");
    // The read copy's editor still reaches the host, so comment highlights work read-only.
    expect(onEditor).toHaveBeenCalledWith(expect.objectContaining({ isEditable: false }));
    // No live doc: Download falls back to the stored string, not a re-serialized read copy.
    expect(markdownRef.current).toBeNull();

    // Source mode: the read copy's Markdown, read-only, with the editor and its contents list hidden.
    rerender(renderEditor(true));
    const source = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Markdown source" });
    expect(source.value).toMatch(/^# Goals\n\nShip it\.\n\n[\s\S]*## Steps\n\n- one$/);
    expect(source.readOnly).toBe(true);
    // Hidden, not unmounted: it keeps syncing, so the text can follow the doc.
    expect(screen.getByRole("textbox", { name: "Artifact editor" }).closest(".hidden")).not.toBeNull();
    expect(screen.queryByRole("navigation", { name: "Plan" })).toBeNull();
  });

  // Not the desktop read-copy test: on mobile only the toolbar's drawer button holds the table of contents.
  test("on mobile, a heading link in the URL lands with the drawer closed, and a stored pin is ignored", async () => {
    mocks.isMobile = true;
    window.localStorage.setItem("convoy.mdx-editor.toc-pinned", "true");
    window.history.replaceState(null, "", "/#mdx-heading-steps");
    const scrollContainer = document.createElement("div");
    const scrollTo = vi.fn();
    scrollContainer.scrollTo = scrollTo;
    render(
      <ArtifactDocEditor
        artifactId={"artifact_1" as Id<"artifacts">}
        projectId={"project_1" as Id<"projects">}
        content={"# Goals\n\nShip it.\n\n## Steps\n\n- one"}
        title="Plan"
        readOnly
        fullWidth={false}
        scrollContainerRef={{ current: scrollContainer }}
        markdownRef={{ current: null }}
      />
    );

    await screen.findByRole("button", { name: "Open table of contents" });
    await waitFor(() => expect(document.getElementById("mdx-heading-steps")?.textContent).toBe("Steps"));
    expect(scrollTo).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Unpin table of contents" })).toBeNull();
  });

  // Not the mobile hash test: on desktop the outline sits outside the doc, so it outlives the read copy.
  test("a heading link in the URL lands again in the live editor that replaces the read copy", async () => {
    window.history.replaceState(null, "", "/#mdx-heading-steps");
    const scrollContainer = document.createElement("div");
    const scrollTo = vi.fn();
    scrollContainer.scrollTo = scrollTo;
    const renderEditor = (readOnly: boolean) => (
      <ArtifactDocEditor
        artifactId={"artifact_1" as Id<"artifacts">}
        projectId={"project_1" as Id<"projects">}
        content={"# Goals\n\n## Steps"}
        title="Plan"
        readOnly={readOnly}
        fullWidth={false}
        scrollContainerRef={{ current: scrollContainer }}
        markdownRef={{ current: null }}
      />
    );
    // The role is still loading: the read copy shows and takes the hash.
    const { rerender } = render(renderEditor(true));
    await waitFor(() => expect(scrollTo).toHaveBeenCalledTimes(1));

    // Edit rights arrive: the doc loads, then the live editor mounts.
    mocks.loading = true;
    rerender(renderEditor(false));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Artifact editor" })).toBeNull());
    mocks.loading = false;
    mocks.sync = { content: artifactContentCodec().parse("# Goals\n\n## Steps"), extensions: [] };
    rerender(renderEditor(false));
    await screen.findByRole("textbox", { name: "Artifact editor" });
    await waitFor(() => expect(scrollTo).toHaveBeenCalledTimes(2));
  });

  // Not the read-copy replay test: here the same editor stays, only source mode comes and goes.
  test("leaving source mode, pinning or unpinning doesn't replay the URL's heading hash over a later scroll", async () => {
    window.history.replaceState(null, "", "/#mdx-heading-steps");
    mocks.sync = { content: artifactContentCodec().parse("# Goals\n\n## Steps"), extensions: [] };
    const scrollContainer = document.createElement("div");
    const scrollTo = vi.fn();
    scrollContainer.scrollTo = scrollTo;
    const renderEditor = (sourceMode: boolean) => (
      <ArtifactDocEditor
        artifactId={"artifact_1" as Id<"artifacts">}
        projectId={"project_1" as Id<"projects">}
        content={"# Goals\n\n## Steps"}
        title="Plan"
        readOnly={false}
        fullWidth={false}
        scrollContainerRef={{ current: scrollContainer }}
        markdownRef={{ current: null }}
        sourceMode={sourceMode}
      />
    );
    const { rerender } = render(renderEditor(false));
    await waitFor(() => expect(scrollTo).toHaveBeenCalledTimes(1));

    rerender(renderEditor(true));
    expect(screen.queryByRole("navigation", { name: "Plan" })).toBeNull();
    rerender(renderEditor(false));
    expect(await screen.findByRole("navigation", { name: "Plan" })).toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(scrollTo).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Pin table of contents" }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    fireEvent.click(screen.getByRole("button", { name: "Unpin table of contents" }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  // Not the read-copy test: that one covers the flyout's entries; this one the pinned sidebar's layout and preference.
  test("pins the table of contents into a sidebar beside the editor and unpins back to the flyout", async () => {
    const view = render(
      <ArtifactDocEditor
        artifactId={"artifact_1" as Id<"artifacts">}
        projectId={"project_1" as Id<"projects">}
        content={"# Goals\n\nShip it."}
        title="Plan"
        readOnly
        fullWidth={false}
        scrollContainerRef={{ current: null }}
        markdownRef={{ current: null }}
      />
    );
    const content = () => view.container.querySelector(".tiptap")!.parentElement!;
    await screen.findByRole("textbox", { name: "Artifact editor" });
    expect(content().className).toContain("md:pl-19");

    const flyout = () => screen.getByRole("navigation", { name: "Plan" });
    const pin = await screen.findByRole("button", { name: "Pin table of contents" });
    fireEvent.mouseEnter(pin.closest("nav")!.parentElement!);
    expect(flyout().className).toContain("opacity-100");
    fireEvent.click(pin);

    expect(window.localStorage.getItem("convoy.mdx-editor.toc-pinned")).toBe("true");
    // A row item: without min-w-0 the toolbar's width pushes the text out of a narrow panel.
    expect(screen.getByRole("textbox", { name: "Artifact editor" }).closest(".tiptap-theme")!.className).toContain("min-w-0");
    expect(screen.queryByRole("button", { name: "Pin table of contents" })).toBeNull();
    const sidebar = screen.getByRole("navigation", { name: "Plan" }).closest("aside")!;
    expect(within(sidebar).getByRole("button", { name: "Goals" })).toBeDefined();
    expect(within(sidebar).getByRole("button", { name: "Unpin table of contents" })).toBeDefined();
    // The rail is gone; the content reserves no room for it.
    expect(view.container.querySelector('[aria-hidden="true"].rounded-full')).toBeNull();
    expect(content().className).not.toContain("md:pl-19");

    fireEvent.click(within(sidebar).getByRole("button", { name: "Unpin table of contents" }));

    expect(window.localStorage.getItem("convoy.mdx-editor.toc-pinned")).toBe("false");
    expect(screen.queryByRole("button", { name: "Unpin table of contents" })).toBeNull();
    expect(screen.getByRole("button", { name: "Pin table of contents" })).toBeDefined();
    expect(content().className).toContain("md:pl-19");
    // The flyout opened by the pin click doesn't come back open over the text.
    expect(flyout().className).toContain("opacity-0");
  });

  test("restores the pinned table of contents from localStorage, its header as tall as the toolbar, hidden in source mode", async () => {
    window.localStorage.setItem("convoy.mdx-editor.toc-pinned", "true");
    mocks.loading = true;
    const getRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("role") === "toolbar" ? new DOMRect(0, 0, 600, 48.4) : getRect.call(this);
    });
    const renderEditor = (sourceMode: boolean) => (
      <ArtifactDocEditor
        artifactId={"artifact_1" as Id<"artifacts">}
        projectId={"project_1" as Id<"projects">}
        content={"# Goals"}
        title="Plan"
        readOnly
        fullWidth={false}
        scrollContainerRef={{ current: null }}
        markdownRef={{ current: null }}
        sourceMode={sourceMode}
      />
    );
    const { rerender } = render(renderEditor(false));
    // The skeleton keeps the pinned content padding, so the text doesn't jump when the doc loads.
    const skeletonContent = screen.getByLabelText("Loading editor").lastElementChild!;
    expect(skeletonContent.className).toContain("md:pl-10");
    expect(skeletonContent.className).not.toContain("md:pl-19");
    mocks.loading = false;
    rerender(renderEditor(false));

    const unpin = await screen.findByRole("button", { name: "Unpin table of contents" });
    await waitFor(() => expect(unpin.parentElement!.style.height).toBe("48px"));

    rerender(renderEditor(true));
    expect(screen.queryByRole("navigation", { name: "Plan" })).toBeNull();
  });

  // Not "restores the pinned…": that one has room for the sidebar; this one is too narrow for it.
  test("a stored pin shows the rail while the editor is too narrow for the sidebar, and keeps the preference", async () => {
    window.localStorage.setItem("convoy.mdx-editor.toc-pinned", "true");
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 500, 800));
    render(
      <ArtifactDocEditor
        artifactId={"artifact_1" as Id<"artifacts">}
        projectId={"project_1" as Id<"projects">}
        content={"# Goals\n\n## Scope"}
        title="Plan"
        readOnly
        fullWidth={false}
        scrollContainerRef={{ current: null }}
        markdownRef={{ current: null }}
      />
    );

    const flyout = await screen.findByRole("navigation", { name: "Plan" });
    expect(screen.queryByRole("button", { name: "Unpin table of contents" })).toBeNull();
    // Pinning can't apply here, so the flyout doesn't offer it.
    expect(within(flyout).queryByRole("button", { name: "Pin table of contents" })).toBeNull();
    expect(window.localStorage.getItem("convoy.mdx-editor.toc-pinned")).toBe("true");
  });

  // Not the pin tests: this one is the narrow/full width measure the panel's toggle depends on.
  test("reports whether the narrow measure can bind: not when the pinned sidebar leaves the column under it", async () => {
    window.localStorage.setItem("convoy.mdx-editor.toc-pinned", "true");
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1184, 800));
    const onCanNarrowChange = vi.fn();
    const editorAt = () => (
      <ArtifactDocEditor
        artifactId={"artifact_1" as Id<"artifacts">}
        projectId={"project_1" as Id<"projects">}
        content={"# Goals\n\n## Scope"}
        title="Plan"
        readOnly
        fullWidth={false}
        scrollContainerRef={{ current: null }}
        markdownRef={{ current: null }}
        onCanNarrowChange={onCanNarrowChange}
      />
    );
    const { unmount } = render(editorAt());
    await screen.findByRole("button", { name: "Unpin table of contents" });
    // 1184 px less the 240 px sidebar is under the 960 px measure.
    await waitFor(() => expect(onCanNarrowChange).toHaveBeenLastCalledWith(false));
    unmount();

    window.localStorage.setItem("convoy.mdx-editor.toc-pinned", "false");
    render(editorAt());
    await waitFor(() => expect(onCanNarrowChange).toHaveBeenLastCalledWith(true));
    rect.mockRestore();
  });

  test("an image upload goes to project files for the artifact's task and inserts its /files/ link", async () => {
    mocks.sync = { content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Text" }] }] }, extensions: [] };
    mutation("projects/files:generateUploadUrl").mockResolvedValue("https://upload.example/u");
    mutation("projects/files:createProjectFile").mockResolvedValue({ ok: true, fileId: "file_1", url: "/files/file_1" });
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ storageId: "storage_1" })));
    vi.stubGlobal("fetch", fetchMock);
    const { container } = render(
      <ArtifactDocEditor
        artifactId={"artifact_1" as Id<"artifacts">}
        projectId={"project_1" as Id<"projects">}
        content="Text"
        title="Plan"
        readOnly={false}
        fullWidth={false}
        scrollContainerRef={{ current: null }}
        markdownRef={{ current: null }}
      />
    );
    await screen.findByRole("textbox", { name: "Artifact editor" });

    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [new File(["png"], "shot.png", { type: "image/png" })] } });

    await waitFor(() =>
      expect(mutation("projects/files:createProjectFile")).toHaveBeenCalledWith({ projectId: "project_1", storageId: "storage_1", fileName: "shot.png" })
    );
    expect(mutation("projects/files:generateUploadUrl")).toHaveBeenCalledWith({ projectId: "project_1" });
    expect(fetchMock).toHaveBeenCalledWith("https://upload.example/u", expect.objectContaining({ method: "POST" }));
    expect(mutation("tasks/attachments:registerPendingUploadedAttachment")).not.toHaveBeenCalled();
    await waitFor(() => expect(container.querySelector('img[src="/files/file_1"]')).not.toBeNull());
  });

  test("a local change that adds a data: image never reaches the doc; the next edit does", async () => {
    mocks.sync = { content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Text" }] }] }, extensions: [] };
    let live: Editor | null = null;
    render(
      <ArtifactDocEditor
        artifactId={"artifact_1" as Id<"artifacts">}
        projectId={"project_1" as Id<"projects">}
        content="Text"
        title="Plan"
        readOnly={false}
        fullWidth={false}
        scrollContainerRef={{ current: null }}
        markdownRef={{ current: null }}
        onEditor={(editor) => (live = editor)}
      />
    );
    await waitFor(() => expect(live).not.toBeNull());
    const editor = live!;

    // What the `![](…)` input rule does.
    editor.commands.insertContentAt(editor.state.doc.content.size, { type: "image", attrs: { src: "data:image/png;base64,AA==" } });
    expect(editor.getJSON().content?.map((block) => block.type)).toEqual(["paragraph"]);

    editor.commands.insertContentAt(1, "More ");
    expect(editor.state.doc.textContent).toBe("More Text");
  });

  // The slash test keeps a single block. Here a paste spans blocks and conversion has its own undo.
  test("formats a paste or a later selection and pastes short Markdown at the caret", async () => {
    mocks.sync = { content: artifactContentCodec().parse("Hello world"), extensions: [] };
    const onEditor = vi.fn();
    render(
      <ArtifactDocEditor
        artifactId={"artifact_1" as Id<"artifacts">}
        projectId={"project_1" as Id<"projects">}
        content="Hello world"
        title="Plan"
        readOnly={false}
        fullWidth={false}
        scrollContainerRef={{ current: null }}
        markdownRef={{ current: null }}
        onEditor={onEditor}
      />
    );
    const box = await screen.findByRole("textbox", { name: "Artifact editor" });
    const live = onEditor.mock.calls.map(([e]) => e).find(Boolean) as Editor;
    expect(screen.getByRole("button", { name: "Paste options" })).toBeDefined();
    act(() => {
      box.focus();
      live.commands.selectAll();
      live.view.pasteText("## Goal\nShip", new Event("paste") as ClipboardEvent);
    });
    const bar = await screen.findByRole("group", { name: "Markdown detected" });
    expect(box.closest(".tiptap-theme")?.contains(bar)).toBe(true);
    fireEvent.scroll(box);
    fireEvent.click(within(bar).getByRole("button", { name: "Format as Markdown" }));
    expect(box.querySelector("h2")?.textContent).toBe("Goal");
    expect(box.querySelector("p")?.textContent).toBe("Ship");
    act(() => { live.commands.undo(); });
    expect(box.textContent).toContain("## Goal");
    act(() => { live.commands.setTextSelection({ from: 1, to: 8 }); });
    fireEvent.contextMenu(box);
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Format as Markdown" }));
    expect(box.querySelector("h2")?.textContent).toBe("Goal");
    expect(box.textContent).toContain("Ship");
    vi.stubGlobal("navigator", { platform: navigator.platform, userAgent: navigator.userAgent, clipboard: { readText: async () => "**x**" } });
    act(() => { live.commands.setTextSelection(2); });
    fireEvent.keyDown(box, { code: "KeyV", altKey: true, ctrlKey: true });
    await waitFor(() => expect(box.querySelector("strong")?.textContent).toBe("x"));
    expect(box.querySelector("h2")?.textContent).toBe("Gxoal");
    act(() => { live.commands.setTextSelection({ from: 1, to: 6 }); });
    fireEvent.pointerDown(screen.getByRole("button", { name: "Paste options" }), { button: 0 });
    fireEvent.click(await screen.findByRole("menuitem", { name: /Paste as Markdown/ }));
    await waitFor(() => expect(box.querySelector("h2")?.textContent).toBe("x"));
    act(() => { live.commands.setTextSelection({ from: 1, to: 2 }); });
    fireEvent.pointerDown(screen.getByRole("button", { name: "Paste options" }), { button: 0 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Paste as plain text" }));
    await waitFor(() => expect(box.querySelector("h2")?.textContent).toBe("**x**"));
    expect(box.querySelector("p")?.textContent).toBe("Ship");
  });

  test("slash commands convert in place, leave literal slashes alone and act on the current block", async () => {
    mocks.sync = { content: artifactContentCodec().parse("Hello world"), extensions: [] };
    const onEditor = vi.fn();
    render(
      <ArtifactDocEditor
        artifactId={"artifact_1" as Id<"artifacts">}
        projectId={"project_1" as Id<"projects">}
        content="Hello world"
        title="Plan"
        readOnly={false}
        fullWidth={false}
        scrollContainerRef={{ current: null }}
        markdownRef={{ current: null }}
        onEditor={onEditor}
      />
    );
    const box = await screen.findByRole("textbox", { name: "Artifact editor" });
    const live = onEditor.mock.calls.map(([e]) => e).find(Boolean) as Editor;
    const type = (text: string) => act(() => {
      live.view.dispatch(live.state.tr.insertText(text));
    });
    const key = (key: string) => fireEvent.keyDown(box, { key });
    const markdown = () => artifactContentCodec().serialize(live.getJSON());
    act(() => {
      box.focus();
      live.commands.setTextSelection("Hello world".length + 1);
    });
    act(() => { live.view.dispatch(live.state.tr.insertText(" /remote").setMeta("addToHistory", false)); });
    expect(screen.queryByRole("listbox")).toBeNull();
    act(() => { live.commands.deleteRange({ from: 12, to: 20 }); });
    type(" /markdown");
    expect(await screen.findByRole("option", { name: "Paste as Markdown" })).toBeDefined();
    key("Escape");
    act(() => { live.commands.deleteRange({ from: 12, to: 22 }); });
    type(" /h2");
    expect(await screen.findByRole("option", { name: "Heading 2" })).toBeDefined();
    expect(screen.queryByText("Suggested")).toBeNull();
    key("Enter");
    expect(markdown()).toBe("## Hello world");
    type("/path");
    expect(screen.queryByRole("listbox")).toBeNull();
    type(" /");
    await screen.findByRole("listbox");
    key("Escape");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(live.state.doc.firstChild?.textContent).toBe("Hello world/path /");

    act(() => { live.commands.setContent("<p></p>"); });
    type("/");
    const menu = await screen.findByRole("listbox");
    expect(within(menu).getByText("Suggested")).toBeDefined();
    expect(within(menu).getByText("Basic blocks")).toBeDefined();
    expect(within(menu).getByText("####")).toBeDefined();
    expect(within(menu).getAllByRole("option", { name: "Heading 1" })).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Close menu" }));
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(live.getText()).toBe("/");
    act(() => { live.commands.clearContent(); });
    type("/");
    await screen.findByRole("listbox");
    key("ArrowDown");
    key("Enter");
    expect(live.isActive("heading", { level: 1 })).toBe(true);
    type("Title /duplicate");
    fireEvent.click(await screen.findByRole("option", { name: "Duplicate" }));
    expect(markdown()).toBe("# Title\n\n# Title");
    type(" /delete");
    await screen.findByRole("option", { name: "Delete" });
    key("Enter");
    expect(markdown()).toBe("# Title");
    act(() => { live.commands.setTextSelection(6); });
    type(" /mermaid");
    await screen.findByRole("option", { name: "Mermaid diagram" });
    key("Enter");
    expect(live.isActive("codeBlock", { language: "mermaid" })).toBe(true);
    type(" /h1");
    expect(screen.queryByRole("listbox")).toBeNull();

    act(() => { live.commands.setContent("<p></p>"); });
    act(() => { live.commands.setCode(); });
    type("/h1");
    expect(screen.queryByRole("listbox")).toBeNull();
    act(() => { live.commands.setContent("<p></p>"); });
    type("/bold");
    key("Enter");
    expect(live.isActive("bold")).toBe(true);
    type("Docs /clear");
    key("Enter");
    expect(live.isActive("bold")).toBe(false);
    type("/table");
    key("Enter");
    expect(live.isActive("table")).toBe(true);
    type("/");
    await screen.findByRole("option", { name: "Link" });
    expect(screen.queryByRole("option", { name: "Table" })).toBeNull();
    key("Escape");
  });

  // The read-copy test cannot cover permission changes on a joined doc.
  test("a joined live doc follows the edit permission both ways without remounting", async () => {
    mocks.sync = { content: artifactContentCodec().parse("Text\n\n```ts\nconst a = 1;\n```\n\n- [ ] Review"), extensions: [] };
    const onEditor = vi.fn();
    const renderEditor = (readOnly: boolean) => (
      <ArtifactDocEditor
        artifactId={"artifact_1" as Id<"artifacts">}
        projectId={"project_1" as Id<"projects">}
        content="Text"
        title="Plan"
        readOnly={readOnly}
        fullWidth={false}
        scrollContainerRef={{ current: null }}
        markdownRef={{ current: null }}
        onEditor={onEditor}
      />
    );
    const { rerender } = render(renderEditor(true));
    const editor = await screen.findByRole("textbox", { name: "Artifact editor" });
    expect(editor.getAttribute("contenteditable")).toBe("false");

    expect(screen.queryByRole("button", { name: "Bold" })).toBeNull();

    // The task's role loaded after the doc: the same editor becomes editable, toolbar included, before any caret move.
    rerender(renderEditor(false));
    await waitFor(() => expect(editor.getAttribute("contenteditable")).toBe("true"));
    expect(await screen.findByRole("button", { name: "Bold" })).toBeDefined();
    const live = onEditor.mock.calls.map(([e]) => e).find(Boolean) as Editor;
    const checkbox = screen.getByRole("checkbox", { name: /Review/ });
    checkbox.addEventListener("click", (event) => event.preventDefault(), { once: true });
    fireEvent.click(checkbox, { detail: 1 });
    expect(artifactContentCodec().serialize(live.getJSON())).toContain("[x] Review");
    expect(screen.getByRole("checkbox", { checked: true })).toBe(checkbox);
    fireEvent.click(checkbox);
    expect(artifactContentCodec().serialize(live.getJSON())).toContain("[ ] Review");
    act(() => {
      editor.focus();
      live.commands.setTextSelection(5);
      live.view.dispatch(live.state.tr.insertText(" /h1"));
    });
    await screen.findByRole("option", { name: "Heading 1" });
    // The task was archived while open: back to read-only.
    rerender(renderEditor(true));
    await waitFor(() => expect(editor.getAttribute("contenteditable")).toBe("false"));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Bold" })).toBeNull());
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.click(checkbox, { detail: 1 });
    expect(artifactContentCodec().serialize(live.getJSON())).toContain("[ ] Review");

    // A code block's language menu left open when access goes away closes, and the fence keeps its language.
    rerender(renderEditor(false));
    await waitFor(() => expect(editor.getAttribute("contenteditable")).toBe("true"));
    act(() => {
      live.chain().focus().setTextSelection(live.state.doc.child(0).nodeSize + 2).run();
    });
    fireEvent.keyDown(await screen.findByRole("combobox", { name: "Code block language" }), { key: "Enter" });
    expect(await screen.findByRole("listbox")).toBeDefined();
    rerender(renderEditor(true));
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(screen.queryByRole("combobox", { name: "Code block language" })).toBeNull();
    expect(artifactContentCodec().serialize(live.getJSON())).toContain("```ts");
    expect(new Set(onEditor.mock.calls.map(([e]) => e).filter(Boolean)).size).toBe(1);
  });

  test("a source draft refused for a data: image keeps source mode and fails Download instead of losing it", async () => {
    mocks.sync = { content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Initial" }] }] }, extensions: [] };
    const markdownRef = { current: null as (() => string) | null };
    const flushSourceRef = { current: null as (() => boolean) | null };
    render(
      <ArtifactDocEditor
        artifactId={"artifact_1" as Id<"artifacts">}
        projectId={"project_1" as Id<"projects">}
        content="Initial"
        title="Plan"
        readOnly={false}
        fullWidth={false}
        scrollContainerRef={{ current: null }}
        markdownRef={markdownRef}
        flushSourceRef={flushSourceRef}
        sourceMode
      />
    );
    const source = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Markdown source" });
    fireEvent.change(source, { target: { value: "New prose\n\n![x](data:image/png;base64,AA==)" } });

    expect(flushSourceRef.current?.()).toBe(false);
    expect(() => markdownRef.current?.()).toThrow("data: image");
    expect(source.value).toBe("New prose\n\n![x](data:image/png;base64,AA==)");

    fireEvent.change(source, { target: { value: "New prose" } });
    expect(flushSourceRef.current?.()).toBe(true);
    expect(markdownRef.current?.()).toBe("New prose");
  });

  test("pasting an image puts exactly one project-file image in the live doc, whether the clipboard holds the file or only a data: <img>", async () => {
    mocks.sync = { content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Text" }] }] }, extensions: [] };
    mocks.mutations.forEach((fn) => fn.mockClear());
    mutation("projects/files:generateUploadUrl").mockResolvedValue("https://upload.example/u");
    let n = 0;
    mutation("projects/files:createProjectFile").mockImplementation(async () => ({ ok: true, fileId: `f${++n}`, url: `/files/f${n}` }));
    // data: URLs decode through the real fetch; uploads are recorded.
    const realFetch = globalThis.fetch;
    const uploaded: Blob[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.startsWith("data:")) return realFetch(url);
        uploaded.push(init?.body as Blob);
        return new Response(JSON.stringify({ storageId: "storage_1" }));
      })
    );
    const { container } = render(
      <ArtifactDocEditor
        artifactId={"artifact_1" as Id<"artifacts">}
        projectId={"project_1" as Id<"projects">}
        content="Text"
        title="Plan"
        readOnly={false}
        fullWidth={false}
        scrollContainerRef={{ current: null }}
        markdownRef={{ current: null }}
      />
    );
    const editor = await screen.findByRole("textbox", { name: "Artifact editor" });
    const paste = (files: File[], html: string) => {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: { files, types: html ? ["text/html", "Files"] : ["Files"], getData: (type: string) => (type === "text/html" ? html : "") },
      });
      fireEvent(editor, event);
    };
    const images = () => [...container.querySelectorAll("img")].map((img) => img.getAttribute("src"));

    // A browser's "Copy image": the file plus an <img> of its web URL.
    paste([new File(["png"], "image.png", { type: "image/png" })], '<img src="https://example.com/cat.png">');
    await waitFor(() => expect(images()).toEqual(["/files/f1"]));

    // Only HTML with a data: image: it uploads too.
    paste([], '<meta charset="utf-8"><img src="data:image/png;base64,iVBORw0KGgo=">');
    await waitFor(() => expect(images()).toEqual(["/files/f1", "/files/f2"]));

    // Mixed HTML pastes as content: its text and web images stay, and nothing uploads.
    paste([], '<p>Before</p><img src="https://example.com/web.png"><p>After</p><img src="data:image/png;base64,iVBORw0KGgo=">');
    await waitFor(() => expect(editor.textContent).toContain("After"));
    expect(editor.textContent).toContain("Before");
    expect(images()).toEqual(["/files/f1", "/files/f2", "https://example.com/web.png"]);
    expect(mutation("projects/files:createProjectFile")).toHaveBeenCalledTimes(2);

    // A data: source a browser still reads as one (leading space, tab in the scheme) is dropped too, not the whole paste.
    for (const src of [" data:image/png;base64,YQ==", "da\tta:image/png;base64,YQ=="]) {
      paste([], `<p>Kept ${src.length}</p><img src="${src}">`);
      await waitFor(() => expect(editor.textContent).toContain(`Kept ${src.length}`));
    }
    expect(images()).toHaveLength(3);

    // Image-only data: URLs decode byte for byte, with MIME parameters.
    paste([], '<img src="data:image/svg+xml,%3Csvg%3E%C3%A9%3C/svg%3E">');
    await waitFor(() => expect(images()).toHaveLength(4));
    expect([uploaded.at(-1)?.size, uploaded.at(-1)?.type]).toEqual([13, "image/svg+xml"]);
    paste([], '<img src="data:image/png;charset=utf-8;base64,iVBORw0KGgo=">');
    await waitFor(() => expect(images()).toHaveLength(5));
    expect([uploaded.at(-1)?.size, uploaded.at(-1)?.type]).toEqual([8, "image/png"]);
  });
});
