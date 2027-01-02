/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, test, expect, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import type { Comment } from "@/lib/tasks/types";
import { format } from "date-fns";
import { CommentItem } from "./comment-item";

const askProfile = vi.hoisted(() => vi.fn());
vi.mock("convex/react", () => ({ useConvex: () => ({ query: askProfile }) }));

function commentId(value: string): Id<"taskComments"> {
  return value as Id<"taskComments">;
}

function taskId(value: string): Id<"tasks"> {
  return value as Id<"tasks">;
}

function userId(value: string): Id<"users"> {
  return value as Id<"users">;
}

const baseComment: Comment = {
  _id: commentId("comment_1"),
  _creationTime: 1700000000000,
  taskId: taskId("task_1"),
  authorId: userId("user_1"),
  authorName: "Test User",
  authorAvatarUrl: null,
  content: "[Contoso](https://example.com)",
  createdAt: Date.now(),
  updatedAt: Date.now(),
  isEdited: false,
  attachments: [],
  canEdit: true,
  canDelete: true,
};

describe("CommentItem", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  function mockCommentBodyHeight(scrollHeight: number) {
    vi
      .spyOn(HTMLElement.prototype, "scrollHeight", "get")
      .mockReturnValue(scrollHeight);
  }

  test("the actions button is named and shows on keyboard focus", () => {
    render(
      <CommentItem
        comment={baseComment}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
        onDelete={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const actions = screen.getByRole("button", { name: "Comment actions" });
    expect(actions.className).toContain("group-focus-within:opacity-100");
    // On the header row, so it lines up with the name instead of the row's top.
    expect(actions.parentElement?.textContent).toContain("Test User");
    expect(actions.parentElement?.textContent).not.toContain("Contoso");
  });

  // docs/specs/agent-attribution.md#display
  test("an agent's comment shows the Project agent for the member, with the run in the hover", async () => {
    render(
      <CommentItem
        comment={{
          ...baseComment,
          attribution: {
            kind: "thread",
            projectId: "proj_1" as Id<"projects">,
            threadId: "thread_1" as Id<"cliThreads">,
            messageId: "message_1" as Id<"cliMessages">,
            cliType: "claude-code",
            model: "opus",
            effort: "high",
            agent: { projectAgentId: "agent_1" as Id<"projectAgents">, name: "Reviewer", color: "#8b5cf6" },
            environment: { environmentId: "env_1" as Id<"environments">, name: "Laptop" },
          },
        }}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
        onDelete={vi.fn().mockResolvedValue(undefined)}
        projectRoute={{ projectId: "proj_1" as Id<"projects">, organizationSlug: "acme", projectAlias: "WEB" }}
      />
    );

    expect(screen.getByText("R")).toBeTruthy();
    // One line, cut with "…"; the card shows the full label.
    expect(screen.getByRole("button", { name: "Reviewer for Test User" }).className).toContain("truncate");
    // A button, so keyboard and touch open the card too (Enter and Space click a button).
    fireEvent.click(screen.getByRole("button", { name: "Reviewer for Test User" }));
    const card = await screen.findByRole("dialog");
    expect(within(card).getByText("Reviewer for Test User")).toBeTruthy();
    expect(within(card).getByText("Laptop")).toBeTruthy();
    expect(within(card).getByText("Claude Code")).toBeTruthy();
    expect(within(card).getByText("High")).toBeTruthy();
    const link = within(card).getByRole("link", { name: "Open thread" });
    expect(link.getAttribute("href")).toBe("/o/acme/WEB/threads/thread_1");
    // Tab reaches it: a hover card would set tabindex="-1" on every link inside.
    expect(link.getAttribute("tabindex")).toBeNull();
  });

  test("a card the mouse opened leaves focus where it was; a clicked one stays while the mouse visits it", async () => {
    render(
      <>
        <textarea aria-label="Composer" />
        <CommentItem
          comment={{ ...baseComment, attribution: { kind: "thread", projectId: "proj_1" as Id<"projects">, threadId: "thread_1" as Id<"cliThreads">, messageId: "message_1" as Id<"cliMessages">, cliType: "codex" } }}
          onUpdate={vi.fn().mockResolvedValue(undefined)}
          onDelete={vi.fn().mockResolvedValue(undefined)}
        />
      </>
    );
    const composer = screen.getByRole("textbox", { name: "Composer" });
    const name = screen.getByRole("button", { name: "Codex for Test User" });
    composer.focus();

    fireEvent.pointerEnter(name, { pointerType: "mouse" });
    const card = await screen.findByRole("dialog", { name: "Codex for Test User" });
    fireEvent.pointerLeave(name, { pointerType: "mouse" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(composer);
    expect(card.isConnected).toBe(false);

    // Hover, then click: pinned. Visiting the card and leaving it must not close it.
    fireEvent.pointerEnter(name, { pointerType: "mouse" });
    await screen.findByRole("dialog");
    // A real click: the pointerdown lands outside the open card.
    fireEvent.pointerDown(name, { pointerType: "mouse" });
    fireEvent.click(name);
    const pinned = screen.getByRole("dialog");
    // Pinning takes focus into the card, as a keyboard open does, so Tab goes on from there.
    await waitFor(() => expect(pinned.contains(document.activeElement)).toBe(true));
    fireEvent.pointerLeave(name, { pointerType: "mouse" });
    fireEvent.pointerEnter(pinned, { pointerType: "mouse" });
    await new Promise((resolve) => setTimeout(resolve, 400));
    fireEvent.pointerLeave(pinned, { pointerType: "mouse" });
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(screen.getByRole("dialog")).toBeTruthy();

    // Escape closes the pinned card and hands focus back to the name.
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(name);
  });

  // Closest: the card tests above. Theirs is an agent's card, which reads nothing.
  test("a member's name opens a card with their email, read once when it first opens", async () => {
    let answer!: (profile: { name: string; avatarUrl?: string; email: string } | null) => void;
    askProfile.mockReset().mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const item = (comment: Comment) => <CommentItem comment={comment} onUpdate={vi.fn()} onDelete={vi.fn()} />;
    const { rerender } = render(item(baseComment));
    expect(askProfile).not.toHaveBeenCalled();

    // The name is there at once; only the email waits.
    fireEvent.pointerEnter(screen.getByRole("button", { name: "Test User" }), { pointerType: "mouse" });
    let card = await screen.findByRole("dialog", { name: "Test User" });
    expect(within(card).getByText("Test User")).toBeTruthy();
    expect(card.querySelector('[data-slot="skeleton"]')).toBeTruthy();
    await act(async () => answer({ name: "Test User", email: "test@example.com" }));
    expect(within(card).getByText("test@example.com")).toBeTruthy();
    expect(card.querySelector('[data-slot="skeleton"]')).toBeNull();
    fireEvent.pointerLeave(screen.getByText("Test User", { selector: "button" }), { pointerType: "mouse" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Test User" }));
    card = await screen.findByRole("dialog");
    expect(within(card).getByText("test@example.com")).toBeTruthy();
    expect(askProfile.mock.calls.map(([, args]) => args)).toEqual([{ userId: "user_1" }]);

    // Another person in the same place never shows this one's email. Without the right to see theirs, no email.
    rerender(item({ ...baseComment, authorId: userId("user_2"), authorName: "Sam" }));
    fireEvent.click(screen.getByRole("button", { name: "Sam" }));
    card = await screen.findByRole("dialog", { name: "Sam" });
    expect(within(card).queryByText("test@example.com")).toBeNull();
    await act(async () => answer(null));
    expect(card.querySelector('[data-slot="skeleton"]')).toBeNull();
    expect(card.textContent).not.toContain("@");

    // A failed read is asked again the next time. The name of a comment that is gone asks for nothing.
    askProfile.mockReset().mockRejectedValueOnce(new Error("down")).mockResolvedValue({ name: "Kim", email: "kim@example.com" });
    rerender(item({ ...baseComment, authorId: userId("user_3"), authorName: "Kim" }));
    const kim = screen.getByRole("button", { name: "Kim" });
    await act(async () => fireEvent.click(kim));
    expect((await screen.findByRole("dialog", { name: "Kim" })).textContent).not.toContain("@");
    fireEvent.click(kim);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await act(async () => fireEvent.click(kim));
    expect(await screen.findByText("kim@example.com")).toBeTruthy();
    rerender(item({ ...baseComment, authorId: userId("user_4"), authorName: "Lee" }));
    askProfile.mockClear();
    fireEvent.pointerEnter(screen.getByRole("button", { name: "Lee" }), { pointerType: "mouse" });
    cleanup();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(askProfile).not.toHaveBeenCalled();
  });

  test("the thread link shows only to the member whose agent wrote it, in the thread's own project", async () => {
    const attribution = {
      kind: "thread" as const,
      projectId: "proj_1" as Id<"projects">,
      threadId: "thread_1" as Id<"cliThreads">,
      messageId: "message_1" as Id<"cliMessages">,
      cliType: "codex" as const,
      environment: { environmentId: "env_1" as Id<"environments">, name: "Laptop" },
    };
    const renderFor = (comment: Comment, projectId: string) =>
      render(
        <CommentItem
          comment={comment}
          onUpdate={vi.fn().mockResolvedValue(undefined)}
          onDelete={vi.fn().mockResolvedValue(undefined)}
          projectRoute={{ projectId: projectId as Id<"projects">, organizationSlug: "acme", projectAlias: "WEB" }}
        />
      );

    // A teammate cannot open the member's thread; a task in another project would get the wrong route.
    for (const [comment, projectId] of [[{ ...baseComment, canEdit: false, attribution }, "proj_1"], [{ ...baseComment, attribution }, "proj_2"]] as const) {
      renderFor(comment, projectId);
      fireEvent.click(screen.getByRole("button", { name: "Codex for Test User" }));
      await waitFor(() => expect(screen.getByText("Laptop")).toBeTruthy());
      expect(screen.queryByRole("link", { name: "Open thread" })).toBeNull();
      cleanup();
    }
  });

  test("a thread with no Project agent shows its model, else its runtime; a member's own comment shows the member", () => {
    const { rerender } = render(
      <CommentItem
        comment={{
          ...baseComment,
          attribution: { kind: "thread", projectId: "proj_1" as Id<"projects">, threadId: "thread_1" as Id<"cliThreads">, messageId: "message_1" as Id<"cliMessages">, cliType: "codex" },
        }}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
        onDelete={vi.fn().mockResolvedValue(undefined)}
      />
    );
    expect(screen.getByText("Codex for Test User")).toBeTruthy();

    rerender(
      <CommentItem
        comment={{
          ...baseComment,
          attribution: { kind: "thread", projectId: "proj_1" as Id<"projects">, threadId: "thread_1" as Id<"cliThreads">, messageId: "message_1" as Id<"cliMessages">, cliType: "codex", model: "gpt-5.5" },
        }}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
        onDelete={vi.fn().mockResolvedValue(undefined)}
      />
    );
    expect(screen.getByText("GPT-5.5 for Test User")).toBeTruthy();
    // The avatar sits beside the name, so a screen reader reads the label once.
    expect(screen.queryByRole("img", { name: "GPT-5.5" })).toBeNull();

    rerender(
      <CommentItem comment={baseComment} onUpdate={vi.fn().mockResolvedValue(undefined)} onDelete={vi.fn().mockResolvedValue(undefined)} />
    );
    expect(screen.getByText("Test User")).toBeTruthy();
    expect(screen.queryByText(/ for Test User/)).toBeNull();
  });

  test("shows a short relative time, with the absolute date on hover", () => {
    const createdAt = Date.now() - 65 * 60_000;
    render(
      <CommentItem
        comment={{ ...baseComment, createdAt }}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
        onDelete={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const time = screen.getByText("1h ago");
    expect(time.getAttribute("title")).toBe(format(new Date(createdAt), "PPpp"));
  });

  test("renders markdown links in comment content", () => {
    render(
      <CommentItem
        comment={baseComment}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
        onDelete={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.getByRole("button", { name: "Contoso" })).toBeDefined();
    expect(screen.queryByText("[Contoso](https://example.com)")).toBeNull();
  });

  test("renders markdown headings with the expected levels", () => {
    render(
      <CommentItem
        comment={{ ...baseComment, content: "# Level 1\n\n## Level 2" }}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
        onDelete={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.getByRole("heading", { level: 1, name: "Level 1" })).toBeDefined();
    expect(screen.getByRole("heading", { level: 2, name: "Level 2" })).toBeDefined();
  });

  // Closest is the Markdown rendering test above, which never opens the edit form.
  test("an edit keeps an indented code block's first line as code", async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    const { container } = render(
      <CommentItem comment={{ ...baseComment, content: "    const a = 1;" }} onUpdate={onUpdate} onDelete={vi.fn().mockResolvedValue(undefined)} />
    );
    expect(container.querySelector("code")?.textContent).toContain("const a = 1;");

    fireEvent.pointerDown(screen.getByRole("button", { name: "Comment actions" }), { button: 0, pointerType: "mouse" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "\n    const a = 2;\n" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith(baseComment._id, "    const a = 2;"));
  });

  test("does not show expand affordance for non-overflowing comments", async () => {
    mockCommentBodyHeight(112);
    render(
      <CommentItem
        comment={baseComment}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
        onDelete={vi.fn().mockResolvedValue(undefined)}
      />
    );

    await waitFor(() => {
      expect(screen.queryByTestId("comment-expandable-area")).toBeNull();
      expect(screen.queryByTestId("comment-expand-hint")).toBeNull();
      expect(screen.queryByTestId("comment-fade-overlay")).toBeNull();
    });
  });

  test("shows expand affordance and fade overlay for overflowing comments", async () => {
    mockCommentBodyHeight(260);
    render(
      <CommentItem
        comment={baseComment}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
        onDelete={vi.fn().mockResolvedValue(undefined)}
      />
    );

    await waitFor(() => {
      const expandableArea = screen.getByRole("button", {
        name: "Expand comment",
      });
      expect(expandableArea).toBeDefined();
      expect(expandableArea.getAttribute("tabindex")).toBe("0");
      expect(screen.getByTestId("comment-expand-hint").className).toContain(
        "group-focus-visible/comment-expand:opacity-100"
      );
      expect(screen.getByTestId("comment-fade-overlay")).toBeDefined();
    });
  });

  test("expands overflowing comment and hides truncation affordances", async () => {
    mockCommentBodyHeight(260);
    render(
      <CommentItem
        comment={baseComment}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
        onDelete={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const expandableArea = await screen.findByTestId("comment-expandable-area");
    fireEvent.click(expandableArea);

    await waitFor(() => {
      expect(screen.queryByTestId("comment-expandable-area")).toBeNull();
      expect(screen.queryByTestId("comment-expand-hint")).toBeNull();
      expect(screen.queryByTestId("comment-fade-overlay")).toBeNull();
    });
  });

  test("expands overflowing comment with keyboard Enter", async () => {
    mockCommentBodyHeight(260);
    render(
      <CommentItem
        comment={baseComment}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
        onDelete={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const expandableArea = await screen.findByRole("button", {
      name: "Expand comment",
    });
    fireEvent.keyDown(expandableArea, { key: "Enter" });

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Expand comment" })).toBeNull();
      expect(screen.queryByTestId("comment-fade-overlay")).toBeNull();
    });
  });
});
