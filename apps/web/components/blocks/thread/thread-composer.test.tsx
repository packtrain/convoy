/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { createRef, useImperativeHandle, type ComponentProps, type ReactNode } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import type { Editor } from "@tiptap/react";
import { getFunctionName } from "convex/server";
import { buildSkillComposerItems } from "@/lib/slash-commands/composer";
import type { ManagedSend } from "@/components/blocks/cli/environment-setup";
import { setResourceDragPayload } from "@/lib/tasks/resource-drag";
import { ThreadComposer, type ThreadComposerControllerApi } from "./thread-composer";

test.each([
  [[{ name: "goal" }], true],
  [[{ name: "compact" }], false],
])("offers Clear goal only when the runtime advertises /goal (OS-2276)", (runtimeSlashCommands, offered) => {
  const onClearGoal = vi.fn();
  render(<ThreadComposer
    onSubmit={vi.fn()}
    textareaPlaceholder="Ask"
    goal={{ objective: "a.txt exists", status: "active", iterations: 0 }}
    onClearGoal={onClearGoal}
    runtimeSlashCommands={runtimeSlashCommands}
    selectorsProps={{ profiles: [], profileId: "", pathId: "", cliType: "claude-code", mode: "agent", cliModel: undefined, onModeChange: vi.fn(), hideWorkingDirectory: true }}
  />);
  fireEvent.click(screen.getByRole("button", { name: "Goal active: a.txt exists" }));
  const clear = screen.queryByRole("button", { name: "Clear goal" });
  expect(clear !== null).toBe(offered);
  if (clear) fireEvent.click(clear);
  expect(onClearGoal).toHaveBeenCalledTimes(offered ? 1 : 0);
  cleanup();
});

test.each([
  [[{ name: "compact" }], true],
  [[{ name: "goal" }], false],
])("passes Compact to the context meter only when the runtime advertises /compact (OS-2339)", (runtimeSlashCommands, offered) => {
  const onCompact = vi.fn();
  render(<ThreadComposer
    onSubmit={vi.fn()}
    textareaPlaceholder="Ask"
    showContextWindowMeter
    onCompact={onCompact}
    runtimeSlashCommands={runtimeSlashCommands}
    selectorsProps={{ profiles: [], profileId: "", pathId: "", cliType: "claude-code", mode: "agent", cliModel: undefined, onModeChange: vi.fn(), hideWorkingDirectory: true }}
  />);
  const compact = screen.queryByRole("button", { name: "Compact context" });
  expect(compact !== null).toBe(offered);
  if (compact) fireEvent.click(compact);
  expect(onCompact).toHaveBeenCalledTimes(offered ? 1 : 0);
  cleanup();
});

// The catalog path (an organizationId) subscribes to Convex; these tests only read what the `@` artifacts hook gets.
const queryMock = vi.hoisted(() => ({ data: {} as Record<string, unknown> }));
vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  useQuery: (query: Parameters<typeof getFunctionName>[0], args: unknown) => (args === "skip" ? undefined : queryMock.data[getFunctionName(query)]),
  useQueries: () => ({}),
  useAction: () => vi.fn(),
  useMutation: () => vi.fn(),
}));
const artifactMentionsArgs = vi.hoisted(() => [] as Array<{ taskIds: readonly (string | undefined)[] }>);
vi.mock("./artifact-mentions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./artifact-mentions")>();
  return {
    ...actual,
    useArtifactMentions: (args: Parameters<typeof actual.useArtifactMentions>[0]) => {
      artifactMentionsArgs.push(args);
      return actual.useArtifactMentions(args);
    },
  };
});

vi.mock("@tanstack/react-hotkeys", () => ({
  useHotkey: () => {},
}));

const setInputMock = vi.fn();
const inputValueMock = vi.hoisted(() => ({ value: "" }));
const sharedCatalogMock = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("./composer-catalog-context", () => ({ useOptionalComposerCatalog: () => sharedCatalogMock.value }));
// The mocked form's Submit sends this text.
const submitTextMock = vi.hoisted(() => ({ text: "" }));
const attachmentFilesMock = vi.hoisted(() => ({
  files: [] as Array<{ id: string; type: "file"; filename: string; mediaType: string; url: string }>,
}));

vi.mock("@/components/ai-elements/prompt-input", () => ({
  PromptInput: ({
    children,
    onSubmit,
    as,
    className,
  }: {
    children: ReactNode;
    onSubmit?: (message: { text: string; files: [] }) => void | Promise<void>;
    multiple?: boolean;
    as?: "form" | "div";
    className?: string;
  }) => {
    const content = (
      <>
        {children}
        <button type="button" onClick={() => { void Promise.resolve(onSubmit?.({ text: submitTextMock.text, files: [] })).catch(() => {}); }}>
          Submit
        </button>
      </>
    );

    return as === "div" ? (
      <div className={className}>{content}</div>
    ) : (
      <form className={className}>{content}</form>
    );
  },
  PromptInputFooter: ({ children, className }: { children: ReactNode; className?: string }) => <div className={className}>{children}</div>,
  PromptInputHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  PromptInputProvider: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  PromptInputSubmit: ({ children, disabled }: { children?: ReactNode; disabled?: boolean }) => <button type="button" disabled={disabled}>{children ?? "Send"}</button>,
  PromptInputTextarea: () => <textarea name="message" />,
  PromptInputTools: ({ children, className }: { children: ReactNode; className?: string }) => <div className={className}>{children}</div>,
  usePromptInputAttachments: () => ({
    files: attachmentFilesMock.files,
    remove: vi.fn(),
    openFileDialog: vi.fn(),
  }),
  usePromptInputController: () => ({
    attachments: {
      files: [],
    },
    textInput: { value: inputValueMock.value, setInput: setInputMock },
  }),
}));

vi.mock("@/components/blocks/thread/context-window-meter", () => ({
  ContextWindowMeter: ({ onCompact }: { onCompact?: () => void }) => (
    <div>Context Window{onCompact ? <button type="button" onClick={onCompact}>Compact context</button> : null}</div>
  ),
}));

vi.mock("@/components/blocks/tasks/task-ref-with-type", () => ({
  TaskRefWithType: ({ refId }: { refId: string }) => <span>{refId}</span>,
}));

vi.mock("@/components/blocks/thread/thread-attachment-menu", () => ({
  ThreadAttachmentMenu: () => <div>Attachment Menu</div>,
}));

const holdSend = vi.hoisted(() => ({ value: false, drop: vi.fn(), scope: undefined as string | undefined }));
vi.mock("@/components/blocks/thread/working-directory-selector", () => ({
  WorkingDirectorySelector: ({ compact, managedSend }: { compact?: boolean; managedSend?: ManagedSend }) => {
    useImperativeHandle(managedSend?.ref, () => ({ hold: () => holdSend.value, drop: holdSend.drop }));
    holdSend.scope = managedSend?.scope;
    return (
      <div
        data-testid="working-directory-selector"
        data-compact={String(Boolean(compact))}
      />
    );
  },
}));

vi.mock("@/components/blocks/cli/environment-load", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/blocks/cli/environment-load")>()),
  OverloadWarning: ({ onChange }: { onChange: (profileId: string, pathId: string) => void }) => (
    <button type="button" onClick={() => onChange("spare", "path")}>Use Spare box</button>
  ),
}));

vi.mock("@/components/blocks/thread/base-ref-selector", () => ({
  WorkspaceSelectors: () => <div data-testid="workspace-selectors" />,
  DeletedBaseNotice: () => null,
}));

vi.mock("@/components/blocks/thread/thread-context-selectors", () => ({
  ThreadContextSelectors: (props: {
    cliModel?: string;
    onProjectAgentChange?: unknown;
  }) => (
    <div
      data-cli-model={props.cliModel ?? ""}
      data-has-agent-handler={String(Boolean(props.onProjectAgentChange))}
    >
      Selectors
    </div>
  ),
}));

vi.mock("@/components/blocks/thread/thread-agent-selector", () => ({
  ThreadAgentSelector: ({
    value,
    compact,
  }: {
    value: string | undefined;
    compact?: boolean;
  }) => (
    <div
      data-testid="wide-thread-agent-selector"
      data-value={value ?? ""}
      data-compact={String(Boolean(compact))}
    />
  ),
}));

vi.mock("@/components/blocks/thread/thread-task-selector-dialog", () => ({
  ThreadTaskSelectorDialog: ({ getTaskHref }: { getTaskHref: (task: { refId: string; isArchived: boolean }) => string }) => (
    <a href={getTaskHref({ refId: "WEB-7", isArchived: false })}>Task link</a>
  ),
}));

vi.mock("@/components/blocks/integrations", () => ({
  usePullRequestSearch: () => ({ active: false, loading: false, results: [], failures: [], error: null }),
  AttachedPullRequestPill: ({ pullRequest, onRemove }: { pullRequest: { ref: string }; onRemove?: () => void }) => (
    <button type="button" onClick={onRemove}>Remove {pullRequest.ref}</button>
  ),
  AttachedIssuePill: ({ issue, onRemove }: { issue: { ref: string }; onRemove?: () => void }) =>
    onRemove ? <button type="button" onClick={onRemove}>Remove issue {issue.ref}</button> : <span>Issue {issue.ref}</span>,
  PullRequestSelectorDialog: ({ onSelect }: { onSelect: (pr: { owner: string; name: string; number: number; ref: string }) => void }) => (
    <button type="button" onClick={() => onSelect({ owner: "contoso", name: "convoy", number: 482, ref: "contoso/convoy#482" })}>
      Pick PR
    </button>
  ),
}));

vi.mock("@/lib/navigation/use-route-params", () => ({
  useRouteParams: () => ({ organizationSlug: "acme", threadId: "thread_1" }),
}));

vi.mock("@/components/custom/tooltip-ext", () => ({
  TooltipExt: ({ children, content, delayDuration }: { children: ReactNode; content: string; delayDuration?: number }) => (
    <span data-tooltip-content={content} data-tooltip-delay={delayDuration}>
      {children}
    </span>
  ),
}));

const uiTooltipDelays = vi.hoisted(() => [] as (number | undefined)[]);
vi.mock("@/components/ui/tooltip", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/tooltip")>()),
  Tooltip: ({ children, delayDuration }: { children: ReactNode; delayDuration?: number }) => {
    uiTooltipDelays.push(delayDuration);
    return children;
  },
  TooltipTrigger: ({ children }: { children: ReactNode }) => children,
  TooltipContent: () => null,
}));

const ARTIFACT_MIN_CLI = "0.240.0";

/** Drops an artifact pill from a task's Resources on the composer. */
function dropArtifact(artifactId: string, name: string) {
  const store = new Map<string, string>();
  const dataTransfer = {
    dropEffect: "none",
    get types() {
      return [...store.keys()];
    },
    setData: (type: string, value: string) => store.set(type, value),
    getData: (type: string) => store.get(type) ?? "",
  } as unknown as DataTransfer;
  setResourceDragPayload(dataTransfer, { kind: "artifact", projectId: "project_1", resourceId: artifactId, taskId: "task_1", name });
  const zone = screen.getByRole("textbox").closest("div.relative");
  if (!zone) throw new Error("drop zone is missing");
  fireEvent.dragOver(zone, { dataTransfer });
  fireEvent.drop(zone, { dataTransfer });
}

const selectorsWithCli = (appVersion: string | undefined) => ({
  profiles: [{ _id: "profile_1" as Id<"cliProfiles">, name: "Laptop", isOnline: true, appVersion, paths: [] }],
  profileId: "profile_1",
  pathId: "",
  cliType: "claude-code" as const,
  mode: "agent",
  cliModel: undefined,
  onModeChange: vi.fn(),
  hideWorkingDirectory: true,
});

describe("ThreadComposer", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    attachmentFilesMock.files = [];
  });

  // The send button has no tooltip; it flashed on every move toward Send (OS-2384).
  test("renders the send button without a tooltip", () => {
    uiTooltipDelays.length = 0;
    render(
      <ThreadComposer
        onSubmit={vi.fn()}
        textareaPlaceholder="Ask"
        selectorsProps={{ profiles: [], profileId: "", pathId: "", cliType: "claude-code", mode: "agent", cliModel: undefined, onModeChange: vi.fn(), hideWorkingDirectory: true }}
      />
    );
    expect(uiTooltipDelays).toEqual([]);
  });

  // The overload warning unmounts with its button, which would drop focus to the page.
  test("switching to the suggested environment moves focus to the editor", async () => {
    const onPathChange = vi.fn();
    render(<ThreadComposer onSubmit={vi.fn()} textareaPlaceholder="Ask" selectorsProps={{ profiles: [], profileId: "", pathId: "", cliType: "claude-code", mode: "agent", cliModel: undefined, onModeChange: vi.fn(), onPathChange }} />);
    const editor = await screen.findByRole("textbox", { name: "Message" });
    fireEvent.click(screen.getByRole("button", { name: "Use Spare box" }));
    expect(onPathChange).toHaveBeenCalledWith("spare", "path");
    await waitFor(() => expect(document.activeElement).toBe(editor));
  });

  // Sending makes the editor non-editable, so the browser drops its focus.
  test.each([
    ["the editor still has nothing else focused", false, true],
    ["the user moved focus elsewhere meanwhile", true, false],
  ])("hands focus back to the editor after a send when %s", async (_label, focusElsewhere, refocused) => {
    const props = {
      onSubmit: vi.fn(),
      textareaPlaceholder: "Ask",
      selectorsProps: { profiles: [], profileId: "", pathId: "", cliType: "claude-code" as const, mode: "agent", cliModel: undefined, onModeChange: vi.fn(), hideWorkingDirectory: true },
    };
    const { rerender } = render(<><ThreadComposer {...props} /><button type="button">Elsewhere</button></>);
    const editor = await screen.findByRole("textbox", { name: "Message" });
    act(() => editor.focus());
    expect(document.activeElement).toBe(editor);

    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    rerender(<><ThreadComposer {...props} isSubmitting /><button type="button">Elsewhere</button></>);
    act(() => editor.blur());
    if (focusElsewhere) act(() => screen.getByRole("button", { name: "Elsewhere" }).focus());
    rerender(<><ThreadComposer {...props} isSubmitting={false} /><button type="button">Elsewhere</button></>);

    await new Promise((resolve) => requestAnimationFrame(resolve));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.activeElement === editor).toBe(refocused);
  });

  // The timeline hosts rest as one line and open on focus (docs/specs/task-timeline.md → The composer).
  test("a collapsible composer opens on focus and closes once focus leaves it", async () => {
    const onOpenChange = vi.fn();
    render(
      <>
        <ThreadComposer
          collapsible
          onOpenChange={onOpenChange}
          onSubmit={vi.fn()}
          textareaPlaceholder="Ask"
          selectorsProps={{ profiles: [], profileId: "", pathId: "", cliType: "claude-code", mode: "agent", cliModel: undefined, onModeChange: vi.fn(), hideWorkingDirectory: true }}
        />
        <button type="button">Elsewhere</button>
      </>
    );
    const editor = await screen.findByRole("textbox", { name: "Message" });
    expect(onOpenChange).toHaveBeenLastCalledWith(false);

    act(() => editor.focus());
    expect(onOpenChange).toHaveBeenLastCalledWith(true);

    act(() => screen.getByRole("button", { name: "Elsewhere" }).focus());
    await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  test("a collapsible composer with a draft stays open without focus, until it stops collapsing (OS-3404)", async () => {
    const onOpenChange = vi.fn();
    const composer = (collapsible: boolean) => (
      <ThreadComposer
        collapsible={collapsible}
        onOpenChange={onOpenChange}
        initialInput="Half a thought"
        onSubmit={vi.fn()}
        textareaPlaceholder="Ask"
        selectorsProps={{ profiles: [], profileId: "", pathId: "", cliType: "claude-code", mode: "agent", cliModel: undefined, onModeChange: vi.fn(), hideWorkingDirectory: true }}
      />
    );
    const view = render(composer(true));
    await screen.findByRole("textbox", { name: "Message" });

    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    expect(onOpenChange).not.toHaveBeenCalledWith(false);

    // Nothing slides over the host's header anymore, so it must come back.
    view.rerender(composer(false));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  // The draft test above seeds text; a drop lands without focus, so the tray holding its pill must open (OS-3036).
  test("a collapsible composer opens when an artifact is dropped on it", async () => {
    const onOpenChange = vi.fn();
    render(
      <ThreadComposer
        collapsible
        onOpenChange={onOpenChange}
        projectId={"project_1" as Id<"projects">}
        onSubmit={vi.fn()}
        textareaPlaceholder="Ask"
        selectorsProps={selectorsWithCli(ARTIFACT_MIN_CLI)}
      />
    );
    await screen.findByRole("textbox", { name: "Message" });
    expect(onOpenChange).toHaveBeenLastCalledWith(false);

    dropArtifact("artifact_1", "Spec");
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
  });

  // A relative `?task=` on a thread page points at the thread (OS-2326).
  test("task selector links to the task page when the host passes no getTaskHref", () => {
    window.history.pushState({}, "", "/o/acme/WEB/threads/thread_1");
    render(
      <ThreadComposer
        onSubmit={vi.fn()}
        textareaPlaceholder="Ask"
        selectorsProps={{ profiles: [], profileId: "", pathId: "", cliType: "claude-code", mode: "agent", cliModel: undefined, onModeChange: vi.fn(), hideWorkingDirectory: true }}
      />
    );
    expect(screen.getByRole("link", { name: "Task link" }).getAttribute("href")).toBe("/o/acme/WEB/tasks/WEB-7");
  });

  // Pending rows without a file-part id fall back to a name match; each row
  // may back only one pill, so two same-named files get two different rows.
  test("matches same-named pending attachments to distinct file parts (OS-514)", () => {
    attachmentFilesMock.files = [
      { id: "file_1", type: "file", filename: "paste.png", mediaType: "image/png", url: "" },
      { id: "file_2", type: "file", filename: "paste.png", mediaType: "image/png", url: "" },
    ];
    render(
      <ThreadComposer
        onSubmit={vi.fn()}
        textareaPlaceholder="Ask"
        selectorsProps={{ profiles: [], profileId: "", pathId: "", cliType: "claude-code", mode: "agent", cliModel: undefined, onModeChange: vi.fn(), hideWorkingDirectory: true }}
        pendingAttachments={[
          { id: "upload_1", fileName: "paste.png", fileSize: 3, contentType: "image/png", status: "uploading" },
          { id: "upload_2", fileName: "paste.png", fileSize: 3, contentType: "image/png", status: "error", error: "Upload failed" },
        ]}
      />
    );

    expect(document.querySelectorAll('[data-tooltip-content="Upload failed"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-tooltip-content="paste.png"]')).toHaveLength(1);
  });

  // OS-1716: the artifact-comments handoff can seed the draft of the thread
  // already on screen, where the composer never remounts — `initialInput` alone
  // would only seed the editor on mount, so the seeded text has to be pushed in.
  describe("out-of-band seeds", () => {
    const seedProps = {
      projectId: undefined,
      onSubmit: vi.fn(),
      textareaPlaceholder: "Ask",
      selectorsProps: {
        profiles: [],
        profileId: "profile_1",
        pathId: "path_1",
        cliType: "claude-code" as const,
        mode: "agent",
        cliModel: undefined,
        onModeChange: vi.fn(),
      },
    };

    test("does not touch the editor on mount", () => {
      render(<ThreadComposer {...seedProps} initialInput="Seeded" seedKey="seed:1" />);

      expect(setInputMock).not.toHaveBeenCalled();
    });

    test("pushes the text in when the seed key changes", () => {
      const { rerender } = render(
        <ThreadComposer {...seedProps} initialInput="" seedKey={undefined} />
      );

      rerender(
        <ThreadComposer {...seedProps} initialInput="Seeded" seedKey="seed:1" />
      );
      expect(setInputMock).toHaveBeenCalledWith("Seeded");

      // A re-render that does not re-seed leaves the editor alone, so typing
      // after a seed is never reverted.
      setInputMock.mockClear();
      rerender(
        <ThreadComposer {...seedProps} initialInput="Seeded" seedKey="seed:1" />
      );
      expect(setInputMock).not.toHaveBeenCalled();

      // Re-sending the same artifact seeds again, even with identical text.
      rerender(
        <ThreadComposer {...seedProps} initialInput="Seeded" seedKey="seed:2" />
      );
      expect(setInputMock).toHaveBeenCalledWith("Seeded");
    });
  });

  // An older CLI drops `pr(github):`, so a PR-only message would reach the agent empty.
  test("offers the pull request picker only when the selected profile's CLI is 0.142.0 or newer", () => {
    const renderWithCli = (appVersion: string | undefined) =>
      render(
        <ThreadComposer
          projectId={"project_1" as Id<"projects">}
          onSubmit={vi.fn()}
          textareaPlaceholder="Ask"
          selectorsProps={selectorsWithCli(appVersion)}
        />
      );
    renderWithCli("0.141.9");
    expect(screen.queryByRole("button", { name: "Pick PR" })).toBeNull();
    cleanup();
    renderWithCli(undefined);
    expect(screen.queryByRole("button", { name: "Pick PR" })).toBeNull();
    cleanup();
    renderWithCli("0.142.0");
    expect(screen.getByRole("button", { name: "Pick PR" })).toBeTruthy();
  });

  test("an attached pull request goes out with the message as a URL and clears after send", async () => {
    const onSubmit = vi.fn();
    render(
      <ThreadComposer
        projectId={"project_1" as Id<"projects">}
        onSubmit={onSubmit}
        textareaPlaceholder="Ask"
        selectorsProps={{ ...selectorsWithCli("0.142.0"), hideWorkingDirectory: false }}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Pick PR" }));
    expect(screen.getByRole("button", { name: "Remove contoso/convoy#482" })).toBeTruthy();
    // Held while the selected computer is set up: nothing goes out and nothing is lost (OS-3155).
    holdSend.value = true;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Submit" })); });
    holdSend.value = false;
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Remove contoso/convoy#482" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ pullRequestUrl: "https://github.com/contoso/convoy/pull/482" })
    ));
    await vi.waitFor(() => expect(screen.queryByRole("button", { name: "Remove contoso/convoy#482" })).toBeNull());
  });

  // The test above keeps a held message whole; this one changes it (OS-3155 CR round 1 #1).
  test("editing the text or an attachment drops a held send", async () => {
    const controllerRef = createRef<ThreadComposerControllerApi | null>();
    const composer = (seedKey: string) => <ThreadComposer projectId={"project_1" as Id<"projects">} controllerRef={controllerRef} onSubmit={vi.fn()} textareaPlaceholder="Ask" seedKey={seedKey}
      selectorsProps={{ ...selectorsWithCli("0.142.0"), hideWorkingDirectory: false }} />;
    const { rerender } = render(composer("0"));
    fireEvent.click(screen.getByRole("button", { name: "Pick PR" }));
    // The host rewrote the draft: the new text needs its own Send (CR OS-3446 round 2 #1).
    const beforeSeed = holdSend.scope;
    rerender(composer("1"));
    expect(holdSend.scope).not.toBe(beforeSeed);
    const scope = holdSend.scope;
    holdSend.drop.mockClear();
    await act(async () => controllerRef.current?.insertFileMention("src/a.ts"));
    expect(holdSend.drop).toHaveBeenCalled();
    expect(holdSend.scope).toBe(scope);
    fireEvent.click(screen.getByRole("button", { name: "Remove contoso/convoy#482" }));
    expect(holdSend.scope).not.toBe(scope);
  });

  // Attached issues follow the PR's composer path (docs/specs/github-issues.md#attached-issues).
  test("an attached issue goes out with the message as a URL; a removable one clears after send, a locked one stays", async () => {
    const issue = { owner: "contoso", name: "convoy", number: 412, ref: "contoso/convoy#412" };
    const onSubmit = vi.fn();
    const view = render(
      <ThreadComposer projectId={"project_1" as Id<"projects">} onSubmit={onSubmit} textareaPlaceholder="Ask" initialAttachedIssue={issue} selectorsProps={selectorsWithCli("0.228.0")} />
    );
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ issueUrl: "https://github.com/contoso/convoy/issues/412" })));
    await vi.waitFor(() => expect(screen.queryByRole("button", { name: "Remove issue contoso/convoy#412" })).toBeNull());

    view.unmount();
    render(
      <ThreadComposer
        projectId={"project_1" as Id<"projects">}
        onSubmit={onSubmit}
        textareaPlaceholder="Ask"
        initialAttachedIssue={issue}
        isAttachedIssueRemovable={false}
        selectorsProps={selectorsWithCli("0.228.0")}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(screen.getByText("Issue contoso/convoy#412")).toBeTruthy();
  });

  // A native command skips the message envelope, so it would drop the `issue(github):` line.
  test("a known runtime command with an attached issue goes out as a message, not raw", async () => {
    submitTextMock.text = "/review fix this";
    const onSubmit = vi.fn();
    const renderWith = (issue?: { owner: string; name: string; number: number; ref: string }) =>
      render(
        <ThreadComposer
          projectId={"project_1" as Id<"projects">}
          onSubmit={onSubmit}
          textareaPlaceholder="Ask"
          runtimeSlashCommands={[{ name: "review" }]}
          initialAttachedIssue={issue}
          selectorsProps={selectorsWithCli("0.228.0")}
        />
      );
    try {
      const view = renderWith();
      fireEvent.click(screen.getByRole("button", { name: "Submit" }));
      await vi.waitFor(() => expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({ runtimeCommand: true }));
      view.unmount();

      renderWith({ owner: "contoso", name: "convoy", number: 412, ref: "contoso/convoy#412" });
      fireEvent.click(screen.getByRole("button", { name: "Submit" }));
      await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
      expect(onSubmit.mock.calls[1]![0].runtimeCommand).toBeUndefined();
      expect(onSubmit.mock.calls[1]![0].issueUrl).toBe("https://github.com/contoso/convoy/issues/412");
    } finally {
      submitTextMock.text = "";
    }
  });

  // An older CLI drops `issue(github):`, so an issue-only message would reach the agent empty.
  test("an attached issue can't be sent to a CLI older than 0.228.0, and says why", () => {
    render(
      <ThreadComposer
        projectId={"project_1" as Id<"projects">}
        onSubmit={vi.fn()}
        textareaPlaceholder="Ask"
        initialAttachedIssue={{ owner: "contoso", name: "convoy", number: 412, ref: "contoso/convoy#412" }}
        selectorsProps={selectorsWithCli("0.227.0")}
      />
    );
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText("Update the Convoy CLI to 0.228.0 to send an issue.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Why Send is disabled" }));
    expect(screen.getByText("Update the Convoy CLI to 0.228.0 to send an issue.")).toBeTruthy();
  });

  // OS-3036 (docs/specs/task-artifacts.md). Not in the issue tests above: artifacts arrive by drop, not a prop.
  test("dropped artifacts get one pill each, go out by ID, and keep a known runtime command a message", async () => {
    submitTextMock.text = "/review";
    const onSubmit = vi.fn();
    render(
      <ThreadComposer
        projectId={"project_1" as Id<"projects">}
        onSubmit={onSubmit}
        textareaPlaceholder="Ask"
        runtimeSlashCommands={[{ name: "review" }]}
        selectorsProps={selectorsWithCli(ARTIFACT_MIN_CLI)}
      />
    );
    try {
      dropArtifact("artifact_1", "Spec");
      dropArtifact("artifact_2", "Notes");
      dropArtifact("artifact_1", "Spec");
      expect(screen.getAllByRole("button", { name: /^Remove artifact / }).map((button) => button.getAttribute("aria-label")))
        .toEqual(["Remove artifact Spec", "Remove artifact Notes"]);

      fireEvent.click(screen.getByRole("button", { name: "Submit" }));
      await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
      expect(onSubmit.mock.calls[0]![0]).toMatchObject({ artifactIds: ["artifact_1", "artifact_2"] });
      expect(onSubmit.mock.calls[0]![0].runtimeCommand).toBeUndefined();
      await vi.waitFor(() => expect(screen.queryByRole("button", { name: /^Remove artifact / })).toBeNull());
    } finally {
      submitTextMock.text = "";
    }
  });

  // An older CLI drops `artifact(convoy):`, so an artifact-only message would reach the agent empty.
  test("dropped artifacts can't be sent to a CLI older than 0.240.0, and say why", () => {
    render(
      <ThreadComposer projectId={"project_1" as Id<"projects">} onSubmit={vi.fn()} textareaPlaceholder="Ask" selectorsProps={selectorsWithCli("0.239.0")} />
    );
    dropArtifact("artifact_1", "Spec");
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText("Update the Convoy CLI to 0.240.0 to send artifacts.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Why Send is disabled" }));
    expect(screen.getByText("Update the Convoy CLI to 0.240.0 to send artifacts.")).toBeTruthy();
  });

  // UX round 1. Closest: the test above; an offline CLI reports no version, so "Update" would be wrong.
  test("artifacts on a CLI with no known version ask for a connected CLI, or removing them", () => {
    render(
      <ThreadComposer projectId={"project_1" as Id<"projects">} onSubmit={vi.fn()} textareaPlaceholder="Ask" selectorsProps={selectorsWithCli(undefined)} />
    );
    dropArtifact("artifact_1", "Spec");
    fireEvent.click(screen.getByRole("button", { name: "Why Send is disabled" }));
    expect(screen.getByText("Connect a Convoy CLI 0.240.0 or later to send artifacts, or remove them to send now.")).toBeTruthy();
  });

  // CR round 1. Closest: the test above; edit-resend locks the pills, so "remove them" would be wrong.
  test("locked artifacts on a CLI with no known version only ask for a connected CLI", () => {
    render(
      <ThreadComposer
        projectId={"project_1" as Id<"projects">}
        onSubmit={vi.fn()}
        textareaPlaceholder="Ask"
        initialAttachedArtifacts={[{ artifactId: "artifact_1" as Id<"artifacts">, name: "Spec" }]}
        isAttachedArtifactsRemovable={false}
        selectorsProps={selectorsWithCli(undefined)}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Why Send is disabled" }));
    expect(screen.getByText("Connect a Convoy CLI 0.240.0 or later to send artifacts.")).toBeTruthy();
  });

  // CR OS-3074 round 1 #4. Closest: the test above, which never re-renders; the artifact sidebar's pill follows a rename.
  test("locked artifact pills follow a rename of the same artifact", () => {
    const props = { projectId: "project_1" as Id<"projects">, onSubmit: vi.fn(), textareaPlaceholder: "Ask", isAttachedArtifactsRemovable: false, selectorsProps: selectorsWithCli("0.250.0") };
    const { rerender } = render(<ThreadComposer {...props} initialAttachedArtifacts={[{ artifactId: "artifact_1" as Id<"artifacts">, name: "Spec" }]} />);
    rerender(<ThreadComposer {...props} initialAttachedArtifacts={[{ artifactId: "artifact_1" as Id<"artifacts">, name: "Spec v2" }]} />);

    expect(screen.getByText("Spec v2")).toBeTruthy();
    expect(screen.queryByText("Spec")).toBeNull();
  });

  test("a removed pull request is not sent", async () => {
    const onSubmit = vi.fn();
    render(
      <ThreadComposer
        projectId={"project_1" as Id<"projects">}
        onSubmit={onSubmit}
        textareaPlaceholder="Ask"
        initialAttachedPullRequest={{ owner: "contoso", name: "convoy", number: 482, ref: "contoso/convoy#482" }}
        selectorsProps={selectorsWithCli("0.142.0")}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Remove contoso/convoy#482" }));
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]![0].pullRequestUrl).toBeUndefined();
  });

  test("a picked pull request and dropped artifacts survive a task attachment that remounts the composer (OS-2193, OS-3036)", () => {
    const props = {
      projectId: "project_1" as Id<"projects">,
      onSubmit: vi.fn(),
      textareaPlaceholder: "Ask",
      selectorsProps: selectorsWithCli("0.142.0"),
    };
    const { rerender } = render(<ThreadComposer {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Pick PR" }));
    dropArtifact("artifact_1", "Spec");

    rerender(
      <ThreadComposer
        {...props}
        initialAttachedTask={{ _id: "task_1" as Id<"tasks">, refId: "WEB-1", name: "Task", taskType: { key: "task", name: "Task", color: "#000", icon: "SquareCheckBig", isSystem: true } }}
      />
    );

    expect(screen.getByRole("button", { name: "Remove contoso/convoy#482" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove artifact Spec" })).toBeTruthy();
  });

  // OS-3446. Closest: the remount test above, where the task is what changes. Before, an agent's prompt remounted it all.
  test("a host that rewrites the draft keeps the attached task, the artifacts and the editor's focus", async () => {
    const task = { _id: "task_1" as Id<"tasks">, refId: "WEB-1", name: "Task", taskType: { key: "task", name: "Task", color: "#000", icon: "SquareCheckBig" as const, isSystem: true } };
    const controllerRef = createRef<ThreadComposerControllerApi | null>() as { current: ThreadComposerControllerApi | null };
    const composer = (seedKey: string, extra: { draftScopeKey?: string; textareaDisabled?: boolean } = {}) => (
      <ThreadComposer projectId={"project_1" as Id<"projects">} onSubmit={vi.fn()} textareaPlaceholder="Ask" selectorsProps={selectorsWithCli(ARTIFACT_MIN_CLI)} controllerRef={controllerRef} draftScopeKey="new" seedKey={seedKey} {...extra} />
    );
    const { rerender } = render(composer("0"));
    const before = await screen.findByRole("textbox", { name: "Message" });
    act(() => controllerRef.current?.addAttached({ task, artifacts: [{ artifactId: "artifact_1" as Id<"artifacts">, name: "Spec" }] }));
    act(() => before.focus());
    rerender(composer("1"));
    // The same editor, so nothing in it or around it starts over.
    expect(screen.getByRole("textbox", { name: "Message" })).toBe(before);
    expect(screen.getByRole("button", { name: "Remove WEB-1" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove artifact Spec" })).toBeTruthy();
    expect(document.activeElement).toBe(before);

    // CR round 1 #2: only the rewrite keeps the focus; a later send that fails leaves it where the user moved it.
    const elsewhere = document.body.appendChild(document.createElement("input"));
    rerender(composer("1", { textareaDisabled: true }));
    elsewhere.focus();
    rerender(composer("1"));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();

    // Another draft starts over.
    rerender(composer("1", { draftScopeKey: "thread:2" }));
    expect(screen.queryByRole("button", { name: "Remove WEB-1" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove artifact Spec" })).toBeNull();
  });

  // Closest: the `@` skills test below, which mentions and changes nothing.
  test("@@ in a reply changes the mode, model and effort, and leaves the agent and runtime alone (OS-3446)", async () => {
    // jsdom has no layout, and a pick scrolls the caret into view.
    Range.prototype.getClientRects = () => [new DOMRect()] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    const selectors = { ...selectorsWithCli(ARTIFACT_MIN_CLI), lockAgentContext: true, onCliTypeChange: vi.fn(), onCliModelChange: vi.fn(), onCliEffortChange: vi.fn() };
    const onSubmit = vi.fn();
    render(<ThreadComposer onSubmit={onSubmit} textareaPlaceholder="Ask" selectorsProps={selectors} readOnlyAgent={{ name: "Reviewer", color: "#888888", isDeleted: false }} />);
    const textbox = (await screen.findByRole("textbox", { name: "Message" })) as HTMLElement & { editor?: Editor };
    act(() => void textbox.editor?.commands.insertContent("@@"));
    const group = await screen.findByRole("group", { name: "Thread setting filters" });
    expect(within(group).getAllByRole("button").map((button) => button.textContent)).toEqual(["All", "Models", "Modes", "Effort"]);
    expect(screen.getAllByText("Claude Code").length).toBeGreaterThan(0);
    expect(screen.queryByText("Codex")).toBeNull();
    act(() => void textbox.editor?.commands.setContent("<p>@@agent:rev</p>"));
    expect(await screen.findByText("This thread's agent can't be changed")).toBeDefined();
    act(() => void textbox.editor?.commands.setContent("<p>@@mode:plan</p>"));
    fireEvent.click(await screen.findByRole("button", { name: /Plan.*Set mode/ }));
    expect(selectors.onModeChange).toHaveBeenCalledExactlyOnceWith("plan");
    act(() => void textbox.editor?.commands.setContent("<p>@@m:haiku</p>"));
    fireEvent.click(await screen.findByRole("button", { name: /Haiku.*Set model/ }));
    expect(selectors.onCliModelChange).toHaveBeenCalledExactlyOnceWith("haiku-5-5");
    act(() => void textbox.editor?.commands.setContent("<p>@@effort:low</p>"));
    fireEvent.click(await screen.findByRole("button", { name: /Low.*Set effort/ }));
    expect(selectors.onCliEffortChange).toHaveBeenCalledExactlyOnceWith("low");
    expect(textbox.editor?.getText()).toBe("");
    expect(selectors.onCliTypeChange).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  // Closest: the drop test above, which goes through the drop zone, not the controller.
  test("the controller restores a message's task, PR, issue and artifacts, each artifact once, beside dropped ones (OS-3036)", () => {
    const controllerRef = createRef<ThreadComposerControllerApi | null>();
    const onAttachedTaskChange = vi.fn();
    render(
      <ThreadComposer
        onAttachedTaskChange={onAttachedTaskChange}
        projectId={"project_1" as Id<"projects">}
        controllerRef={controllerRef}
        onSubmit={vi.fn()}
        textareaPlaceholder="Ask"
        selectorsProps={selectorsWithCli(ARTIFACT_MIN_CLI)}
      />
    );
    dropArtifact("artifact_1", "Spec");
    const task = { _id: "task_1" as Id<"tasks">, refId: "WEB-1", name: "Task", taskType: { key: "task", name: "Task", color: "#000", icon: "SquareCheckBig" as const, isSystem: true } };
    const pullRequest = { owner: "contoso", name: "convoy", number: 482, ref: "contoso/convoy#482" };
    const issue = { owner: "contoso", name: "convoy", number: 412, ref: "contoso/convoy#412" };
    act(() => controllerRef.current?.addAttached({
      task, pullRequest, issue,
      artifacts: [
        { artifactId: "artifact_1" as Id<"artifacts">, name: "Spec" },
        { artifactId: "artifact_2" as Id<"artifacts">, name: "Notes" },
      ],
    }));
    expect(controllerRef.current?.getAttached()).toMatchObject({ task, pullRequest, issue, artifacts: [{ name: "Spec" }, { name: "Notes" }] });
    expect(screen.getAllByRole("button", { name: /^Remove artifact / })).toHaveLength(2);
    expect(onAttachedTaskChange).toHaveBeenLastCalledWith(task);
    // A message without them leaves the draft's own in place.
    act(() => controllerRef.current?.addAttached({}));
    expect(controllerRef.current?.getAttached()).toMatchObject({ task, pullRequest, issue });
  });

  // Closest: the `@` artifacts test below, which never puts text in the composer.
  test("a command link restored into an unfocused composer loads the `/` catalog", () => {
    const activate = vi.fn();
    sharedCatalogMock.value = { organizationId: "org_1", projectId: "project_1", catalog: [], activate };
    onTestFinished(() => {
      sharedCatalogMock.value = null;
      inputValueMock.value = "";
    });
    const composer = () => (
      <ThreadComposer projectId={"project_1" as Id<"projects">} organizationId={"org_1" as Id<"organizations">} onSubmit={vi.fn()} textareaPlaceholder="Ask" selectorsProps={selectorsWithCli(ARTIFACT_MIN_CLI)} />
    );
    const { rerender } = render(composer());
    expect(activate).not.toHaveBeenCalled();

    inputValueMock.value = "use [/pdf](convoy://skill/pdf)";
    rerender(composer());

    expect(activate).toHaveBeenCalled();
  });

  // OS-3441. Closest: the command link test above, which only checks that the catalog is asked for.
  test("the `@` menu lists the shared catalog's skills, and says they load until then", async () => {
    const catalog = { organizationId: "org_1", projectId: "project_1", catalog: [], activate: vi.fn() };
    onTestFinished(() => void (sharedCatalogMock.value = null));
    const composer = (skills?: ReturnType<typeof buildSkillComposerItems>) => {
      sharedCatalogMock.value = { ...catalog, skills };
      return <ThreadComposer projectId={"project_1" as Id<"projects">} organizationId={"org_1" as Id<"organizations">} onSubmit={vi.fn()} textareaPlaceholder="Ask" selectorsProps={selectorsWithCli(ARTIFACT_MIN_CLI)} />;
    };
    const { rerender } = render(composer());
    const textbox = (await screen.findByRole("textbox", { name: "Message" })) as HTMLElement & { editor?: Editor };
    act(() => void textbox.editor?.commands.insertContent("@s:"));
    expect(await screen.findByText("Loading skills…")).toBeDefined();
    rerender(composer(buildSkillComposerItems([{ _id: "skill_pdf" as Id<"skills">, name: "pdf-tools" }])));
    expect(await screen.findByRole("button", { name: "/pdf-tools" })).toBeDefined();

    // CR round 1: a composer outside the threads pages has no shared catalog and reads its own.
    cleanup();
    queryMock.data["skills/core:listByProject"] = [{ _id: "skill_sql", name: "sql-review" }];
    onTestFinished(() => void (queryMock.data = {}));
    const own = composer();
    sharedCatalogMock.value = null;
    render(own);
    const alone = (await screen.findByRole("textbox", { name: "Message" })) as typeof textbox;
    fireEvent.focus(alone);
    act(() => void alone.editor?.commands.insertContent("@s:"));
    expect(await screen.findByRole("button", { name: "/sql-review" })).toBeDefined();
  });

  // OS-3439 CR round 3. Closest: the command link test above, whose draft is text.
  test("a stored draft with a broken node opens with the draft's text", async () => {
    render(
      <ThreadComposer
        projectId={"project_1" as Id<"projects">}
        organizationId={"org_1" as Id<"organizations">}
        onSubmit={vi.fn()}
        textareaPlaceholder="Ask"
        selectorsProps={selectorsWithCli(ARTIFACT_MIN_CLI)}
        initialInput="Recover me"
        initialComposerContent={{ type: "doc", content: [{ type: "paragraph", content: [null] }] }}
      />
    );
    expect((await screen.findByRole("textbox", { name: "Message" })).textContent).toBe("Recover me");
  });

  // Closest: the locked PR test below, which has no drop or Send state to check.
  // OS-2865. Closest: the drop tests above, which never reach the `@` hook: it needs an organization.
  test("the `@` artifacts lead with the draft's task, then the thread's task", () => {
    const props = {
      projectId: "project_1" as Id<"projects">,
      organizationId: "org_1" as Id<"organizations">,
      onSubmit: vi.fn(),
      textareaPlaceholder: "Ask",
      threadTaskId: "task_thread" as Id<"tasks">,
      selectorsProps: selectorsWithCli(ARTIFACT_MIN_CLI),
    };
    const { rerender } = render(<ThreadComposer {...props} />);
    expect(artifactMentionsArgs.at(-1)?.taskIds).toEqual([undefined, "task_thread"]);
    rerender(
      <ThreadComposer
        {...props}
        key="draft"
        initialAttachedTask={{ _id: "task_draft" as Id<"tasks">, refId: "OS-2", name: "Draft", taskType: { key: "task", name: "Task", color: "#888" } } as never}
      />
    );
    expect(artifactMentionsArgs.at(-1)?.taskIds).toEqual(["task_draft", "task_thread"]);
  });

  test("locked artifacts have no remove action, refuse drops, and alone enable Send (OS-3036)", () => {
    render(
      <ThreadComposer
        projectId={"project_1" as Id<"projects">}
        onSubmit={vi.fn()}
        textareaPlaceholder="Ask"
        initialAttachedArtifacts={[{ artifactId: "artifact_1" as Id<"artifacts">, name: "Spec" }]}
        isAttachedArtifactsRemovable={false}
        selectorsProps={selectorsWithCli(ARTIFACT_MIN_CLI)}
      />
    );
    expect(screen.queryByRole("button", { name: /^Remove artifact / })).toBeNull();
    dropArtifact("artifact_2", "Notes");
    expect(screen.queryByText("Notes")).toBeNull();
    expect(screen.getByText("Spec")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(false);
  });

  // OS-3446. Closest: the locked tests around this one, which never send.
  test("a send keeps a locked task and clears one the user attached", async () => {
    const task = { _id: "task_1" as Id<"tasks">, refId: "WEB-1", name: "Task", taskType: { key: "task", name: "Task", color: "#000", icon: "SquareCheckBig" as const, isSystem: true } };
    const send = async (isAttachedTaskRemovable: boolean) => {
      render(<ThreadComposer onSubmit={vi.fn()} textareaPlaceholder="Ask" initialAttachedTask={task} isAttachedTaskRemovable={isAttachedTaskRemovable} selectorsProps={selectorsWithCli(ARTIFACT_MIN_CLI)} />);
      expect(screen.getByText("WEB-1")).toBeTruthy();
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Submit" })));
      const kept = screen.queryByText("WEB-1") !== null;
      cleanup();
      return kept;
    };
    expect([await send(true), await send(false)]).toEqual([false, true]);
  });

  test("a locked pull request has no remove action (OS-2193)", () => {
    render(
      <ThreadComposer
        projectId={"project_1" as Id<"projects">}
        onSubmit={vi.fn()}
        textareaPlaceholder="Ask"
        initialAttachedPullRequest={{ owner: "contoso", name: "convoy", number: 482, ref: "contoso/convoy#482" }}
        isAttachedPullRequestRemovable={false}
        selectorsProps={{ profiles: [], profileId: "", pathId: "", cliType: "claude-code", mode: "agent", cliModel: undefined, onModeChange: vi.fn(), hideWorkingDirectory: true }}
      />
    );

    // The mocked pill renders its remove action as the button's click handler.
    fireEvent.click(screen.getByRole("button", { name: "Remove contoso/convoy#482" }));
    expect(screen.getByRole("button", { name: "Remove contoso/convoy#482" })).toBeTruthy();
  });

  test("attached task pill can open the task and still be removed separately", () => {
    const onOpenAttachedTask = vi.fn();
    const onAttachedTaskChange = vi.fn();

    const { container } = render(
      <ThreadComposer
        projectId={undefined}
        onSubmit={vi.fn()}
        textareaPlaceholder="Ask"
        initialAttachedTask={{
          _id: "task_1" as Id<"tasks">,
          refId: "OS-1",
          name: "Attached task",
          taskType: {
            key: "task",
            name: "Task",
            icon: "SquareCheckBig",
            color: "#64748b",
            isSystem: true,
          },
        }}
        onOpenAttachedTask={onOpenAttachedTask}
        onAttachedTaskChange={onAttachedTaskChange}
        selectorsProps={{
          profiles: [],
          profileId: "profile_1",
          pathId: "path_1",
          cliType: "claude-code",
          mode: "agent",
          cliModel: undefined,
          onModeChange: vi.fn(),
        }}
      />
    );

    expect(
      container
        .querySelector('[data-tooltip-content="OS-1 Attached task"]')
        ?.getAttribute("data-tooltip-delay")
    ).toBe("500");

    fireEvent.click(screen.getByRole("button", { name: "Open OS-1" }));
    expect(onOpenAttachedTask).toHaveBeenCalledWith(
      expect.objectContaining({ refId: "OS-1", name: "Attached task" })
    );

    fireEvent.click(screen.getByRole("button", { name: "Remove OS-1" }));
    expect(onAttachedTaskChange).toHaveBeenCalledWith(null);
  });

  test("config mode can be embedded in a parent form without nesting forms", () => {
    const { container } = render(
      <form>
        <ThreadComposer
          hideSubmit
          onSubmit={vi.fn()}
          textareaPlaceholder="Configure automation"
          selectorsProps={{
            profiles: [],
            profileId: "",
            pathId: "",
            cliType: "codex",
            mode: "agent",
            cliModel: undefined,
            onModeChange: vi.fn(),
          }}
        />
      </form>
    );

    expect(container.querySelectorAll("form")).toHaveLength(1);
  });

  test("renders the project agent selector in the top bar of wide composers", () => {
    render(
      <ThreadComposer
        projectId={undefined}
        onSubmit={vi.fn()}
        textareaPlaceholder="Ask"
        selectorsProps={{
          profiles: [],
          profileId: "profile_1",
          pathId: "path_1",
          cliType: "claude-code",
          mode: "agent",
          cliModel: undefined,
          projectAgents: [
            {
              _id: "agent_1",
              name: "Reviewer",
              appearance: { color: "#22c55e" },
            },
          ],
          projectAgentId: "agent_1",
          onProjectAgentChange: vi.fn(),
          onModeChange: vi.fn(),
        }}
      />
    );

    const selector = screen.getByTestId("wide-thread-agent-selector");
    expect(selector.getAttribute("data-value")).toBe("agent_1");
    expect(selector.getAttribute("data-compact")).toBe("false");
  });

  test("keeps the agent selector when a stored agent id has no active agents left to list", () => {
    render(
      <ThreadComposer
        projectId={undefined}
        onSubmit={vi.fn()}
        textareaPlaceholder="Ask"
        selectorsProps={{
          profiles: [],
          profileId: "profile_1",
          pathId: "path_1",
          cliType: "claude-code",
          mode: "agent",
          cliModel: undefined,
          projectAgents: [],
          projectAgentId: "agent_gone",
          onProjectAgentChange: vi.fn(),
          onModeChange: vi.fn(),
        }}
      />
    );

    // The stored id must stay clearable even though the active-agent list is empty.
    expect(screen.getByTestId("wide-thread-agent-selector").getAttribute("data-value")).toBe("agent_gone");
  });

  test("always renders the context bar above labeled footer selectors (single layout)", () => {
    const { container } = render(
      <ThreadComposer
        projectId={undefined}
        onSubmit={vi.fn()}
        textareaPlaceholder="Ask"
        showContextWindowMeter
        selectorsProps={{
          profiles: [
            {
              _id: "profile_1" as Id<"cliProfiles">,
              name: "Mobile",
              isOnline: true,
              paths: [
                {
                  id: "path_1",
                  label: "workspace",
                  path: "/workspace",
                  gitRemoteUrl: "https://github.com/contoso/contoso.git",
                },
              ],
            },
          ],
          profileId: "profile_1",
          pathId: "path_1",
          cliType: "claude-code",
          mode: "agent",
          cliModel: "opus",
          projectAgents: [
            {
              _id: "agent_1",
              name: "Reviewer",
              appearance: { color: "#22c55e" },
            },
          ],
          projectAgentId: "agent_1",
          onProjectAgentChange: vi.fn(),
          onBaseRefChange: vi.fn(),
          onModeChange: vi.fn(),
        }}
      />
    );

    // One layout everywhere: full-text context controls in the top bar (no
    // compact variants) and labeled footer selectors.
    expect(
      screen.getByTestId("working-directory-selector").getAttribute("data-compact")
    ).toBe("false");
    expect(screen.getByTestId("workspace-selectors")).toBeDefined();
    expect(
      screen.getByTestId("wide-thread-agent-selector").getAttribute("data-compact")
    ).toBe("false");
    expect(
      container.querySelector("[data-cli-model]")?.getAttribute("data-cli-model")
    ).toBe("opus");
    expect(screen.getAllByText("Context Window")).toHaveLength(1);

    const contextBar = container.querySelector(".rounded-t-xl");
    expect(contextBar?.classList.contains("mx-2")).toBe(false);
    // The box overlaps the bar by its full 12px radius, so the side borders meet.
    expect(contextBar?.classList.contains("-mb-3")).toBe(true);
    expect(contextBar?.classList.contains("pb-4")).toBe(true);
    expect(contextBar?.classList.contains("border")).toBe(true);
    expect(contextBar?.classList.contains("border-b-0")).toBe(true);
    expect(contextBar?.classList.contains("border-border/50")).toBe(true);

    const promptInput = container.querySelector("form");
    expect(promptInput?.className).toContain(
      "[&>[data-slot=input-group]]:bg-thread-composer-input"
    );
  });

  test("explains why worktree options are unavailable for paths without a Git origin", () => {
    render(
      <ThreadComposer
        projectId={undefined}
        onSubmit={vi.fn()}
        textareaPlaceholder="Ask"
        selectorsProps={{
          profiles: [
            {
              _id: "profile_1" as Id<"cliProfiles">,
              name: "Sandbox",
              isOnline: true,
              paths: [{ id: "path_1", label: "workspace", path: "/workspace" }],
            },
          ],
          profileId: "profile_1",
          pathId: "path_1",
          cliType: "codex",
          mode: "agent",
          cliModel: undefined,
          onBaseRefChange: vi.fn(),
          onModeChange: vi.fn(),
        }}
      />
    );

    const workspaceSummary = screen.getByText("Work locally").parentElement;
    expect(workspaceSummary?.parentElement?.getAttribute("data-tooltip-content")).toBe(
      "Worktree options are unavailable because no Git origin was detected for this directory. Add an origin remote, then reconnect the CLI."
    );
    expect(workspaceSummary?.parentElement?.getAttribute("data-tooltip-delay")).toBe("500");
    expect(workspaceSummary?.getAttribute("tabindex")).toBe("0");
  });

  // Extends the case above to a team Space, whose root folder runs on the machine, never "locally" (UXR round 1).
  test("a team Space's folder reads as the workspace folder, not Work locally", () => {
    const repo = { id: "path_2", label: "web", path: "/srv/space/web", kind: "repo" as const, parentPathId: "path_1", gitRemoteUrl: "https://github.com/acme/web" };
    const renderSpace = (paths: ComponentProps<typeof ThreadComposer>["selectorsProps"]["profiles"][number]["paths"]) => render(
      <ThreadComposer
        projectId={undefined}
        onSubmit={vi.fn()}
        textareaPlaceholder="Ask"
        selectorsProps={{
          profiles: [{
            _id: "profile_1" as Id<"cliProfiles">,
            name: "Build box",
            isOnline: true,
            environment: { name: "Build box", mode: "isolated", scope: "team" },
            paths: [{ id: "path_1", label: "space", path: "/srv/space" }, ...paths],
          }],
          profileId: "profile_1",
          pathId: "path_1",
          cliType: "codex",
          mode: "agent",
          cliModel: undefined,
          onBaseRefChange: vi.fn(),
          onModeChange: vi.fn(),
        }}
      />
    );
    const tooltip = () => screen.getByText("Folder").parentElement?.parentElement?.getAttribute("data-tooltip-content");

    const view = renderSpace([repo]);
    expect(screen.queryByText("Work locally")).toBeNull();
    const summary = screen.getByText("Folder").parentElement;
    expect(summary?.querySelector(".lucide-laptop")).toBeNull();
    // Not announced as a worktree (UXR round 2).
    expect(summary?.getAttribute("aria-label")).toBe("Folder");
    // The backend refuses a thread in the folder that holds repositories, so the tooltip asks for one (CR UX fixes #3).
    expect(tooltip()).toBe("Pick a repository on Build box in the working directory menu to start a thread.");
    view.unmount();

    // An empty Space runs in its folder.
    renderSpace([]);
    expect(tooltip()).toBe("Runs in your space's folder on Build box.");
  });

  describe("read-only workspace metadata", () => {
    const props = {
      projectId: undefined,
      onSubmit: vi.fn(),
      textareaPlaceholder: "Ask",
      selectorsProps: {
        profiles: [{
          _id: "profile_1" as Id<"cliProfiles">,
          name: "Sandbox",
          isOnline: true,
          paths: [{ id: "path_1", label: "workspace", path: "/workspace", gitRemoteUrl: "https://github.com/example/repo" }],
        }],
        profileId: "profile_1",
        pathId: "path_1",
        cliType: "codex",
        mode: "agent",
        cliModel: undefined,
        onModeChange: vi.fn(),
        lockAgentContext: true,
      },
    } satisfies ComponentProps<typeof ThreadComposer>;

    test("places extra submit actions directly before Send", () => {
      render(<ThreadComposer {...props} extraSubmitActions={<button type="button">Cancel</button>} />);
      const cancel = screen.getByRole("button", { name: "Cancel" });
      const send = screen.getByRole("button", { name: "Send" });
      expect(cancel.parentElement).toBe(send.parentElement);
      expect(cancel.nextElementSibling).toBe(send);
      expect(cancel.parentElement?.className).toContain("shrink-0");
    });

    test("hides the context bar while retaining the editable footer", () => {
      render(<ThreadComposer {...props} hideContextBar readOnlyWorkspace={{ kind: "local", branch: "feat/current" }} />);
      expect(screen.queryByText("Work locally")).toBeNull();
      expect(screen.queryByText("feat/current")).toBeNull();
      expect(screen.queryByTestId("working-directory-selector")).toBeNull();
      expect(screen.getByText("Selectors")).toBeDefined();
      expect(screen.getByRole("button", { name: "Send" })).toBeDefined();
    });

    // Extends this group: its props select a repo path with no live worktree picker, as config composers do.
    test("a stored workspace picker takes the summary's place in the context bar", () => {
      render(<ThreadComposer {...props} workspaceSelector={<button type="button">New worktree</button>} />);
      expect(screen.queryByLabelText("Worktree: Work locally")).toBeNull();
      // Right after the working directory, as the live picker sits.
      expect(screen.getByTestId("working-directory-selector").nextElementSibling).toBe(screen.getByRole("button", { name: "New worktree" }));
    });

    test("collapses the workspace summary to its icon in a narrow bar (OS-2144)", () => {
      render(<ThreadComposer {...props} readOnlyWorkspace={{ kind: "local" }} />);
      const label = screen.getByText("Work locally");
      expect(label.className).toContain("hidden");
      expect(label.className).toContain("@2xl/composer-bar:inline");
      // Same name as the editable Worktree pill (UX OS-2298 round 1).
      expect(screen.getByLabelText("Worktree: Work locally")).toBe(label.parentElement);
    });

    test("footer cannot widen the composer's host (OS-2144)", () => {
      render(<ThreadComposer {...props} />);
      const send = screen.getByRole("button", { name: "Send" });
      const footer = send.parentElement?.parentElement;
      expect(footer?.className).toContain("[contain:inline-size]");
      expect(screen.getByText("Selectors").parentElement?.className).toContain("min-w-0");
    });

    test("keeps the laptop icon for a local follow-up", () => {
      render(<ThreadComposer {...props} />);
      expect(screen.getByText("Work locally").parentElement?.querySelector(".lucide-laptop")).not.toBeNull();
    });

    test("shows the execution branch after switching to a follow-up and updates later reports", () => {
      const { rerender } = render(
        <ThreadComposer {...props} selectorsProps={{ ...props.selectorsProps, onBaseRefChange: vi.fn() }} />
      );
      expect(screen.getByTestId("workspace-selectors")).toBeDefined();

      rerender(<ThreadComposer {...props} readOnlyWorkspace={{ kind: "local", branch: "feat/current" }} />);
      expect(screen.getByText("feat/current")).toBeDefined();
      expect(screen.queryByTestId("workspace-selectors")).toBeNull();
      expect(screen.getByText("Work locally")).toBeDefined();

      rerender(<ThreadComposer {...props} readOnlyWorkspace={{ kind: "local", branch: "feat/updated" }} />);
      expect(screen.getByText("feat/updated")).toBeDefined();
      expect(screen.queryByText("feat/current")).toBeNull();

      rerender(<ThreadComposer {...props} readOnlyWorkspace={{ kind: "local" }} />);
      expect(screen.queryByText("feat/updated")).toBeNull();
      expect(screen.getByText("Work locally")).toBeDefined();
    });

    test("copies the branch name when the branch chip is clicked", () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.assign(navigator, { clipboard: { writeText } });
      render(<ThreadComposer {...props} readOnlyWorkspace={{ kind: "worktree", branch: "feat/copy-me" }} />);
      fireEvent.click(screen.getByRole("button", { name: "Copy branch name feat/copy-me" }));
      expect(writeText).toHaveBeenCalledWith("feat/copy-me");
    });

    test("middle-truncates a long branch so its end stays visible", () => {
      const branch = "feat/os-2289-evidence-tab-with-agent-attached";
      render(<ThreadComposer {...props} readOnlyWorkspace={{ kind: "worktree", branch }} />);
      // One run of text; MiddleTruncate's own test cuts it.
      const chip = screen.getByRole("button", { name: `Copy branch name ${branch}` });
      expect(within(chip).getByText(branch).parentElement?.className).toContain("overflow-hidden");
    });

    test("uses the canonical branch instead of stale worktree path metadata", () => {
      render(<ThreadComposer {...props}
        selectorsProps={{ ...props.selectorsProps, profiles: [{
          ...props.selectorsProps.profiles[0],
          paths: [{ ...props.selectorsProps.profiles[0].paths[0], kind: "worktree", branch: "feat/stale" }],
        }] }}
        readOnlyWorkspace={{ kind: "worktree", branch: "feat/actual" }}
      />);
      expect(screen.getByText("feat/actual")).toBeDefined();
      expect(screen.queryByText("feat/stale")).toBeNull();
      expect(screen.getByText("Worktree")).toBeDefined();
    });

    test("links the worktree chip to its changes view", () => {
      const changesHref = "/o/org/ABC/threads?profileId=profile_1&pathId=wt&view=changes";
      render(<ThreadComposer {...props} readOnlyWorkspace={{ kind: "worktree", branch: "feat/a", changesHref }} />);
      expect(screen.getByRole("link", { name: "Open worktree changes" }).getAttribute("href")).toBe(changesHref);
    });

    test("preserves worktree metadata when the profile path is unavailable", () => {
      render(<ThreadComposer {...props}
        selectorsProps={{ ...props.selectorsProps, profiles: [] }}
        readOnlyWorkspace={{ kind: "worktree", branch: "feat/removed-path" }}
      />);
      expect(screen.getByText("feat/removed-path")).toBeDefined();
      expect(screen.getByText("Worktree").parentElement?.querySelector(".lucide-folder-git-2")).not.toBeNull();
      expect(screen.getByText("Worktree").parentElement?.querySelector(".lucide-git-branch")).toBeNull();
      expect(screen.queryByText("Work locally")).toBeNull();
    });
  });

  test("renders read-only workspace and persona metadata in the top bar of existing-thread composers", () => {
    render(
      <ThreadComposer
        projectId={undefined}
        onSubmit={vi.fn()}
        textareaPlaceholder="Ask"
        readOnlyAgent={{
          name: "Persona Check",
          color: "#8b5cf6",
          isDeleted: false,
        }}
        selectorsProps={{
          profiles: [
            {
              _id: "profile_1" as Id<"cliProfiles">,
              name: "DevContainer",
              isOnline: true,
              paths: [
                {
                  id: "path_1",
                  label: "workspace",
                  path: "/workspace",
                  kind: "worktree",
                  branch: "feat/persona-check",
                },
              ],
            },
          ],
          profileId: "profile_1",
          pathId: "path_1",
          cliType: "claude-code",
          mode: "agent",
          cliModel: undefined,
          onModeChange: vi.fn(),
        }}
      />
    );

    expect(screen.getByText("feat/persona-check")).toBeDefined();
    expect(screen.getByTitle("Persona Check").className).toContain("px-2");
  });
});
