/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, test, vi, onTestFinished } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ThreadMessageList } from "./thread-message-list";
import { useState, type ComponentProps, type ReactNode } from "react";
import type { AssistantCliMessageProps } from "../assistant-cli-thread-message";
import type { ThreadComposer } from "../thread-composer";
import type { Id } from "@/convex/_generated/dataModel";
import type { ComposerMessageState } from "@/lib/cli-stream-ui";

vi.mock("@/components/blocks/thread/assistant-cli-thread-message", () => ({
  AssistantCliMessage: ({
    timestamp, cliModel, cliEffort, attachments, renderState, orphanedParkedQuestion, backgroundTasks, status,
  }: AssistantCliMessageProps) => (
    <div
      data-testid="assistant-message"
      data-jobs={backgroundTasks?.totalCount}
      data-status={status}
      data-orphaned-question={String(Boolean(orphanedParkedQuestion))}
      data-timestamp={timestamp}
      data-model={cliModel}
      data-effort={cliEffort}
      data-attachments={attachments?.map((attachment) => attachment.fileName).join(",")}
      data-part-types={renderState?.parts.map((part) => part.type).join(",")}
    />
  ),
}));

vi.mock("@/components/blocks/worktree-setups", () => ({
  WorktreeSetupBlockedCallout: ({ repoKey, onRetry, onRetryWithoutConfirm, isRetrying }: { repoKey: string; onRetry: () => void; onRetryWithoutConfirm: () => Promise<void>; isRetrying: boolean }) => (
    <div data-testid="setup-blocked" data-repo-key={repoKey} data-retrying={String(isRetrying)}>
      <button onClick={onRetry}>Blocked retry</button>
      <button onClick={() => void onRetryWithoutConfirm()}>Blocked approve</button>
    </div>
  ),
}));

vi.mock("@/components/blocks/thread/response-attachments", () => ({
  readMessageAttachmentUrls: async () => new Map(),
  ResponseAttachments: ({ messageId, attachments, className }: { messageId: string; attachments: Array<{ fileName: string }>; className?: string }) => (
    <div data-testid="response-attachments" data-message-id={messageId} className={className}>
      {attachments.map((attachment) => attachment.fileName).join(",")}
    </div>
  ),
}));

// User bubbles render attachment pills, which resolve signed URLs through a
// lazy query on click (OS-1600).
const taskChecksMock = vi.hoisted(() => ({ current: undefined as unknown }));

vi.mock("convex/react", () => ({
  useQuery: (_query: unknown, args: unknown) => (args === "skip" ? undefined : taskChecksMock.current),
  useMutation: () => vi.fn(),
  useConvex: () => ({}),
}));

vi.mock("../thread-composer", () => ({
  ThreadComposer: ({ hideContextBar, initialInput, onSubmit, extraSubmitActions, extraSelectorTools, initialAttachments = [], onAttachmentsChange, selectorsProps }: ComponentProps<typeof ThreadComposer>) => {
    const [text, setText] = useState(initialInput ?? "");
    return <div>
      {!hideContextBar && <div>Thread context bar</div>}
      <textarea data-thread-composer-editor="true" value={text} onChange={(event) => setText(event.target.value)} />
      <button onClick={() => selectorsProps.onModeChange("plan")}>Plan</button>
      <button onClick={() => selectorsProps.onCliModelChange?.("opus")}>Opus</button>
      <button onClick={() => selectorsProps.onCliEffortChange?.("high")}>High</button>
      <div>{extraSubmitActions}<button onClick={() => void Promise.resolve(onSubmit({ text, files: [] })).catch(() => {})}>Send</button></div>
      {extraSelectorTools}
      {initialAttachments.map((file) => <button key={file.id} onClick={() => onAttachmentsChange?.(initialAttachments.filter((other) => other !== file))}>Remove {file.filename}</button>)}
    </div>;
  },
}));

// Conversation (stick-to-bottom) needs ResizeObserver, absent in jsdom.
const resizeCallbacks: Array<() => void> = [];
class ResizeObserverStub {
  constructor(callback: (entries: Array<{ contentRect: { height: number } }>) => void) {
    resizeCallbacks.push(() => callback([{ contentRect: { height: 0 } }]));
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", ResizeObserverStub);

type ThreadMessageListProps = ComponentProps<typeof ThreadMessageList>;
type ThreadDetailMessage = ThreadMessageListProps["visibleMessages"][number];

const USER_MESSAGE_ID = "user-message-1" as Id<"cliMessages">;
const ASSISTANT_MESSAGE_ID = "assistant-message-1" as Id<"cliMessages">;
const SENT_BY_LABEL = "Sent by another thread's agent. Click to open";

function createUserMessage(
  overrides: Partial<ThreadDetailMessage> = {}
): ThreadDetailMessage {
  return {
    _id: USER_MESSAGE_ID,
    _creationTime: 100,
    threadId: "thread-1" as Id<"cliThreads">,
    profileId: "profile-1" as Id<"cliProfiles">,
    role: "user",
    status: "completed",
    cliType: "claude-code",
    chunkCount: 0,
    attachments: [],
    createdAt: 100,
    updatedAt: 100,
    processedAt: 150,
    runId: "run-1",
    ...overrides,
  } as ThreadDetailMessage;
}

function createAssistantMessage(
  overrides: Partial<ThreadDetailMessage> = {}
): ThreadDetailMessage {
  return {
    _id: ASSISTANT_MESSAGE_ID,
    _creationTime: 200,
    threadId: "thread-1" as Id<"cliThreads">,
    profileId: "profile-1" as Id<"cliProfiles">,
    role: "assistant",
    status: "completed",
    cliType: "claude-code",
    chunkCount: 1,
    attachments: [],
    createdAt: 200,
    updatedAt: 200,
    runId: "run-1",
    cliContext: { continuationId: "session-1" },
    ...overrides,
  } as ThreadDetailMessage;
}

function createAssistantRenderState(): ComposerMessageState {
  return {
    normalizedEvents: [],
    parts: [{ type: "text", text: "Assistant response" }],
    metadata: {},
    warnings: [],
    toolPartIndexById: new Map(),
    toolTimingsByCallId: new Map(),
    taskNoticeGroupIndexByKey: new Map(),
    taskNoticeGroupIndexByParentToolUseId: new Map(),
    deltaPartIndices: new Set(),
    narrativePartIndexByKey: new Map(),
    completedNarrativeKeys: new Set(),
  };
}

function renderList(overrides: Partial<ThreadMessageListProps> = {}) {
  const props: ThreadMessageListProps = {
    showOlderMessagesCut: false,
    showOlderMessagesPlaceholder: false,
    visibleMessages: [createUserMessage(), createAssistantMessage()],
    hasPendingAssistantPlaceholder: false,
    pendingAssistantLabel: "Claude Code",
    latestThreadMessageId: ASSISTANT_MESSAGE_ID,
    userTextById: new Map([[USER_MESSAGE_ID, "fix the bug"]]),
    userMessageResponseMap: new Map(),
    renderStateByMessageId: new Map(),
    askUserQuestionResponses: {},
    isThreadProcessing: false,
    isThreadStreaming: false,
    isQueueHeld: false,
    latestUserMessageId: USER_MESSAGE_ID,
    onSubmitEditLast: vi.fn().mockResolvedValue(undefined),
    editComposerProps: {
      onSubmit: vi.fn(), textareaPlaceholder: "Follow up",
      selectorsProps: { profiles: [], profileId: "profile-1", pathId: "path-1", cliType: "claude-code", mode: undefined, cliModel: undefined, onModeChange: vi.fn() },
    },
    continuingFailedMessageId: null,
    isSubmitting: false,
    isRetrying: false,
    onShowOlderMessages: vi.fn(),
    onSubmitAskUserQuestion: vi.fn(),
    onPlanDecision: vi.fn(),
    onContinueFailedSession: vi.fn(),
    onRetry: vi.fn(),
    taskLinkHref: () => "#",
    conversationRef: null,
    ...overrides,
  };
  return { ...render(<ThreadMessageList {...props} />), props };
}

afterEach(() => {
  cleanup();
});

describe("ThreadMessageList queued messages", () => {
  test("hides held unprocessed user messages — they live in the queued strip (OS-2171)", () => {
    renderList({
      visibleMessages: [
        createUserMessage({ _id: "stopped-message" as Id<"cliMessages"> }),
        createUserMessage({ processedAt: undefined }),
      ],
      userTextById: new Map([
        ["stopped-message" as Id<"cliMessages">, "stopped turn"],
        [USER_MESSAGE_ID, "fix the bug"],
      ]),
      latestThreadMessageId: USER_MESSAGE_ID,
      isQueueHeld: true,
    });
    expect(screen.getByText("stopped turn")).toBeDefined();
    expect(screen.queryByText("fix the bug")).toBeNull();
  });

  // Closest is the held case above, where every waiting message is hidden.
  test("shows a continuation the CLI has not started, and hides the queue behind it (OS-3288)", () => {
    const resumed = "resumed-message" as Id<"cliMessages">;
    renderList({
      visibleMessages: [createUserMessage({ processedAt: undefined }), createUserMessage({ _id: resumed, processedAt: undefined, queueFirst: true })],
      userTextById: new Map([[USER_MESSAGE_ID, "then lint"], [resumed, "keep going"]]),
      isThreadProcessing: true,
    });
    expect(screen.getByText("keep going")).toBeDefined();
    expect(screen.queryByText("then lint")).toBeNull();
  });

  test("still hides unprocessed user messages while streaming", () => {
    renderList({
      visibleMessages: [
        createUserMessage({ processedAt: undefined }),
        createAssistantMessage({ status: "streaming" }),
      ],
      isThreadProcessing: true,
      isThreadStreaming: true,
    });
    expect(screen.queryByText("fix the bug")).toBeNull();
  });

  test("shows unprocessed user messages in the list while the CLI is offline", () => {
    renderList({
      visibleMessages: [createUserMessage({ processedAt: undefined })],
      isThreadProcessing: true,
      isCliOffline: true,
      hasPendingAssistantPlaceholder: true,
    });
    expect(screen.getByText("fix the bug")).toBeDefined();
    expect(screen.getAllByText("Queued until the CLI reconnects").length).toBeGreaterThan(0);
  });
});

// A read-only viewer of a shared thread gets no write handlers, but must still
// see that a run failed (docs/specs/cli-thread-sharing.md).
describe("ThreadMessageList quoting a selection (OS-2874)", () => {
  function selectAndPressModL(text: string) {
    const node = screen.getByText(text).firstChild!;
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, text.length);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    fireEvent.keyDown(document, { key: "l", code: "KeyL", ctrlKey: true });
    document.getSelection()!.removeAllRanges();
  }

  test("Mod+L quotes transcript text into the composer", () => {
    const onQuoteSelection = vi.fn();
    renderList({ onQuoteSelection });
    selectAndPressModL("fix the bug");
    expect(onQuoteSelection).toHaveBeenCalledWith("fix the bug");
  });
});

describe("ThreadMessageList waiting labels", () => {
  test("the streaming reply owns Working and live jobs before its first chunk", () => {
    const { rerender, props } = renderList({
      visibleMessages: [createUserMessage(), createAssistantMessage({ chunkCount: 0, status: "streaming" })],
      backgroundTasks: { messageId: ASSISTANT_MESSAGE_ID, totalCount: 1,
        tasks: [{ id: "task-1", type: "local_bash", description: "Run integration tests" }] },
    });

    const reply = screen.getByTestId("assistant-message");
    expect(reply.dataset.status).toBe("streaming");
    expect(reply.dataset.jobs).toBe("1");
    expect(screen.queryByText("Working")).toBeNull();
    const previousId = "previous" as Id<"cliMessages">;
    rerender(<ThreadMessageList
      {...props}
      visibleMessages={[createAssistantMessage({ _id: previousId, status: "failed" }), ...props.visibleMessages]}
      backgroundTasks={{ messageId: ASSISTANT_MESSAGE_ID, totalCount: 0, tasks: [] }}
      stopConfirmation={{ messageId: previousId, runId: "previous", requestedAt: 1, status: "unconfirmed" }}
    />);
    expect(reply.dataset.jobs).not.toBe("1");
    expect(screen.getByText("Couldn't confirm stopped")).toBeTruthy();
  });

  test("says the message is queued while the CLI is offline", () => {
    const { rerender, props } = renderList({
      visibleMessages: [createUserMessage(), createAssistantMessage({ chunkCount: 0, status: "pending" })],
      hasPendingAssistantPlaceholder: true,
    });
    expect(screen.getAllByText("Waiting for Claude Code...")).toHaveLength(2);

    rerender(<ThreadMessageList {...props} memoryPressure="critical" profileName="Laptop" />);
    expect(screen.getAllByText("Waiting for available memory on Laptop")).toHaveLength(2);
    rerender(<ThreadMessageList {...props} memoryPressure="warning" profileName="Laptop" />);
    expect(screen.getAllByText("Waiting for Claude Code... Low memory on Laptop")).toHaveLength(2);
    // Its Desktop project has no worker yet: one starts now (OS-3357).
    rerender(<ThreadMessageList {...props} memoryPressure="critical" profileName="Laptop" isCliSleeping />);
    expect(screen.getAllByText("Queued on Laptop")).toHaveLength(2);
    rerender(<ThreadMessageList {...props} memoryPressure="critical" isCliSleeping isCliOffline />);
    expect(screen.queryByText("Waiting for Claude Code...")).toBeNull();
    expect(screen.getAllByText("Queued until the CLI reconnects")).toHaveLength(2);
  });
});

describe("ThreadMessageList failed-run actions (OS-1575)", () => {
  const failedMessage = () =>
    createAssistantMessage({
      status: "failed",
      errorMessage: "Session crashed",
    });

  test("offers Continue and Retry on the failed latest message", () => {
    renderList({ visibleMessages: [createUserMessage(), failedMessage()] });

    expect(screen.getByText("Session crashed")).toBeDefined();
    expect(screen.queryByText("Diagnostics")).toBeNull();
    expect(screen.getByRole("button", { name: /Continue/ })).toBeDefined();
    expect(screen.getByRole("button", { name: /Retry/ })).toBeDefined();
  });

  test("keeps the error text but drops the actions without their handlers", () => {
    renderList({
      visibleMessages: [createUserMessage(), failedMessage()],
      onContinueFailedSession: undefined,
      onRetry: undefined,
    });

    expect(screen.getByText("Session crashed")).toBeDefined();
    expect(screen.queryByRole("button", { name: /Continue/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
  });

  test("a usage limit or API error offers a Continue on menu of the other keys, naming the failed key (OS-2837)", () => {
    const availableClis = [{ type: "claude-code" as const, version: "2.1.325", provider: "anthropic" as const, keys: [
      { name: "mantle", provider: "mantle" as const },
      { name: "bedrock", provider: "bedrock" as const },
    ] }];
    const failedOn = (cliModel: string, failureReason?: "usageLimit" | "apiError") => {
      cleanup();
      return renderList({
        availableClis,
        visibleMessages: [createUserMessage(), createAssistantMessage({ status: "failed", errorMessage: "You've hit your limit", cliModel, cliEffort: "high", failureReason })],
      });
    };
    // Opens from the keyboard, as Enter and Space do.
    const openMenu = () => fireEvent.keyDown(screen.getByRole("button", { name: "Continue on" }), { key: "Enter" });
    const keyItems = () => screen.getAllByRole("menuitem").map((item) => item.getAttribute("aria-label"));

    const { props } = failedOn("opus-5-5", "usageLimit");
    // One button; the failed key and the other keys live in its menu, not on the card.
    expect(screen.queryByText(/Key:/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Continue now on/ })).toBeNull();
    openMenu();
    // Default says what it is, as the picker's Key section does.
    expect(screen.getByText("Failed on Default · This machine's Claude sign-in")).toBeDefined();
    expect(keyItems()).toEqual(["mantle", "bedrock"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "mantle" }));
    expect(props.onContinueFailedSession).toHaveBeenCalledWith(ASSISTANT_MESSAGE_ID, { cliModel: "opus-5-5@mantle", cliEffort: "high" });

    failedOn("opus-5-5@mantle", "apiError");
    openMenu();
    expect(screen.getByText("Failed on mantle")).toBeDefined();
    expect(keyItems()).toEqual(["Default", "bedrock"]);

    // Any other failure keeps the plain Continue only.
    failedOn("opus-5-5");
    expect(screen.queryByRole("button", { name: "Continue on" })).toBeNull();
  });

  test("a Continue on row warns of a key's known usage limit for the failed run's model (OS-2974)", () => {
    // Only Date is faked, so the menu's own timers still run.
    const now = 1_800_000_000_000;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    onTestFinished(() => void vi.useRealTimers());
    renderList({
      availableClis: [{ type: "claude-code", version: "2.1.325", provider: "anthropic", keys: [{ name: "team", provider: "anthropic" }, { name: "solo", provider: "anthropic" }, { name: "old", provider: "anthropic" }, { name: "pro", provider: "bedrock" }] }],
      keyUsageLimits: [
        { cliType: "claude-code", key: "team", resetsAt: now + 42 * 60_000, recordedAt: now },
        // Model-only on another model, and expired: no warning.
        { cliType: "claude-code", key: "solo", model: "sonnet-5-5", recordedAt: now },
        { cliType: "claude-code", key: "old", resetsAt: now - 1, recordedAt: now - 60_000 },
        { cliType: "claude-code", key: "pro", model: "opus-5-5", resetsAt: now + 130 * 60_000, recordedAt: now },
      ],
      visibleMessages: [createUserMessage(), createAssistantMessage({ status: "failed", errorMessage: "You've hit your limit", cliModel: "opus-5-5", failureReason: "usageLimit" })],
    });
    fireEvent.keyDown(screen.getByRole("button", { name: "Continue on" }), { key: "Enter" });

    // The description names the key type too, as the picker's Key rows do.
    expect(screen.getByRole("menuitem", { name: "team", description: "This machine's Claude sign-in. Usage limit · resets in\u00a042m" })).toBeDefined();
    // The countdown never wraps inside itself ("4h / 35m").
    expect(screen.getByText("Usage limit · resets in 42m").textContent).toBe("Usage limit · resets in\u00a042m");
    expect(screen.getByRole("menuitem", { name: "solo", description: "This machine's Claude sign-in" })).toBeDefined();
    expect(screen.getByRole("menuitem", { name: "old", description: "This machine's Claude sign-in" })).toBeDefined();
    // A model-only limit names its model.
    expect(screen.getByRole("menuitem", { name: "pro", description: "AWS Bedrock. Opus 5.5 limit · resets in\u00a02h\u00a010m" })).toBeDefined();
  });

  test("a usage limit offers no Continue on menu when the connection has no other key (OS-2837)", () => {
    renderList({
      availableClis: [{ type: "claude-code", version: "2.1.325", provider: "anthropic" }],
      visibleMessages: [createUserMessage(), createAssistantMessage({ status: "failed", errorMessage: "You've hit your limit", cliModel: "opus-5-5", failureReason: "usageLimit" })],
    });

    expect(screen.queryByRole("button", { name: "Continue on" })).toBeNull();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDefined();
  });

  describe("a run another thread's agent stopped (OS-2875)", () => {
    const STOPPER_ID = "stopper-thread-1" as Id<"cliThreads">;
    const stoppedBy = (threadId: Id<"cliThreads">) =>
      createAssistantMessage({ status: "failed", errorMessage: "Response stopped by user", stoppedBy: { kind: "thread", threadId } });

    test("names the agent and links to the thread that stopped it", () => {
      renderList({
        visibleMessages: [createUserMessage(), stoppedBy(STOPPER_ID)],
        organizationSlug: "acme",
        projectAlias: "web",
      });

      expect(screen.getByText("Response stopped by another thread's agent")).toBeDefined();
      expect(screen.queryByText("Response stopped by user")).toBeNull();
      const link = screen.getByRole("link", { name: "Open that thread" });
      expect(link.getAttribute("href")).toBe(`/o/acme/web/threads/${STOPPER_ID}`);
      expect(screen.getByRole("button", { name: /Retry/ })).toBeDefined();
    });

    test("an agent that stopped its own thread gets no link to where you already are", () => {
      renderList({
        visibleMessages: [createUserMessage(), stoppedBy("thread-1" as Id<"cliThreads">)],
        organizationSlug: "acme",
        projectAlias: "web",
      });

      expect(screen.getByText("Response stopped by this thread's agent")).toBeDefined();
      expect(screen.queryByRole("link", { name: "Open that thread" })).toBeNull();
    });
  });

  test("splits multi-line failure copy into headline and detail, diagnostics collapsed below (OS-2840)", () => {
    renderList({
      visibleMessages: [
        createUserMessage(),
        createAssistantMessage({
          status: "failed",
          errorMessage:
            "Generation stopped, run `convoy acp login`\nThe model hit the output limit after 4,096 tokens, at a ` it never closed.",
          errorDiagnostics: "reason=sdk_error stderrTail=boom",
        }),
      ],
    });

    // The CLI writes commands in backticks.
    expect(screen.getByText("convoy acp login").tagName).toBe("CODE");
    // One on its own is text.
    expect(
      screen.getByText("The model hit the output limit after 4,096 tokens, at a ` it never closed.")
    ).toBeDefined();
    const diagnostics = screen.getByText("reason=sdk_error stderrTail=boom").closest("details");
    expect(diagnostics?.open).toBe(false);
    expect(diagnostics?.querySelector("summary")?.textContent).toBe("Diagnostics");
  });

  // Closest: the split above, which passes the CLI's text through; git's own text names no next step (OS-3372).
  test.each([
    ["fatal: couldn't find remote ref feat/gone", "wasn't found on the remote", "Start a new thread from another base branch."],
    ["fatal: not a valid object name: 'feat/gone'", "wasn't found on this machine", "turn on Start from origin"],
    ["fatal: invalid reference: feat/gone", "wasn't found on this machine", "turn on Start from origin"],
  ])("says what to do when the base branch is gone: %s", (errorMessage, title, advice) => {
    renderList({ visibleMessages: [createUserMessage(), createAssistantMessage({ status: "failed", errorMessage })] });
    expect(screen.getByText("feat/gone").tagName).toBe("CODE");
    expect(document.body.textContent).toContain(`Base branch feat/gone ${title}`);
    expect(document.body.textContent).toContain(advice);
    expect(document.body.textContent).not.toContain("fatal:");
  });
});

describe("ThreadMessageList blocked worktree setup (OS-2584)", () => {
  const PROJECT_ID = "project-1" as Id<"projects">;
  const blockedRender = (): ComposerMessageState => ({
    ...createAssistantRenderState(),
    parts: [
      { type: "text", text: "Starting" },
      { type: "runtime-notice", code: "worktree-setup-unapproved", title: "Worktree setup", message: "The setup script for `packtrain/convoy` needs your approval." },
    ],
  });
  const blockedList = (overrides: Partial<ThreadMessageListProps> = {}) =>
    renderList({
      projectId: PROJECT_ID,
      visibleMessages: [
        createUserMessage(),
        createAssistantMessage({ status: "failed", errorMessage: "This workspace has a worktree setup script for packtrain/convoy that you haven't approved." }),
      ],
      renderStateByMessageId: new Map([[ASSISTANT_MESSAGE_ID, blockedRender()]]),
      onRetryWithoutConfirm: vi.fn().mockResolvedValue(undefined),
      ...overrides,
    });

  test("shows one blocked state: the setup callout instead of the notice and the failure text", () => {
    blockedList();

    expect(screen.getByTestId("setup-blocked").dataset.repoKey).toBe("packtrain/convoy");
    expect(screen.getByTestId("assistant-message").dataset.partTypes).toBe("text");
    expect(screen.queryByText(/that you haven't approved/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Continue/ })).toBeNull();
  });

  test("Retry confirms as usual; Approve and retry retries the failed message at once", () => {
    const { props } = blockedList();

    fireEvent.click(screen.getByRole("button", { name: "Blocked retry" }));
    fireEvent.click(screen.getByRole("button", { name: "Blocked approve" }));

    expect(props.onRetry).toHaveBeenCalledWith(ASSISTANT_MESSAGE_ID);
    expect(props.onRetryWithoutConfirm).toHaveBeenCalledWith(ASSISTANT_MESSAGE_ID);
  });

  test("passes the in-flight retry to the callout, as the failed-run callout disables Retry", () => {
    blockedList({ isRetrying: true });

    expect(screen.getByTestId("setup-blocked").dataset.retrying).toBe("true");
  });

  test("a read-only viewer keeps the notice and the failure text", () => {
    blockedList({ onRetry: undefined, onRetryWithoutConfirm: undefined });

    expect(screen.queryByTestId("setup-blocked")).toBeNull();
    expect(screen.getByTestId("assistant-message").dataset.partTypes).toBe("text,runtime-notice");
    expect(screen.getByText(/that you haven't approved/)).toBeDefined();
  });
});

describe("ThreadMessageList edit-last action (OS-1374)", () => {
  test("shows Edit on the newest user message", () => {
    renderList();
    expect(screen.getByLabelText("Edit message")).toBeDefined();
  });

  test("hides Edit while a response is in flight (Stop first)", () => {
    renderList({ isThreadProcessing: true, isThreadStreaming: true });
    expect(screen.queryByLabelText("Edit message")).toBeNull();
  });

  test("hides Edit on non-latest user messages", () => {
    renderList({
      latestUserMessageId: "other-message" as Id<"cliMessages">,
    });
    expect(screen.queryByLabelText("Edit message")).toBeNull();
  });

  test("edits in place: textarea prefilled, Send resends the edited text", async () => {
    const onSubmitEditLast = vi.fn().mockResolvedValue(undefined);
    renderList({ onSubmitEditLast });

    fireEvent.click(screen.getByLabelText("Edit message"));
    const textarea = screen.getByDisplayValue("fix the bug");
    fireEvent.change(textarea, { target: { value: "fix the bug properly" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(onSubmitEditLast).toHaveBeenCalledWith(
        USER_MESSAGE_ID,
        "fix the bug properly",
        expect.objectContaining({ cliMode: null, cliModel: null, cliEffort: null, attachments: [] })
      );
    });
    // Editor closes after a successful resend.
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    });
  });

  // Separate from "edits in place": that one resends; this one checks the draft survives a far pass.
  test("an edit in progress keeps its draft when its row would go far (OS-3177)", () => {
    const { props, rerender } = renderList();
    fireEvent.click(screen.getByLabelText("Edit message"));
    fireEvent.change(screen.getByDisplayValue("fix the bug"), { target: { value: "fix the bug properly" } });

    rerender(<ThreadMessageList {...props} farRowHeights={new Map([[USER_MESSAGE_ID, 300]])} />);

    expect(screen.getByDisplayValue("fix the bug properly")).toBeTruthy();
  });

  test("hides fixed thread context when editing", () => {
    renderList();
    fireEvent.click(screen.getByLabelText("Edit message"));
    expect(screen.queryByText("Thread context bar")).toBeNull();
    expect(screen.getByRole("button", { name: "Plan" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Opus" })).toBeDefined();
  });

  test("focuses the composer when edit opens", async () => {
    renderList();
    fireEvent.click(screen.getByLabelText("Edit message"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByDisplayValue("fix the bug")));
  });

  test("resends model, mode, effort and attachment removals through the full composer", async () => {
    const onSubmitEditLast = vi.fn().mockResolvedValue(undefined);
    renderList({ onSubmitEditLast, visibleMessages: [createUserMessage({
      attachments: [{ storageId: "storage-1" as Id<"_storage">, fileName: "before.txt", fileSize: 3, contentType: "text/plain", uploadedAt: 1 }],
    })] });
    fireEvent.click(screen.getByLabelText("Edit message"));
    fireEvent.click(screen.getByRole("button", { name: "Plan" }));
    fireEvent.click(screen.getByRole("button", { name: "Opus" }));
    fireEvent.click(screen.getByRole("button", { name: "High" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove before.txt" }));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(onSubmitEditLast).toHaveBeenCalledWith(USER_MESSAGE_ID, "fix the bug", expect.objectContaining({
      cliMode: "plan", cliModel: "opus", cliEffort: "high", attachments: [],
    })));
  });

  test("a resend keeps a retained image's dimensions", async () => {
    const onSubmitEditLast = vi.fn().mockResolvedValue(undefined);
    const dimensions = { width: 800, height: 400 };
    renderList({ onSubmitEditLast, visibleMessages: [createUserMessage({
      attachments: [{ storageId: "storage-1" as Id<"_storage">, fileName: "shot.png", fileSize: 3, contentType: "image/png", uploadedAt: 1, dimensions }],
    })] });
    fireEvent.click(screen.getByLabelText("Edit message"));
    fireEvent.click(await screen.findByRole("button", { name: "Send" }));
    await waitFor(() => expect(onSubmitEditLast).toHaveBeenCalledWith(USER_MESSAGE_ID, "fix the bug", expect.objectContaining({
      attachments: [expect.objectContaining({ storageId: "storage-1", dimensions })],
    })));
  });

  test("failed resend keeps the edited draft open", async () => {
    const onSubmitEditLast = vi.fn().mockRejectedValue(new Error("Stop first"));
    renderList({ onSubmitEditLast });
    fireEvent.click(screen.getByLabelText("Edit message"));
    fireEvent.change(screen.getByDisplayValue("fix the bug"), { target: { value: "keep my draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(onSubmitEditLast).toHaveBeenCalled());
    expect(screen.getByDisplayValue("keep my draft")).toBeDefined();
  });

  test("places Cancel beside Send in the edit form", () => {
    renderList();
    fireEvent.click(screen.getByLabelText("Edit message"));
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel.nextElementSibling).toBe(screen.getByRole("button", { name: "Send" }));
  });

  test("Cancel restores the bubble without submitting", () => {
    const onSubmitEditLast = vi.fn().mockResolvedValue(undefined);
    renderList({ onSubmitEditLast });

    fireEvent.click(screen.getByLabelText("Edit message"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onSubmitEditLast).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.getByLabelText("Edit message")).toBeDefined();
  });
});

describe("ThreadMessageList orphaned parked question (OS-1463, OS-2646)", () => {
  test("hands the question back on the latest assistant message only", () => {
    renderList({
      orphanedParkedQuestion: true,
      renderStateByMessageId: new Map([
        ["older-reply" as Id<"cliMessages">, createAssistantRenderState()],
        [ASSISTANT_MESSAGE_ID, createAssistantRenderState()],
      ]),
      visibleMessages: [
        createAssistantMessage({ _id: "older-reply" as Id<"cliMessages"> }),
        createUserMessage(),
        createAssistantMessage(),
      ],
    });
    const flags = screen
      .getAllByTestId("assistant-message")
      .map((message) => message.getAttribute("data-orphaned-question"));
    expect(flags).toEqual(["false", "true"]);
  });
});

describe("ThreadMessageList response attachments (OS-2091)", () => {
  const shot = { storageId: "storage-1" as Id<"_storage">, fileName: "shot.png", fileSize: 4, contentType: "image/png", uploadedAt: 1 };

  test("an attachment-only reply mounts the reply, which hosts its files, instead of No output generated", () => {
    renderList({ visibleMessages: [createUserMessage(), createAssistantMessage({ chunkCount: 0, attachments: [shot] })] });

    expect(screen.getByTestId("assistant-message").getAttribute("data-attachments")).toBe("shot.png");
    expect(screen.queryByTestId("response-attachments")).toBeNull();
    expect(screen.queryByText("No output generated.")).toBeNull();
  });

  test("a streaming attachment-only reply keeps one host, so text arriving later does not remount the files", () => {
    renderList({
      visibleMessages: [createUserMessage(), createAssistantMessage({ chunkCount: 0, status: "streaming", attachments: [shot] })],
    });

    expect(screen.getByTestId("assistant-message").getAttribute("data-attachments")).toBe("shot.png");
    expect(screen.queryByText("Streaming...")).toBeNull();
  });

  test("hands the files to the reply, which places them above its footer", () => {
    renderList({
      visibleMessages: [createUserMessage(), createAssistantMessage({ attachments: [shot] })],
      renderStateByMessageId: new Map([[ASSISTANT_MESSAGE_ID, createAssistantRenderState()]]),
    });

    expect(screen.getByTestId("assistant-message").getAttribute("data-attachments")).toBe("shot.png");
    expect(screen.queryByTestId("response-attachments")).toBeNull();
  });

  test("a user message renders its files the way a reply does, aligned to the bubble", () => {
    renderList({ visibleMessages: [createUserMessage({ attachments: [shot] })] });

    const host = screen.getByTestId("response-attachments");
    expect(host.getAttribute("data-message-id")).toBe(USER_MESSAGE_ID);
    expect(host.textContent).toBe("shot.png");
    expect(host.classList.contains("items-end")).toBe(true);
  });

  // OS-3036: not the files test above, since artifacts render as reference pills, not files.
  test("a user message shows a pill per referenced artifact", () => {
    renderList({
      visibleMessages: [createUserMessage({ artifacts: [{ artifactId: "artifact_1" as Id<"artifacts">, name: "Launch plan" }, { artifactId: "artifact_2" as Id<"artifacts">, name: "Notes" }] })],
    });

    expect(screen.getByText("Launch plan")).toBeTruthy();
    expect(screen.getByText("Notes")).toBeTruthy();
  });

  test("a check-only reply, with no chunks or files, still mounts the reply that hosts its checks card (OS-2291)", () => {
    taskChecksMock.current = {
      checklists: [],
      checklistId: null,
      checks: [{ key: "spec", label: "Spec", instruction: "", added: true, results: [{ messageId: ASSISTANT_MESSAGE_ID, files: [] }] }],
    };
    renderList({
      taskId: "task_1" as Id<"tasks">,
      visibleMessages: [createUserMessage(), createAssistantMessage({ chunkCount: 0, status: "streaming" })],
    });
    taskChecksMock.current = undefined;

    expect(screen.getByTestId("assistant-message")).toBeDefined();
    expect(screen.queryByText("Streaming...")).toBeNull();
  });

  test("renders nothing for a reply without files", () => {
    renderList();
    expect(screen.queryByTestId("response-attachments")).toBeNull();
  });
});

describe("ThreadMessageList assistant timestamp (OS-1480)", () => {
  test.each(["completed", "failed"] as const)(
    "passes updatedAt as the timestamp for a %s response",
    (status) => {
      renderList({
        visibleMessages: [
          createUserMessage(),
          createAssistantMessage({
            status,
            createdAt: 200,
            updatedAt: 450,
          }),
        ],
        renderStateByMessageId: new Map([
          [ASSISTANT_MESSAGE_ID, createAssistantRenderState()],
        ]),
      });

      expect(
        screen.getByTestId("assistant-message").getAttribute("data-timestamp")
      ).toBe("450");
    }
  );

  test("passes createdAt while a response is streaming", () => {
    renderList({
      visibleMessages: [
        createUserMessage(),
        createAssistantMessage({
          status: "streaming",
          createdAt: 200,
          updatedAt: 450,
        }),
      ],
      renderStateByMessageId: new Map([
        [ASSISTANT_MESSAGE_ID, createAssistantRenderState()],
      ]),
      isThreadProcessing: true,
      isThreadStreaming: true,
    });

    expect(
      screen.getByTestId("assistant-message").getAttribute("data-timestamp")
    ).toBe("200");
  });

  // A workflow script request is a command the CLI runs, not something the user
  // typed: it wears the exec accent of the editor's bash card (OS-1886).
  test("a script request bubble wears the blue exec accent with a terminal icon", () => {
    const { container } = renderList({
      visibleMessages: [
        createUserMessage({ scriptRequest: { script: "pnpm lint", timeoutMs: 60_000 } }),
      ],
      userTextById: new Map([[USER_MESSAGE_ID, "pnpm lint"]]),
      latestThreadMessageId: USER_MESSAGE_ID,
    });

    const bubble = container.querySelector(".group-\\[\\.is-user\\]\\:bg-info-soft");
    expect(bubble).not.toBeNull();
    expect(bubble?.querySelector("svg.lucide-terminal")).not.toBeNull();
    expect(screen.getByText("pnpm lint")).toBeTruthy();
  });

  /**
   * An agent-sent message must not wear `bg-secondary`, which is "what I said"
   * (OS-1631). Absent `sentBy` is the pre-existing meaning: a human sent it.
   */
  describe("agent-sent user messages", () => {
    const SENDER_ID = "sender-thread-1" as Id<"cliThreads">;

    const renderSentByAgent = () =>
      renderList({
        visibleMessages: [
          createUserMessage({ sentBy: { kind: "thread", threadId: SENDER_ID } }),
        ],
        latestThreadMessageId: USER_MESSAGE_ID,
        organizationSlug: "acme",
        projectAlias: "web",
      });

    test("links the badge to the sending thread", () => {
      renderSentByAgent();

      const badge = screen.getByLabelText(SENT_BY_LABEL);
      // Optimistic: a deleted sender lands on the route's own not-found rather
      // than costing a read per message.
      expect(badge.getAttribute("href")).toBe(`/o/acme/web/threads/${SENDER_ID}`);
    });

    // Icon only: the tinted bubble already says "not you", so a label would
    // repeat it in a footer row that is already dense.
    test("carries no visible label, only the accessible name", () => {
      renderSentByAgent();

      expect(screen.getByLabelText(SENT_BY_LABEL).textContent).toBe("");
      expect(screen.queryByText(/Sent by/)).toBeNull();
    });

    // Last in the row: the arrow points back down-left into its own bubble, so
    // at the left end it would point away from the message it belongs to.
    test("sits after the run-details trigger", () => {
      renderSentByAgent();

      const badge = screen.getByLabelText(SENT_BY_LABEL);
      const row = badge.parentElement;
      expect(row?.lastElementChild).toBe(badge);
      expect(row?.children.length).toBeGreaterThan(1);
    });

    /**
     * A distinct token, not `bg-muted` / `bg-accent`: both equal `--secondary` in
     * this grayscale palette, so either would render as no change at all.
     */
    test("tints the bubble away from the human 'what I said' background", () => {
      const { container } = renderSentByAgent();

      const bubble = container.querySelector(
        ".group-\\[\\.is-user\\]\\:bg-thread-message-foreign"
      );
      expect(bubble).not.toBeNull();
      expect(container.querySelector(".group-\\[\\.is-user\\]\\:bg-muted")).toBeNull();
    });

    // OS-2661: an agent that scheduled a wake-up on its own thread is not "another thread".
    test("a message the thread's own agent scheduled gets a scheduled badge with no link", () => {
      renderList({
        visibleMessages: [createUserMessage({ sentBy: { kind: "thread", threadId: "thread-1" as Id<"cliThreads"> } })],
        latestThreadMessageId: USER_MESSAGE_ID,
        organizationSlug: "acme",
        projectAlias: "web",
      });

      expect(screen.queryByLabelText(SENT_BY_LABEL)).toBeNull();
      // A word like its GitHub and Usage limit neighbours, so it doesn't read as part of the time.
      const badge = screen.getByTitle("Scheduled by this thread's agent");
      expect(badge.textContent).toBe("Scheduled");
      expect(badge.getAttribute("href")).toBeNull();
    });

    test("shows neither badge nor tint for a human message", () => {
      renderList({
        visibleMessages: [createUserMessage()],
        latestThreadMessageId: USER_MESSAGE_ID,
        organizationSlug: "acme",
        projectAlias: "web",
      });

      expect(
        screen.queryByLabelText(SENT_BY_LABEL)
      ).toBeNull();
    });

    test.each([
      ["pullRequestWatch", "GitHub"],
      ["usageLimit", "Usage limit"],
      ["apiError", "API error"],
    ] as const)("labels a %s message %s, on the foreign tint", (kind, label) => {
      const { container } = renderList({
        visibleMessages: [createUserMessage({ sentBy: { kind } })],
        latestThreadMessageId: USER_MESSAGE_ID,
      });

      expect(screen.getByText(label)).toBeTruthy();
      expect(container.querySelector(".group-\\[\\.is-user\\]\\:bg-thread-message-foreign")).not.toBeNull();
      expect(screen.queryByLabelText(SENT_BY_LABEL)).toBeNull();
    });

    // Closest: the test above, whose messages show their own text and keep Edit.
    test("a decision on a change is one line that opens to the full text, and has no Edit", () => {
      const change = { decision: "thread", provider: "linear", operation: "LINEAR_CREATE_LINEAR_ISSUE", tool: "Create issue", service: "Linear" } as const;
      const show = (sentBy: ThreadDetailMessage["sentBy"]) => {
        cleanup();
        return renderList({ visibleMessages: [createUserMessage({ sentBy })], userTextById: new Map([[USER_MESSAGE_ID, "I approved the change"]]), latestThreadMessageId: USER_MESSAGE_ID });
      };
      show({ kind: "connectorApproval", change });
      const line = screen.getByText("Approved, and allowed in this thread: Create issue in Linear");
      const box = line.closest("details")!;
      expect(box.open).toBe(false);
      expect(screen.queryByLabelText("Edit message")).toBeNull();
      fireEvent.click(line);
      expect(box.open).toBe(true);
      expect(box.textContent).toContain("I approved the change");
      // One from before the line was kept has its full text.
      const { container } = show({ kind: "connectorApproval" });
      expect(screen.getByText("I approved the change")).toBeTruthy();
      expect(container.querySelector("details")).toBeNull();
      expect(screen.queryByLabelText("Edit message")).toBeNull();
      show({ kind: "pullRequestWatch" });
      expect(screen.getByLabelText("Edit message")).toBeTruthy();
    });

    // docs/specs/thread-subscriptions.md#the-message-badge: the menu acts for the host thread only.
    test("a subscription message's badge unsubscribes through the host, and is static without it (OS-3031)", async () => {
      const child = "thread-child" as Id<"cliThreads">;
      const message = createUserMessage({ sentBy: { kind: "threadSubscription", threadId: child } });
      const onUnsubscribe = vi.fn();
      renderList({ visibleMessages: [message], latestThreadMessageId: USER_MESSAGE_ID, onUnsubscribe });
      fireEvent.keyDown(screen.getByRole("button", { name: /^Subscription:/ }), { key: "Enter" });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Unsubscribe" }));
      expect(onUnsubscribe).toHaveBeenCalledWith(child);

      cleanup();
      // A fork prefix or a shared viewer passes no handler.
      renderList({ visibleMessages: [message], latestThreadMessageId: USER_MESSAGE_ID });
      expect(screen.getByText("Subscription")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /^Subscription:/ })).toBeNull();
    });

    // The slugs are optional props, and a badge with no route is worse than none.
    test("omits the badge when the route is unknown", () => {
      renderList({
        visibleMessages: [
          createUserMessage({ sentBy: { kind: "thread", threadId: SENDER_ID } }),
        ],
        latestThreadMessageId: USER_MESSAGE_ID,
      });

      expect(
        screen.queryByLabelText(SENT_BY_LABEL)
      ).toBeNull();
    });
  });
});

// Cmd/Ctrl+P (docs/specs/cli-thread-print.md): the transcript is copied to a
// body-level block for the print, because the app shell's scroll ancestors clip
// it to one page in place.
describe("ThreadMessageList printing (OS-1748)", () => {
  const printClone = () =>
    document.body.querySelector("[data-print-clone]");

  test("copies the transcript to body on beforeprint", () => {
    const questionHost = { current: null as HTMLDivElement | null };
    const { container } = renderList({ questionHost });
    const transcript = container.querySelector("[data-thread-print-root]")!;
    expect(transcript.lastElementChild).toBe(questionHost.current);
    questionHost.current!.textContent = "Pending question";
    fireEvent(window, new Event("beforeprint"));

    const clone = printClone();
    expect(clone).not.toBeNull();
    expect(clone?.querySelectorAll("[data-thread-message-row]").length).toBe(2);
    expect(clone?.textContent).toContain("fix the bug");
    expect(clone?.textContent).not.toContain("Pending question");
    expect(document.documentElement.dataset.printing).toBe("thread");
  });

  // Separate from "copies the transcript": far rows need their own far map to render first.
  test("a far row prints with its content and goes back to empty after (OS-3177)", () => {
    renderList({
      renderStateByMessageId: new Map([[ASSISTANT_MESSAGE_ID, createAssistantRenderState()]]),
      farRowHeights: new Map([[ASSISTANT_MESSAGE_ID, 480]]),
    });
    fireEvent(window, new Event("beforeprint"));

    expect(printClone()?.querySelector('[data-testid="assistant-message"]')).not.toBeNull();

    fireEvent(window, new Event("afterprint"));
    expect(screen.queryByTestId("assistant-message")).toBeNull();
  });

  test("removes the copy on afterprint", () => {
    renderList();
    fireEvent(window, new Event("beforeprint"));
    fireEvent(window, new Event("afterprint"));

    expect(printClone()).toBeNull();
    expect(document.documentElement.dataset.printing).toBeUndefined();
  });

  // A cancelled print leaves the copy behind; unmounting must not leak it.
  test("removes the copy on unmount", () => {
    const { unmount } = renderList();
    fireEvent(window, new Event("beforeprint"));
    unmount();

    expect(printClone()).toBeNull();
  });

  // Download as PDF on an artifact beside the thread prints the artifact alone.
  test("leaves the transcript out while an artifact prints", () => {
    renderList();
    document.documentElement.dataset.printing = "artifact";
    fireEvent(window, new Event("beforeprint"));

    expect(printClone()).toBeNull();
    delete document.documentElement.dataset.printing;
  });
});


describe("ThreadMessageList assistant model details", () => {
  test("passes the assistant message's stored model and effort to its footer", () => {
    renderList({
      visibleMessages: [createAssistantMessage({ cliType: "codex", cliModel: "gpt-6-astra", cliEffort: "ultra" })],
      renderStateByMessageId: new Map([[ASSISTANT_MESSAGE_ID, createAssistantRenderState()]]),
    });
    const message = screen.getByTestId("assistant-message");
    expect(message.getAttribute("data-model")).toBe("gpt-6-astra");
    expect(message.getAttribute("data-effort")).toBe("ultra");
    expect(screen.queryByRole("separator", { name: /Switched from/ })).toBeNull();
  });

  // The footer test above has one run. Switches need two replies with independent metadata.
  test.each([
    ["codex", "gpt-5.6-sol", "Switched from Codex (custom-model) to Codex (GPT-5.6 Sol)"],
    ["claude-code", "custom-model", "Switched from Codex (custom-model) to Claude Code (custom-model)"],
    ["codex", "custom-model", null],
  ] as const)("compares replies across a prompt: %s %s", (cliType, resolvedCliModel, expected) => {
    const older = createAssistantMessage({ _id: "older" as Id<"cliMessages">, cliType: "codex", cliModel: "default", cliEffort: "low" });
    const current = createAssistantMessage({ cliType, resolvedCliModel, cliEffort: "high", updatedAt: 90000 });
    const { props, rerender } = renderList({
      visibleMessages: [createUserMessage(), current],
      renderStateByMessageId: new Map([
        [older._id, { ...createAssistantRenderState(), metadata: { systemInit: { model: "custom-model" } } }],
        [current._id, { ...createAssistantRenderState(), metadata: { model: "stale-model" } }],
      ]),
    });
    expect(screen.queryByRole("separator", { name: /Switched from/ })).toBeNull();
    rerender(<ThreadMessageList {...props} visibleMessages={[older, ...props.visibleMessages]} />);
    if (!expected) {
      expect(screen.queryByRole("separator", { name: /Switched from/ })).toBeNull();
      return;
    }
    const divider = screen.getByRole("separator", { name: expected });
    expect(divider.textContent).toContain("→");
    expect(divider.querySelectorAll("svg")).toHaveLength(2);
    expect(divider.textContent).not.toMatch(/Switched from|Codex|Claude Code/);
    expect(divider.textContent).toContain(cliType === "codex" ? "custom-model→GPT-5.6 Sol" : "custom-model→custom-model");
    expect(divider.querySelector("time")?.dateTime).toBe(new Date(current.createdAt).toISOString());
    expect(divider.nextElementSibling?.querySelector('[data-testid="assistant-message"]')).toBeTruthy();
  });

  // Unlike the resolved pairs above, the second run has no model report yet.
  test.each([
    ["completed", undefined], ["completed", "default"], ["streaming", "other"],
  ] as const)("does not infer a switch from %s selection %s", (status, cliModel) => {
    renderList({ visibleMessages: [
      createAssistantMessage({ _id: "older" as Id<"cliMessages">, cliModel: "custom" }),
      createAssistantMessage({ status, cliModel }),
    ] });
    expect(screen.queryByRole("separator", { name: /Switched from/ })).toBeNull();
  });

  test.each([
    ["claude-code", "opus-5-5", "us.anthropic.claude-opus-5-5"],
    ["codex", "gpt-6.3-astra@os2845-bedrock", "global.openai.gpt-6.3-astra"],
    ["codex", "gpt-6.3-astra@work-mantle", "openai.gpt-6.3-astra"],
  ] as const)("treats %s selection %s as the same model as %s after Stop", (cliType, cliModel, model) => {
    const older = createAssistantMessage({ _id: "older" as Id<"cliMessages">, cliType, cliModel });
    renderList({
      visibleMessages: [
        older,
        createAssistantMessage({ cliType, cliModel, status: "failed", errorMessage: "Response stopped by user" }),
      ],
      renderStateByMessageId: new Map([
        [older._id, { ...createAssistantRenderState(), metadata: { systemInit: { model } } }],
      ]),
    });
    expect(screen.queryByRole("separator", { name: /Switched from/ })).toBeNull();
  });

  // The rerender case above has no loaded predecessor; here it sits above the "Show more" cut.
  test("compares the first visible reply with a loaded reply above the cut", () => {
    const older = createAssistantMessage({ _id: "older" as Id<"cliMessages">, cliModel: "sonnet-5-5" });
    const visibleMessages = [createUserMessage(), createAssistantMessage({ cliModel: "opus-5-5" })];
    renderList({ visibleMessages, loadedMessages: [older, ...visibleMessages] });
    expect(screen.getByRole("separator", { name: "Switched from Claude Code (Sonnet 5.5) to Claude Code (Opus 5.5)" })).toBeTruthy();
  });
});

// The branch icon sits under the reply, which the fork copies too (OS-1397).
describe("ThreadMessageList branch action (OS-1397)", () => {
  test("a sent user message shows no branch icon, even on a forkable run", () => {
    renderList({ onBranchFromHere: vi.fn() });
    expect(screen.queryByLabelText("Fork from here")).toBeNull();
  });

describe("transcript divider", () => {
  test("renders after the anchored row", () => {
    renderList({
      transcriptDivider: { afterMessageId: USER_MESSAGE_ID, node: <div data-testid="divider">Forked from X</div> },
    });
    const rows = document.querySelectorAll("[data-thread-message-row]");
    const divider = screen.getByTestId("divider");
    expect(rows[0]!.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(divider.compareDocumentPosition(rows[1]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("is not rendered once its anchor row is gone", () => {
    renderList({
      transcriptDivider: { afterMessageId: null, node: <div data-testid="divider">Forked from X</div> },
    });
    expect(screen.queryByTestId("divider")).toBeNull();
  });
});
});

test("renders inline image references from the regular user message's attachments", () => {
  renderList({
    visibleMessages: [createUserMessage({ attachments: [{
      storageId: "image-1" as Id<"_storage">, fileName: "before.png", contentType: "image/png", fileSize: 100, uploadedAt: 1,
    }] })],
    userTextById: new Map([[USER_MESSAGE_ID, "Compare #before.png"]]),
  });
  expect(screen.getByRole("button", { name: "Preview before.png" })).toBeDefined();
});

describe("ThreadMessageList embedded fork prefix (OS-1397)", () => {
  test("rows join the host transcript's flex column so they keep its gap", () => {
    renderList({ embedded: true });
    const wrapper = screen.getByTestId("thread-fork-prefix");
    expect(wrapper.classList.contains("contents")).toBe(true);
    expect(wrapper.querySelectorAll(":scope > [data-thread-message-row]").length).toBe(2);
  });

  test("the header hides while the host list has a top cut, and stays mounted", () => {
    const header = <p data-testid="fork-history">earlier parent messages</p>;
    const { props, rerender } = renderList({ transcriptHeader: header, showOlderMessagesCut: true });
    const mounted = screen.getByTestId("fork-history");
    expect(mounted.parentElement?.className).toBe("hidden");

    rerender(<ThreadMessageList {...props} showOlderMessagesCut={false} />);
    expect(screen.getByTestId("fork-history")).toBe(mounted);
    expect(mounted.parentElement?.className).toBe("contents");
  });
});

// Closest: "older rows load above the viewport…" below clicks the cut too, but it checks scroll, not focus.
describe("ThreadMessageList history cut (OS-3176)", () => {
  test("keyboard focus stays on the cut while its page loads, and the rows it showed are announced", () => {
    const { props, rerender } = renderList({ showOlderMessagesCut: true });
    const cut = screen.getByRole("button", { name: "Show earlier messages" });
    cut.focus();
    fireEvent.click(cut);

    rerender(<ThreadMessageList {...props} showOlderMessagesCut showOlderMessagesPlaceholder />);
    expect(document.activeElement).toBe(screen.getByRole("status", { name: "Loading earlier messages" }));

    const older = createAssistantMessage({ _id: "older" as Id<"cliMessages"> });
    rerender(<ThreadMessageList {...props} showOlderMessagesCut visibleMessages={[older, ...props.visibleMessages]} />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show earlier messages" }));
    expect(screen.getByText("1 earlier message shown")).toBeTruthy();
  });

  // New: the test above never stalls, and its skeleton gives way to the page.
  test("a stalled page is announced and takes focus as Retry; rows arriving later are still counted (OS-3187)", () => {
    const onShowOlderMessages = vi.fn();
    const { props, rerender } = renderList({ showOlderMessagesCut: true, onShowOlderMessages });
    const cut = screen.getByRole("button", { name: "Show earlier messages" });
    cut.focus();
    fireEvent.click(cut);
    rerender(<ThreadMessageList {...props} showOlderMessagesCut showOlderMessagesPlaceholder />);

    rerender(<ThreadMessageList {...props} showOlderMessagesCut showOlderMessagesPlaceholder showOlderMessagesStalled />);
    const retry = screen.getByRole("button", { name: "Earlier messages are taking too long. Retry" });
    expect(document.activeElement).toBe(retry);
    expect(screen.queryByTestId("older-messages-skeleton")).toBeNull();
    expect(screen.getByText("Earlier messages are taking too long to load").getAttribute("aria-live")).toBe("polite");
    fireEvent.click(retry);
    expect(onShowOlderMessages).toHaveBeenCalledTimes(2);

    const older = createAssistantMessage({ _id: "older" as Id<"cliMessages"> });
    rerender(<ThreadMessageList {...props} showOlderMessagesCut visibleMessages={[older, ...props.visibleMessages]} />);
    expect(screen.getByText("1 earlier message shown")).toBeTruthy();
  });

  test("focus moves to the first row when a reveal of loaded rows leaves no cut", () => {
    const { props, rerender } = renderList({ showOlderMessagesCut: true });
    const cut = screen.getByRole("button", { name: "Show earlier messages" });
    cut.focus();
    fireEvent.click(cut);

    rerender(<ThreadMessageList {...props} showOlderMessagesCut={false} />);
    expect(document.activeElement).toBe(document.querySelector("[data-thread-message-row]"));
  });

  test("focus moves to the first row when the last page leaves no cut", () => {
    const { props, rerender } = renderList({ showOlderMessagesCut: true });
    const cut = screen.getByRole("button", { name: "Show earlier messages" });
    cut.focus();
    fireEvent.click(cut);
    rerender(<ThreadMessageList {...props} showOlderMessagesCut showOlderMessagesPlaceholder />);

    rerender(<ThreadMessageList {...props} showOlderMessagesCut={false} />);
    expect(document.activeElement).toBe(document.querySelector("[data-thread-message-row]"));
  });

  test("in a fork prefix, focus moves to the prefix's first row when the last page leaves no cut", () => {
    const { props, rerender } = renderList({ embedded: true, showOlderMessagesCut: true });
    const cut = screen.getByRole("button", { name: "Show earlier messages" });
    cut.focus();
    fireEvent.click(cut);
    rerender(<ThreadMessageList {...props} showOlderMessagesCut showOlderMessagesPlaceholder />);

    rerender(<ThreadMessageList {...props} showOlderMessagesCut={false} />);
    expect(document.activeElement).toBe(document.querySelector("[data-thread-message-row]"));
  });

  test("a turn arriving while the page loads isn't counted as an earlier message", () => {
    const { props, rerender } = renderList({ showOlderMessagesCut: true });
    fireEvent.click(screen.getByRole("button", { name: "Show earlier messages" }));
    rerender(<ThreadMessageList {...props} showOlderMessagesCut showOlderMessagesPlaceholder />);

    const older = createAssistantMessage({ _id: "older" as Id<"cliMessages"> });
    const arrived = createUserMessage({ _id: "arrived" as Id<"cliMessages"> });
    rerender(<ThreadMessageList {...props} showOlderMessagesCut visibleMessages={[older, ...props.visibleMessages, arrived]} />);
    expect(screen.getByText("1 earlier message shown")).toBeTruthy();
  });
});

describe("ThreadMessageList keeps the reader's row in place (OS-2170, OS-3177)", () => {
  // Row tops in content coordinates; the scroller's viewport starts at 0.
  let rowTops: Record<string, [number, number]> = {};
  let scroller: HTMLElement;
  beforeEach(() => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const id = (this as HTMLElement).dataset?.box ?? (this as HTMLElement).dataset?.messageId;
      const box = id ? rowTops[id] : undefined;
      const top = box ? box[0] - scroller.scrollTop : 0;
      const height = box ? box[1] : 0;
      return { top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  function readAway(scrollTop: number) {
    scroller = screen.getByRole("log").firstElementChild as HTMLElement;
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => 5000 });
    scroller.style.overflow = "auto";
    Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => 1000 });
    // A wheel up escapes the stick-to-bottom lock, then the scroll picks the row at the top.
    fireEvent.wheel(scroller, { deltaY: -100 });
    scroller.scrollTop = scrollTop;
    fireEvent.scroll(scroller);
  }

  // "older rows load above" starts scrolled away. Here the reader follows a new reply.
  test("Working stays at the bottom before the first part, then yields to smooth scrolling", () => {
    resizeCallbacks.length = 0;
    const { props, rerender } = renderList({
      visibleMessages: [createUserMessage(), createAssistantMessage({ status: "pending" })],
    });
    scroller = screen.getByRole("log").firstElementChild as HTMLElement;
    let height = 1500;
    Object.defineProperty(scroller, "scrollHeight", { get: () => height });
    Object.defineProperty(scroller, "clientHeight", { get: () => 500 });
    scroller.style.overflow = "auto";
    scroller.scrollTop = 999;

    const streaming = [createUserMessage(), createAssistantMessage({ status: "streaming" })];
    height += 36;
    rerender(<ThreadMessageList {...props} visibleMessages={streaming} />);
    expect(scroller.scrollTop).toBe(1035);

    height += 37;
    resizeCallbacks.forEach((notify) => notify());
    expect(scroller.scrollTop).toBe(1072);

    height += 20;
    rerender(<ThreadMessageList {...props} visibleMessages={streaming}
      renderStateByMessageId={new Map([[ASSISTANT_MESSAGE_ID, createAssistantRenderState()]])} />);
    resizeCallbacks.forEach((notify) => notify());
    expect(scroller.scrollTop).toBe(1072);

    fireEvent.wheel(scroller, { deltaY: -100 });
    scroller.scrollTop = 800;
    rerender(<ThreadMessageList {...props} visibleMessages={streaming} />);
    resizeCallbacks.forEach((notify) => notify());
    expect(scroller.scrollTop).toBe(800);
  });

  test("older rows load above the viewport without moving the row being read; growth below leaves it", () => {
    resizeCallbacks.length = 0;
    rowTops = { [USER_MESSAGE_ID]: [0, 400], [ASSISTANT_MESSAGE_ID]: [400, 600] };
    const { props, rerender } = renderList({ showOlderMessagesCut: true });
    readAway(300);

    fireEvent.click(screen.getByRole("button", { name: "Show earlier messages" }));
    rerender(<ThreadMessageList {...props} showOlderMessagesCut showOlderMessagesPlaceholder />);
    const older = createAssistantMessage({ _id: "older" as Id<"cliMessages"> });
    rerender(<ThreadMessageList {...props} showOlderMessagesCut visibleMessages={[older, ...props.visibleMessages]} />);
    rowTops = { older: [0, 600], [USER_MESSAGE_ID]: [600, 400], [ASSISTANT_MESSAGE_ID]: [1000, 600] };
    resizeCallbacks.forEach((notify) => notify());
    expect(scroller.scrollTop).toBe(900);

    // A streaming reply grows below the reader: nothing moves.
    rowTops = { older: [0, 600], [USER_MESSAGE_ID]: [600, 400], [ASSISTANT_MESSAGE_ID]: [1000, 2000] };
    resizeCallbacks.forEach((notify) => notify());
    expect(scroller.scrollTop).toBe(900);

    // Rows above settle smaller after the page (estimated heights replaced): the view follows its row.
    rowTops = { older: [0, 372], [USER_MESSAGE_ID]: [372, 400], [ASSISTANT_MESSAGE_ID]: [772, 2000] };
    resizeCallbacks.forEach((notify) => notify());
    expect(scroller.scrollTop).toBe(672);
  });

  // A key or find scroll moves scrollTop a frame before its scroll event; a resize in between must not undo it.
  test("a scroll whose event hasn't arrived yet keeps its position when rows change", () => {
    resizeCallbacks.length = 0;
    rowTops = { [USER_MESSAGE_ID]: [0, 400], [ASSISTANT_MESSAGE_ID]: [400, 600] };
    const { props, rerender } = renderList({ showOlderMessagesCut: true });
    readAway(300);

    scroller.scrollTop = 100;
    resizeCallbacks.forEach((notify) => notify());
    expect(scroller.scrollTop).toBe(100);

    // Rows load above in the same frame: only their height is made up.
    const older = createAssistantMessage({ _id: "older" as Id<"cliMessages"> });
    scroller.scrollTop = 50;
    rowTops = { older: [0, 200], [USER_MESSAGE_ID]: [200, 400], [ASSISTANT_MESSAGE_ID]: [600, 600] };
    rerender(<ThreadMessageList {...props} showOlderMessagesCut visibleMessages={[older, ...props.visibleMessages]} />);
    expect(scroller.scrollTop).toBe(250);
  });

  // The combined scroll event is the correction's, so the correction re-picks the row the reader moved to.
  test("a scroll past a row boundary before its event, then a page above, anchors the row scrolled to", () => {
    resizeCallbacks.length = 0;
    rowTops = { [USER_MESSAGE_ID]: [0, 400], [ASSISTANT_MESSAGE_ID]: [400, 600] };
    const { props, rerender } = renderList({ showOlderMessagesCut: true });
    readAway(300);

    scroller.scrollTop = 500;
    const older = createAssistantMessage({ _id: "older" as Id<"cliMessages"> });
    rowTops = { older: [0, 200], [USER_MESSAGE_ID]: [200, 400], [ASSISTANT_MESSAGE_ID]: [600, 600] };
    rerender(<ThreadMessageList {...props} showOlderMessagesCut visibleMessages={[older, ...props.visibleMessages]} />);
    expect(scroller.scrollTop).toBe(700);
    fireEvent.scroll(scroller);

    // The row left behind grows: the row being read now is below it.
    rowTops = { older: [0, 200], [USER_MESSAGE_ID]: [200, 500], [ASSISTANT_MESSAGE_ID]: [700, 600] };
    resizeCallbacks.forEach((notify) => notify());
    expect(scroller.scrollTop).toBe(800);
  });

  // The browser clamps scrollTop when rows above shrink the content below the view: not a reader scroll.
  test("rows above that shrink the content past the view's bottom still keep the reader's row", () => {
    resizeCallbacks.length = 0;
    rowTops = { older: [0, 1600], [USER_MESSAGE_ID]: [1600, 400], [ASSISTANT_MESSAGE_ID]: [2000, 1000] };
    renderList({ showOlderMessagesCut: true });
    readAway(1700);

    // Settled from 1,600 to 400 px: the content is 1,800 px tall, so the browser clamps scrollTop to 800.
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => 1800 });
    rowTops = { older: [0, 400], [USER_MESSAGE_ID]: [400, 400], [ASSISTANT_MESSAGE_ID]: [800, 1000] };
    scroller.scrollTop = 800;
    resizeCallbacks.forEach((notify) => notify());

    expect(scroller.scrollTop).toBe(500);
  });

  // The case above corrects once; here the revealed row straddles the top after it, then settles.
  test("a revealed row that settles smaller after the correction doesn't move the row being read", () => {
    resizeCallbacks.length = 0;
    rowTops = { [USER_MESSAGE_ID]: [44, 400], [ASSISTANT_MESSAGE_ID]: [476, 600] };
    const { props, rerender } = renderList({ showOlderMessagesCut: true });
    readAway(0);

    const older = createAssistantMessage({ _id: "older" as Id<"cliMessages"> });
    // Mounted at its 240 px `content-visibility` placeholder.
    rowTops = { older: [44, 240], [USER_MESSAGE_ID]: [316, 400], [ASSISTANT_MESSAGE_ID]: [748, 600] };
    rerender(<ThreadMessageList {...props} showOlderMessagesCut visibleMessages={[older, ...props.visibleMessages]} />);
    expect(scroller.scrollTop).toBe(272);

    rowTops = { older: [44, 84], [USER_MESSAGE_ID]: [160, 400], [ASSISTANT_MESSAGE_ID]: [592, 600] };
    resizeCallbacks.forEach((notify) => notify());

    expect(scroller.scrollTop).toBe(116);
  });

  test("inside an open tool group, the tool row being read stays put when a tool above it settles", () => {
    resizeCallbacks.length = 0;
    rowTops = { reply: [0, 1000], r1: [0, 100], group: [100, 900], g1: [150, 150], g2: [300, 200], g3: [500, 500], [USER_MESSAGE_ID]: [1000, 400], [ASSISTANT_MESSAGE_ID]: [1400, 600] };
    const { props, rerender } = renderList({
      transcriptHeader: (
        <div data-thread-message-row data-box="reply">
          <div data-offscreen-row data-box="r1" />
          <div data-offscreen-row data-box="group">
            <div data-offscreen-row data-box="g1" />
            <div data-offscreen-row data-box="g2" />
            <div data-offscreen-row data-box="g3" />
          </div>
        </div>
      ),
    });
    readAway(350);

    // g1 above the viewport settles 12 px smaller; the group's own top stays where it was.
    rowTops = { ...rowTops, group: [100, 888], g1: [150, 138], g2: [288, 200], g3: [488, 500] };
    resizeCallbacks.forEach((notify) => notify());

    expect(scroller.scrollTop).toBe(338);

    // Collapsing the group from its header removes the tool being read: the group holds the view.
    rowTops = { ...rowTops, reply: [0, 150], group: [100, 50], [USER_MESSAGE_ID]: [150, 400], [ASSISTANT_MESSAGE_ID]: [550, 600] };
    rerender(
      <ThreadMessageList
        {...props}
        transcriptHeader={
          <div data-thread-message-row data-box="reply">
            <div data-offscreen-row data-box="r1" />
            <div data-offscreen-row data-box="group" />
          </div>
        }
      />
    );
    resizeCallbacks.forEach((notify) => notify());
    expect(scroller.scrollTop).toBe(338);
  });

  test("with a reply's header at the viewport top, its first row on screen stays put when earlier rows load", () => {
    resizeCallbacks.length = 0;
    rowTops = { reply: [0, 2000], r1: [100, 300], r2: [400, 400], [USER_MESSAGE_ID]: [2000, 400], [ASSISTANT_MESSAGE_ID]: [2400, 600] };
    const replyRows = (first: ReactNode) => (
      <div data-thread-message-row data-box="reply">
        <div>
          {first}
          <div data-offscreen-row data-box="r1" />
          <div data-offscreen-row data-box="r2" />
        </div>
      </div>
    );
    const { props, rerender } = renderList({ transcriptHeader: replyRows(null) });
    readAway(50);

    rowTops = { ...rowTops, reply: [0, 2500], r0: [100, 500], r1: [600, 300], r2: [900, 400] };
    rerender(<ThreadMessageList {...props} transcriptHeader={replyRows(<div data-offscreen-row data-box="r0" />)} />);
    resizeCallbacks.forEach((notify) => notify());

    expect(scroller.scrollTop).toBe(550);
  });

  test("when the row being read leaves the envelope window, the rows below it stay put", () => {
    resizeCallbacks.length = 0;
    const older = createAssistantMessage({ _id: "older" as Id<"cliMessages"> });
    rowTops = { older: [0, 600], [USER_MESSAGE_ID]: [600, 400], [ASSISTANT_MESSAGE_ID]: [1000, 600] };
    const { props, rerender } = renderList({ visibleMessages: [older, createUserMessage(), createAssistantMessage()] });
    readAway(800);

    // The row being read grows below the reading point first: the next row moves down 20 px.
    rowTops = { older: [0, 600], [USER_MESSAGE_ID]: [600, 420], [ASSISTANT_MESSAGE_ID]: [1020, 600] };
    resizeCallbacks.forEach((notify) => notify());

    rowTops = { older: [0, 600], [ASSISTANT_MESSAGE_ID]: [600, 600] };
    rerender(<ThreadMessageList {...props} visibleMessages={[older, createAssistantMessage()]} />);
    resizeCallbacks.forEach((notify) => notify());

    expect(scroller.scrollTop).toBe(380);
  });

  test("a row leaving above and one joining below in the same commit keep the reader's row in place", () => {
    resizeCallbacks.length = 0;
    const older = createAssistantMessage({ _id: "older" as Id<"cliMessages"> });
    const newer = createUserMessage({ _id: "newer" as Id<"cliMessages"> });
    rowTops = { older: [0, 400], [USER_MESSAGE_ID]: [400, 400], [ASSISTANT_MESSAGE_ID]: [800, 600] };
    const { props, rerender } = renderList({ visibleMessages: [older, createUserMessage(), createAssistantMessage()] });
    readAway(500);

    // The content keeps its height, so no resize is reported.
    rowTops = { [USER_MESSAGE_ID]: [0, 400], [ASSISTANT_MESSAGE_ID]: [400, 600], newer: [1000, 400] };
    rerender(<ThreadMessageList {...props} visibleMessages={[createUserMessage(), createAssistantMessage(), newer]} />);

    expect(scroller.scrollTop).toBe(100);
  });

  test("after a jump into an empty far reply, its rows anchor the view once they render", () => {
    resizeCallbacks.length = 0;
    rowTops = { reply: [0, 2500], [USER_MESSAGE_ID]: [2500, 400], [ASSISTANT_MESSAGE_ID]: [2900, 600] };
    const header = (rows: ReactNode) => <div data-thread-message-row data-box="reply"><div>{rows}</div></div>;
    const { props, rerender } = renderList({ transcriptHeader: header(null), farRowHeights: new Map([["far", 1]]) });
    readAway(950);

    // The reader pass renders the reply's rows; only the far map changes in the list.
    rowTops = { ...rowTops, r1: [0, 900], r2: [900, 1600] };
    const rows = (
      <>
        <div data-offscreen-row data-box="r1" />
        <div data-offscreen-row data-box="r2" />
      </>
    );
    rerender(<ThreadMessageList {...props} transcriptHeader={header(rows)} farRowHeights={new Map()} />);
    rowTops = { ...rowTops, r1: [0, 888], r2: [888, 1600] };
    resizeCallbacks.forEach((notify) => notify());

    expect(scroller.scrollTop).toBe(938);
  });

  test("a far row renders as an empty row at its height and keeps its element", () => {
    const { props, rerender } = renderList({
      renderStateByMessageId: new Map([[ASSISTANT_MESSAGE_ID, createAssistantRenderState()]]),
      farRowHeights: new Map([[ASSISTANT_MESSAGE_ID, 480]]),
    });
    const row = document.querySelector(`[data-message-id="${ASSISTANT_MESSAGE_ID}"]`) as HTMLElement;
    expect(row.childElementCount).toBe(0);
    expect(row.style.height).toBe("480px");
    expect(screen.queryByTestId("assistant-message")).toBeNull();

    rerender(<ThreadMessageList {...props} farRowHeights={new Map()} />);

    expect(document.querySelector(`[data-message-id="${ASSISTANT_MESSAGE_ID}"]`)).toBe(row);
    expect(row.style.height).toBe("");
    expect(screen.getByTestId("assistant-message")).toBeTruthy();
    // Skipped offscreen, it keeps that height instead of the 240 px placeholder, so rows above the reader don't jump.
    expect(row.style.containIntrinsicSize).toBe("auto 480px");

    // Out of the shown rows, its height is dropped.
    rerender(<ThreadMessageList {...props} farRowHeights={new Map()} visibleMessages={[createUserMessage()]} />);
    rerender(<ThreadMessageList {...props} farRowHeights={new Map()} />);
    const back = document.querySelector(`[data-message-id="${ASSISTANT_MESSAGE_ID}"]`) as HTMLElement;
    expect(back.style.containIntrinsicSize).toBe("240px");
  });
});
