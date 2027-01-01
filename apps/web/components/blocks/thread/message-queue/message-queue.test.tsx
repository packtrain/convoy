// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import type { Id } from "@/convex/_generated/dataModel";
import { errors } from "@/convex/cli/errors";
import { MessageQueue } from ".";

const threadId = "thread_1" as Id<"cliThreads">;
const scheduledId = "sched_1" as Id<"cliScheduledMessages">;
let rows: unknown[] | undefined = [];
const sendNowMock = vi.fn();
const removeMock = vi.fn();

const toastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { error: toastError } }));

let linkTargets: unknown[] = [];
vi.mock("@/lib/auth/hooks", () => ({ useAppConvexAuth: () => ({ isAuthenticated: true }) }));
vi.mock("@/lib/routing/current-org-project-context", () => ({ useOptionalCurrentOrgProject: () => ({ organizationId: "org_1" }) }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));
vi.mock("convex/react", () => ({
  useConvex: () => ({ query: () => Promise.resolve(undefined) }),
  useQuery: (reference: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(reference).endsWith(":listLinkTargets") ? linkTargets : getFunctionName(reference).endsWith(":getName") ? "Review PRs" : rows,
  useMutation: (reference: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(reference).endsWith(":sendNow") ? sendNowMock : removeMock,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** No queued rows: the scheduled tests' default. */
function Strip(props: Partial<React.ComponentProps<typeof MessageQueue>>) {
  return <MessageQueue threadId={threadId} organizationSlug="acme" projectAlias="SUP" queued={[]} canSteer={false} onSteer={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} {...props} />;
}

describe("MessageQueue: scheduled rows (OS-2661)", () => {
  test("renders nothing without scheduled messages", () => {
    rows = [];
    const { container } = render(<Strip />);
    expect(container.firstChild).toBeNull();
  });

  test("shows the text and send time, and Send now / Delete act on that row", async () => {
    rows = [{ _id: scheduledId, content: "check usage", sendAt: new Date(2030, 0, 2, 9, 30).getTime(), createdAt: 1 }];
    render(<Strip />);

    expect(screen.getByRole("list", { name: "Queued and scheduled messages" })).toBeTruthy();
    expect(screen.getByText("check usage")).toBeTruthy();
    expect(screen.getByText(/Jan 2, 2030/)).toBeTruthy();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Send now/ })));
    expect(sendNowMock).toHaveBeenCalledWith({ scheduledMessageId: scheduledId });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Delete scheduled message: check usage" })));
    expect(removeMock).toHaveBeenCalledWith({ scheduledMessageId: scheduledId });
  });

  test("a scheduled row renders a slash-command link as a highlighted command, not raw markdown", () => {
    rows = [{ _id: scheduledId, content: "[/iar:loop](convoy://command/org:iar:loop) go", sendAt: Date.now() + 60_000, createdAt: 1 }];
    render(<Strip />);

    expect(screen.getByText("/iar:loop").hasAttribute("data-slash-command-text")).toBe(true);
    expect(screen.getByRole("button", { name: "Delete scheduled message: /iar:loop go" })).toBeTruthy();
  });

  test("every row's actions are disabled while one of them is in flight", async () => {
    rows = [
      { _id: scheduledId, content: "check usage", sendAt: Date.now() + 60_000, createdAt: 1 },
      { _id: "sched_2", content: "later", sendAt: Date.now() + 120_000, createdAt: 2 },
    ];
    let settle!: () => void;
    sendNowMock.mockReturnValue(new Promise<void>((resolve) => (settle = resolve)));
    render(<Strip />);

    // `aria-disabled`, not `disabled`: a disabled button drops keyboard focus to the page body.
    const disabled = () => screen.getAllByRole("button", { name: /^(Send now|Delete)/ }).map((button) => button.getAttribute("aria-disabled") === "true");
    const first = screen.getAllByRole("button", { name: /Send now/ })[0]!;
    first.focus();
    fireEvent.click(first);
    fireEvent.click(first);
    expect(sendNowMock).toHaveBeenCalledTimes(1);
    // The other row too: an enabled button that ignores its click is worse than a disabled one.
    expect(disabled().every(Boolean)).toBe(true);
    expect(document.activeElement).toBe(first);
    // Only the acted-on row says what is happening.
    expect(screen.getAllByText("Sending…")).toHaveLength(1);
    await act(async () => settle());
    expect(disabled().some(Boolean)).toBe(false);
  });

  test("marks a usage-limit (OS-2662) and an API-error (OS-2798) continuation", () => {
    rows = [
      { _id: scheduledId, content: "Continue where you stopped.", sendAt: Date.now() + 60_000, sentBy: { kind: "usageLimit" }, createdAt: 1 },
      { _id: "sched_2", content: "later", sendAt: Date.now() + 120_000, createdAt: 2 },
      { _id: "sched_3", content: "Continue where you stopped.", sendAt: Date.now() + 180_000, sentBy: { kind: "apiError" }, createdAt: 3 },
    ];
    render(<Strip />);
    expect(screen.getAllByText("Usage limit")).toHaveLength(1);
    expect(screen.getAllByText("API error")).toHaveLength(1);
    // Phones hide the inline time and label, so the icon's name carries both.
    expect(screen.getAllByRole("button", { name: /^Usage limit, scheduled for / })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /^API error, scheduled for / })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /^Scheduled for / })).toHaveLength(1);
  });

  // Touch has no hover: a tap on the icon shows the send time.
  test("a tap on the schedule icon opens its tooltip", () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    rows = [{ _id: scheduledId, content: "later", sendAt: new Date(2030, 0, 2, 9, 30).getTime(), createdAt: 1 }];
    render(<Strip />);
    const icon = screen.getByRole("button", { name: /^Scheduled for Jan 2, 2030/ });
    fireEvent.pointerDown(icon, { pointerType: "touch" });
    fireEvent.click(icon);
    expect(screen.getByRole("tooltip").textContent).toMatch(/Jan 2, 2030/);
  });

  test("shows the year only when it is not this year", () => {
    const nextYear = new Date().getFullYear() + 1;
    rows = [{ _id: scheduledId, content: "later", sendAt: new Date(nextYear, 0, 2, 9, 30).getTime(), createdAt: 1 }];
    render(<Strip />);
    expect(screen.getByText(new RegExp(`Jan 2, ${nextYear}`))).toBeTruthy();
  });

  test("names today and tomorrow, with the transcript's time format", () => {
    const today = new Date();
    today.setHours(23, 5, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(today.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0);
    rows = [
      { _id: scheduledId, content: "tonight", sendAt: today.getTime(), createdAt: 1 },
      { _id: "sched_2", content: "morning", sendAt: tomorrow.getTime(), createdAt: 2 },
    ];
    render(<Strip />);
    expect(screen.getByText("Today, 11:05 PM")).toBeTruthy();
    expect(screen.getByText("Tomorrow, 09:00 AM")).toBeTruthy();
  });

  // The row already fired, or the CLI or an agent removed it: Delete got what it asked for.
  test("a row that is already gone deletes silently and says so on Send now", async () => {
    rows = [{ _id: scheduledId, content: "check usage", sendAt: Date.now() + 60_000, createdAt: 1 }];
    removeMock.mockRejectedValue(new ConvexError(errors.SCHEDULED_MESSAGE_NOT_FOUND));
    sendNowMock.mockRejectedValue(new ConvexError(errors.SCHEDULED_MESSAGE_NOT_FOUND));
    render(<Strip />);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Delete scheduled message/ })));
    expect(toastError).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Send now/ })));
    expect(toastError).toHaveBeenCalledWith("Already sent or deleted");
  });

  // The same action on the neighbour: Delete, Delete keeps deleting instead of sending.
  test.each([
    ["the next row", "sched_2", "Delete scheduled message: last"],
    ["the previous row when it was the last", "sched_3", "Delete scheduled message: middle"],
  ])("focus moves to %s when the focused row goes away", async (_case, goneId, expected) => {
    rows = [
      { _id: scheduledId, content: "first", sendAt: Date.now() + 60_000, createdAt: 1 },
      { _id: "sched_2", content: "middle", sendAt: Date.now() + 120_000, createdAt: 2 },
      { _id: "sched_3", content: "last", sendAt: Date.now() + 180_000, createdAt: 3 },
    ];
    removeMock.mockResolvedValue(null);
    const { rerender } = render(<Strip />);
    const goneIndex = goneId === "sched_2" ? 1 : 2;
    const remove = screen.getAllByRole("button", { name: /^Delete scheduled message/ })[goneIndex]!;
    remove.focus();
    await act(async () => fireEvent.click(remove));
    rows = rows!.filter((row) => (row as { _id: string })._id !== goneId);
    rerender(<Strip />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: expected }));
  });

  test("a stale row's focus recovers too", async () => {
    rows = [
      { _id: scheduledId, content: "first", sendAt: Date.now() + 60_000, createdAt: 1 },
      { _id: "sched_2", content: "middle", sendAt: Date.now() + 120_000, createdAt: 2 },
    ];
    removeMock.mockRejectedValue(new ConvexError(errors.SCHEDULED_MESSAGE_NOT_FOUND));
    const { rerender } = render(<Strip />);
    const remove = screen.getByRole("button", { name: "Delete scheduled message: first" });
    remove.focus();
    await act(async () => fireEvent.click(remove));
    rows = [rows![1]];
    rerender(<Strip />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Delete scheduled message: middle" }));
  });

  test("focus recovers when a focused row fires with no click", () => {
    rows = [
      { _id: scheduledId, content: "first", sendAt: Date.now() + 60_000, createdAt: 1 },
      { _id: "sched_2", content: "middle", sendAt: Date.now() + 120_000, createdAt: 2 },
    ];
    const { rerender } = render(<Strip />);
    screen.getByRole("button", { name: "Send now: first" }).focus();
    rows = [rows![1]];
    rerender(<Strip />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Send now: middle" }));
  });

  test("a row that vanishes mid-flight frees the other rows at once", async () => {
    rows = [
      { _id: scheduledId, content: "first", sendAt: Date.now() + 60_000, createdAt: 1 },
      { _id: "sched_2", content: "middle", sendAt: Date.now() + 120_000, createdAt: 2 },
    ];
    removeMock.mockReturnValue(new Promise(() => {}));
    const { rerender } = render(<Strip />);
    fireEvent.click(screen.getByRole("button", { name: "Delete scheduled message: first" }));
    rows = [rows![1]];
    rerender(<Strip />);
    const next = screen.getByRole("button", { name: "Send now: middle" }) as HTMLButtonElement;
    expect(next.disabled || next.getAttribute("aria-disabled") === "true").toBe(false);
  });

  test("fades the bottom edge while more rows are below", () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(180);
    vi.spyOn(HTMLElement.prototype, "scrollTop", "get").mockReturnValue(0);
    rows = [{ _id: scheduledId, content: "first", sendAt: Date.now() + 60_000, createdAt: 1 }];
    render(<Strip />);
    expect(screen.getByRole("list", { name: "Queued and scheduled messages" }).className).toMatch(/mask-image/);
    vi.restoreAllMocks();
  });
});

describe("MessageQueue: one list", () => {
  const queued = (id: string, text: string) => ({ _id: id as Id<"cliMessages">, text, steerRequested: false });
  const scheduled = (id: string, content: string, minutes: number) => ({ _id: id, content, sendAt: Date.now() + minutes * 60_000, createdAt: 1 });

  test("queued rows come first, then scheduled ones, in one list", () => {
    rows = [scheduled("s1", "later", 5)];
    render(<Strip queued={[queued("q1", "next"), queued("q2", "after")]} />);
    const list = screen.getByRole("list", { name: "Queued and scheduled messages" });
    expect(within(list).getAllByRole("listitem").map((row) => row.textContent?.match(/next|after|later/)?.[0])).toEqual(["next", "after", "later"]);
    expect(screen.queryByRole("button", { expanded: false })).toBeNull();
  });

  test("past three rows it collapses behind a header row that says what is inside", () => {
    rows = [scheduled("s1", "later", 5), scheduled("s2", "much later", 10)];
    render(<Strip queued={[queued("q1", "next"), queued("q2", "after")]} />);
    const header = screen.getByRole("button", { name: /2 queued · 2 scheduled/ });
    expect(header.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);

    fireEvent.click(header);
    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
  });

  test("deleting a focused queued row moves focus to the next row's Delete, scheduled or not", () => {
    rows = [scheduled("s1", "later", 5)];
    const { rerender } = render(<Strip queued={[queued("q1", "next")]} />);
    screen.getByRole("button", { name: "Delete queued message" }).focus();
    rerender(<Strip queued={[]} />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Delete scheduled message: later" }));
  });

  test("the header names only the kinds it holds", () => {
    rows = [1, 2, 3, 4].map((n) => scheduled(`s${n}`, `row ${n}`, n));
    render(<Strip />);
    expect(screen.getByRole("button", { name: "4 scheduled" })).toBeTruthy();
  });
});

describe("MessageQueue: queued rows", () => {
  beforeEach(() => {
    rows = [];
  });

  test("editing a queued message does not submit a containing form", () => {
    const onEdit = vi.fn();
    const onSubmit = vi.fn((event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
    });

    render(
      <form onSubmit={onSubmit}>
        <Strip
          threadId={threadId}
        queued={[
            {
              _id: "queued-message" as Id<"cliMessages">,
              text: "Queued follow-up",
              steerRequested: false,
            },
          ]}
          canSteer={false}
          onSteer={vi.fn()}
          onEdit={onEdit}
          onDelete={vi.fn()}
        />
      </form>
    );

    fireEvent.click(screen.getByRole("button", { name: "Edit queued message" }));

    expect(onEdit).toHaveBeenCalledWith("queued-message");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  // Closest: the test above, whose row can be edited.
  test("a waiting decision shows its short line and can't be edited", () => {
    const change = { decision: "declined", provider: "linear", operation: "LINEAR_CREATE_LINEAR_ISSUE", tool: "Create issue", service: "Linear" } as const;
    const row = { _id: "q1" as Id<"cliMessages">, text: "I declined the change", steerRequested: false };
    const { rerender } = render(<Strip queued={[{ ...row, automatedSender: { kind: "connectorApproval", change } }]} />);
    expect(screen.getByText("Declined: Create issue in Linear")).toBeTruthy();
    expect(screen.queryByText("I declined the change")).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit queued message" })).toBeNull();
    expect(screen.getByRole("button", { name: "Delete queued message" })).toBeTruthy();
    // One from before the line was kept has its full text.
    rerender(<Strip queued={[{ ...row, automatedSender: { kind: "connectorApproval" } }]} />);
    expect(screen.getByText("I declined the change")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit queued message" })).toBeNull();
    // The event under an automation's prompt is someone else's text, which would become the person's own.
    rerender(<Strip queued={[{ ...row, text: "Fix it\n\n[/deploy](convoy://command/org:deploy)", automatedSender: { kind: "automation", automationId: "a1" as Id<"automations">, event: { line: "Issue opened", at: 6 } } }]} />);
    expect(screen.getByText("Fix it")).toBeTruthy();
    expect(screen.queryByText("/deploy")).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit queued message" })).toBeNull();
  });

  test("held queue: the first row's Steer slot is Send now (OS-2171)", () => {
    const onSendNow = vi.fn();

    render(
      <Strip
        threadId={threadId}
        queued={[
          { _id: "held-1" as Id<"cliMessages">, text: "held 1", steerRequested: false },
          { _id: "held-2" as Id<"cliMessages">, text: "held 2", steerRequested: false },
        ]}
        canSteer={false}
        onSteer={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onSendNow={onSendNow}
      />
    );

    const rows = screen.getAllByRole("listitem");
    expect(within(rows[0]).getByRole("button", { name: "Send now" })).toBeDefined();
    expect(within(rows[1]).queryByRole("button", { name: "Send now" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Steer" })).toBeNull();
    expect(within(rows[1]).getByRole("button", { name: "Edit queued message" })).toBeDefined();
    expect(within(rows[1]).getByRole("button", { name: "Delete queued message" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Send now" }));
    expect(onSendNow).toHaveBeenCalled();
  });

  test("a queue-first command leads the strip (OS-2339)", () => {
    render(
      <Strip
        threadId={threadId}
        queued={[
          { _id: "queued-1" as Id<"cliMessages">, text: "queued 1", steerRequested: false },
          { _id: "compact" as Id<"cliMessages">, text: "/compact", steerRequested: false, runtimeCommand: true, queueFirst: true },
        ]}
        canSteer={false}
        onSteer={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );
    expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual(["/compact", "queued 1"]);
  });

  test("renders nothing with no rows, even for a held queue", () => {
    const { container } = render(
      <Strip
        threadId={threadId}
        queued={[]}
        canSteer={false}
        onSteer={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onSendNow={vi.fn()}
      />
    );
    expect(container.firstChild).toBeNull();
  });

  test("renders slash command refs as command text, not raw markdown (OS-1465)", () => {
    render(
      <Strip
        threadId={threadId}
        queued={[
          {
            _id: "queued-message" as Id<"cliMessages">,
            text: "[/cc](convoy://command/org:cc) now",
            steerRequested: false,
          },
        ]}
        canSteer={false}
        onSteer={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    expect(screen.getByText("/cc")).toBeDefined();
    expect(screen.queryByText(/convoy:\/\/command/)).toBeNull();
  });

  // OS-2769: the row shows the same `repo#123` chip as its preview and the sent bubble,
  // and its attachment refs as file labels, so `#` reads as a PR only.
  test("renders a connected repository's PR ref as a chip and attachment refs as file labels", () => {
    linkTargets = [{ projectAlias: "OS", repositoryId: "r1", owner: "acme", name: "web" }];
    const { container } = render(
      <Strip
        threadId={threadId}
        queued={[{ _id: "queued-message" as Id<"cliMessages">, text: "check acme/web#12 now", steerRequested: false }, { _id: "queued-file" as Id<"cliMessages">, text: "see #notes.pdf #shot.png", steerRequested: false, attachments: [{ fileName: "notes.pdf", contentType: "application/pdf" }, { fileName: "shot.png", contentType: "image/png" }] }]}
        canSteer={false}
        onSteer={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );
    linkTargets = [];

    expect(container.querySelector("[data-pull-request-mention]")?.textContent).toBe("web#12");
    expect(container.querySelector("li")?.textContent).toContain("check web#12 now");
    const refs = container.querySelectorAll("[data-attachment-reference]");
    expect(refs[0]?.textContent).toBe("notes.pdf");
    expect(container.querySelectorAll("li")[1]?.textContent).not.toContain("#notes.pdf");
    // Same icon as the composer chip: picked from the content type.
    expect(refs[0]?.querySelector("svg.lucide-file-text")).not.toBeNull();
    expect(refs[1]?.querySelector("svg.lucide-file-image")).not.toBeNull();
  });

  test("files-only and artifacts-only messages show the name instead of an empty row (OS-1877, OS-3036)", () => {
    render(
      <Strip
        threadId={threadId}
        queued={[
          {
            _id: "queued-message" as Id<"cliMessages">,
            text: "",
            steerRequested: false,
            attachments: [{ fileName: "CleanShot 2026-09-01 at 19.40.34.png", contentType: "image/png" }],
          },
          {
            _id: "queued-artifacts" as Id<"cliMessages">,
            text: "",
            steerRequested: false,
            artifacts: [{ artifactId: "artifact_1" as Id<"artifacts">, name: "Spec" }],
          },
        ]}
        canSteer={false}
        onSteer={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    expect(
      screen.getByText("CleanShot 2026-09-01 at 19.40.34.png")
    ).toBeDefined();
    expect(screen.getByText("Spec")).toBeDefined();
  });

  test("files-only message with several files shows a count (OS-1877)", () => {
    render(
      <Strip
        threadId={threadId}
        queued={[
          {
            _id: "queued-message" as Id<"cliMessages">,
            text: "",
            steerRequested: false,
            attachments: [{ fileName: "a.png", contentType: "image/png" }, { fileName: "b.png", contentType: "image/png" }, { fileName: "c.pdf", contentType: "application/pdf" }],
          },
        ]}
        canSteer={false}
        onSteer={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    expect(screen.getByText("3 attachments")).toBeDefined();
  });

  test("text plus files shows the text and a paperclip count (OS-1877)", () => {
    render(
      <Strip
        threadId={threadId}
        queued={[
          {
            _id: "queued-message" as Id<"cliMessages">,
            text: "fix this",
            steerRequested: false,
            attachments: [{ fileName: "a.png", contentType: "image/png" }, { fileName: "b.png", contentType: "image/png" }],
          },
        ]}
        canSteer={false}
        onSteer={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    const text = screen.getByText("fix this");
    const badge = screen.getByTitle("a.png, b.png");
    expect(badge.textContent).toContain("2");
    // Leads the row (next to the queue icon) so it doesn't read as an action button.
    expect(
      badge.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  test("allows long follow-up messages to shrink within narrow thread embeds", () => {
    const text =
      "why did you have to create formatCompactRelativeTime when the existing formatter already handles this very long follow-up message";

    render(
      <Strip
        threadId={threadId}
        queued={[
          {
            _id: "queued-message" as Id<"cliMessages">,
            text,
            steerRequested: false,
          },
        ]}
        canSteer={false}
        onSteer={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        className="w-full"
      />
    );

    const messageRow = screen.getByText(text).closest("li");
    const strip = messageRow?.closest("ul")?.parentElement?.parentElement;

    expect(strip?.classList.contains("min-w-0")).toBe(true);
    expect(strip?.classList.contains("max-w-full")).toBe(true);
    expect(messageRow?.classList.contains("min-w-0")).toBe(true);
  });

  test("joins consecutive queued messages into one bordered list (OS-2153)", () => {
    render(
      <Strip
        threadId={threadId}
        queued={[
          { _id: "first" as Id<"cliMessages">, text: "First", steerRequested: false },
          { _id: "second" as Id<"cliMessages">, text: "Second", steerRequested: false },
        ]}
        canSteer={false}
        onSteer={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    const list = screen.getByRole("list");
    expect(list.classList.contains("divide-y")).toBe(true);
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
  });

  test("hovering a row's text previews the whole message (OS-2564)", () => {
    vi.useFakeTimers();
    try {
      const text = "First line of a long queued message\n\nSecond paragraph";
      render(
        <Strip
          threadId={threadId}
        queued={[{ _id: "long" as Id<"cliMessages">, text, steerRequested: false }]}
          canSteer={false}
          onSteer={vi.fn()}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
        />
      );
      expect(screen.queryByLabelText("Queued message preview")).toBeNull();

      fireEvent.pointerEnter(screen.getByText(/First line/));
      act(() => vi.advanceTimersByTime(1000));

      const preview = screen.getByLabelText("Queued message preview");
      expect(preview.textContent).toBe(text);
    } finally {
      vi.useRealTimers();
    }
  });

  // OS-2541; a fired usage-limit continuation queued behind an offline CLI too (OS-2662).
  test.each([
    ["pullRequestWatch", "Sent by Convoy's watch on this thread's pull request", "GitHub"],
    ["usageLimit", "Scheduled by Convoy to continue after the usage limit resets", "Usage limit"],
    ["apiError", "Scheduled by Convoy to continue after an API error", "API error"],
    ["automation", "Sent by the automation Review PRs", "Review PRs"],
    ["threadSubscription", "Sent by Convoy: a thread this one subscribed to changed status", "Subscription"],
  ] as const)("a queued %s message keeps its badge", (kind, title, label) => {
    const automatedSender = kind === "automation"
      ? { kind, automationId: "auto_1" as Id<"automations"> }
      : kind === "threadSubscription" ? { kind, threadId: "thread_child" as Id<"cliThreads"> } : { kind };
    rows = kind === "automation" ? [{ _id: scheduledId, content: "later", sendAt: Date.now() + 60_000, sentBy: automatedSender, createdAt: 1 }] : [];
    render(<Strip queued={[{ _id: "watch-message" as Id<"cliMessages">, text: "Update on pull request #1", steerRequested: false, automatedSender }]} />);
    expect(screen.getAllByTitle(title)[0]!.textContent).toBe(label);
    // Only an automation has a page; its scheduled row links there too.
    const page = "/o/acme/SUP/settings/automations/auto_1";
    expect(screen.queryAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(kind === "automation" ? [page, page] : []);
  });
});
