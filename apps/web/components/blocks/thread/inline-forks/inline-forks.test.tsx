/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { useState, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import type { ThreadComposer } from "../thread-composer";
import { buildThreadDraftKey, ThreadDraftProvider, useThreadDraft } from "../thread-draft-provider";
import { InlineForkButton, InlineForkSlot, InlineForksProvider, SideChatsPanel } from ".";
import type { InlineFork } from "./inline-forks-provider";

const { scroll, forkInline, sendFollowUp, toastError, state } = vi.hoisted(() => ({
  scroll: { isAtBottom: false, scrollTop: 0, calculatedTargetScrollTop: 0 },
  sendFollowUp: vi.fn(),
  forkInline: vi.fn(),
  toastError: vi.fn(),
  state: { forks: undefined as unknown },
}));
vi.mock("convex/react", () => ({ useQuery: () => state.forks, useMutation: () => forkInline }));
vi.mock("sonner", () => ({ toast: { error: toastError } }));
vi.mock("use-stick-to-bottom", () => ({ useStickToBottomContext: () => ({ stopScroll: vi.fn(), state: scroll }) }));
vi.mock("@/lib/threads/hooks/use-thread-message-attachment-upload", () => ({
  useThreadMessageAttachmentUpload: () => ({
    syncFileParts: vi.fn(),
    prepareAttachmentsForSubmit: async () => [],
    clearAfterSubmit: vi.fn(),
    pendingAttachments: [],
    draftFileParts: [],
    imageAnnotations: null,
  }),
}));
vi.mock("../thread-composer", () => ({
  ThreadComposer: ({ initialInput, onInputChange, onSubmit, textareaPlaceholder, textareaDisabled, autoFocus }: ComponentProps<typeof ThreadComposer>) => (
    <form
      data-autofocus={autoFocus}
      onSubmit={(event) => {
        event.preventDefault();
        void Promise.resolve(onSubmit({ text: new FormData(event.currentTarget).get("text") as string } as Parameters<typeof onSubmit>[0])).catch(() => {});
      }}
    >
      <input name="text" disabled={textareaDisabled} placeholder={textareaPlaceholder} defaultValue={initialInput} onChange={(event) => onInputChange?.(event.target.value)} />
      <button type="submit">Send</button>
    </form>
  ),
}));

const threadId = "thread_1" as Id<"cliThreads">;
const composerProps = { projectId: "project_1" as Id<"projects">, selectorsProps: { mode: "act", cliModel: "sonnet" } } as ComponentProps<typeof InlineForkSlot>["composerProps"];

function fork(replyId: string, overrides: Partial<InlineFork> = {}): InlineFork {
  return { threadId: `fork_${replyId}` as Id<"cliThreads">, replyId: replyId as Id<"cliMessages">, title: `Question on ${replyId}`, createdAt: Date.now() - 3 * 3600_000, isWorking: false, hasUnread: false, ...overrides };
}

/** An open fork: like `ThreadView`, a send clears its draft. */
function Fork({ forkId, isSending, wrapSubmit }: { forkId: string; isSending: boolean; wrapSubmit: (submit: () => Promise<void>) => () => Promise<void> }) {
  const { draft, setDraft } = useThreadDraft(buildThreadDraftKey(forkId));
  const send = wrapSubmit(async () => {
    await sendFollowUp();
    setDraft({ text: "" });
  });
  return (
    <>
      <p>Messages of {forkId}</p>
      <input key={String(isSending)} aria-label="Fork composer" disabled={isSending} defaultValue={draft?.text} onChange={(event) => setDraft({ text: event.target.value })} />
      <button onClick={() => void send().catch(() => {})}>Send follow-up</button>
    </>
  );
}

/** `isShown` is false while another tab of the workspace is: drafts live above the tabs. */
function Transcript({ canCreate = true, isShown = true }: { canCreate?: boolean; isShown?: boolean }) {
  return (
    <ThreadDraftProvider storageKey="inline-forks-test">
      <input aria-label="Main composer" />
      {isShown ? <InlineForksProvider threadId={threadId} canCreate={canCreate} renderFork={(forkId, wrapSubmit, isSending) => <Fork forkId={forkId} isSending={isSending} wrapSubmit={wrapSubmit as never} />}>
        {["reply_1", "reply_2"].map((replyId) => (
          <div key={replyId} data-testid={replyId}>
            <InlineForkButton threadId={threadId} replyId={replyId} />
            <InlineForkSlot threadId={threadId} replyId={replyId as Id<"cliMessages">} composerProps={canCreate ? composerProps : undefined} />
          </div>
        ))}
        {/* A reply the fork itself renders, or one of an ancestor. */}
        <InlineForkButton threadId={"thread_2" as Id<"cliThreads">} replyId="foreign" />
      </InlineForksProvider> : null}
    </ThreadDraftProvider>
  );
}

/** The transcript with the sidebar's panel beside it. Only reply_1 is loaded; reply_2's row is further up. */
function Workspace({ readOnly = false }: { readOnly?: boolean }) {
  const [panelReplyId, setPanelReplyId] = useState<string | null>(null);
  const renderFork: ComponentProps<typeof SideChatsPanel>["renderFork"] = (forkId, wrapSubmit, isSending) => <Fork forkId={forkId} isSending={isSending} wrapSubmit={wrapSubmit as never} />;
  return (
    <ThreadDraftProvider storageKey="inline-forks-test">
      <main>
        <InlineForksProvider threadId={threadId} canCreate={!readOnly} renderFork={renderFork} panelReplyId={panelReplyId} onLeavePanel={() => setPanelReplyId(null)}>
          <InlineForkSlot threadId={threadId} replyId={"reply_1" as Id<"cliMessages">} composerProps={composerProps} />
        </InlineForksProvider>
      </main>
      <aside>
        <SideChatsPanel forks={state.forks as InlineFork[] | undefined} openReplyId={panelReplyId} onOpenReplyIdChange={setPanelReplyId} readOnly={readOnly} renderFork={renderFork} />
      </aside>
    </ThreadDraftProvider>
  );
}

const placeholder = "Reply in this fork…";
const typeDraft = (text: string) => fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value: text } });
const draftText = () => (screen.getByPlaceholderText(placeholder) as HTMLInputElement).value;
const marker = (replyId: string) => screen.getByRole("button", { name: new RegExp(`Question on ${replyId}`) });

describe("Inline forks (docs/specs/cli-thread-fork.md#inline-forks)", () => {
  beforeEach(() => {
    localStorage.clear();
    state.forks = [];
    forkInline.mockReset();
    toastError.mockReset();
  });
  afterEach(cleanup);

  test("a draft creates nothing until it is sent, and survives collapsing", async () => {
    render(<Transcript />);
    expect(screen.getAllByRole("button", { name: "Side chat" })).toHaveLength(2);

    fireEvent.click(screen.getAllByRole("button", { name: "Side chat" })[0]!);
    typeDraft("Why?");
    fireEvent.click(screen.getByRole("button", { name: "New fork" }));
    expect(screen.queryByPlaceholderText(placeholder)).toBeNull();
    expect(forkInline).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Resume draft" }));
    expect(draftText()).toBe("Why?");
    forkInline.mockResolvedValue("fork_reply_1");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(forkInline).toHaveBeenCalledWith(expect.objectContaining({ messageId: "reply_1", content: "Why?", cliMode: "act", cliModel: "sonnet" })));
  });

  test("a failed first send keeps the draft and says why", async () => {
    render(<Transcript />);
    fireEvent.click(screen.getAllByRole("button", { name: "Side chat" })[0]!);
    typeDraft("Why?");
    forkInline.mockRejectedValue(new ConvexError("This reply already has an inline fork"));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("This reply already has an inline fork"));
    fireEvent.click(screen.getByRole("button", { name: "New fork" }));
    expect(screen.getByRole("button", { name: "Resume draft" })).toBeTruthy();
  });

  test("shows one fork at a time and loads messages only for the open one", () => {
    state.forks = [fork("reply_1"), fork("reply_2")];
    render(<Transcript />);
    expect(screen.queryByRole("button", { name: "Side chat" })).toBeNull();
    expect(screen.queryByText(/^Messages of/)).toBeNull();

    fireEvent.click(marker("reply_1"));
    fireEvent.click(marker("reply_2"));
    expect(screen.getByText("Messages of fork_reply_2")).toBeTruthy();
    expect(marker("reply_1").getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(marker("reply_2"));
    expect(screen.queryByText(/^Messages of/)).toBeNull();
  });

  // "shows one fork at a time" doesn't simulate the card resizing outside the viewport.
  test("growth above the main thread's live end keeps it still until the reader scrolls away", () => {
    let resize!: (height: number) => void;
    let leave!: () => void;
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: ResizeObserverCallback) {
        resize = (height) => callback([{ contentRect: { height } } as ResizeObserverEntry], this);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    vi.stubGlobal("IntersectionObserver", class {
      constructor(callback: IntersectionObserverCallback) {
        leave = () => callback([{ isIntersecting: false } as IntersectionObserverEntry], this as never);
      }
      observe() {}
      disconnect() {}
    });
    const original = Element.prototype.scrollIntoView;
    const reveal = vi.fn();
    Element.prototype.scrollIntoView = reveal;
    try {
      state.forks = [fork("reply_1", { isWorking: true })];
      render(<Transcript />);
      fireEvent.click(marker("reply_1"));
      resize(200);
      leave();
      reveal.mockClear();

      // The side chat adds 60px while the main reply adds 20px of its own.
      Object.assign(scroll, { isAtBottom: true, scrollTop: 1000, calculatedTargetScrollTop: 1080 });
      resize(260);
      expect(scroll.scrollTop).toBe(1060);
      scroll.isAtBottom = false;
      resize(280);
      expect(scroll.scrollTop).toBe(1060);
      expect(reveal).not.toHaveBeenCalled();
    } finally {
      Element.prototype.scrollIntoView = original;
      vi.unstubAllGlobals();
    }
  });

  test("the collapsed marker shows activity and an unread answer", () => {
    state.forks = [fork("reply_1", { isWorking: true }), fork("reply_2", { hasUnread: true })];
    render(<Transcript />);
    expect(marker("reply_1").textContent).toContain("Working");
    expect(marker("reply_2").textContent).toContain("Unread");
  });

  test.each([
    { outcome: "resolve", away: "collapsed" },
    { outcome: "reject", away: "collapsed" },
    { outcome: "resolve", away: "in another tab" },
    { outcome: "reject", away: "in another tab" },
  ])("a card reopened while its send is pending shows the fork with its composer locked ($away, $outcome)", async ({ outcome, away }) => {
    state.forks = [fork("reply_1")];
    const { rerender } = render(<Transcript />);
    fireEvent.click(marker("reply_1"));
    fireEvent.change(screen.getByLabelText("Fork composer"), { target: { value: "Follow-up" } });
    const send = Promise.withResolvers<void>();
    sendFollowUp.mockReturnValue(send.promise);
    fireEvent.click(screen.getByRole("button", { name: "Send follow-up" }));
    expect(screen.getByLabelText("Fork composer")).toBeTruthy();

    if (away === "collapsed") fireEvent.click(marker("reply_1"));
    else {
      rerender(<Transcript isShown={false} />);
      rerender(<Transcript />);
    }
    fireEvent.click(marker("reply_1"));
    // The text can't be sent twice, and nothing typed meanwhile can be lost.
    expect(screen.getByText("Messages of fork_reply_1")).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>("Fork composer")).toMatchObject({ disabled: true, value: "Follow-up" });
    await act(async () => (outcome === "reject" ? send.reject(new Error("offline")) : send.resolve()));
    expect(screen.getByLabelText<HTMLInputElement>("Fork composer")).toMatchObject({ disabled: false, value: outcome === "reject" ? "Follow-up" : "" });
  });

  test("a first send that fails after its card was reopened leaves the focus in the main composer", async () => {
    render(<Transcript />);
    fireEvent.click(screen.getAllByRole("button", { name: "Side chat" })[0]!);
    typeDraft("Mine");
    const send = Promise.withResolvers<string>();
    forkInline.mockReturnValue(send.promise);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(forkInline).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "New fork" }));
    fireEvent.click(screen.getByRole("button", { name: "Resume draft" }));

    expect(screen.getByPlaceholderText<HTMLInputElement>(placeholder)).toMatchObject({ disabled: true, value: "Mine" });
    screen.getByLabelText("Main composer").focus();
    await act(async () => send.reject(new Error("offline")));
    expect(draftText()).toBe("Mine");
    expect(document.querySelector("form")!.dataset.autofocus).toBe("false");
  });

  test("a first send that loses to another tab ends in the fork's composer with its text", async () => {
    const { rerender } = render(<Transcript />);
    fireEvent.click(screen.getAllByRole("button", { name: "Side chat" })[0]!);
    expect(document.querySelector("form")!.dataset.autofocus).toBe("true");
    typeDraft("Mine");
    const send = Promise.withResolvers<string>();
    forkInline.mockReturnValue(send.promise);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(forkInline).toHaveBeenCalled());
    // Refocusing after the send is the composer's own call; autofocus would take it from the main one.
    expect(document.querySelector("form")!.dataset.autofocus).toBe("false");

    state.forks = [fork("reply_1")];
    rerender(<Transcript />);
    await act(async () => send.reject(new ConvexError("This reply already has an inline fork")));
    expect((screen.getByLabelText("Fork composer") as HTMLInputElement).value).toBe("Mine");
  });

  test("a draft moves into the fork another tab created", () => {
    const { rerender } = render(<Transcript />);
    fireEvent.click(screen.getAllByRole("button", { name: "Side chat" })[0]!);
    typeDraft("Unsent");

    act(() => {
      state.forks = [fork("reply_1")];
      rerender(<Transcript />);
    });
    expect(screen.getByText("Messages of fork_reply_1")).toBeTruthy();
    fireEvent.click(marker("reply_1"));
    expect(marker("reply_1").textContent).toContain("Draft");
  });

  test("a read-only viewer opens forks but creates none", () => {
    state.forks = [fork("reply_1")];
    render(<Transcript canCreate={false} />);
    expect(screen.queryByRole("button", { name: "Side chat" })).toBeNull();
    fireEvent.click(marker("reply_1"));
    expect(screen.getByText("Messages of fork_reply_1")).toBeTruthy();
  });
});

// The tests above have no panel; these put one beside the transcript.
describe("Side chats panel (docs/specs/cli-thread-fork.md#the-side-chats-panel)", () => {
  const panel = () => within(screen.getByRole("complementary"));
  const transcript = () => within(screen.getByRole("main"));
  const row = (replyId: string) => panel().getByRole("button", { name: new RegExp(`Question on ${replyId}`) });
  const back = () => panel().getByRole("button", { name: "Back to side chats" });

  beforeEach(() => {
    localStorage.clear();
    state.forks = [fork("reply_1", { hasUnread: true }), fork("reply_2", { isWorking: true })];
  });
  afterEach(cleanup);

  test("lists side chats whose replies aren't loaded, with their status, and loads messages only for the open one", async () => {
    render(<Workspace />);
    expect(panel().getAllByRole("listitem")).toHaveLength(2);
    expect(row("reply_1").textContent).toContain("Unread");
    expect(row("reply_1").textContent).toContain("3h ago");
    expect(row("reply_2").textContent).toContain("Working");
    expect(screen.queryByText(/^Messages of/)).toBeNull();

    fireEvent.click(row("reply_2"));
    expect(panel().getByText("Messages of fork_reply_2")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(back()));
    fireEvent.change(screen.getByLabelText("Fork composer"), { target: { value: "Unsent" } });

    fireEvent.click(back());
    expect(screen.queryByText(/^Messages of/)).toBeNull();
    expect(row("reply_2").textContent).toContain("Draft");
    await waitFor(() => expect(document.activeElement).toBe(row("reply_2")));
  });

  test("a side chat is open in one place at a time", () => {
    render(<Workspace />);
    fireEvent.click(transcript().getByRole("button", { name: /Question on reply_1/ }));
    expect(transcript().getByText("Messages of fork_reply_1")).toBeTruthy();

    fireEvent.click(row("reply_1"));
    expect(transcript().queryByText(/^Messages of/)).toBeNull();
    expect(panel().getByText("Messages of fork_reply_1")).toBeTruthy();
    // Closed for good: going back doesn't reopen the card, which would scroll the transcript to it.
    fireEvent.click(back());
    expect(screen.queryByText(/^Messages of/)).toBeNull();

    fireEvent.click(row("reply_1"));
    fireEvent.click(transcript().getByRole("button", { name: /Question on reply_1/ }));
    expect(transcript().getByText("Messages of fork_reply_1")).toBeTruthy();
    expect(panel().getAllByRole("listitem")).toHaveLength(2);

    // Another one leaves the card open.
    fireEvent.click(row("reply_2"));
    expect(screen.getAllByText(/^Messages of/)).toHaveLength(2);
  });

  test("a side chat opened while its send from the transcript is pending has its composer locked", async () => {
    render(<Workspace />);
    fireEvent.click(transcript().getByRole("button", { name: /Question on reply_1/ }));
    fireEvent.change(screen.getByLabelText("Fork composer"), { target: { value: "Follow-up" } });
    const send = Promise.withResolvers<void>();
    sendFollowUp.mockReturnValue(send.promise);
    fireEvent.click(screen.getByRole("button", { name: "Send follow-up" }));

    fireEvent.click(row("reply_1"));
    expect(screen.getByLabelText<HTMLInputElement>("Fork composer")).toMatchObject({ disabled: true, value: "Follow-up" });
    await act(async () => send.resolve());
    expect(screen.getByLabelText<HTMLInputElement>("Fork composer")).toMatchObject({ disabled: false, value: "" });
  });

  test("a deleted side chat returns the panel to the list, and a viewer sees no Draft", () => {
    localStorage.clear();
    const { rerender } = render(<Workspace />);
    fireEvent.click(row("reply_2"));
    fireEvent.change(screen.getByLabelText("Fork composer"), { target: { value: "Unsent" } });
    state.forks = [fork("reply_1")];
    rerender(<Workspace />);
    expect(panel().getAllByRole("listitem")).toHaveLength(1);
    state.forks = [fork("reply_2")];
    rerender(<Workspace readOnly />);
    fireEvent.click(back());
    expect(row("reply_2").textContent).not.toContain("Draft");
  });
});
