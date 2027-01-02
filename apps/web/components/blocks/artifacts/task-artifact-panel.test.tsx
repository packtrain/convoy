/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, test, expect, vi, beforeEach, onTestFinished } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode, type ReactNode } from "react";
import { TaskArtifactPanel } from "./task-artifact-panel";
import { toast } from "@/lib/toast";

const useTaskArtifactMock = vi.fn();
const downloadArtifactMock = vi.hoisted(() =>
  vi.fn((content: string, fileName: string, contentType: "markdown" | "html") => {
    void content;
    void fileName;
    void contentType;
    return true;
  })
);
const { useIsMobileMock } = vi.hoisted(() => ({
  useIsMobileMock: vi.fn(() => false),
}));

vi.mock("@/lib/artifacts/hooks/use-task-artifacts", () => ({
  useTaskArtifact: (...args: unknown[]) => useTaskArtifactMock(...args),
}));

const downloadMarkdownArtifactMock = vi.hoisted(() => vi.fn<(markdown: string, fileName: string) => Promise<boolean>>(async () => true));

const copyArtifactDocOnPrintMock = vi.hoisted(() => vi.fn<(getDoc: () => Element | null | undefined, title: string) => () => void>(() => () => {}));
const printArtifactDocMock = vi.hoisted(() => vi.fn<(doc: Element, title: string) => Promise<void>>(async () => {}));

vi.mock("@/lib/artifacts/download-artifact", () => ({
  downloadArtifact: downloadArtifactMock,
  downloadMarkdownArtifact: downloadMarkdownArtifactMock,
  copyArtifactDocOnPrint: copyArtifactDocOnPrintMock,
  printArtifactDoc: printArtifactDocMock,
}));

/** Opens the header's `...` menu. */
function openActions() {
  // The menu's popper measures itself.
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  fireEvent.keyDown(screen.getByRole("button", { name: "More actions" }), { key: "ArrowDown" });
}

/** Picks an item from the header's `...` menu. */
function pickAction(name: string) {
  openActions();
  fireEvent.click(screen.getByRole("menuitem", { name }));
}

/** The header's `...` menu items, read with the menu open, then closed again. */
function actionItems() {
  openActions();
  const items = screen.getAllByRole("menuitem");
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  return items;
}
const actionNames = () => actionItems().map((item) => item.textContent);

/** Opens the `...` menu's Download submenu and picks a format. */
function download(format: "Markdown" | "HTML" | "PDF") {
  pickAction("Download");
  fireEvent.click(screen.getByRole("menuitem", { name: format }));
}

// Artifact comments need a Convex provider; the panel's comment wiring is
// exercised in the browser and by convex/artifacts/artifactComments.test.ts.
const createCommentMock = vi.hoisted(() => vi.fn());
const commentMocks = vi.hoisted(() => ({ threads: [] as unknown[], composeMessage: null as (() => string) | null }));
vi.mock("@/lib/artifacts/hooks/use-artifact-comments", () => ({
  useArtifactComments: () => ({
    threads: commentMocks.threads,
    isLoading: false,
    createComment: createCommentMock,
    createReply: vi.fn(),
    updateComment: vi.fn(),
    deleteComment: vi.fn(),
    setStatus: vi.fn(),
  }),
}));

vi.mock("@/lib/auth/hooks", () => ({ useAppUser: () => ({ user: null }) }));
// The header's Private/Team menu reads the viewer and saves through updateTaskArtifact.
const updateArtifactMock = vi.hoisted(() => vi.fn(async (_args: unknown) => null));
// The header's pin reads the sidebar's pins and calls pin/unpin, named here so a test tells them apart.
const pinMock = vi.hoisted(() => vi.fn<(name: string, args: unknown) => Promise<null>>(async () => null));
const pinned = vi.hoisted(() => ({ ids: [] as string[] }));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  const { api } = await import("@/convex/_generated/api");
  return {
    useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) => {
      if (args === "skip") return undefined;
      if (getFunctionName(fn) === getFunctionName(api.artifacts.artifacts.listPinnedArtifactsForOrganization)) {
        return [{ projectId: "project_1", artifacts: pinned.ids.map((_id) => ({ _id, name: "Plan", contentType: "markdown" })) }];
      }
      if (getFunctionName(fn) === getFunctionName(api.artifacts.artifactFolders.list)) return [];
      if (getFunctionName(fn) === getFunctionName(api.artifacts.artifactFolders.getPath)) return [{ _id: (args as { folderId: string }).folderId, name: "Reports" }];
      if (getFunctionName(fn) !== getFunctionName(api.users.core.current)) throw new Error(`Unmocked query ${getFunctionName(fn)}`);
      return { _id: "user_owner" };
    },
    useMutation: (fn: Parameters<typeof getFunctionName>[0]) =>
      getFunctionName(fn) === getFunctionName(api.artifacts.artifacts.updateTaskArtifact)
        ? updateArtifactMock
        : (args: unknown) => pinMock(getFunctionName(fn), args),
  };
});
vi.mock("@/lib/routing/current-org-project-context", () => ({ useOptionalCurrentOrgProject: () => ({ organizationId: "org_1" }) }));
// The header's Delete leaves a deleted project artifact's page for the Artifacts page.
const replaceMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/navigation/core", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/navigation/core")>()),
  useNavigation: () => ({ location: { pathname: "/", search: "", hash: "" }, push: vi.fn(), replace: replaceMock }),
}));
vi.mock("@/lib/navigation/use-route-params", () => ({
  useRouteParams: () => ({ organizationSlug: "acme", projectAlias: "OS" }),
}));
vi.mock("@/components/blocks/artifacts/artifact-comments/send-comments-to-thread-menu", () => ({
  SendCommentsToThreadMenu: (props: { composeMessage: () => string }) => {
    commentMocks.composeMessage = props.composeMessage;
    return null;
  },
}));

// The rail and the version view have their own test; here only how the panel mounts them.
const railMocks = vi.hoisted(() => ({ loading: false }));
vi.mock("@/components/blocks/artifacts/artifact-versions", () => ({
  ArtifactVersionsRail: ({
    compare,
    selected,
    onSelect,
    onCompareChange,
    onClose,
    className,
  }: {
    compare: { older: { _id: string }; newer: { _id: string } } | null;
    selected: { _id: string } | null;
    onSelect: (version: { _id: string } | null) => void;
    onCompareChange: (pair: { older: { _id: string }; newer: { _id: string } } | null) => void;
    onClose?: () => void;
    className?: string;
  }) => (
    <aside aria-label="Version history" tabIndex={-1} className={className}>
      <button type="button" onClick={() => onCompareChange({ older: { _id: "version_1" }, newer: { _id: "version_2" } })}>Compare</button>
      {railMocks.loading ? null : (
      <ol>
        <li>
          <button type="button" aria-current={!compare && !selected ? "true" : undefined} onClick={() => onSelect(null)}>
            Current version
          </button>
        </li>
        <li>
          <button
            type="button"
            aria-current={!compare && selected?._id === "version_1" ? "true" : undefined}
            onClick={() => (compare ? onCompareChange({ older: { _id: "version_0" }, newer: { _id: "version_1" } }) : onSelect({ _id: "version_1" }))}
          >
            Older version
          </button>
        </li>
        {compare && (
          <li>
            <button type="button" onClick={() => onCompareChange(compare)}>
              Pinned version
            </button>
          </li>
        )}
      </ol>
      )}
      {onClose && <button type="button" onClick={onClose}>Close version history</button>}
    </aside>
  ),
  ArtifactVersionCompareView: ({ onExit }: { onExit: () => void }) => (
    <div data-testid="compare-view" data-artifact-version-view>
      <button type="button" data-version-back onClick={onExit}>Exit compare</button>
    </div>
  ),
  ArtifactVersionView: ({ canRestore, onBack }: { canRestore: boolean; onBack: () => void }) => (
    <div data-testid="version-view" data-artifact-version-view data-can-restore={String(canRestore)}>
      <button type="button" data-version-back onClick={onBack}>Back to current</button>
    </div>
  ),
}));

vi.mock("@/hooks/browser/use-mobile", () => ({
  useIsMobile: useIsMobileMock,
}));

const liveEditorMocks = vi.hoisted(() => ({
  editor: vi.fn(),
  // Markdown for a real Tiptap editor handed to the panel through `onEditor`.
  realDoc: null as string | null,
  // Toolbar heights of the editors the stub hands over in turn (skeleton, then read copy, then live); `advance` moves on.
  toolbarHeights: null as number[] | null,
  advance: null as (() => void) | null,
  // Markdown of the editor `advance` hands over, as when the live editor replaces a read copy.
  stageDoc: null as string | null,
}));
vi.mock("@/components/blocks/artifacts/artifact-editor", async () => {
  const { useEffect, useRef, useState } = await import("react");
  const { Editor } = await import("@tiptap/react");
  const { ARTIFACT_SCHEMA_EXTENSIONS } = await import("@/lib/tasks/task-description-markdown");
  const { artifactContentCodec } = await import("@/convex/lib/contracts/taskDescription");
  return {
    ArtifactDocEditor: (props: {
      readOnly: boolean;
      markdownRef: { current: (() => string) | null };
      onEditor?: (editor: InstanceType<typeof Editor> | null) => void;
      titleInput?: ReactNode;
    }) => {
      liveEditorMocks.editor(props);
      props.markdownRef.current = () => "# Live doc";
      const ref = useRef<HTMLDivElement>(null);
      const { onEditor } = props;
      const [stage, setStage] = useState(-1);
      liveEditorMocks.advance = () => setStage((current) => current + 1);
      const toolbarHeight = stage >= 0 ? liveEditorMocks.toolbarHeights?.[stage] : undefined;
      // As TaskDescriptionEditor does: the toolbar mounts with its editor, which reaches `onEditor` from an effect.
      useEffect(() => {
        if (stage < 0 || !ref.current) return;
        const editor = new Editor({
          element: ref.current,
          extensions: ARTIFACT_SCHEMA_EXTENSIONS,
          ...(liveEditorMocks.stageDoc === null ? {} : { content: artifactContentCodec().parse(liveEditorMocks.stageDoc) }),
        });
        onEditor?.(editor);
        return () => editor.destroy();
      }, [onEditor, stage]);
      useEffect(() => {
        if (liveEditorMocks.realDoc === null || !ref.current) return;
        const editor = new Editor({
          element: ref.current,
          extensions: ARTIFACT_SCHEMA_EXTENSIONS,
          content: artifactContentCodec().parse(liveEditorMocks.realDoc),
        });
        onEditor?.(editor);
        return () => {
          onEditor?.(null);
          editor.destroy();
        };
      }, [onEditor]);
      return (
        <>
          {toolbarHeight !== undefined && <div key={stage} role="toolbar" data-height={toolbarHeight} />}
          {props.titleInput}
          <div ref={ref} data-testid="live-artifact-editor" data-task-description-editor="true" />
        </>
      );
    },
  };
});

vi.mock("@/components/ui/drawer", () =>
  import("@/test-utils/mocks/drawer")
);

const OPEN_THREAD = {
  root: {
    _id: "comment_1",
    authorName: "Ada",
    authorAvatarUrl: null,
    content: "Why?",
    createdAt: 1,
    isEdited: false,
    status: "open",
    canEdit: false,
    canDelete: false,
    anchor: { text: "Live doc", prefix: "", suffix: "", startOffset: 0, endOffset: 8 },
  },
  replies: [],
};

describe("TaskArtifactPanel", () => {
  beforeEach(() => {
    useTaskArtifactMock.mockReset();
    downloadArtifactMock.mockClear();
    downloadMarkdownArtifactMock.mockClear();
    copyArtifactDocOnPrintMock.mockClear();
    createCommentMock.mockReset();
    commentMocks.threads = [];
    commentMocks.composeMessage = null;
    useIsMobileMock.mockReturnValue(false);
    liveEditorMocks.editor.mockReset();
    liveEditorMocks.realDoc = null;
    liveEditorMocks.toolbarHeights = null;
    liveEditorMocks.stageDoc = null;
    // Comment prefs (rail open state) persist in localStorage between tests.
    localStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    cleanup();
  });

  test("calls onInvalidSelection when artifact id is invalid/inaccessible", async () => {
    useTaskArtifactMock.mockReturnValue(null);
    const onInvalidSelection = vi.fn();

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_invalid"
        onClose={vi.fn()}
        onInvalidSelection={onInvalidSelection}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    await waitFor(() => {
      expect(onInvalidSelection).toHaveBeenCalled();
    });
  });

  test("renders the live artifact editor in editor-first mode", () => {
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_1",
      projectId: "project_1",
      taskId: "task_1",
      name: "Implementation Plan",
      content: "# Plan",
    });

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.getByDisplayValue("Implementation Plan")).toBeDefined();
    expect(screen.getByTestId("live-artifact-editor")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Edit artifact" })).toBeNull();
    expect(liveEditorMocks.editor).toHaveBeenCalledWith(
      expect.objectContaining({ artifactId: "artifact_1", projectId: "project_1", content: "# Plan", title: "Implementation Plan", readOnly: false })
    );
  });

  test("the comments rail header matches the editor toolbar's height, and follows the live editor's toolbar", () => {
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_toolbar", taskId: "task_1", name: "Plan", content: "# Plan" });
    liveEditorMocks.toolbarHeights = [40, 52];
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return new DOMRect(0, 0, 100, Number(this.dataset.height ?? 0));
    });
    try {
      render(
        <TaskArtifactPanel selectedArtifactId="artifact_toolbar" onClose={vi.fn()} onInvalidSelection={vi.fn()} onUpdateArtifact={vi.fn().mockResolvedValue(undefined)} />
      );
      fireEvent.click(screen.getByRole("button", { name: "Show comments" }));
      const railHeader = () => screen.getByText("Comments", { selector: "span" }).parentElement!;
      expect(railHeader().style.height).toBe("");

      act(() => liveEditorMocks.advance!());
      expect(railHeader().style.height).toBe("40px");
      act(() => liveEditorMocks.advance!());
      expect(railHeader().style.height).toBe("52px");
    } finally {
      rect.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  test("defaults to narrow content width and toggles to full width, persisting the choice", () => {
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_width",
      name: "Plan",
      content: "# Plan",
    });

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_width"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(liveEditorMocks.editor).toHaveBeenLastCalledWith(expect.objectContaining({ fullWidth: false }));

    pickAction("Full width");

    expect(liveEditorMocks.editor).toHaveBeenLastCalledWith(expect.objectContaining({ fullWidth: true }));
    expect(actionNames()).toContain("Narrow width");
    expect(localStorage.getItem("task-artifact-full-width")).toBe("true");
  });

  // Extends the width test: where the measure can't bind, the toggle would do nothing.
  test("hides the width toggle in source mode and when the editor is narrower than the measure", () => {
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_width", name: "Plan", content: "# Plan" });
    const renderPanel = () => (
      <TaskArtifactPanel
        selectedArtifactId="artifact_width"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );
    const { unmount } = render(renderPanel());
    pickAction("Markdown source");
    expect(actionNames()).not.toContain("Full width");
    unmount();

    // The editor reports a column too narrow for the measure.
    render(renderPanel());
    act(() => liveEditorMocks.editor.mock.lastCall![0].onCanNarrowChange(false));
    expect(actionNames()).not.toContain("Full width");
  });

  test("uses Untitled as placeholder in header input", () => {
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_untitled",
      taskId: "task_1",
      name: "Untitled",
      content: "",
    });

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_untitled"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const nameInput = screen.getByRole("textbox", { name: "Artifact name" }) as HTMLInputElement;
    expect(nameInput.value).toBe("");
    expect(nameInput.placeholder).toBe("Untitled");
    // A new, empty document starts in its name; one with content doesn't take focus.
    expect(document.activeElement).toBe(nameInput);
    cleanup();
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_untitled", name: "Untitled", content: "# Notes" });
    render(<TaskArtifactPanel selectedArtifactId="artifact_untitled" onClose={vi.fn()} onInvalidSelection={vi.fn()} onUpdateArtifact={vi.fn().mockResolvedValue(undefined)} />);
    expect(document.activeElement).not.toBe(screen.getByRole("textbox", { name: "Artifact name" }));
  });

  // The Untitled test above is a task artifact, which has no title above its doc.
  test("a project artifact's title above the doc is bound to the header name, saves once, and takes a new doc's focus", async () => {
    vi.useFakeTimers();
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_doc", projectId: "project_1", name: "Untitled", content: "", contentType: "markdown" });
    const onUpdateArtifact = vi.fn().mockResolvedValue(undefined);
    render(<TaskArtifactPanel selectedArtifactId="artifact_doc" fullPage onClose={vi.fn()} onInvalidSelection={vi.fn()} onUpdateArtifact={onUpdateArtifact} />);

    const title = screen.getByRole("textbox", { name: "Title" }) as HTMLTextAreaElement;
    const header = screen.getByRole("textbox", { name: "Artifact name" }) as HTMLInputElement;
    expect(title.placeholder).toBe("Untitled");
    expect(document.activeElement).toBe(title);

    fireEvent.change(title, { target: { value: "Launch plan" } });
    expect(header.value).toBe("Launch plan");
    fireEvent.change(header, { target: { value: "Launch plan v2" } });
    expect(title.value).toBe("Launch plan v2");
    await vi.advanceTimersByTimeAsync(800);
    expect(onUpdateArtifact).toHaveBeenCalledTimes(1);
    expect(onUpdateArtifact).toHaveBeenCalledWith({ artifactId: "artifact_doc", name: "Launch plan v2" });
  });

  test("task and html artifacts get no title above the doc", () => {
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_task", taskId: "task_1", projectId: "project_1", name: "Plan", content: "x", contentType: "markdown" });
    render(<TaskArtifactPanel selectedArtifactId="artifact_task" onClose={vi.fn()} onInvalidSelection={vi.fn()} onUpdateArtifact={vi.fn()} />);
    expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
  });

  test("without a live doc, downloads the stored markdown with the artifact filename", () => {
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_markdown",
      name: "Implementation Plan",
      fileName: "implementation-plan.md",
      content: "# Original plan",
      contentType: "markdown",
    });

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_markdown"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const { markdownRef } = liveEditorMocks.editor.mock.lastCall![0] as { markdownRef: { current: (() => string) | null } };
    markdownRef.current = null;
    download("Markdown");

    // Markdown goes through the image-aware download, which zips when it has images.
    expect(downloadMarkdownArtifactMock).toHaveBeenCalledWith("# Original plan", "implementation-plan.md");
  });

  test("a markdown download that fails says so", async () => {
    const errorToast = vi.spyOn(toast, "error");
    downloadMarkdownArtifactMock.mockRejectedValueOnce(new Error("Network error"));
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_markdown", name: "Plan", fileName: "plan.md", content: "![a](/files/a)", contentType: "markdown" });
    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_markdown"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    download("Markdown");

    await waitFor(() =>
      expect(errorToast).toHaveBeenCalledWith("Could not download artifact", expect.objectContaining({ description: "Network error" }))
    );
  });

  test("downloads html source with the artifact filename", () => {
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_html",
      name: "Status Report",
      fileName: "status-report.html",
      content: "<!doctype html><title>Status</title>",
      contentType: "html",
    });

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_html"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    download("HTML");

    expect(downloadArtifactMock).toHaveBeenCalledWith(
      "<!doctype html><title>Status</title>",
      "status-report.html",
      "html"
    );
  });

  // Download as PDF (docs/specs/task-artifacts.md#download-as-pdf).
  test("a markdown PDF download prints the rendered doc under the artifact's name", () => {
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_markdown", name: "Plan", fileName: "plan.md", content: "# Plan", contentType: "markdown" });
    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_markdown"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const print = vi.spyOn(window, "print").mockImplementation(() => {});

    download("PDF");

    // A hidden frame prints, so the app's theme doesn't flip; the window never does.
    expect(printArtifactDocMock).toHaveBeenCalledWith(screen.getByTestId("live-artifact-editor"), "Plan");
    expect(print).not.toHaveBeenCalled();
    // Cmd/Ctrl+P still copies the rendered doc, under the artifact's name.
    const [getDoc, title] = copyArtifactDocOnPrintMock.mock.lastCall!;
    expect(getDoc()).toBe(screen.getByTestId("live-artifact-editor"));
    expect(title).toBe("Plan");
  });

  test("an html PDF download asks the sandboxed frame to print itself", () => {
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_html", name: "Status Report", fileName: "status-report.html", content: "<!doctype html><title>Status</title>", contentType: "html" });
    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_html"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );
    const frame = screen.getByTitle("Status Report") as HTMLIFrameElement;
    const postMessage = vi.spyOn(frame.contentWindow!, "postMessage");

    download("PDF");

    // The frame can only call print() with allow-modals, and only answers the panel's message.
    expect(frame.getAttribute("sandbox")?.split(" ")).toContain("allow-modals");
    expect(frame.getAttribute("srcdoc")).toMatch(/^<!doctype html><script>.*convoy:artifact:print.*<\/script><title>Status<\/title>$/);
    expect(postMessage).toHaveBeenCalledWith("convoy:artifact:print", "*");
    // The frame prints itself; the page has no doc to copy.
    expect(copyArtifactDocOnPrintMock).not.toHaveBeenCalled();
  });

  test("a markdown artifact opens the live editor with its comments rail and downloads the live doc", async () => {
    localStorage.setItem("task-artifact-comment-prefs", JSON.stringify({ isOpen: true }));
    commentMocks.threads = [OPEN_THREAD];
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_live",
      name: "Plan",
      fileName: "plan.md",
      content: "# Read copy",
      contentType: "markdown",
    });

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_live"
        disabled
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.getByTestId("live-artifact-editor")).toBeDefined();
    expect(liveEditorMocks.editor).toHaveBeenCalledWith(expect.objectContaining({ readOnly: true }));
    expect(screen.getByRole("button", { name: "Hide comments" })).toBeDefined();
    expect(screen.getByText("Comments")).toBeDefined();
    expect(screen.getByText("Why?")).toBeDefined();

    download("Markdown");
    expect(downloadMarkdownArtifactMock).toHaveBeenCalledWith("# Live doc", "plan.md");

    // Version history takes the comments rail's slot; a viewed version hides the editor without unmounting it.
    pickAction("Version history");
    // Focus goes to the rail's selected row, not back to the menu, whose tooltip would cover the rail's Compare.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Current version" })));
    expect(screen.getByText("Why?").closest(".hidden")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Show comments" })).toBeDefined();
    const rail = screen.getByRole("complementary", { name: "Version history" });
    fireEvent.click(screen.getByRole("button", { name: "Older version" }));
    // The rail stays mounted, so keyboard focus stays on the row picked.
    expect(screen.getByRole("complementary", { name: "Version history" })).toBe(rail);
    expect(screen.getByTestId("version-view").dataset.canRestore).toBe("false");
    expect(screen.getByTestId("live-artifact-editor").closest(".hidden")).not.toBeNull();
    // Download and source mode would act on the hidden current doc, not the version on screen.
    expect(actionItems().find((item) => item.textContent === "Download")?.hasAttribute("data-disabled")).toBe(true);
    expect(actionNames()).not.toContain("Markdown source");
    screen.getByRole("button", { name: "Back to current" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "Back to current" }));
    expect(screen.queryByTestId("version-view")).toBeNull();
    expect(screen.getByTestId("live-artifact-editor").closest(".hidden")).toBeNull();
    // Focus leaves with the banner; it lands on the open rail's selected row, not on the page.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Current version" })));

    // A comparison covers the viewed version, as read-only as it, and Exit returns to it.
    fireEvent.click(screen.getByRole("button", { name: "Older version" }));
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    expect(screen.getByTestId("compare-view")).toBeDefined();
    expect(screen.queryByTestId("version-view")).toBeNull();
    expect(screen.getByTestId("live-artifact-editor").closest(".hidden")).not.toBeNull();
    expect(actionItems().find((item) => item.textContent === "Download")?.hasAttribute("data-disabled")).toBe(true);
    screen.getByRole("button", { name: "Exit compare" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "Exit compare" }));
    expect(screen.queryByTestId("compare-view")).toBeNull();
    expect(screen.getByTestId("version-view")).toBeDefined();
    // Back on the viewed version, focus is on its row.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Older version" })));
    // Hidden from the menu while comparing, history stays hidden after Exit: only a rail the comparison floated docks again.
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    pickAction("Hide version history");
    fireEvent.click(screen.getByRole("button", { name: "Exit compare" }));
    expect(screen.queryByRole("complementary", { name: "Version history" })).toBeNull();
    pickAction("Version history");

    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    fireEvent.click(screen.getByRole("button", { name: "Show comments" }));
    expect(screen.queryByRole("complementary", { name: "Version history" })).toBeNull();
    expect(screen.queryByTestId("version-view")).toBeNull();
    expect(screen.queryByTestId("compare-view")).toBeNull();
    expect(screen.getByText("Why?").closest(".hidden")).toBeNull();
  });

  // Not the read-only live test: the Comment button needs edit rights.
  test("a highlight shows, clicking it opens its card, and selecting text then Comment sends a doc anchor", async () => {
    liveEditorMocks.realDoc = "Intro.\n\nLive doc text here.";
    commentMocks.threads = [OPEN_THREAD];
    createCommentMock.mockResolvedValue("comment_2");
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_live", name: "Plan", content: "Read copy", contentType: "markdown" });
    Range.prototype.getClientRects = () => [new DOMRect(10, 20, 30, 16)] as unknown as DOMRectList;

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_live"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const highlight = await waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-comment-id="comment_1"]');
      expect(element?.textContent).toBe("Live doc");
      return element!;
    });
    // Version history holds the rail's slot; a highlight and the Comment button take it back.
    pickAction("Version history");
    fireEvent.mouseUp(highlight);
    expect(screen.getByRole("button", { name: "Hide comments" })).toBeDefined();
    expect(screen.queryByRole("complementary", { name: "Version history" })).toBeNull();

    pickAction("Version history");
    const text = document.querySelector("[data-comment-id]")!.nextSibling!;
    window.getSelection()!.setBaseAndExtent(text, 1, text, 5);
    fireEvent.mouseUp(text.parentElement!);
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    expect(screen.queryByRole("complementary", { name: "Version history" })).toBeNull();
    fireEvent.change(screen.getByPlaceholderText("Add a comment…"), { target: { value: "Why here?" } });
    // Looking at history and coming back keeps the draft's text.
    pickAction("Version history");
    fireEvent.click(screen.getByRole("button", { name: "Show comments" }));
    expect((screen.getByPlaceholderText("Add a comment…") as HTMLTextAreaElement).value).toBe("Why here?");
    // Comment again from history: the kept draft takes focus once its rail is visible (browsers can't focus a
    // `display: none` element; jsdom can, so the spy records where each focus landed).
    const focusedWhileHidden: boolean[] = [];
    const focus = vi.spyOn(HTMLTextAreaElement.prototype, "focus").mockImplementation(function (this: HTMLTextAreaElement) {
      focusedWhileHidden.push(this.closest(".hidden") !== null);
    });
    onTestFinished(() => focus.mockRestore());
    pickAction("Version history");
    window.getSelection()!.setBaseAndExtent(text, 1, text, 5);
    fireEvent.mouseUp(text.parentElement!);
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(focusedWhileHidden).toContain(false));
    expect(focusedWhileHidden).not.toContain(true);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() =>
      expect(createCommentMock).toHaveBeenCalledWith("Why here?", {
        text: "text",
        prefix: "Intro.Live doc ",
        suffix: " here.",
        startOffset: 15,
        endOffset: 19,
      })
    );
  });

  /**
   * Records each scrolled comment as `editor:<id>`, `hidden-editor:<id>`, or `rail:<id>`, plus the rail's card order at
   * that moment. jsdom has neither scrollIntoView nor CSS.escape.
   */
  function recordScrolls() {
    const scrolled: string[] = [];
    const railOrders: string[][] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      const id = this.closest("[data-comment-id]")?.getAttribute("data-comment-id");
      const inEditor = this.closest("[data-task-description-editor]");
      scrolled.push(`${inEditor ? (this.closest(".hidden") ? "hidden-editor" : "editor") : "rail"}:${id}`);
      if (!inEditor) {
        railOrders.push(
          [...document.querySelectorAll("[data-comment-id]")]
            .filter((element) => !element.closest("[data-task-description-editor]"))
            .map((element) => element.getAttribute("data-comment-id")!)
        );
      }
    };
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    onTestFinished(() => {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
      vi.unstubAllGlobals();
    });
    return { scrolled, railOrders };
  }

  function renderFocused(focusCommentId: string | undefined) {
    return (
      <TaskArtifactPanel
        selectedArtifactId="artifact_live"
        focusCommentId={focusCommentId}
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );
  }

  // New: the highlight test above starts from a closed rail and a click; these start from the inbox's link.
  test("a focused reply opens the rail on its resolved thread for this visit only, and scrolls the card and the highlight", async () => {
    liveEditorMocks.realDoc = "Intro.\n\nLive doc text here.";
    localStorage.setItem("task-artifact-comment-prefs", JSON.stringify({ isOpen: false, showResolved: false }));
    const reply = { ...OPEN_THREAD.root, _id: "comment_reply", content: "Done", anchor: undefined, status: undefined };
    commentMocks.threads = [{ root: { ...OPEN_THREAD.root, status: "resolved" }, replies: [reply] }];
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_live", name: "Plan", content: "Read copy", contentType: "markdown" });
    const { scrolled } = recordScrolls();

    const { rerender } = render(renderFocused("comment_reply"));

    expect(screen.getByRole("button", { name: "Hide comments" })).toBeDefined();
    const card = screen.getByText("Done").closest("[data-comment-id]");
    expect(card?.getAttribute("data-comment-id")).toBe("comment_1");
    expect(card?.className).toContain("bg-accent/40");
    await waitFor(() => expect(scrolled).toEqual(expect.arrayContaining(["rail:comment_1", "editor:comment_1"])));
    // UX round 1: keyboard focus follows the link to the card.
    expect(document.activeElement).toBe(card);
    // The saved rail and filter stay as they were.
    expect(JSON.parse(localStorage.getItem("task-artifact-comment-prefs")!)).toMatchObject({ isOpen: false, showResolved: false });

    // A second link into the same thread, with the rail still open, scrolls its card again.
    const railScrolls = () => scrolled.filter((entry) => entry === "rail:comment_1").length;
    const before = railScrolls();
    rerender(renderFocused("comment_1"));
    await waitFor(() => expect(railScrolls()).toBe(before + 1));

    // Closing the rail sticks through live updates; Back (no comment) then Forward opens it again.
    fireEvent.click(screen.getByRole("button", { name: "Hide comments" }));
    commentMocks.threads = [...commentMocks.threads];
    rerender(renderFocused("comment_1"));
    expect(screen.queryByRole("button", { name: "Hide comments" })).toBeNull();
    rerender(renderFocused(undefined));
    rerender(renderFocused("comment_reply"));
    expect(screen.getByRole("button", { name: "Hide comments" })).toBeDefined();
  });

  // UX round 1. Closest: the focused reply test above, whose comment exists.
  test("a link to a deleted comment opens the rail and says the comment is gone", async () => {
    commentMocks.threads = [OPEN_THREAD];
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_live", name: "Plan", content: "hello", contentType: "markdown" });
    const info = vi.spyOn(toast, "info");
    onTestFinished(() => info.mockRestore());

    const { rerender } = render(renderFocused("comment_gone"));
    expect(screen.getByRole("button", { name: "Hide comments" })).toBeDefined();
    expect(info).toHaveBeenCalledWith("This comment was deleted.");
    rerender(renderFocused("comment_gone"));
    expect(info).toHaveBeenCalledTimes(1);

    // CR round 1: after a live link, a deleted one leaves no card active.
    rerender(renderFocused("comment_1"));
    await waitFor(() => expect(document.querySelector('[data-comment-id="comment_1"]')?.className).toContain("bg-accent/40"));
    rerender(renderFocused("comment_gone_2"));
    await waitFor(() => expect(document.querySelector('[data-comment-id="comment_1"]')?.className).not.toContain("bg-accent/40"));
  });

  test("a focused general comment scrolls its rail card once anchors have their places", async () => {
    liveEditorMocks.realDoc = "Live doc text here.";
    // Older than the anchored thread, so it sorts first until the editor places the anchor.
    const general = { ...OPEN_THREAD, root: { ...OPEN_THREAD.root, _id: "comment_2", content: "Overall?", anchor: undefined, createdAt: 0 } };
    commentMocks.threads = [OPEN_THREAD, general];
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_live", name: "Plan", content: "hello", contentType: "markdown" });
    const { scrolled, railOrders } = recordScrolls();

    render(renderFocused("comment_2"));
    await waitFor(() => expect(scrolled).toContain("rail:comment_2"));
    expect(scrolled.filter((entry) => entry.includes("editor:"))).toEqual([]);
    expect(railOrders).toEqual([["comment_1", "comment_2"]]);
  });

  test("a focused comment over an older version, or arriving in Markdown source, scrolls the visible rich text", async () => {
    liveEditorMocks.realDoc = "Live doc text here.";
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_live", name: "Plan", content: "hello", contentType: "markdown" });
    const { scrolled } = recordScrolls();
    const { rerender } = render(renderFocused(undefined));
    await waitFor(() => expect(liveEditorMocks.editor).toHaveBeenCalled());

    pickAction("Version history");
    fireEvent.click(screen.getByRole("button", { name: "Older version" }));
    expect(screen.getByTestId("version-view")).toBeDefined();
    commentMocks.threads = [OPEN_THREAD];
    rerender(renderFocused("comment_1"));
    await waitFor(() => expect(scrolled).toContain("editor:comment_1"));
    expect(screen.queryByTestId("version-view")).toBeNull();
    expect(scrolled.filter((entry) => entry.startsWith("hidden-editor:"))).toEqual([]);

    // The thread and its link land together while the reader is in Markdown source.
    const third = { ...OPEN_THREAD, root: { ...OPEN_THREAD.root, _id: "comment_3", content: "Here?", anchor: { ...OPEN_THREAD.root.anchor, text: "text", startOffset: 9, endOffset: 13 } } };
    pickAction("Markdown source");
    commentMocks.threads = [OPEN_THREAD, third];
    rerender(renderFocused("comment_3"));
    await waitFor(() => expect(liveEditorMocks.editor).toHaveBeenLastCalledWith(expect.objectContaining({ sourceMode: false })));
    await waitFor(() => expect(scrolled).toContain("editor:comment_3"));
  });

  test("a resolved link opened with the rail already open and resolved threads hidden scrolls its highlight", async () => {
    liveEditorMocks.realDoc = "Live doc text here.";
    localStorage.setItem("task-artifact-comment-prefs", JSON.stringify({ isOpen: true, showResolved: false }));
    commentMocks.threads = [{ root: { ...OPEN_THREAD.root, status: "resolved" }, replies: [] }];
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_live", name: "Plan", content: "hello", contentType: "markdown" });
    const { scrolled } = recordScrolls();
    const { rerender } = render(renderFocused(undefined));
    await waitFor(() => expect(liveEditorMocks.editor).toHaveBeenCalled());

    rerender(renderFocused("comment_1"));
    await waitFor(() => expect([...scrolled].sort()).toEqual(["editor:comment_1", "rail:comment_1"]));
  });

  test("when the live editor replaces a read copy that lacked the quote, the link scrolls the new highlight", async () => {
    liveEditorMocks.realDoc = "Other text.";
    commentMocks.threads = [OPEN_THREAD];
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_live", name: "Plan", content: "hello", contentType: "markdown" });
    const { scrolled } = recordScrolls();
    render(renderFocused("comment_1"));
    await waitFor(() => expect(scrolled).toEqual(["rail:comment_1"]));

    // CR round 1: the replacement scrolls again but leaves focus where the reader moved it.
    const elsewhere = document.body.appendChild(document.createElement("textarea"));
    onTestFinished(() => elsewhere.remove());
    elsewhere.focus();
    liveEditorMocks.stageDoc = "Live doc text here.";
    act(() => liveEditorMocks.advance!());
    await waitFor(() => expect(scrolled).toContain("editor:comment_1"));
    expect(document.activeElement).toBe(elsewhere);
  });

  test("an old link's card doesn't scroll again when another comment is picked or the composer opens", async () => {
    liveEditorMocks.realDoc = "Live doc text here.";
    const general = { ...OPEN_THREAD, root: { ...OPEN_THREAD.root, _id: "comment_2", content: "Overall?", anchor: undefined, createdAt: 2 } };
    commentMocks.threads = [OPEN_THREAD, general];
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_live", name: "Plan", content: "hello", contentType: "markdown" });
    const { scrolled } = recordScrolls();
    render(renderFocused("comment_1"));
    await waitFor(() => expect(scrolled).toContain("rail:comment_1"));
    const linkScrolls = scrolled.filter((entry) => entry === "rail:comment_1").length;

    fireEvent.click(screen.getByText("Overall?"));
    fireEvent.click(screen.getByRole("button", { name: "Hide comments" }));
    fireEvent.click(screen.getByRole("button", { name: "Show comments" }));
    fireEvent.click(screen.getByRole("button", { name: "Add comment" }));
    await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    expect(scrolled.filter((entry) => entry === "rail:comment_1")).toHaveLength(linkScrolls);
  });

  // Not the mouse selection test: a touch selection never fires mouseup on the editor.
  test("a touch selection shows the Comment button from selectionchange", async () => {
    liveEditorMocks.realDoc = "Live doc text here.";
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_live", name: "Plan", content: "Read copy", contentType: "markdown" });
    Range.prototype.getClientRects = () => [new DOMRect(10, 20, 30, 16)] as unknown as DOMRectList;

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_live"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );
    const paragraph = await waitFor(() => screen.getByTestId("live-artifact-editor").querySelector("p")!);
    const text = paragraph.firstChild!;

    // A mouse drag still waits for mouseup.
    fireEvent.pointerDown(paragraph, { pointerType: "mouse" });
    window.getSelection()!.setBaseAndExtent(text, 0, text, 4);
    fireEvent(document, new Event("selectionchange"));
    expect(screen.queryByRole("button", { name: "Comment" })).toBeNull();

    fireEvent.pointerDown(paragraph, { pointerType: "touch" });
    window.getSelection()!.setBaseAndExtent(text, 0, text, 4);
    fireEvent(document, new Event("selectionchange"));
    expect(await screen.findByRole("button", { name: "Comment" })).toBeDefined();
    // Dismissed: no button left over for the old quote.
    window.getSelection()!.collapse(text, 2);
    fireEvent(document, new Event("selectionchange"));
    expect(screen.queryByRole("button", { name: "Comment" })).toBeNull();

    // A press on Comment that turns into a scroll is cancelled: the cleared selection then hides the button.
    window.getSelection()!.setBaseAndExtent(text, 0, text, 4);
    fireEvent(document, new Event("selectionchange"));
    const pressed = await screen.findByRole("button", { name: "Comment" });
    fireEvent.pointerDown(pressed, { pointerType: "touch" });
    window.getSelection()!.removeAllRanges();
    fireEvent(document, new Event("selectionchange"));
    fireEvent.pointerCancel(pressed, { pointerType: "touch" });
    expect(screen.queryByRole("button", { name: "Comment" })).toBeNull();

    // Dragged handles move the quote; tapping Comment clears the selection first and still quotes it.
    window.getSelection()!.setBaseAndExtent(text, 5, text, 8);
    fireEvent(document, new Event("selectionchange"));
    const comment = await screen.findByRole("button", { name: "Comment" });
    fireEvent.pointerDown(comment, { pointerType: "touch" });
    window.getSelection()!.removeAllRanges();
    fireEvent(document, new Event("selectionchange"));
    fireEvent.mouseUp(comment);
    fireEvent.click(comment);
    expect(screen.getByText("doc")).toBeDefined();
  });

  // Not the mouse or touch test: Shift+arrow selects with neither mouseup nor a touch pointer.
  test("a keyboard selection shows the Comment button, Mod+Alt+M opens the composer on it, and collapsing it hides the button", async () => {
    liveEditorMocks.realDoc = "Live doc text here.";
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_live", name: "Plan", content: "Read copy", contentType: "markdown" });
    Range.prototype.getClientRects = () => [new DOMRect(10, 20, 30, 16)] as unknown as DOMRectList;

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_live"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );
    const paragraph = await waitFor(() => screen.getByTestId("live-artifact-editor").querySelector("p")!);
    const text = paragraph.firstChild!;

    window.getSelection()!.setBaseAndExtent(text, 0, text, 4);
    fireEvent.keyUp(paragraph, { key: "ArrowRight", shiftKey: true });
    expect(await screen.findByRole("button", { name: "Comment" })).toBeDefined();

    // Mod+Alt+M comments on the selection: the composer opens on its quote, focused.
    expect(screen.getByRole("button", { name: "Comment" }).getAttribute("aria-keyshortcuts")).toBe("Control+Alt+M Meta+Alt+M");
    fireEvent.keyDown(paragraph, { key: "µ", code: "KeyM", altKey: true, metaKey: true });
    const composer = await screen.findByPlaceholderText("Add a comment…");
    expect(document.activeElement).toBe(composer);
    expect(screen.getByText("Live")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Comment" })).toBeNull();

    // A second shortcut with a draft open keeps the draft on its quote and returns focus to it.
    fireEvent.change(composer, { target: { value: "Draft on Live" } });
    act(() => paragraph.focus());
    window.getSelection()!.setBaseAndExtent(text, 5, text, 8);
    fireEvent.keyDown(paragraph, { key: "µ", code: "KeyM", altKey: true, metaKey: true });
    await waitFor(() => expect(document.activeElement).toBe(composer));
    expect(screen.getByText("Live")).toBeDefined();
    expect(screen.queryByText("doc")).toBeNull();
    expect((composer as HTMLTextAreaElement).value).toBe("Draft on Live");

    window.getSelection()!.collapse(text, 2);
    fireEvent.keyUp(paragraph, { key: "ArrowLeft" });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Comment" })).toBeNull());
  });

  test("Send to thread points at lines of the live doc's Markdown, not the stale read copy", () => {
    localStorage.setItem("task-artifact-comment-prefs", JSON.stringify({ isOpen: true }));
    commentMocks.threads = [OPEN_THREAD];
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_live", name: "Plan", content: "Read copy", contentType: "markdown" });

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_live"
        projectId={"project_1" as never}
        taskId={"task_1" as never}
        taskRefId="OS-1"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    // The mocked live editor serializes to "# Live doc"; the read copy doesn't hold the snippet.
    expect(commentMocks.composeMessage?.()).toContain("# lines: 1\n> Live doc\nWhy?");

    // A source draft refused for a data: image: the comments still go, placed against the read copy.
    const { markdownRef } = liveEditorMocks.editor.mock.lastCall![0] as { markdownRef: { current: () => string } };
    markdownRef.current = () => {
      throw new Error("Markdown artifacts can't hold data: image URLs.");
    };
    expect(commentMocks.composeMessage?.()).toContain("Why?");
  });

  test("a rename saves only the name, so the live doc never gets the mount-time content back", async () => {
    vi.useFakeTimers();
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_live", name: "Plan", content: "hello", contentType: "markdown" });
    const onUpdateArtifact = vi.fn().mockResolvedValue(undefined);

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_live"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={onUpdateArtifact}
      />
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Artifact name" }), { target: { value: "Renamed" } });
    await vi.advanceTimersByTimeAsync(800);

    expect(onUpdateArtifact).toHaveBeenCalledTimes(1);
    expect(onUpdateArtifact.mock.calls[0][0]).toEqual({ artifactId: "artifact_live", name: "Renamed" });
  });

  // Not the Send to thread test: that one needs no rail clicks.
  test("the header toggle switches to Markdown source; picking an anchored comment there goes back to rich text, a general one doesn't", async () => {
    liveEditorMocks.realDoc = "Live doc text here.";
    localStorage.setItem("task-artifact-comment-prefs", JSON.stringify({ isOpen: true }));
    const general = { ...OPEN_THREAD, root: { ...OPEN_THREAD.root, _id: "comment_2", content: "Overall?", anchor: undefined } };
    commentMocks.threads = [OPEN_THREAD, general];
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_live", name: "Plan", content: "hello", contentType: "markdown" });

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_live"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );
    expect(liveEditorMocks.editor).toHaveBeenLastCalledWith(expect.objectContaining({ sourceMode: false }));
    pickAction("Markdown source");
    expect(liveEditorMocks.editor).toHaveBeenLastCalledWith(expect.objectContaining({ sourceMode: true }));
    pickAction("Rich text");
    expect(liveEditorMocks.editor).toHaveBeenLastCalledWith(expect.objectContaining({ sourceMode: false }));

    // The highlight is placed, so the rail knows the comment has a home.
    await waitFor(() => expect(document.querySelector('[data-comment-id="comment_1"]')).not.toBeNull());
    pickAction("Markdown source");
    fireEvent.click(screen.getByText("Overall?"));
    expect(liveEditorMocks.editor).toHaveBeenLastCalledWith(expect.objectContaining({ sourceMode: true }));
    fireEvent.click(screen.getByText("Why?"));
    expect(liveEditorMocks.editor).toHaveBeenLastCalledWith(expect.objectContaining({ sourceMode: false }));

    // A source draft refused for a data: image keeps source mode, from the toggle and from a comment.
    pickAction("Markdown source");
    const { flushSourceRef } = liveEditorMocks.editor.mock.lastCall![0] as { flushSourceRef: { current: (() => boolean) | null } };
    flushSourceRef.current = () => false;
    pickAction("Rich text");
    fireEvent.click(screen.getByText("Why?"));
    expect(liveEditorMocks.editor).toHaveBeenLastCalledWith(expect.objectContaining({ sourceMode: true }));
    flushSourceRef.current = () => true;
    pickAction("Rich text");
    expect(liveEditorMocks.editor).toHaveBeenLastCalledWith(expect.objectContaining({ sourceMode: false }));
  });

  test("Markdown source offers no Comment button from the hidden editor's selection", () => {
    liveEditorMocks.realDoc = "Live doc text here.";
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_live", name: "Plan", content: "Read copy", contentType: "markdown" });
    Range.prototype.getClientRects = () => [new DOMRect(10, 20, 30, 16)] as unknown as DOMRectList;

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_live"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );
    const text = screen.getByTestId("live-artifact-editor").querySelector("p")!.firstChild!;
    window.getSelection()!.setBaseAndExtent(text, 0, text, 4);
    pickAction("Markdown source");
    fireEvent.mouseUp(screen.getByTestId("live-artifact-editor"));
    expect(screen.queryByRole("button", { name: "Comment" })).toBeNull();
  });

  test("an html artifact still renders in its frame", async () => {
    // The history toggle takes focus at the end, which opens its tooltip.
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_html",
      name: "Status Report",
      fileName: "status-report.html",
      content: "<p>hi</p>",
      contentType: "html",
    });

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_html"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.queryByTestId("live-artifact-editor")).toBeNull();

    // HTML has history too: a viewed version takes the frame's place.
    pickAction("Version history");
    fireEvent.click(screen.getByRole("button", { name: "Older version" }));
    expect(screen.getByTestId("version-view").dataset.canRestore).toBe("true");
    expect(screen.queryByTitle("Status Report")).toBeNull();
    // Closing the rail keeps the version on screen; Back to current leaves it.
    pickAction("Hide version history");
    expect(screen.getByTestId("version-view")).toBeDefined();
    screen.getByRole("button", { name: "Back to current" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "Back to current" }));
    expect(screen.getByTitle("Status Report")).toBeDefined();
    // With the rail closed, focus goes back to the menu that opens it.
    console.log("ACTIVE-before", document.activeElement?.outerHTML.slice(0, 80));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "More actions" })));
  });

  // docs/specs/project-artifacts.md#visibility
  // Pins (docs/specs/project-artifacts.md#pins) share this setup: a pin shows only on project Team artifacts, for anyone.
  test("the owner of a project artifact switches it between Private and Team; others and task artifacts get no menu, and only Team project artifacts pin", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    const projectArtifact = { _id: "artifact_p", projectId: "project_1", name: "Plan", content: "x", contentType: "markdown", visibility: "private" };
    const renderPanel = (artifact: Record<string, unknown>) => {
      cleanup();
      useTaskArtifactMock.mockReturnValue(artifact);
      render(<TaskArtifactPanel selectedArtifactId="artifact_p" onClose={vi.fn()} onInvalidSelection={vi.fn()} onUpdateArtifact={vi.fn().mockResolvedValue(undefined)} />);
    };

    const success = vi.spyOn(toast, "success");
    renderPanel({ ...projectArtifact, createdBy: "user_owner" });
    // A private artifact keeps the pin's slot, disabled, so the header doesn't shift when it turns Team.
    // aria-disabled, not disabled: it stays focusable, so its tooltip reaches the keyboard too.
    const disabledPin = screen.getByRole("button", { name: "Pin to sidebar" });
    expect(disabledPin.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(disabledPin);
    expect(pinMock).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("button", { name: "Visibility: Private" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /Team/ }));
    expect(updateArtifactMock).toHaveBeenCalledWith({ artifactId: "artifact_p", visibility: "team" });
    // The switch changes who sees it, so it says so.
    await waitFor(() => expect(success).toHaveBeenLastCalledWith("Now Team: everyone in the workspace can see it"));

    // In a private folder it stays private, and the menu says why.
    updateArtifactMock.mockClear();
    renderPanel({ ...projectArtifact, createdBy: "user_owner", folderId: "folder_1", folder: { _id: "folder_1", name: "Mine", visibility: "private" } });
    fireEvent.keyDown(screen.getByRole("button", { name: "Visibility: Private" }), { key: "ArrowDown" });
    const team = await screen.findByRole("menuitemradio", { name: /Team/ });
    expect(team.textContent).toContain("Artifacts in private folders can't be shared.");
    fireEvent.click(team);
    expect(updateArtifactMock).not.toHaveBeenCalled();

    // Team → Private also drops the team's pin, and says that too.
    pinned.ids = ["artifact_p"];
    renderPanel({ ...projectArtifact, createdBy: "user_owner", visibility: "team" });
    fireEvent.keyDown(screen.getByRole("button", { name: "Visibility: Team" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /Private/ }));
    await waitFor(() =>
      expect(success).toHaveBeenLastCalledWith("Now Private and unpinned: only you and your agents can see it")
    );
    pinned.ids = [];

    renderPanel({ ...projectArtifact, createdBy: "user_other", visibility: "team" });
    expect(screen.queryByRole("button", { name: /Visibility/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Pin to sidebar" }));
    expect(pinMock).toHaveBeenLastCalledWith("artifacts/artifacts:pinArtifact", { artifactId: "artifact_p" });
    pinned.ids = ["artifact_p"];
    renderPanel({ ...projectArtifact, createdBy: "user_other", visibility: "team" });
    fireEvent.click(screen.getByRole("button", { name: "Unpin from sidebar" }));
    expect(pinMock).toHaveBeenLastCalledWith("artifacts/artifacts:unpinArtifact", { artifactId: "artifact_p" });
    pinned.ids = [];
    renderPanel({ ...projectArtifact, createdBy: "user_owner", visibility: undefined, taskId: "task_1" });
    expect(screen.queryByRole("button", { name: /Visibility/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /sidebar/ })).toBeNull();
  });

  test("applies provided CSS width token to loading state wrapper", () => {
    useTaskArtifactMock.mockReturnValue(undefined);
    const { container } = render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_loading"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
        widthCss={"var(--task-artifact-width)"}
      />
    );

    const wrapper = container.firstElementChild as HTMLDivElement;
    expect(wrapper.style.width).toBe("var(--task-artifact-width)");
  });

  test("falls back to 0px when width token is not provided", () => {
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_1",
      name: "Implementation Plan",
      content: "# Plan",
    });

    const { container } = render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const wrapper = container.firstElementChild as HTMLDivElement;
    expect(wrapper.style.width).toBe("0px");
  });

  test("compact mode fills the container instead of requesting a fixed width", () => {
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_1",
      name: "Implementation Plan",
      content: "# Plan",
    });

    const { container } = render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        compact
        widthCss={"var(--task-artifact-width)"}
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const frame = container.querySelector(
      "[data-testid='task-artifact-panel-frame']"
    ) as HTMLDivElement;
    expect(frame.style.width).toBe("");
    expect(frame.className).toContain("flex-1");
  });

  test("compact mode floats the comments rail over the editor without a resize handle", async () => {
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_1",
      name: "Implementation Plan",
      content: "# Plan",
    });

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        compact
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Show comments" }));

    const railRoot = screen.getByText("Comments").parentElement!
      .parentElement as HTMLDivElement;
    expect(railRoot.className).toContain("absolute");
    expect(screen.queryByLabelText("Resize comments panel")).toBeNull();

    // A floating history rail would cover the version, so picking one closes it and keeps the version;
    // the comments rail doesn't take its place over an old version.
    pickAction("Version history");
    screen.getByRole("button", { name: "Older version" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "Older version" }));
    // The focused row went with the rail, so focus moves to the banner.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Back to current" })));
    expect(screen.queryByRole("complementary", { name: "Version history" })).toBeNull();
    expect(screen.getByText("Comments").closest(".hidden")).not.toBeNull();
    expect(screen.getByTestId("version-view")).toBeDefined();
    pickAction("Version history");
    // Reopened, it floats below the version's banner instead of over Restore.
    expect(screen.getByRole("complementary", { name: "Version history" }).className).toContain("top-10");
    expect(screen.getByTestId("version-view")).toBeDefined();
    // Show comments goes back to current.
    fireEvent.click(screen.getByRole("button", { name: "Show comments" }));
    expect(screen.queryByTestId("version-view")).toBeNull();
    expect(screen.getByText("Comments").closest(".hidden")).toBeNull();
    // On Current, history's × has no banner to hand focus to: it goes to the menu that opens it.
    pickAction("Version history");
    screen.getByRole("button", { name: "Close version history" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "Close version history" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "More actions" })));
  });

  // Not the compact test above: there the rail always floats. Here it docks until a comparison needs the room.
  test("while comparing, a docked history rail floats where it would leave the comparison too narrow, and closes", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 700 } as DOMRect);
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_1", name: "Plan", content: "# Plan" });
    render(<TaskArtifactPanel selectedArtifactId="artifact_1" onClose={vi.fn()} onInvalidSelection={vi.fn()} onUpdateArtifact={vi.fn().mockResolvedValue(undefined)} />);

    pickAction("Version history");
    const railClass = () => screen.getByRole("complementary", { name: "Version history" }).className;
    expect(railClass()).not.toContain("absolute");
    expect(screen.queryByRole("button", { name: "Close version history" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    expect(railClass()).toContain("absolute");
    // Below the banner, with a way to close it on a desktop too.
    expect(railClass()).toContain("top-10");
    screen.getByRole("button", { name: "Close version history" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "Close version history" }));
    expect(screen.queryByRole("complementary", { name: "Version history" })).toBeNull();
    expect(screen.getByTestId("compare-view")).toBeDefined();
    // The focused × went with the rail: focus moves to the banner.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Exit compare" })));
    // Exit brings back the docked rail the comparison floated: on the rail while its rows load, then (the rail's
    // own test) on its selected row.
    railMocks.loading = true;
    onTestFinished(() => void (railMocks.loading = false));
    fireEvent.click(screen.getByRole("button", { name: "Exit compare" }));
    expect(railClass()).not.toContain("absolute");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("complementary", { name: "Version history" })));
  });

  test("creates a general comment without an anchor via the rail's + button", async () => {
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_1",
      name: "Implementation Plan",
      content: "# Plan",
    });
    let resolveCreateComment!: (commentId: string) => void;
    createCommentMock.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveCreateComment = resolve;
        })
    );

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Show comments" }));
    const addCommentButton = screen.getByRole("button", { name: "Add comment" });
    expect(addCommentButton.getAttribute("data-size")).toBe("icon-sm");
    fireEvent.click(addCommentButton);

    const composer = screen.getByPlaceholderText("Add a comment…");
    expect(document.activeElement).toBe(composer);

    fireEvent.change(composer, { target: { value: "General note" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(createCommentMock).toHaveBeenCalledWith("General note", undefined);
    });
    expect(screen.getByPlaceholderText("Add a comment…")).toBeDefined();

    await act(async () => {
      resolveCreateComment("comment_1");
    });

    // Composer closes after a successful submit.
    await waitFor(() => {
      expect(screen.queryByPlaceholderText("Add a comment…")).toBeNull();
    });
  });

  test("hides the + button when the panel is read-only", () => {
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_1",
      name: "Implementation Plan",
      content: "# Plan",
    });
    // A disabled panel with zero comments has no rail toggle; open the rail
    // through the persisted pref instead.
    localStorage.setItem(
      "task-artifact-comment-prefs",
      JSON.stringify({ isOpen: true })
    );

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        disabled
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.getByText("Comments")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Add comment" })).toBeNull();
    // The header says why nothing is editable.
    expect(screen.getByRole("status").textContent).toBe("Read-only");
  });

  test("docked mode keeps the comments rail as a resizable column", () => {
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_1",
      name: "Implementation Plan",
      content: "# Plan",
    });

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Show comments" }));

    const railRoot = screen.getByText("Comments").parentElement!
      .parentElement as HTMLDivElement;
    expect(railRoot.className).not.toContain("absolute");
    expect(screen.getByLabelText("Resize comments panel")).toBeDefined();
  });

  // Extends "docked mode…": the same panel, but too narrow to keep a readable editor beside the rail.
  test("a panel short of room narrows the docked rail to keep the editor readable, and floats it below the rail's minimum", () => {
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_1", name: "Implementation Plan", content: "# Plan" });
    const renderAt = (width: number) => {
      localStorage.removeItem("task-artifact-comments-width");
      const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, width, 800));
      const view = render(
        <TaskArtifactPanel
          selectedArtifactId="artifact_1"
          onClose={vi.fn()}
          onInvalidSelection={vi.fn()}
          onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
        />
      );
      if (screen.queryByRole("button", { name: "Show comments" })) fireEvent.click(screen.getByRole("button", { name: "Show comments" }));
      const railRoot = screen.getByText("Comments").parentElement!.parentElement as HTMLDivElement;
      const handle = screen.queryByLabelText("Resize comments panel");
      const result = {
        floats: railRoot.className.includes("absolute"),
        width: railRoot.style.width,
        handle: !!handle,
        // The handle's range and steps follow the width shown, not the stored 288 px.
        max: handle?.getAttribute("aria-valuemax") ?? null,
        afterShrink: handle ? (fireEvent.keyDown(handle, { key: "ArrowRight" }), railRoot.style.width) : null,
      };
      view.unmount();
      rect.mockRestore();
      return result;
    };

    // 590 px: the default 288 px rail would leave 302 px, so it narrows to 230 px and the editor keeps 360 px.
    expect(renderAt(590)).toEqual({ floats: false, width: "230px", handle: true, max: "230", afterShrink: "220px" });
    // 500 px: even the 220 px minimum leaves the editor too little, so the rail floats.
    expect(renderAt(500)).toEqual({ floats: true, width: "288px", handle: false, max: null, afterShrink: null });
  });

  test("renders artifact content in a nested drawer on mobile", () => {
    useIsMobileMock.mockReturnValue(true);
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_1",
      taskId: "task_1",
      name: "Implementation Plan",
      content: "# Plan",
    });

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
        widthCss={"var(--task-artifact-width)"}
      />
    );

    expect(screen.getByTestId("task-artifact-drawer")).toBeDefined();
    expect(screen.getByDisplayValue("Implementation Plan")).toBeDefined();
    expect(screen.getByTestId("live-artifact-editor")).toBeDefined();
  });

  test("does not apply desktop width styles inside the mobile drawer", () => {
    useIsMobileMock.mockReturnValue(true);
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_1",
      name: "Implementation Plan",
      content: "# Plan",
    });

    const { container } = render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
        widthCss={"var(--task-artifact-width)"}
      />
    );

    const frame = container.querySelector(
      "[data-testid='task-artifact-panel-frame']"
    ) as HTMLDivElement;
    expect(frame.style.width).toBe("");
  });

  test("closes through the existing close handler when mobile artifact drawer dismisses", () => {
    useIsMobileMock.mockReturnValue(true);
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_1",
      name: "Implementation Plan",
      content: "# Plan",
    });
    const onClose = vi.fn();

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        onClose={onClose}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Dismiss drawer" }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // The drawer takes Escape first (document capture); a viewed version must get it before the drawer closes.
  test("on mobile, Escape leaves a viewed version first and closes the drawer second", () => {
    useIsMobileMock.mockReturnValue(true);
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_1", name: "Implementation Plan", content: "# Plan" });
    const onClose = vi.fn();
    render(<TaskArtifactPanel selectedArtifactId="artifact_1" onClose={onClose} onInvalidSelection={vi.fn()} onUpdateArtifact={vi.fn().mockResolvedValue(undefined)} />);

    pickAction("Version history");
    fireEvent.click(screen.getByRole("button", { name: "Older version" }));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByTestId("version-view")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    // A comparison leaves first too.
    pickAction("Version history");
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByTestId("compare-view")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // On mobile the rails cover the editor, so a picked version would sit behind history.
  test("on mobile, the comments and history rails cover the editor and picking a version closes history", async () => {
    useIsMobileMock.mockReturnValue(true);
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_1", name: "Implementation Plan", content: "# Plan" });
    render(<TaskArtifactPanel selectedArtifactId="artifact_1" fullPage onClose={vi.fn()} onInvalidSelection={vi.fn()} onUpdateArtifact={vi.fn().mockResolvedValue(undefined)} />);

    pickAction("Version history");
    const history = screen.getByRole("complementary", { name: "Version history" });
    expect(history.className).toContain("inset-0");
    fireEvent.click(screen.getByRole("button", { name: "Older version" }));
    expect(screen.queryByRole("complementary", { name: "Version history" })).toBeNull();
    expect(screen.getByTestId("version-view")).toBeDefined();

    // History closed, so Back to current hands focus to the menu that opens it (CR OS-3074 round 1 #3).
    // The menu hands focus back to its trigger on its own; let that settle first.
    await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    const back = screen.getByRole("button", { name: "Back to current" });
    back.focus();
    fireEvent.click(back);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "More actions" })));

    // Compare keeps history open to pick the pair; the pick closes it, a tap on the pinned row (same pair) too.
    for (const row of ["Older version", "Pinned version"]) {
      pickAction("Version history");
      if (!screen.queryByTestId("compare-view")) fireEvent.click(screen.getByRole("button", { name: "Compare" }));
      expect(screen.getByRole("complementary", { name: "Version history" })).toBeDefined();
      expect(screen.getByTestId("compare-view")).toBeDefined();
      fireEvent.click(screen.getByRole("button", { name: row }));
      expect(screen.queryByRole("complementary", { name: "Version history" })).toBeNull();
      expect(screen.getByTestId("compare-view")).toBeDefined();
    }
  });

  // They cover the editor, so each needs its own way out.
  test("on mobile, the comments and history rails have a close button; desktop has none", () => {
    useIsMobileMock.mockReturnValue(true);
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_1", name: "Implementation Plan", content: "# Plan" });
    const props = { selectedArtifactId: "artifact_1", fullPage: true, onClose: vi.fn(), onInvalidSelection: vi.fn(), onUpdateArtifact: vi.fn().mockResolvedValue(undefined) };
    const { unmount } = render(<TaskArtifactPanel {...props} />);

    fireEvent.click(screen.getByRole("button", { name: "Show comments" }));
    fireEvent.click(screen.getByRole("button", { name: "Close comments" }));
    expect(screen.getByRole("button", { name: "Show comments" })).toBeDefined();
    pickAction("Version history");
    fireEvent.click(screen.getByRole("button", { name: "Close version history" }));
    expect(screen.queryByRole("complementary", { name: "Version history" })).toBeNull();
    // The empty save-status slot gives its width to the name on phones.
    expect(screen.getByRole("status").className).toContain("max-md:hidden");
    unmount();

    useIsMobileMock.mockReturnValue(false);
    render(<TaskArtifactPanel {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Show comments" }));
    pickAction("Version history");
    expect(screen.queryByRole("button", { name: "Close comments" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Close version history" })).toBeNull();
  });

  // New: no test above mounts the details slot (docs/specs/project-artifacts.md#artifact-sidebar).
  test("the full page docks its details beside the doc, Details hides them for next time, and on mobile they open in a drawer", () => {
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_1", name: "Implementation Plan", content: "# Plan" });
    const details = ({ openHistory }: { openHistory: () => void }) => <button type="button" onClick={openHistory}>Updated</button>;
    const props = { selectedArtifactId: "artifact_1", fullPage: true, onClose: vi.fn(), onInvalidSelection: vi.fn(), onUpdateArtifact: vi.fn().mockResolvedValue(undefined), details };
    const { unmount } = render(<TaskArtifactPanel {...props} />);

    expect(within(screen.getByRole("complementary", { name: "Artifact details" })).getByRole("heading", { name: "Properties" })).toBeDefined();
    const resize = screen.getByRole("separator", { name: "Resize details panel" });
    expect(resize.getAttribute("aria-valuenow")).toBe("448");
    fireEvent.keyDown(resize, { key: "ArrowLeft" });
    expect(resize.getAttribute("aria-valuenow")).toBe("464");
    fireEvent.click(screen.getByRole("button", { name: "Updated" }));
    expect(screen.getByRole("complementary", { name: "Version history" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Hide details" }));
    expect(screen.queryByRole("complementary", { name: "Artifact details" })).toBeNull();
    unmount();
    render(<TaskArtifactPanel {...props} />);
    expect(screen.queryByRole("complementary", { name: "Artifact details" })).toBeNull();
    cleanup();

    useIsMobileMock.mockReturnValue(true);
    render(<TaskArtifactPanel {...props} />);
    expect(screen.queryByRole("button", { name: "Updated" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    expect(screen.getByRole("dialog", { name: "Artifact details" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Updated" }));
    expect(screen.queryByRole("dialog", { name: "Artifact details" })).toBeNull();
    expect(screen.getByRole("complementary", { name: "Version history" })).toBeDefined();
  });

  test("renders loading state in a nested drawer on mobile", () => {
    useIsMobileMock.mockReturnValue(true);
    useTaskArtifactMock.mockReturnValue(undefined);

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_loading"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.getByTestId("task-artifact-drawer")).toBeDefined();
    expect(screen.getByLabelText("Loading artifact").querySelector('[data-slot="skeleton"]')).not.toBeNull();
    expect(screen.queryByText(/Loading/)).toBeNull();
  });

  test("clears the saving indicator when an edit is reverted to the last saved value", async () => {
    vi.useFakeTimers();
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_1",
      name: "Implementation Plan",
      content: "# Plan",
    });
    const onUpdateArtifact = vi.fn().mockResolvedValue(undefined);

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={onUpdateArtifact}
      />
    );

    const editor = screen.getByRole("textbox", { name: "Artifact name" });

    // First edit autosaves successfully.
    fireEvent.change(editor, { target: { value: "Plan v2" } });
    await vi.advanceTimersByTimeAsync(800);
    expect(onUpdateArtifact).toHaveBeenCalledTimes(1);

    // Let the "Saved" confirmation settle back to idle.
    await vi.advanceTimersByTimeAsync(1200);

    // Edit again, then revert to the just-saved value before the debounce fires.
    fireEvent.change(editor, { target: { value: "Plan v3" } });
    fireEvent.change(editor, { target: { value: "Plan v2" } });
    await vi.advanceTimersByTimeAsync(800);

    // Nothing new to persist, and the indicator must not be stuck on "Saving...".
    expect(onUpdateArtifact).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Saving...")).toBeNull();
  });

  test("waits until the autosave request starts before showing Saving", async () => {
    vi.useFakeTimers();
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_1",
      name: "Implementation Plan",
      content: "# Plan",
    });
    let resolveUpdate: () => void;
    const updatePromise = new Promise<void>((resolve) => {
      resolveUpdate = resolve;
    });
    const onUpdateArtifact = vi.fn(() => updatePromise);

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={onUpdateArtifact}
      />
    );

    fireEvent.change(screen.getByRole("textbox", { name: "Artifact name" }), {
      target: { value: "Plan v2" },
    });

    expect(screen.queryByText("Saving...")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(799);
    });

    expect(onUpdateArtifact).not.toHaveBeenCalled();
    expect(screen.queryByText("Saving...")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    expect(onUpdateArtifact).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Saving...")).toBeDefined();

    await act(async () => {
      resolveUpdate!();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByText("Saved")).toBeDefined();
  });

  test("persists a revert made while an autosave is in flight", async () => {
    vi.useFakeTimers();
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_1",
      name: "Implementation Plan",
      content: "# Plan",
    });
    let resolveFirstUpdate: () => void;
    const firstUpdatePromise = new Promise<void>((resolve) => {
      resolveFirstUpdate = resolve;
    });
    const onUpdateArtifact = vi
      .fn()
      .mockReturnValueOnce(firstUpdatePromise)
      .mockResolvedValue(undefined);

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={onUpdateArtifact}
      />
    );

    const editor = screen.getByRole("textbox", { name: "Artifact name" });
    fireEvent.change(editor, { target: { value: "Plan v2" } });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });

    expect(onUpdateArtifact).toHaveBeenCalledTimes(1);
    expect(onUpdateArtifact).toHaveBeenNthCalledWith(1, {
      artifactId: "artifact_1",
      name: "Plan v2",
    });

    fireEvent.change(editor, { target: { value: "Implementation Plan" } });

    await act(async () => {
      resolveFirstUpdate!();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(onUpdateArtifact).toHaveBeenCalledTimes(2);
    expect(onUpdateArtifact).toHaveBeenNthCalledWith(2, {
      artifactId: "artifact_1",
      name: "Implementation Plan",
    });
    expect(screen.getByText("Saved")).toBeDefined();
  });

  // Not the revert test: here the next name's own timer fires while the first save is still open.
  test("a rename typed during a slow save is sent once", async () => {
    vi.useFakeTimers();
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_1", name: "Implementation Plan", content: "# Plan" });
    let resolveFirstUpdate!: () => void;
    const onUpdateArtifact = vi
      .fn()
      .mockReturnValueOnce(new Promise<void>((resolve) => (resolveFirstUpdate = resolve)))
      .mockResolvedValue(undefined);

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={onUpdateArtifact}
      />
    );
    const name = screen.getByRole("textbox", { name: "Artifact name" });
    fireEvent.change(name, { target: { value: "Plan v2" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    fireEvent.change(name, { target: { value: "Plan v3" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    await act(async () => {
      resolveFirstUpdate();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(onUpdateArtifact.mock.calls.map(([args]) => args.name)).toEqual(["Plan v2", "Plan v3"]);
  });

  // Not the slow-save test: the task is archived while the next name waits.
  test("a rename waiting on a slow save isn't sent once the panel turns read-only", async () => {
    vi.useFakeTimers();
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_1", name: "Implementation Plan", content: "# Plan" });
    let resolveFirstUpdate!: () => void;
    const onUpdateArtifact = vi
      .fn()
      .mockReturnValueOnce(new Promise<void>((resolve) => (resolveFirstUpdate = resolve)))
      .mockResolvedValue(undefined);
    const renderPanel = (disabled: boolean) => (
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        disabled={disabled}
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={onUpdateArtifact}
      />
    );

    const { rerender } = render(renderPanel(false));
    const name = screen.getByRole("textbox", { name: "Artifact name" });
    fireEvent.change(name, { target: { value: "Plan v2" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    fireEvent.change(name, { target: { value: "Plan v3" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    rerender(renderPanel(true));
    await act(async () => {
      resolveFirstUpdate();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(onUpdateArtifact.mock.calls.map(([args]) => args.name)).toEqual(["Plan v2"]);
    expect(screen.queryByText("Saving...")).toBeNull();
  });

  test("does not flush a pending autosave when the update callback changes", async () => {
    vi.useFakeTimers();
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_1",
      name: "Implementation Plan",
      content: "# Plan",
    });
    const firstUpdateArtifact = vi.fn().mockResolvedValue(undefined);
    const secondUpdateArtifact = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={firstUpdateArtifact}
      />
    );

    fireEvent.change(screen.getByRole("textbox", { name: "Artifact name" }), {
      target: { value: "Plan v2" },
    });

    rerender(
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={secondUpdateArtifact}
      />
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(799);
    });

    expect(firstUpdateArtifact).not.toHaveBeenCalled();
    expect(secondUpdateArtifact).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    expect(firstUpdateArtifact).not.toHaveBeenCalled();
    expect(secondUpdateArtifact).toHaveBeenCalledWith({
      artifactId: "artifact_1",
      name: "Plan v2",
    });
    expect(screen.getByText("Saved")).toBeDefined();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
    });
    expect(screen.queryByText("Saving...")).toBeNull();
  });

  test("shows saved after autosave resolves in StrictMode", async () => {
    vi.useFakeTimers();
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_1",
      name: "Implementation Plan",
      content: "# Plan",
    });
    const onUpdateArtifact = vi.fn().mockResolvedValue(undefined);

    render(
      <StrictMode>
        <TaskArtifactPanel
          selectedArtifactId="artifact_1"
          onClose={vi.fn()}
          onInvalidSelection={vi.fn()}
          onUpdateArtifact={onUpdateArtifact}
        />
      </StrictMode>
    );

    fireEvent.change(screen.getByRole("textbox", { name: "Artifact name" }), {
      target: { value: "Plan v2" },
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });

    expect(onUpdateArtifact).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Saved")).toBeDefined();
  });

  test("full-page mode swaps open-full-page and close for a back-to-task link", () => {
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_1",
      taskId: "task_1",
      name: "Implementation Plan",
      fileName: "implementation-plan.md",
      content: "# Plan",
    });

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        fullPage
        backTarget={{
          pathname: "/o/acme/ABC",
          query: { task: "ABC-42", artifact: "artifact_1" },
        }}
        taskRefId="ABC-42"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const backLink = screen.getByRole("link", { name: "Back to task" });
    expect(backLink.getAttribute("href")).toBe(
      "/o/acme/ABC?task=ABC-42&artifact=artifact_1"
    );
    // The breadcrumb names the owning task and links to its page.
    expect(screen.getByRole("link", { name: "ABC-42" }).getAttribute("href")).toBe(
      "/o/acme/ABC/tasks/ABC-42"
    );
    expect(screen.queryByRole("link", { name: "Open full page" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Close artifact" })).toBeNull();
    // Comments and download stay available on the full page.
    expect(screen.getByRole("button", { name: "Show comments" })).toBeDefined();
    expect(actionNames()).toContain("Download");
  });

  test("a project artifact's full page links back to the Artifacts page", () => {
    useTaskArtifactMock.mockReturnValue({ _id: "artifact_1", projectId: "project_1", name: "Runbook", fileName: "runbook.md", content: "# Runbook" });

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        fullPage
        backTarget={{ pathname: "/o/acme/ABC/artifacts" }}
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    // The breadcrumb beside the name is the way back, as a task artifact's page shows its task ref; no back arrow.
    expect(screen.getByRole("link", { name: "Artifacts" }).getAttribute("href")).toBe("/o/acme/OS/artifacts");
    expect(screen.queryByRole("link", { name: "Back to artifacts" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Back to task" })).toBeNull();
  });

  // The test above is at the root; this one's artifact sits in a folder.
  test("a project artifact in a folder links back to that folder", () => {
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_1",
      projectId: "project_1",
      folderId: "folder_1",
      folder: { _id: "folder_1", name: "Reports" },
      name: "Runbook",
      fileName: "runbook.md",
      content: "# Runbook",
    });

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        fullPage
        backTarget={{ pathname: "/o/acme/ABC/artifacts" }}
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.getByRole("link", { name: "Reports" }).getAttribute("href")).toBe("/o/acme/OS/artifacts?folder=folder_1");
    // Phones have no room for the breadcrumb; an arrow leads back there instead.
    expect(screen.getByRole("link", { name: "Back to Reports" }).getAttribute("href")).toBe("/o/acme/OS/artifacts?folder=folder_1");
  });

  // The breadcrumb test above renders the same page but opens no menu; a delete needs the confirm and the redirect.
  test("the header's ... menu copies the page's link, moves a project artifact, and deletes it after a confirm; read-only and task artifacts get neither", async () => {
    const projectArtifact = { _id: "artifact_1", projectId: "project_1", name: "Runbook", fileName: "runbook.md", content: "# Runbook" };
    const page = (disabled = false) => (
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        fullPage
        disabled={disabled}
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );
    let view!: ReturnType<typeof render>;
    const renderPage = (artifact: Record<string, unknown>, disabled = false) => {
      cleanup();
      useTaskArtifactMock.mockReturnValue(artifact);
      view = render(page(disabled));
    };

    renderPage(projectArtifact);
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    pickAction("Copy link");
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/o/acme/OS/artifacts/artifact_1`);

    pickAction("Move to…");
    expect(screen.getByRole("dialog", { name: 'Move "Runbook"' })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    // A teammate moves it while the picker is open: the move still names the folder it was opened from.
    const inFolder = (folderId: string) => ({ ...projectArtifact, folderId, folder: { _id: folderId, name: "Reports" } });
    renderPage(inFolder("folder_a"));
    pickAction("Move to…");
    fireEvent.click(screen.getByRole("button", { name: "Back to Artifacts" }));
    useTaskArtifactMock.mockReturnValue(inFolder("folder_c"));
    view.rerender(page());
    fireEvent.click(screen.getByRole("button", { name: "Move here" }));
    expect(pinMock).toHaveBeenLastCalledWith("artifacts/batch:move", expect.objectContaining({ folderId: null, items: [expect.objectContaining({ expectedFolderId: "folder_a" })] }));

    // It leaves for a task and comes back: the old picker stays closed.
    renderPage(projectArtifact);
    pickAction("Move to…");
    for (const artifact of [{ ...projectArtifact, taskId: "task_1" }, projectArtifact]) {
      useTaskArtifactMock.mockReturnValue(artifact);
      view.rerender(page());
      expect(screen.queryByRole("dialog")).toBeNull();
    }
    renderPage(projectArtifact);

    pickAction("Delete…");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    // It leaves first, so the page never flashes "Artifact not found".
    expect(replaceMock).toHaveBeenCalledWith(expect.objectContaining({ pathname: "/o/acme/OS/artifacts" }));
    expect(pinMock).toHaveBeenLastCalledWith("artifacts/artifacts:deleteTaskArtifact", { artifactId: "artifact_1" });

    renderPage(projectArtifact, true);
    expect(actionNames()).not.toEqual(expect.arrayContaining([expect.stringMatching(/Delete|Move/)]));
    renderPage({ ...projectArtifact, taskId: "task_1" });
    expect(actionNames()).not.toEqual(expect.arrayContaining([expect.stringMatching(/Delete|Move/)]));
  });

  test("full-page mode never wraps in the mobile drawer", () => {
    useIsMobileMock.mockReturnValue(true);
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_1",
      name: "Implementation Plan",
      content: "# Plan",
    });

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        fullPage
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.queryByTestId("task-artifact-drawer")).toBeNull();
    expect(screen.getByTestId("live-artifact-editor")).toBeDefined();
  });

  // A compact host is already a drawer on mobile (the thread sidebar); nesting
  // another one inside it traps the user (OS-1569).
  test("compact mode never wraps in the mobile drawer", () => {
    useIsMobileMock.mockReturnValue(true);
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_1",
      name: "Implementation Plan",
      content: "# Plan",
    });

    render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        compact
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.queryByTestId("task-artifact-drawer")).toBeNull();
    expect(screen.getByTestId("live-artifact-editor")).toBeDefined();
  });

  test("flushes pending autosave on unmount", async () => {
    vi.useFakeTimers();
    useTaskArtifactMock.mockReturnValue({
      _id: "artifact_1",
      name: "Implementation Plan",
      content: "# Plan",
    });
    const onUpdateArtifact = vi.fn().mockResolvedValue(undefined);

    const { unmount } = render(
      <TaskArtifactPanel
        selectedArtifactId="artifact_1"
        onClose={vi.fn()}
        onInvalidSelection={vi.fn()}
        onUpdateArtifact={onUpdateArtifact}
      />
    );

    fireEvent.change(screen.getByRole("textbox", { name: "Artifact name" }), {
      target: { value: "Implementation Plan v2" },
    });

    unmount();
    await vi.advanceTimersByTimeAsync(0);

    expect(onUpdateArtifact).toHaveBeenCalledWith({
      artifactId: "artifact_1",
      name: "Implementation Plan v2",
    });
    expect(onUpdateArtifact).toHaveBeenCalledTimes(1);

    await vi.runAllTimersAsync();
    expect(onUpdateArtifact).toHaveBeenCalledTimes(1);
  });
});
