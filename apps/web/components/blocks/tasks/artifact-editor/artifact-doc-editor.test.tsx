/**
 * @vitest-environment jsdom
 */

import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { ReactNode } from "react";
import type { JSONContent } from "@tiptap/core";
import type { Editor } from "@tiptap/react";
import type { Id } from "@/convex/_generated/dataModel";
import { ArtifactDocEditor } from "./index";

const mocks = vi.hoisted(() => ({
  collaborativeDoc: vi.fn(),
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
  sync: null as { content: JSONContent; extensions: [] } | null,
}));
const mutation = (name: string) => {
  if (!mocks.mutations.has(name)) mocks.mutations.set(name, vi.fn());
  return mocks.mutations.get(name)!;
};

vi.mock("convex/react", () => ({ useMutation: (ref: FunctionReference<"mutation">) => mutation(getFunctionName(ref)) }));
vi.mock("@/hooks/browser/use-mobile", () => ({ useIsMobile: () => false }));
// No live doc to join unless a test sets `mocks.sync`: the editor renders the read copy, read-only.
vi.mock("@/components/blocks/collaboration", () => ({
  CollaborativeDoc: (props: { readOnly: boolean; children: (synced: typeof mocks.sync) => ReactNode }) => {
    mocks.collaborativeDoc(props);
    return <>{props.children(mocks.sync)}</>;
  },
}));

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(() => {
  cleanup();
  mocks.sync = null;
  vi.unstubAllGlobals();
});

describe("ArtifactDocEditor", () => {
  test("shows the read copy, hands its editor to the host, with a table of contents from its non-empty headings, and leaves Download to the stored string", async () => {
    const markdownRef = { current: null as (() => string) | null };
    const onEditor = vi.fn();
    const renderEditor = (sourceMode: boolean) => (
      <ArtifactDocEditor
        artifactId={"artifact_1" as Id<"taskArtifacts">}
        taskId={"task_1" as Id<"tasks">}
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
    expect(within(toc).getAllByRole("button").map((button) => button.textContent)).toEqual(["Goals", "Steps"]);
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

  test("an image upload goes to project files for the artifact's task and inserts its /files/ link", async () => {
    mutation("projects/files:generateUploadUrl").mockResolvedValue("https://upload.example/u");
    mutation("projects/files:createProjectFile").mockResolvedValue({ ok: true, fileId: "file_1", url: "/files/file_1" });
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ storageId: "storage_1" })));
    vi.stubGlobal("fetch", fetchMock);
    const { container } = render(
      <ArtifactDocEditor
        artifactId={"artifact_1" as Id<"taskArtifacts">}
        taskId={"task_1" as Id<"tasks">}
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
      expect(mutation("projects/files:createProjectFile")).toHaveBeenCalledWith({ taskId: "task_1", storageId: "storage_1", fileName: "shot.png" })
    );
    expect(mutation("projects/files:generateUploadUrl")).toHaveBeenCalledWith({ taskId: "task_1" });
    expect(fetchMock).toHaveBeenCalledWith("https://upload.example/u", expect.objectContaining({ method: "POST" }));
    expect(mutation("tasks/attachments:registerPendingUploadedAttachment")).not.toHaveBeenCalled();
    await waitFor(() => expect(container.querySelector('img[src="/files/file_1"]')).not.toBeNull());
  });

  test("a local change that adds a data: image never reaches the doc; the next edit does", async () => {
    mocks.sync = { content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Text" }] }] }, extensions: [] };
    let live: Editor | null = null;
    render(
      <ArtifactDocEditor
        artifactId={"artifact_1" as Id<"taskArtifacts">}
        taskId={"task_1" as Id<"tasks">}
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

  test("a source draft refused for a data: image keeps source mode and fails Download instead of losing it", async () => {
    mocks.sync = { content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Initial" }] }] }, extensions: [] };
    const markdownRef = { current: null as (() => string) | null };
    const flushSourceRef = { current: null as (() => boolean) | null };
    render(
      <ArtifactDocEditor
        artifactId={"artifact_1" as Id<"taskArtifacts">}
        taskId={"task_1" as Id<"tasks">}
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
        artifactId={"artifact_1" as Id<"taskArtifacts">}
        taskId={"task_1" as Id<"tasks">}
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
