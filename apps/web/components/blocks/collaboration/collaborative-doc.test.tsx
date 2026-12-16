/**
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import type { ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { Editor, Extension } from "@tiptap/core";
import { Fragment, Slice } from "@tiptap/pm/model";
import { ReplaceStep } from "@tiptap/pm/transform";
import { ARTIFACT_SCHEMA_EXTENSIONS } from "@/lib/tasks/task-description-markdown";
import { collab, receiveTransaction, sendableSteps } from "prosemirror-collab";
import { CollaborativeDoc } from "./index";
import { snapshotOnClose } from "./collaborative-doc";
import { remoteCarets } from "./remote-carets";

const mocks = vi.hoisted(() => ({
  open: vi.fn((): Promise<null> => Promise.resolve(null)),
  toastError: vi.fn(),
  syncOptions: null as null | { onSyncError?: (error: Error) => void; clientId?: string },
  viewer: { _id: "me" } as { _id: string } | undefined,
  present: [] as Array<{ userId: string; name: string }>,
  versionArgs: [] as unknown[],
  sync: { extension: null, isLoading: false, initialContent: null } as {
    extension: unknown;
    isLoading: boolean;
    initialContent: unknown;
  },
}));

vi.mock("convex/react", () => ({
  useMutation: () => mocks.open,
  // The viewer takes no args; the doc's latestVersion does.
  useQuery: (_query: unknown, args?: unknown) => {
    if (args === undefined) return mocks.viewer;
    mocks.versionArgs.push(args);
    return args === "skip" ? undefined : 1;
  },
}));
vi.mock("./use-doc-presence", () => ({ useDocPresence: () => mocks.present }));
vi.mock("@convex-dev/prosemirror-sync/tiptap", () => ({
  useTiptapSync: (_api: unknown, _id: string, options: typeof mocks.syncOptions) => {
    mocks.syncOptions = options;
    return mocks.sync;
  },
}));
vi.mock("@/lib/toast", () => ({ toast: { error: mocks.toastError } }));

const syncApi = { open: "open", heartbeat: "heartbeat" } as unknown as Parameters<typeof CollaborativeDoc>[0]["syncApi"];

function renderDoc(readOnly: boolean) {
  const children = vi.fn((synced: unknown, presence: ReactNode) => (
    <div>
      {synced ? "live editor" : "static editor"}
      {presence}
    </div>
  ));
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
  mocks.viewer = { _id: "me" };
  mocks.present = [];
  mocks.syncOptions = null;
  mocks.versionArgs = [];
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
    expect(synced.extensions.map((extension) => extension.name)).toEqual(["convex-sync", "collaborativeDocSnapshotOnClose", "remoteCarets"]);
  });

  test("waits for the viewer, then syncs under a client ID that names them", () => {
    mocks.viewer = undefined;
    const { rerender } = render(
      <CollaborativeDoc syncApi={syncApi} docId="doc_1" readOnly loading={<div>loading</div>}>
        {() => <div>static editor</div>}
      </CollaborativeDoc>
    );
    expect(screen.getByText("loading")).toBeTruthy();
    expect(mocks.syncOptions).toBeNull();

    mocks.viewer = { _id: "me" };
    rerender(
      <CollaborativeDoc syncApi={syncApi} docId="doc_1" readOnly loading={<div>loading</div>}>
        {() => <div>static editor</div>}
      </CollaborativeDoc>
    );
    expect(mocks.syncOptions!.clientId).toMatch(/^me:.+/);
  });

  test("reads the doc's version once for the caret history, then stops listening", () => {
    renderDoc(true);
    expect(mocks.versionArgs[0]).toEqual({ id: "doc_1" });
    expect(mocks.versionArgs.at(-1)).toBe("skip");
  });

  test("names the client off a secure context too, where crypto.randomUUID is missing", () => {
    vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
    try {
      renderDoc(true);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(mocks.syncOptions!.clientId).toMatch(/^me:.+/);
  });

  test("shows the other people in the doc, even to a viewer with no live doc", () => {
    mocks.present = [
      { userId: "me", name: "Me Myself" },
      { userId: "u2", name: "Ola Nordmann" },
      { userId: "u3", name: "Bo Ek" },
      { userId: "u4", name: "Cy Lo" },
      { userId: "u5", name: "Di Ma" },
    ];
    renderDoc(true);

    // The full roster is in the group's name; the overflow count is focusable and names who it hides.
    const pile = screen.getByRole("group", { name: "In this doc: Ola Nordmann, Bo Ek, Cy Lo, Di Ma" });
    expect(pile.textContent).toBe("ONBECL+1");
    const count = screen.getByLabelText("Di Ma");
    expect(count.tabIndex).toBe(0);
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

describe("remoteCarets", () => {
  const OWN = "me:tab";
  function editorWithCarets(historyVersion = 0) {
    const collabPlugin = Extension.create({ name: "collab", addProseMirrorPlugins: () => [collab({ clientID: OWN })] });
    const carets = remoteCarets(OWN);
    const editor = new Editor({ extensions: [...ARTIFACT_SCHEMA_EXTENSIONS, collabPlugin, carets.extension], content: "<p>hello</p>" });
    carets.setHistoryVersion(historyVersion);
    carets.setPeople([
      { userId: "ola", name: "Ola", color: "#1d4ed8" },
      { userId: "bob", name: "Bob", color: "#15803d" },
    ]);
    return { editor, carets };
  }
  const insert = (editor: Editor, pos: number, text: string) => new ReplaceStep(pos, pos, new Slice(Fragment.from(editor.schema.text(text)), 0, 0));
  // As the patched prosemirror-sync dispatches received steps.
  const receive = (editor: Editor, steps: ReplaceStep[], clientIds: string[]) =>
    editor.view.dispatch(receiveTransaction(editor.state, steps, clientIds, { mapSelectionBackward: true }).setMeta("convexSyncClientIds", clientIds));
  /** Each caret's name and the doc text before it. */
  const caretsIn = (editor: Editor) =>
    [...editor.view.dom.querySelectorAll(".collaboration-caret")].map((caret) => {
      const range = document.createRange();
      range.setStart(editor.view.dom, 0);
      range.setEndBefore(caret);
      const before = range.cloneContents();
      before.querySelectorAll(".collaboration-caret").forEach((other) => other.remove());
      return { name: (caret as HTMLElement).dataset.name, before: before.textContent };
    });

  test("draws a named caret after a present person's step, and moves it with later edits", () => {
    const { editor } = editorWithCarets();
    receive(editor, [insert(editor, 6, " world")], ["ola:t1"]);
    expect(caretsIn(editor)).toEqual([{ name: "Ola", before: "hello world" }]);
    // The label is no text: print copies and heading lookups read the editor's text.
    expect(editor.view.dom.textContent).toBe("hello world");

    // Someone typing before it pushes it along.
    receive(editor, [insert(editor, 1, ">")], ["transform"]);
    expect(caretsIn(editor)).toEqual([{ name: "Ola", before: ">hello world" }]);
    editor.destroy();
  });

  test("a new edit by its author redraws the caret, so the name shows again; other typing only moves it", () => {
    const { editor } = editorWithCarets();
    receive(editor, [insert(editor, 6, "!")], ["ola:t1"]);
    const first = editor.view.dom.querySelector(".collaboration-caret");

    editor.commands.insertContentAt(1, ">");
    expect(editor.view.dom.querySelector(".collaboration-caret")).toBe(first);

    receive(editor, [insert(editor, 7, "?")], ["ola:t1"]);
    expect(editor.view.dom.querySelector(".collaboration-caret")).not.toBe(first);
    editor.destroy();
  });

  test("typing right at a caret leaves it where its author stopped", () => {
    const { editor } = editorWithCarets();
    // Ola and Bob append in one batch; then this editor appends too.
    receive(editor, [insert(editor, 6, " A"), insert(editor, 8, " B")], ["ola:t1", "bob:t1"]);
    editor.commands.insertContentAt(10, " C");

    expect(caretsIn(editor)).toEqual([
      { name: "Ola", before: "hello A" },
      { name: "Bob", before: "hello A B" },
    ]);
    editor.destroy();
  });

  test("places the caret right when the step is rebased over unconfirmed local typing", () => {
    const { editor } = editorWithCarets();
    editor.commands.insertContentAt(1, "Hi ");
    expect(sendableSteps(editor.state)).not.toBeNull();

    // Ola's step was made on the doc without the local "Hi ".
    receive(editor, [insert(editor, 6, "!")], ["ola:t1"]);
    expect(caretsIn(editor)).toEqual([{ name: "Ola", before: "Hi hello!" }]);
    editor.destroy();
  });

  test("steps made before the editor opened draw no caret", () => {
    // The server was at version 1 when this editor opened from an older snapshot.
    const { editor } = editorWithCarets(1);
    receive(editor, [insert(editor, 6, "!")], ["ola:t1"]);
    expect(caretsIn(editor)).toEqual([]);

    receive(editor, [insert(editor, 1, ">")], ["bob:t1"]);
    expect(caretsIn(editor)).toEqual([{ name: "Bob", before: ">" }]);
    editor.destroy();
  });

  test("draws no caret for own steps, agent edits, or people who left", () => {
    const { editor, carets } = editorWithCarets();
    receive(editor, [insert(editor, 1, "a")], ["me:other-tab"]);
    receive(editor, [insert(editor, 1, "b")], ["transform"]);
    expect(caretsIn(editor)).toEqual([]);

    receive(editor, [insert(editor, 1, "c")], ["ola:t1"]);
    expect(caretsIn(editor)).toHaveLength(1);
    carets.setPeople([]);
    expect(caretsIn(editor)).toEqual([]);
    editor.destroy();
  });
});
