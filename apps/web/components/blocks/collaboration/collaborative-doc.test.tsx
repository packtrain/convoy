/**
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { SyncApi } from "@convex-dev/prosemirror-sync";
import type { FunctionReference } from "convex/server";
import { Editor, Extension } from "@tiptap/core";
import { Fragment, Slice } from "@tiptap/pm/model";
import { ReplaceStep } from "@tiptap/pm/transform";
import { ARTIFACT_SCHEMA_EXTENSIONS } from "@/lib/tasks/task-description-markdown";
import { collab, receiveTransaction, sendableSteps } from "prosemirror-collab";
import { CollaborativeDoc } from "./index";
import { snapshotOnClose } from "./collaborative-doc";

const mocks = vi.hoisted(() => ({
  open: vi.fn((): Promise<null> => Promise.resolve(null)),
  toastError: vi.fn(),
  syncOptions: null as null | { onSyncError?: (error: Error) => void },
  sync: { extension: null, isLoading: false, initialContent: null } as {
    extension: unknown;
    isLoading: boolean;
    initialContent: unknown;
  },
}));

vi.mock("convex/react", () => ({
  useMutation: () => mocks.open,
}));
vi.mock("@convex-dev/prosemirror-sync/tiptap", () => ({
  useTiptapSync: (_api: unknown, _id: string, options: typeof mocks.syncOptions) => {
    mocks.syncOptions = options;
    return mocks.sync;
  },
}));
vi.mock("@/lib/toast", () => ({ toast: { error: mocks.toastError } }));

const syncApi = { open: "open" } as unknown as SyncApi & { open: FunctionReference<"mutation", "public", { id: string }, null> };

function renderDoc(readOnly: boolean) {
  const children = vi.fn((synced: unknown) => <div>{synced ? "live editor" : "static editor"}</div>);
  render(
    <CollaborativeDoc syncApi={syncApi} docId="doc_1" readOnly={readOnly} loading={<div>loading</div>}>
      {children}
    </CollaborativeDoc>
  );
  return children;
}

afterEach(() => {
  vi.clearAllMocks();
  mocks.sync = { extension: null, isLoading: false, initialContent: null };
});

describe("CollaborativeDoc", () => {
  test("opens a missing doc and waits for it when editable", () => {
    renderDoc(false);

    expect(mocks.open).toHaveBeenCalledWith({ id: "doc_1" });
    expect(screen.getByText("loading")).toBeTruthy();
  });

  test("shows a read-only viewer the static editor for a missing doc, without opening it", () => {
    renderDoc(true);

    expect(mocks.open).not.toHaveBeenCalled();
    expect(screen.getByText("static editor")).toBeTruthy();
  });

  test("keeps the read copy readable and offers Retry when opening a missing doc fails", async () => {
    mocks.open.mockRejectedValueOnce(new Error("offline"));
    renderDoc(false);

    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't start live editing");
    expect(screen.getByText("static editor")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(mocks.open).toHaveBeenCalledTimes(2);
    expect(screen.getByText("loading")).toBeTruthy();
  });

  test("reports sync errors as one toast with readable copy and a Reload action", () => {
    renderDoc(false);

    mocks.syncOptions!.onSyncError!(new Error("[CONVEX M(tasks/sync:submitSteps)] Server Error"));

    expect(mocks.toastError).toHaveBeenCalledWith(
      "Couldn't sync your edits",
      expect.objectContaining({ id: "collaborative-doc-sync", description: "Reload to see the latest version.", action: expect.objectContaining({ label: "Reload" }) })
    );
  });

  test("hands the sync extensions and content to the editor once loaded", () => {
    const content = { type: "doc", content: [] };
    mocks.sync = { extension: { name: "convex-sync" }, isLoading: false, initialContent: content };
    const children = renderDoc(false);

    expect(screen.getByText("live editor")).toBeTruthy();
    const synced = children.mock.calls[0][0] as { extensions: Array<{ name: string }>; content: unknown };
    expect(synced.content).toBe(content);
    expect(synced.extensions.map((extension) => extension.name)).toEqual(["convex-sync", "collaborativeDocSnapshotOnClose"]);
  });
});

// Own block: the component tests above mock useTiptapSync, so no editor or collab state exists there.
describe("snapshotOnClose", () => {
  function editorWith(submit: (version: number, content: string) => void) {
    const collabPlugin = Extension.create({ name: "collab", addProseMirrorPlugins: () => [collab({ clientID: "me" })] });
    return new Editor({ extensions: [...ARTIFACT_SCHEMA_EXTENSIONS, collabPlugin, snapshotOnClose(submit)], content: "<h2>hi</h2>" });
  }
  const confirmOwnSteps = (editor: Editor) => {
    const { steps, clientID } = sendableSteps(editor.state)!;
    editor.view.dispatch(receiveTransaction(editor.state, steps, steps.map(() => clientID)));
  };

  test("sends a snapshot on close after a confirmed local change", () => {
    const submit = vi.fn();
    const editor = editorWith(submit);
    editor.commands.insertContent("!");
    expect(editor.state.doc.lastChild?.type.name).toBe("paragraph");
    confirmOwnSteps(editor);

    editor.destroy();

    expect(submit).toHaveBeenCalledWith(2, JSON.stringify(editor.state.doc.toJSON()));
  });

  test("sends nothing when only remote steps changed the doc", () => {
    const submit = vi.fn();
    const editor = editorWith(submit);
    const theirs = new ReplaceStep(1, 1, new Slice(Fragment.from(editor.schema.text("?")), 0, 0));
    editor.view.dispatch(receiveTransaction(editor.state, [theirs], ["them"]));
    expect(sendableSteps(editor.state)).toBeNull();
    expect(editor.getText()).toBe("?hi");

    editor.destroy();

    expect(submit).not.toHaveBeenCalled();
  });

  test("sends nothing while local steps are unconfirmed", () => {
    const submit = vi.fn();
    const editor = editorWith(submit);
    editor.view.dispatch(editor.state.tr.setMeta("blur", {}));
    expect(sendableSteps(editor.state)).toBeNull();
    editor.commands.insertContent("!");
    expect(sendableSteps(editor.state)).not.toBeNull();

    editor.destroy();

    expect(submit).not.toHaveBeenCalled();
  });
});
