/**
 * @vitest-environment jsdom
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { useEffect, type ComponentProps, type ReactNode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { toast } from "sonner";
import type { ThreadComposer, ThreadComposerControllerApi } from "../thread-composer";
import { ThreadDraftProvider } from "../thread-draft-provider";
import type { ThreadMessageList } from "./thread-message-list";
import { InlineForkThread, ThreadView, type ThreadViewProps } from "./thread-view";

const { listProps, composerProps, composerMounts, forksProps, state } = vi.hoisted(() => ({
  listProps: vi.fn(), composerProps: vi.fn(), composerMounts: vi.fn(), forksProps: vi.fn(), state: { fork: {} as unknown, forkMessages: {} as unknown, profile: {} },
}));
vi.mock("@/lib/threads/hooks/use-cli-thread", () => ({ useCliThread: () => state.fork }));
vi.mock("@/lib/threads/hooks/use-cli-messages", () => ({ useCliMessages: () => state.forkMessages }));
vi.mock("../inline-forks", () => ({ InlineForksProvider: (props: { children: ReactNode }) => { forksProps(props); return props.children; } }));
vi.mock("convex/react", () => ({ useQuery: () => undefined, useMutation: () => vi.fn(), useConvex: () => ({ query: vi.fn() }) }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/o/org/ABC/threads/fork_1",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("./thread-message-list", () => ({
  ThreadMessageList: (props: unknown) => { listProps(props); return null; },
  LoadingMessagesPlaceholder: () => null,
}));
vi.mock("../thread-composer", () => ({ ThreadComposer: (props: unknown) => { composerProps(props); useEffect(() => composerMounts(), []); return null; } }));
const queueProps = vi.hoisted(() => vi.fn());
vi.mock("../message-queue", async (importOriginal) => {
  const { MessageQueue } = await importOriginal<typeof import("../message-queue")>();
  return { MessageQueue: (props: ComponentProps<typeof MessageQueue>) => { queueProps(props); return <MessageQueue {...props} />; } };
});
vi.mock("./use-thread-profile-clis", () => ({ useThreadProfileClis: () => state.profile }));
vi.mock("../interaction-request-cards", () => ({ InteractionRequestCards: () => <div data-testid="requests" /> }));
vi.mock("@/components/blocks/workflows/workflow-wait-card", () => ({ WorkflowWaitCard: () => <div data-testid="workflow" /> }));

const envelope = (id: string, role: "user" | "assistant", runId: string, createdAt: number) => ({ _id: id, role, runId, createdAt, status: "completed", processedAt: createdAt });
const copied = [envelope("ask", "user", "run-copied", 1), envelope("reply", "assistant", "run-copied", 2)];
const own = [envelope("q1", "user", "run-1", 3), envelope("a1", "assistant", "run-1", 4), envelope("q2", "user", "run-2", 5), envelope("a2", "assistant", "run-2", 6)];

/** `loaded` are the messages whose chunks have been read. */
function renderInline(loaded: typeof own, overrides: Record<string, unknown> = {}, inline = true, chatOverrides: Record<string, unknown> = {}) {
  const all = [...new Set([...copied, ...own, ...loaded])];
  const loadOlderChunks = vi.fn();
  const cliMessages = {
    envelopes: all, envelopesById: new Map(all.map((row) => [row._id, row])), visibleMessageIds: loaded.map((row) => row._id),
    renderStateByMessageId: new Map(loaded.map((row) => [row._id, { parts: [] }])), assistantRenderById: new Map(), userTextById: new Map(),
    loadedChunkCount: loaded.length, isLoading: false, hasOlderChunks: true, hasOlderEnvelopes: false, isLoadingOlderChunks: false,
    getSteeredUserMessage: vi.fn(), loadOlderChunks, releaseHistory: vi.fn(), latestContextWindow: null, latestUsageLimits: [],
    ...overrides,
  };
  const chat = {
    _id: "fork_1", projectId: "project_1", profileId: "profile_1", pathId: "repo", cliType: "claude-code", status: "completed", title: "Why?", inlineForkOf: "thread_1",
    forkedFrom: { threadId: "thread_1", runId: "run-copied", copiesInFlight: 1, runStart: { messageId: "ask", createdAt: 1 }, reply: { messageId: "reply", createdAt: 2 }, continuationId: "s" },
    ...chatOverrides,
  };
  render(
    <ThreadDraftProvider storageKey="thread-view-test">
      <ThreadView {...({ inline: inline ? "card" : undefined, chat, cliMessages, organizationSlug: "org", projectAlias: "ABC" } as unknown as ThreadViewProps)} />
    </ThreadDraftProvider>
  );
  return { chat, cliMessages, loadOlderChunks, list: listProps.mock.lastCall![0] as ComponentProps<typeof ThreadMessageList> };
}

describe("ThreadView inline (docs/specs/cli-thread-fork.md#inline-forks)", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    state.profile = {};
  });

  test("opens on the latest question and answer, and its composer never waits for the copy", () => {
    const { list, loadOlderChunks } = renderInline(own);
    expect(list.visibleMessages.map((row) => row._id)).toEqual(["q2", "a2"]);
    expect(list).toMatchObject({ embedded: true, showOlderMessagesCut: true });
    expect(list.transcriptHeader).toBeUndefined();
    expect(loadOlderChunks).not.toHaveBeenCalled();
    expect(composerProps.mock.lastCall![0] as ComponentProps<typeof ThreadComposer>).toMatchObject({ textareaPlaceholder: "Reply in this fork…", textareaDisabled: false });
  });

  // The card's test above has no scroller, pager or banner of its own to check.
  test("in the Side chats panel it scrolls and pages like a thread, still without the copied run", () => {
    const { chat, cliMessages } = renderInline([copied[1]!, ...own]);
    cleanup();
    state.fork = { thread: chat, isLoading: false };
    state.forkMessages = cliMessages;
    state.profile = { activeProfile: { isOnline: false, availableClis: [], paths: [] } };
    render(<ThreadDraftProvider storageKey="thread-view-test"><InlineForkThread forkId={"fork_1" as never} inline="panel" hostPathId="repo" organizationSlug="org" projectAlias="ABC" /></ThreadDraftProvider>);
    const list = listProps.mock.lastCall![0] as ComponentProps<typeof ThreadMessageList>;
    expect(list.visibleMessages.map((row) => row._id)).toEqual(["q1", "a1", "q2", "a2"]);
    expect(list).toMatchObject({ embedded: false, showOlderMessagesCut: false });
    expect(list.transcriptHeader).toBeUndefined();
    expect(screen.getByText(/^CLI offline/)).toBeTruthy();
    expect(composerProps.mock.lastCall![0]).toMatchObject({ textareaPlaceholder: "Reply in this fork…", textareaDisabled: false });
  });

  test("what comes and goes on its own is above the requests, so it never moves their buttons", () => {
    state.profile = { activeProfile: { isOnline: false, availableClis: [], paths: [] } };
    renderInline(own, {}, false, { workflowRunId: "run_1" });
    const requests = screen.getByTestId("requests");
    for (const item of [screen.getByText(/^CLI offline/), screen.getByTestId("workflow")]) expect(item.compareDocumentPosition(requests)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  test("a failed run stays the latest message while the queue behind it is held, so its card shows (OS-3288)", () => {
    const failed = { ...own[3]!, status: "failed" };
    const queued = { ...envelope("q3", "user", "", 7), processedAt: undefined as unknown as number };
    const held = { status: "failed", queueHeldAt: 8, hasPendingUserMessages: true, processingState: "idle" };
    expect(renderInline([...own.slice(0, 3), failed, queued], {}, false, held).list.latestThreadMessageId).toBe("a2");
  });

  test("a queued message that ran after a later continuation shows below it; one still waiting stays in the strip (OS-3288)", () => {
    const resumed = { ...envelope("continue", "user", "run-3", 8), queueFirst: true };
    const resumedReply = envelope("a3", "assistant", "run-3", 9);
    // Queued before the continuation was sent.
    const queued = envelope("q4", "user", "run-4", 7);
    const waiting = { ...queued, runId: undefined as unknown as string, processedAt: undefined as unknown as number };
    const pending = { ...resumed, runId: undefined as unknown as string, processedAt: undefined as unknown as number };
    const userTextById = new Map([["q4", "then lint"], ["continue", "continue"]]);
    const rows = (...added: typeof own) => renderInline([...own, ...added], { userTextById }).list.visibleMessages.map((row) => row._id).slice(-3);

    // The list skips what the strip shows.
    expect(rows(waiting, pending)).toEqual(["a2", "q4", "continue"]);
    const strip = screen.getByRole("list", { name: "Queued and scheduled messages" });
    expect(strip.textContent).toContain("then lint");
    expect(strip.textContent).not.toContain("continue");
    cleanup();
    // Between the two runs it is an ordinary bubble, still last. An Inline fork opens on two rows.
    expect(rows(waiting, resumed, resumedReply)).toEqual(["a3", "q4"]);
    expect(rows(queued, resumed, resumedReply, envelope("a4", "assistant", "run-4", 10))).toEqual(["q4", "a4"]);
  });

  test("never shows the copied run, and stops paging where it starts", () => {
    const { list, loadOlderChunks } = renderInline([copied[1]!, ...own.slice(0, 2)]);
    expect(list.visibleMessages.map((row) => row._id)).toEqual(["q1", "a1"]);
    expect(list.showOlderMessagesCut).toBe(false);
    expect(loadOlderChunks).not.toHaveBeenCalled();
  });

  test("reads on when the first page holds only part of the answer", () => {
    expect(renderInline(own.slice(3)).loadOlderChunks).toHaveBeenCalled();
    // A steer renders inside its answer, so it is not the question.
    const steer = { ...envelope("steer", "user", "run-2", 7), steeredAt: 7 };
    expect(renderInline([own[3]!, steer]).loadOlderChunks).toHaveBeenCalled();
  });

  test("a fork opened while a message is on its way shows its messages, and unlocks its composer from the draft that is left", () => {
    const { chat, cliMessages } = renderInline(own, {}, false);
    const { renderFork } = forksProps.mock.lastCall![0] as { renderFork: (forkId: string, wrapSubmit: undefined, isSending: boolean) => ReactNode };
    state.fork = { thread: chat, isLoading: false };
    state.forkMessages = cliMessages;
    const page = (isSending: boolean) => <ThreadDraftProvider storageKey="thread-view-test">{renderFork("fork_1", undefined, isSending)}</ThreadDraftProvider>;
    composerMounts.mockClear();
    const { rerender } = render(page(true));
    expect((listProps.mock.lastCall![0] as ComponentProps<typeof ThreadMessageList>).visibleMessages.map((row) => row._id)).toEqual(["q2", "a2"]);
    expect(composerProps.mock.lastCall![0]).toMatchObject({ textareaDisabled: true, submitDisabled: true, isSubmitting: true, autoFocus: false });

    rerender(page(false));
    expect(composerProps.mock.lastCall![0]).toMatchObject({ textareaDisabled: false, submitDisabled: false, isSubmitting: false });
    // Its editor and its attachments read the draft on mount only.
    expect(composerMounts).toHaveBeenCalledTimes(2);
  });

  test.each([{ typesMeanwhile: false }, { typesMeanwhile: true }])("a new fork takes the focus once loaded, unless another editor has it ($typesMeanwhile)", ({ typesMeanwhile }) => {
    const { chat, cliMessages } = renderInline(own, {}, false);
    const { renderFork } = forksProps.mock.lastCall![0] as { renderFork: (forkId: string) => ReactNode };
    composerProps.mockClear();
    const page = () => <ThreadDraftProvider storageKey="thread-view-test"><input aria-label="Main composer" />{renderFork("fork_1")}</ThreadDraftProvider>;
    state.fork = { thread: undefined, isLoading: true };
    const { rerender } = render(page());
    expect(composerProps).not.toHaveBeenCalled();
    if (typesMeanwhile) screen.getByLabelText("Main composer").focus();

    state.fork = { thread: chat, isLoading: false };
    state.forkMessages = cliMessages;
    rerender(page());
    expect((composerProps.mock.lastCall![0] as ComponentProps<typeof ThreadComposer>).autoFocus).toBe(!typesMeanwhile);
  });
});

describe("editing a queued message (docs/specs/cli-steering.md)", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });
  const issue = { owner: "contoso", name: "convoy", number: 412, ref: "contoso/convoy#412" };
  const pullRequest = { ...issue, number: 482, ref: "contoso/convoy#482" };
  const task = { _id: "task_1", refId: "WEB-1", name: "Task" };
  const queued = { ...envelope("q3", "user", "", 7), processedAt: undefined, runId: undefined, task, pullRequest, issue };

  async function editQueued(attached: Record<string, unknown>) {
    const removeQueuedMessage = vi.fn(async () => ({ text: "hello", attachments: [], artifacts: [] }));
    renderInline([...own, queued] as unknown as typeof own, { removeQueuedMessage }, false, { inlineForkOf: undefined, forkedFrom: undefined, processingState: "streaming", status: "active" });
    const controller = { getInput: () => "", setInput: vi.fn(), getAttached: () => ({ task: null, pullRequest: null, issue: null, artifacts: [], ...attached }), addAttached: vi.fn(), addFileParts: vi.fn() };
    composerProps.mock.lastCall![0].controllerRef.current = controller as unknown as ThreadComposerControllerApi;
    await act(async () => { await queueProps.mock.lastCall![0].onEdit("q3"); });
    return { removeQueuedMessage, controller };
  }

  test("restores its task, pull request and issue", async () => {
    const { controller } = await editQueued({});
    expect(controller.setInput).toHaveBeenCalledWith("hello");
    expect(controller.addAttached).toHaveBeenCalledWith({ task, pullRequest, issue, artifacts: [] });
  });

  test.each([
    ["task", { task: { ...task, _id: "task_2", refId: "WEB-2" } }],
    ["pull request", { pullRequest: { ...pullRequest, ref: "contoso/convoy#1" } }],
    ["issue", { issue: { ...issue, ref: "contoso/convoy#2" } }],
  ])("keeps the message queued when the composer holds another %s", async (label, attached) => {
    const error = vi.spyOn(toast, "error");
    const { removeQueuedMessage } = await editQueued(attached);
    expect(removeQueuedMessage).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining(label));
  });
});
