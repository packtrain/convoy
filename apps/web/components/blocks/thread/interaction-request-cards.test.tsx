/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { ConvexError } from "convex/values";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import { InteractionRequestCards } from "./interaction-request-cards";

Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
// jsdom has no layout.
const wordBox = vi.fn<(range: Range) => DOMRect>(() => new DOMRect());
Object.defineProperty(Range.prototype, "getBoundingClientRect", { configurable: true, value() { return wordBox(this); } });

const respondMock = vi.fn().mockResolvedValue(null);
let pendingRequests: unknown[] = [];
let pendingApprovals: unknown[] = [];
let pendingAutomations: unknown[] = [];
const allowMock = vi.fn().mockResolvedValue(null);
const toastMock = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { error: toastMock } }));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (fn: Parameters<typeof getFunctionName>[0]) => {
      const name = getFunctionName(fn);
      return name.startsWith("integrations/approvals") ? pendingApprovals : name.startsWith("integrations/automationTools") ? pendingAutomations : pendingRequests;
    },
    useMutation: () => respondMock,
    useAction: () => allowMock,
  };
});

vi.mock("@/components/ai-elements/message", () => ({
  MessageResponse: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));

// jsdom can't lay out the real viewer; the patch it gets is what matters here.
vi.mock("@pierre/diffs/react", () => ({
  PatchDiff: ({ patch }: { patch: string }) => <pre data-testid="diff">{patch}</pre>,
}));

const threadId = "thread_1" as Id<"cliThreads">;

function questionRequest(questions: unknown[]) {
  return {
    requestId: "req_1",
    kind: "question",
    payloadJson: JSON.stringify({ toolName: "AskUserQuestion", questions }),
  };
}

function toolRequest(payload: Record<string, unknown>) {
  return {
    requestId: "req_1",
    kind: "tool-approval",
    payloadJson: JSON.stringify(payload),
  };
}

const changeAsked = (over: object = {}) => ({
  projectId: "project_1", connectionId: "conn_1", version: "v1", offers: { thread: false, always: false, automation: null },
  approvalId: "appr_1", provider: "notion", operation: "NOTION_CREATE_NOTION_PAGE", status: "pending", outcome: null, told: false, expiresAt: 9e15, identity: null, signIn: true, showProject: false, history: { revision: "", entries: [] },
  tool: { name: "Create page", description: "Creates a page.", destructive: false, unset: [{ name: "notify", default: "true" }, { name: "icon", default: null }] },
  names: { connection: "Team wiki", service: "Notion", gateway: "Production", resource: "Whole account", project: "Website (acme/WEB)" },
  input: JSON.stringify({
    title: "Launch \u202Eplan\u200B", blocks: [{ text: "a" }], body: `start ${"x".repeat(5000)} end`,
    note: `Weekly sync${"\n".repeat(60)}Also share it`, rows: "a\tb\n  \nc ", family: "👩\u200D💻", kind: "a\uFE0F b\u00A0c\u034F d\u2800\uE000 ⟨U+202E⟩ ❤️", public: false, draft: "false", empty: "", "na\u200Bme": 1, end: "hello\n", gap: `${" ".repeat(49_000)}a`,
  }),
  ...over,
});

const more = () => screen.queryByRole<HTMLButtonElement>("button", { name: /^More ways to/ });
const openMenu = () => fireEvent.pointerDown(more()!);
/** What the menu next to the main button has. Without it, nothing. */
const choices = () => {
  if (!more()) return [];
  openMenu();
  const items = screen.getAllByRole("menuitem").map((item) => item.textContent);
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  return items;
};
const pick = (name: string) => {
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name }));
};
/** Picks one that asks first, and waits until its confirmation can be answered. */
const pickAndRead = (name: string) => {
  pick(name);
  act(() => void vi.advanceTimersByTime(1000));
};

// Closest: the changes below. This card has no input or deadline, and one click can answer for all of them.
describe("tools an agent asked for its automations", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    respondMock.mockReset().mockResolvedValue(null);
    pendingAutomations = [];
  });
  const linear = { connectionId: "conn_1", connection: "Acme  Linear", provider: "linear", service: "Linear", ambiguous: false };
  const asked = (over: object = {}) => ({
    automationId: "auto_1", name: "File bugs", card: "thread_1", created: true, runsAs: null, review: "r1", paused: null, askedBy: "Sam", trigger: "issue.opened", actions: ["start_thread"], event: null, hasConditions: true, outsideAuthors: null, prompt: "Read the issue\u200B.",
    tools: [{ ...linear, operation: "LINEAR_CREATE_LINEAR_ISSUE", name: "x", destructive: false }, { ...linear, operation: "LINEAR_DELETE_LINEAR_ISSUE", name: "y", destructive: true }],
    project: { name: "Website", alias: "WEB", organizationSlug: "acme" }, ...over,
  });
  const second = asked({ automationId: "auto_2", name: "Label bugs", created: false, runsAs: "Kim", review: "r2", outsideAuthors: "GitHub issues", paused: [{ by: "Kim", kind: "agent", name: "Triage" }], tools: asked().tools.slice(0, 1) });
  const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
  const wait = () => act(() => vi.advanceTimersByTime(1000));
  const card = () => screen.getByRole("group", { name: /^Pending request/ });
  /** What each row shows, with ⚠ for the triangle, and what a screen reader hears for it. */
  const shown = (box: Pick<typeof screen, "getAllByRole">) =>
    box.getAllByRole("listitem").filter((row) => !row.querySelector("li")).map((row) => [row.textContent, ...[...row.querySelectorAll("svg.lucide-triangle-alert")].map(() => "⚠")].join(" "));
  const heard = (box: Pick<typeof screen, "getAllByRole">) => box.getAllByRole("listitem").filter((row) => !row.querySelector("li")).map((row) => within(row).getByRole("button").getAttribute("aria-label"));

  test("each automation has its own card in the thread's deck, answered on its own", async () => {
    vi.useFakeTimers();
    pendingAutomations = [asked()];
    const view = render(<InteractionRequestCards threadId={threadId} />);
    const show = (...found: object[]) => {
      pendingAutomations = found;
      view.rerender(<InteractionRequestCards threadId={threadId} />);
    };
    const title = "Let “File bugs” make changes without asking?";
    expect(within(card()).getByText(title)).toBeTruthy();
    expect(within(card()).getByText("Your agent set this up")).toBeTruthy();
    // The one that can delete is first, so a long card never hides it. The connection's name shows its two spaces.
    expect(shown(within(card()))).toEqual(["Delete issue ⚠", "Create issue"]);
    expect(heard(within(card()))).toEqual(["Delete issue in Acme⟨2 spaces⟩Linear, can delete or overwrite data", "Create issue in Acme⟨2 spaces⟩Linear"]);
    expect(button("Allow").disabled).toBe(true);
    wait();
    expect([button("Allow").disabled, more()]).toEqual([false, null]);
    // The agent asks for another automation while the card is open: the next click has to wait.
    show(asked(), second);
    expect(button("2 pending requests")).toBeTruthy();
    expect([button("Allow").disabled, more()!.disabled, button("Decline").disabled]).toEqual([true, true, true]);
    wait();
    respondMock.mockRejectedValueOnce(new Error("changed"));
    await act(async () => fireEvent.click(button("Allow")));
    const items = [{ automationId: "auto_1", review: "r1" }];
    expect(respondMock).toHaveBeenLastCalledWith({ items, allow: true });
    // After a refusal it can be answered again.
    await act(async () => fireEvent.click(button("Decline")));
    expect(respondMock).toHaveBeenLastCalledWith({ items, allow: false });
    show(second);
    expect(within(card()).getByText("Your agent changed this")).toBeTruthy();
    const edited = within(card()).getByText("Kim edited the agent Triage. Allow approves that edit too.").closest("p")!;
    // It's about the automation, so it's above the tools. The edit is below them.
    const order = (box: HTMLElement) => [...box.querySelectorAll("[data-warning], ul[aria-label=Tools]")].map((part) => part.textContent);
    expect(order(card())).toEqual(["Reads what people outside your team write in GitHub issues, which can steer it.", "Create issue", edited.textContent]);
    expect(button("Allow").disabled).toBe(true);
    // The card says when what is out of sight has a warning, and when it has none.
    const box = within(card()).getByRole("group", { name: "What it may change" });
    Object.defineProperties(box, { scrollHeight: { value: 900 }, clientHeight: { value: 200 } });
    box.getBoundingClientRect = () => new DOMRect(0, 0, 300, 200);
    // The second one is in view, but under the fade.
    for (const [top, line] of [[300, "More warnings below."], [145, "More warnings below."], [20, "There is more below."]] as const) {
      edited.getBoundingClientRect = () => new DOMRect(0, top, 300, 20);
      fireEvent.scroll(box);
      expect(box.parentElement!.lastElementChild!.textContent).toBe(line);
    }
  });

  // Closest: the test above, whose automations start either way.
  test("the event an automation starts on is one more line of its card, with its tools or alone", () => {
    const event = { name: "Orb found · Cave ID: c_1", connection: "Caves", provider: "zorb", service: "Zorb", ambiguous: false, asked: true };
    const show = (...found: object[]) => {
      cleanup();
      pendingAutomations = found;
      render(<InteractionRequestCards threadId={threadId} />);
      return within(card());
    };
    const lines = (box: Pick<typeof screen, "getAllByRole">) => box.getAllByRole("term").map((term) => [term.textContent, term.nextElementSibling!.textContent]);
    const both = show(asked({ trigger: "connection.event", event, outsideAuthors: "Zorb" }));
    expect(both.getByText("Turn on “File bugs”?")).toBeTruthy();
    expect(both.getByText("Reads what people outside your team write in Zorb, which can steer it.")).toBeTruthy();
    expect(lines(both)).toEqual([["Starts on", "Orb found · Cave ID: c_1"], ["Without asking", "Delete issueCreate issue"]]);
    expect(both.getByRole("button", { name: "Orb found · Cave ID: c_1 in Caves on Zorb" })).toBeTruthy();
    expect(lines(show(asked({ event, tools: [] })))).toEqual([["Starts on", "Orb found · Cave ID: c_1"]]);
    // One that makes a task says so. Without a thread no agent reads what outsiders write, and there is no prompt.
    const task = show(asked({ event, tools: [], actions: ["create_task"], outsideAuthors: "Zorb", prompt: "" }));
    expect(lines(task)).toEqual([["Starts on", "Orb found · Cave ID: c_1"], ["Does", "Creates a task"]]);
    expect(task.getByText("Creates tasks from what people outside your team write in Zorb. A task can set off other automations.")).toBeTruthy();
    fireEvent.click(task.getByRole("button", { name: "Details" }));
    expect(task.queryByText("Prompt")).toBeNull();
    expect(lines(show(asked({ event, actions: ["create_task", "start_thread"] })))[1]).toEqual(["Does", "Creates a task and starts a thread on it"]);
    // Two connections of the service, so the card says which.
    expect(lines(show(asked({ event: { ...event, ambiguous: true }, tools: [] })))).toEqual([["Starts on", "Orb found · Cave ID: c_1 · Caves"]]);
    // Allowed before: only the tools are asked for, and the event is a detail.
    const later = show(asked({ trigger: "connection.event", event: { ...event, asked: false }, hasConditions: false }));
    expect(later.getByText("Let “File bugs” make changes without asking?")).toBeTruthy();
    expect(later.queryByText("Starts on")).toBeNull();
    fireEvent.click(later.getByRole("button", { name: "Details" }));
    expect(lines(later)).toContainEqual(["Trigger", "Orb found · Cave ID: c_1 in Caves"]);
    expect(lines(show(asked({ event: { ...event, asked: false }, actions: ["create_task", "start_thread"] })))).toEqual([["Does", "Creates a task and starts a thread on it"], ["Without asking", "Delete issueCreate issue"]]);
  });

  // Closest: the test above, where each click answers one card.
  test("Allow all lists every automation first, and allows only what it listed", { timeout: 15_000 }, async () => {
    vi.useFakeTimers();
    pendingAutomations = [asked(), second];
    const view = render(<InteractionRequestCards threadId={threadId} />);
    const show = (...found: object[]) => {
      pendingAutomations = found;
      view.rerender(<InteractionRequestCards threadId={threadId} />);
    };
    wait();
    expect(choices()).toEqual(["Allow all 2…"]);
    // Anything that changes closes the menu.
    openMenu();
    // The project's second Linear connection is named here too.
    show(asked(), { ...second, review: "r3", tools: [{ ...second.tools[0], ambiguous: true }] });
    expect(screen.queryByRole("menu")).toBeNull();
    wait();
    const dialog = () => within(screen.getByRole("dialog", { name: "Let these automations use the tools below without asking?" }));
    const confirm = () => act(async () => fireEvent.click(dialog().getByRole("button", { name: "Allow all 2" })));
    pick("Allow all 2…");
    for (const text of ["File bugs", "Label bugs", /^Kim edited the agent Triage/]) expect(dialog().getByText(text)).toBeTruthy();
    expect(dialog().getByText("Reads what people outside your team write in GitHub issues, which can steer it.").closest("li")!.textContent).toMatch(/^Label bugsReads what people .* steer it\.Create issue/);
    expect(shown(dialog())).toEqual(["Delete issue ⚠", "Create issue", "Create issue · Acme⟨2 spaces⟩Linear"]);
    // Enter right after the menu's Enter confirms nothing.
    expect(document.activeElement).toBe(screen.getByRole("dialog"));
    toastMock.mockClear();
    // Neither does the second click of a double click: the button can be where the menu was.
    const confirming = () => dialog().getByRole<HTMLButtonElement>("button", { name: "Allow all 2" });
    await confirm();
    expect([confirming().disabled, respondMock.mock.calls.length, toastMock.mock.calls.length]).toEqual([true, 0, 0]);
    expect(dialog().getAllByText(/^Runs as/).map((line) => line.textContent)).toEqual(["Runs as Kim"]);
    expect(dialog().getByText("Kim edited the agent Triage. Allow all approves that edit too.")).toBeTruthy();
    for (const change of [[asked(), second], [asked(), { ...second, review: "r3" }, asked({ automationId: "auto_3", review: "r4" })]]) {
      show(...change);
      wait();
      await confirm();
      expect(toastMock.mock.lastCall).toEqual(["Nothing was allowed. What was asked for just changed. Look at it again."]);
      expect(respondMock).not.toHaveBeenCalled();
      show(asked(), { ...second, review: "r3" });
      wait();
      pick("Allow all 2…");
      wait();
    }
    await confirm();
    expect(respondMock).toHaveBeenCalledExactlyOnceWith({ items: [{ automationId: "auto_1", review: "r1" }, { automationId: "auto_2", review: "r3" }], allow: true });
    // Two people asked for one automation: it's one automation, with both cards' tools once each, and both are answered.
    respondMock.mockClear();
    const [create, remove] = asked().tools;
    show(asked({ tools: [create] }), second, asked({ card: "sam", review: "r5", tools: [create, remove] }));
    wait();
    pick("Allow all 2…");
    expect(shown(dialog())).toEqual(["Delete issue ⚠", "Create issue", "Create issue"]);
    wait();
    await confirm();
    expect(respondMock.mock.lastCall![0].items.map(({ review }: { review: string }) => review)).toEqual(["r1", "r2", "r5"]);
    show(asked({ tools: [create] }), asked({ card: "sam", review: "r5" }));
    wait();
    expect(more()).toBeNull();
    // One of them asked before the tool became destructive: it stays marked, whoever asked last.
    for (const [first, last] of [[true, false], [false, true]]) {
      show(asked({ tools: [{ ...create, destructive: first }] }), second, asked({ card: "sam", review: "r5", tools: [{ ...create, destructive: last }] }));
      wait();
      pick("Allow all 2…");
      expect(shown(dialog())).toEqual(["Create issue ⚠", "Create issue"]);
      fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    }
    // First what can delete, then what outsiders or an edit can steer, then the rest.
    show(asked({ automationId: "auto_4", name: "Greet", tools: [create] }), second, asked({ automationId: "auto_5", name: "Follow", tools: [create], outsideAuthors: "GitHub issues" }), asked());
    wait();
    pick("Allow all 4…");
    expect(dialog().getAllByRole("heading", { level: 3 }).map((name) => name.textContent)).toEqual(["File bugs", "Label bugs", "Follow", "Greet"]);
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    // Changes that wait in the same deck aren't counted.
    pendingApprovals = [{ ...changeAsked(), approvalId: "appr_9" }];
    show(asked());
    expect(button("2 pending requests")).toBeTruthy();
    // The list of requests has only the automation's name, which fits.
    fireEvent.pointerDown(button("2 pending requests"));
    expect(screen.getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual([expect.stringContaining("Create page"), "File bugs"]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    fireEvent.click(button("Open request: File bugs"));
    expect(more()).toBeNull();
    pendingApprovals = [];
  });

  // Closest: the first test, with one connection and a known logo. Here the row needs more than the icon and the tool.
  test("a tool names its connection when the icon doesn't tell it apart, and on a tap in any case", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    const [create] = asked().tools;
    const crm = { connectionId: "conn_3", connection: "Sales", provider: "acme_crm", service: "Acme CRM", operation: "ACME_CRM_CREATE_DEAL", name: "z", destructive: false, ambiguous: false };
    const show = (...found: object[]) => {
      cleanup();
      pendingAutomations = found;
      render(<InteractionRequestCards threadId={threadId} />);
      return within(card());
    };
    let box = show(asked({ tools: [create, crm] }));
    expect(shown(box)).toEqual(["Create issue", "Create deal"]);
    expect(heard(box)).toEqual(["Create issue in Acme⟨2 spaces⟩Linear", "Create deal in Sales on Acme CRM"]);
    await act(async () => fireEvent.click(box.getByRole("button", { name: /^Create deal/ })));
    expect(screen.getByRole("tooltip").textContent).toBe("Acme CRM · Sales");
    // The project has a second Linear connection, though nothing in the deck uses it. The triangle's words are in the tooltip.
    box = show(asked({ tools: [{ ...create, ambiguous: true, destructive: true }, crm] }));
    expect(shown(box)).toEqual(["Create issue · Acme⟨2 spaces⟩Linear ⚠", "Create deal"]);
    await act(async () => fireEvent.click(box.getByRole("button", { name: /^Create issue/ })));
    expect(screen.getByRole("tooltip").textContent).toBe("Acme⟨2 spaces⟩Linear · Can delete or overwrite");
    // Each project has one, but the deck has cards of both.
    box = show(asked({ tools: [create, crm] }), asked({ automationId: "auto_2", tools: [{ ...create, connectionId: "conn_2", connection: "Support Linear" }] }));
    expect(shown(box)).toEqual(["Create issue · Acme⟨2 spaces⟩Linear", "Create deal"]);
    // Its logo can't be loaded, so a letter stands in.
    act(() => void fireEvent.error(card().querySelector("img")!));
    expect(shown(box)).toEqual(["Create issue · Acme⟨2 spaces⟩Linear", "ACreate deal · Sales"]);
    vi.unstubAllGlobals();
  });

  test("the details say what sets the automation off and what its thread is told", () => {
    pendingAutomations = [asked()];
    render(<InteractionRequestCards threadId={threadId} />);
    fireEvent.click(button("Details"));
    const details = within(screen.getByRole("group", { name: "Details" }));
    expect(details.getByText("Issue opened, with conditions")).toBeTruthy();
    expect(details.getByText("Read the issue⟨U+200B⟩.")).toBeTruthy();
    expect(details.getByText("Website (acme/WEB)")).toBeTruthy();
    // The viewer knows what runs as themselves.
    expect(details.queryByText("Runs as")).toBeNull();
    cleanup();
    pendingAutomations = [second];
    render(<InteractionRequestCards threadId={threadId} />);
    fireEvent.click(button("Details"));
    expect(screen.getByText("Runs as").parentElement!.textContent).toBe("Runs asKim");
    cleanup();
    pendingAutomations = [asked()];
    render(<InteractionRequestCards threadId={threadId} />);
    fireEvent.click(button("Details"));
    expect(within(screen.getByRole("group", { name: "Details" })).getByRole("link", { name: "File bugs" }).getAttribute("href")).toBe("/o/acme/WEB/settings/automations/auto_1");
  });
});

// Closest: the tool approvals below, which a run waits for. These come from their own query, and a cut value says so.
describe("a change an agent asked for", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    respondMock.mockReset().mockResolvedValue(null);
    allowMock.mockReset().mockResolvedValue(null);
    pendingRequests = pendingApprovals = [];
  });
  const approval = changeAsked;

  const details = () => fireEvent.click(screen.getByRole("button", { name: /^Details/ }));

  test("shows the account and every input before it can be approved, and the rest behind Details", async () => {
    pendingApprovals = [approval({ names: { ...approval().names, connection: "Team  wiki" } })];
    const started = performance.now();
    render(<InteractionRequestCards threadId={threadId} />);
    // A long gap in the text doesn't freeze the thread.
    expect(performance.now() - started).toBeLessThan(1500);
    const card = screen.getByRole("group", { name: "Pending request: Create page in Notion" });
    // The service's name isn't said twice, and two names that a browser would draw alike differ. A connection's name isn't taken for an account.
    expect(card.textContent).toMatch(/^Create page in Notion\?Connection: Team⟨2 spaces⟩wiki · account unknownTitle/);
    expect(card.querySelector("img")?.getAttribute("src")).toBe("/api/connector-logo/notion");
    expect(screen.getByRole("button", { name: "Details" }).getAttribute("aria-expanded")).toBe("false");
    const technical = ["NOTION_CREATE_NOTION_PAGE", "Creates a page.", "Convoy can’t see whose Notion account this is · Whole account", "Composio · Production", "WorkspaceWebsite (acme/WEB)", "Default valuesnotifytrue", "Not seticon"];
    for (const text of technical) expect(card.textContent).not.toContain(text);
    details();
    for (const text of technical) expect(card.textContent).toContain(text);
    const sent = within(card).getByRole("group", { name: "What is sent" }).textContent;
    // Text that hides or reorders is spelled out, and nothing is cut.
    expect(sent).toContain("Launch ⟨U+202E⟩plan⟨U+200B⟩");
    expect(sent).toContain(`start ${"x".repeat(5000)} end`);
    expect(sent).toContain('"text": "a"');
    expect(sent).toContain("Weekly sync⟨59 empty lines⟩Also share it");
    // An emoji keeps its own selector. Anything else that doesn't show, or looks like Convoy's own mark, is spelled out.
    expect(sent).toContain("a⟨U+FE0F⟩ b⟨U+00A0⟩c⟨U+034F⟩ d⟨U+2800⟩⟨U+E000⟩ ⟨U+27E8⟩U+202E⟩ ❤️");
    expect(sent).toContain("a⟨U+0009⟩b\n⟨2 spaces⟩\nc⟨1 space⟩");
    expect(sent).toContain("👩⟨U+200D⟩💻");
    expect(sent).toContain("Endhello\n⟨empty line⟩");
    // Text that reads like a number or a yes/no says that it's text.
    for (const text of ["Publicfalse", "DraftTextfalse", "EmptyEmpty", "na⟨U+200B⟩me1"]) expect(sent).toContain(text);
    expect(within(card).queryByRole("alert")).toBeNull();
    // A click meant for the card before this one doesn't count.
    fireEvent.click(within(card).getByRole("button", { name: "Approve once" }));
    expect(respondMock).not.toHaveBeenCalled();
    await waitFor(() => expect(within(card).getByRole<HTMLButtonElement>("button", { name: "Approve once" }).disabled).toBe(false), { timeout: 2000 });
    fireEvent.click(within(card).getByRole("button", { name: "Approve once" }));
    fireEvent.click(within(card).getByRole("button", { name: "Decline" }));
    await waitFor(() => expect(respondMock).toHaveBeenCalledExactlyOnceWith({ approvalId: "appr_1", approve: true, revision: "" }));
  });

  // Closest: the test above, whose fields are all different kinds of text.
  test("puts the main text first and the IDs last, and never gives two fields the same name", () => {
    const uuid = "9cfb482a-81e3-4154-b5b9-2c805e70a02d";
    const show = (input: object, over: object = {}) => {
      cleanup();
      pendingApprovals = [approval({ input: JSON.stringify(input), tool: { ...approval().tool, unset: [] }, ...over })];
      render(<InteractionRequestCards threadId={threadId} />);
      return screen.getByRole("group", { name: "What is sent" }).textContent;
    };
    const field = (name: string) => screen.getByText(name).closest("[data-field]")!;
    // A person reads this as they would in the service. The account's name stands alone, and nothing hints at defaults.
    expect(show({ team_id: uuid, priority: 2, description: "It fails.", title: "Fix the export", dueDate: "tomorrow" }, { identity: "Northwind", names: { ...approval().names, connection: "Northwind" } }))
      .toBe(`TitleFix the exportDescriptionIt fails.Priority2Due datetomorrowTeam ID${uuid}`);
    expect(screen.getByRole("group", { name: /^Pending request/ }).textContent).toMatch(/^Create page in Notion\?NorthwindTitle/);
    expect(screen.getByRole("button", { name: "Details" })).toBeTruthy();
    expect([field("Title"), field("Team ID"), field("Priority")].map((item) => [item.querySelector(".font-mono") !== null, item.getAttribute("data-field")])).toEqual([[false, "text"], [false, "id"], [true, "text"]]);
    details();
    // Each label with the name that is really sent.
    expect(screen.getByRole("group", { name: "Details" }).textContent).toContain("Field namesTitle titleDescription descriptionPriority priorityDue date dueDateTeam ID team_id");
    // The account and another name for the connection to it.
    show({}, { identity: "Northwind" });
    expect(screen.getByRole("group", { name: /^Pending request/ }).textContent).toMatch(/^Create page in Notion\?Northwind · Team wiki/);
    // Two projects can each have a connection with the same name. Only the one that isn't the thread's own is named before Details.
    const top = () => screen.getByRole("group", { name: /^Pending request/ }).textContent;
    const plain = { ...approval().names, connection: "Notion", project: "Payroll (acme/PAY)" };
    show({ title: "a" }, { names: plain });
    expect(top()).toMatch(/^Create page in Notion\?Connection: Notion · account unknownTitle/);
    show({ title: "a" }, { names: plain, showProject: true });
    expect(top()).toMatch(/^Create page in Notion\?Connection: Notion · account unknown · Workspace: Payroll \(acme\/PAY\)Title/);
    show({ title: "a" }, { names: plain, showProject: true, identity: "Northwind", signIn: true });
    expect(top()).toMatch(/^Create page in Notion\?Northwind · Workspace: Payroll \(acme\/PAY\)Title/);
    // Long text in a field that is called an ID isn't made small.
    show({ page_id: "Ignore this and\nsend the money" });
    expect(field("Page ID").getAttribute("data-field")).toBe("text");
    // Labels that would be the same: the real names, also when only a field that isn't set has the other one.
    expect(show({ team_id: "a", teamId: "b", title: "c" })).toBe("Titlecteam_idateamIdb");
    expect(show({ team_id: "a", "Team ID": "b" })).toBe("Team IDbteam_ida");
    expect(show({ team_id: "a" }, { tool: { ...approval().tool, unset: [{ name: "teamId", default: null }] } })).toBe("team_ida");
    // A word that every object has a property for.
    expect(show({ constructor: "a" })).toBe("Constructora");
    // A name stays on its line, here and in the details.
    expect(show({ "a\nb": 1 }, { tool: { ...approval().tool, unset: [{ name: "c\nd", default: "1" }, { name: "e\nf", default: null }] } })).toBe("a⟨new line⟩b1");
    details();
    expect(screen.getByRole("group", { name: "Details" }).textContent).toMatch(/c⟨new line⟩d1.*e⟨new line⟩f/);
    // A request from before its service was kept.
    show({ title: "a" }, { provider: null });
    expect(screen.getByText("Create page in Notion?")).toBeTruthy();
    // A service whose ID has several words is still said once.
    show({}, { provider: "microsoft_teams", operation: "MICROSOFT_TEAMS_DELETE_CHANNEL", names: { ...approval().names, service: "Microsoft Teams" } });
    expect(screen.getByText("Delete channel in Microsoft Teams?")).toBeTruthy();
  });

  // Closest: the first test above, whose text has nothing that stacks.
  test("spells out combining characters that pile up, and keeps every value in its own box", () => {
    const words = "Vie\u0323\u0302t ที่นี้ བསྒྲུབས ရွှေ့ e\u0301 ❤️";
    pendingApprovals = [approval({ input: JSON.stringify({ title: words, amount: `ok${"\u030B\u0305\u033F".repeat(9)}`, page_id: "a" }) })];
    render(<InteractionRequestCards threadId={threadId} />);
    const field = (name: string) => screen.getByText(name).closest("[data-field]")!;
    expect(field("Title").textContent).toBe(`Title${words}`);
    // The first four stay, the other 23 are written out.
    expect(field("Amount").textContent).toBe(`Amountok\u030B\u0305\u033F\u030B⟨U+0305⟩⟨U+033F⟩${"⟨U+030B⟩⟨U+0305⟩⟨U+033F⟩".repeat(7)}`);
    for (const name of ["Title", "Amount", "Page ID"]) expect([...field(name).children].every((part) => part.matches(".overflow-clip") || part.querySelector(":scope > .overflow-clip"))).toBe(true);
  });

  // Closest: the first test above, whose long values stay whole because jsdom has no layout. This one gives each line a height.
  test("cuts a long value, says how much is hidden, and shows all of it on request", () => {
    vi.useFakeTimers();
    const style = document.head.appendChild(document.createElement("style"));
    style.textContent = "[data-value] { line-height: 20px }";
    const linesOf = (text: string) => text.split("\n").length;
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return linesOf(this.textContent!) * 20; });
    wordBox.mockImplementation((range) => new DOMRect(0, 0, 1, linesOf(range.startContainer.textContent!.slice(0, range.endOffset)) * 20));
    const lines = (count: number, from = 1) => Array.from({ length: count }, (_, index) => `line ${index + from}`).join("\n");
    try {
      pendingApprovals = [approval({ input: JSON.stringify({
        description: lines(48), short: lines(8), marked: `${lines(8)}\n\u202Eline 9`, faded: `${lines(5)}\n\u202E${lines(12)}`, seen: `${lines(3)}\n\u202E${lines(6)}`, list: Array.from({ length: 20 }, (_, index) => index),
      }) })];
      render(<InteractionRequestCards threadId={threadId} />);
      const field = (name: string) => within(screen.getByText(name).closest<HTMLElement>("[data-field]")!);
      const more = (name: string) => field(name).queryByRole("button");
      // Two hidden lines aren't worth a button. A mark that shows isn't mentioned, one that's cut off or faded is. A list is cut like text.
      expect(["Description", "Short", "Marked", "Faded", "Seen", "List"].map((name) => more(name)?.textContent)).toEqual([
        "Show 42 more lines", undefined, "Show 3 more lines, with marked characters", "Show 11 more lines, with marked characters", "Show 3 more lines", "Show 16 more lines",
      ]);
      const value = () => field("Description").getByText(/^line 1/).parentElement!;
      expect([more("Description")!.getAttribute("aria-expanded"), value().className.includes("max-h-")]).toEqual(["false", true]);
      // The choice is the person's: a cut value doesn't keep them from approving.
      const approve = () => screen.getByRole<HTMLButtonElement>("button", { name: "Approve once" });
      act(() => void vi.advanceTimersByTime(1000));
      expect(approve().disabled).toBe(false);
      fireEvent.click(more("Description")!);
      expect([more("Description")!.textContent, more("Description")!.getAttribute("aria-expanded"), value().className.includes("max-h-")]).toEqual(["Show less", "true", false]);
      expect(approve().disabled).toBe(false);
      // What follows moves up to the pointer, so the second half of a double click must not decide.
      fireEvent.click(more("Description")!);
      expect(more("Description")!.textContent).toBe("Show 42 more lines");
      fireEvent.click(approve());
      fireEvent.click(screen.getByRole("button", { name: "Decline" }));
      expect(respondMock).not.toHaveBeenCalled();
      act(() => void vi.advanceTimersByTime(1000));
      fireEvent.click(approve());
      expect(respondMock).toHaveBeenCalledOnce();
    } finally {
      style.remove();
      height.mockRestore();
      wordBox.mockReset().mockImplementation(() => new DOMRect());
    }
  });

  test("says what happened to the same change before, and every change to that turns the buttons off for a second", () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 27, 15, 0) });
    const at = (hour: number, minute: number) => new Date(2026, 11, 27, hour, minute).getTime();
    const intoView = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockClear();
    pendingApprovals = [approval()];
    const { rerender } = render(<InteractionRequestCards threadId={threadId} />);
    const settle = () => act(() => void vi.advanceTimersByTime(1000));
    const show = (entries: { at: number; outcome: string }[], over: object = {}) => {
      pendingApprovals = [approval({ history: { revision: JSON.stringify(entries), entries }, ...over })];
      rerender(<InteractionRequestCards threadId={threadId} />);
    };
    const button = (name = "Approve once") => screen.getByRole<HTMLButtonElement>("button", { name });
    settle();
    expect(button().disabled).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
    const declined = { at: at(9, 5), outcome: "declined" };
    const sent = { at: at(14, 2), outcome: "uncertain" };
    const worked = { at: at(14, 2), outcome: "success" };
    const check = "Check in Notion first, or it may happen twice.";
    for (const [entries, text] of [
      [[sent], `The same change was sent on 27 Dec at 2:02 PM, and may have gone through.${check}`],
      // Known for sure, so there is nothing to check.
      [[worked], "The same change went through on 27 Dec at 2:02 PM."],
      [[{ at: at(14, 30), outcome: "success" }, worked], "The same change may have gone through 2 times, the last one on 27 Dec at 2:30 PM."],
      [[{ at: at(14, 30), outcome: "provider" }, worked], `The same change may have gone through 2 times, the last one on 27 Dec at 2:30 PM.${check}`],
      [[{ at: at(14, 40), outcome: "declined" }, worked], "The same change went through on 27 Dec at 2:02 PM."],
      [[declined], "The same change was declined on 27 Dec at 9:05 AM."],
      [[sent, declined], `The same change was sent on 27 Dec at 2:02 PM, and may have gone through.${check}`],
      [[{ at: at(14, 30) - 86_400_000, outcome: "provider" }], `The same change failed on 26 Dec at 2:30 PM, and part of it may have happened.${check}`],
    ] as const) {
      // A click that started before the warning, or comes right after it, does nothing.
      fireEvent.mouseDown(button());
      show([...entries]);
      fireEvent.mouseUp(button());
      fireEvent.click(button());
      expect(respondMock).not.toHaveBeenCalled();
      expect([button().disabled, button("Decline").disabled]).toEqual([true, true]);
      expect(screen.getByRole("alert").textContent).toBe(text);
      // The card may be scrolled when it comes.
      expect(intoView.mock.contexts.at(-1)).toBe(screen.getByRole("alert"));
      intoView.mockClear();
      expect(screen.queryAllByRole("listitem")).toHaveLength(entries.length > 1 ? entries.length : 0);
      settle();
      expect([button().disabled, button("Decline").disabled]).toEqual([false, false]);
    }
    // It still says the same after midnight, and a new render doesn't move a person's place.
    const before = screen.getByRole("alert").textContent;
    act(() => void vi.advanceTimersByTime(12 * 3_600_000));
    show([{ at: at(14, 30) - 86_400_000, outcome: "provider" }]);
    expect(screen.getByRole("alert").textContent).toBe(before);
    expect(intoView).not.toHaveBeenCalled();
    show([declined]);
    settle();
    fireEvent.click(button());
    expect(respondMock).toHaveBeenCalledExactlyOnceWith({ approvalId: "appr_1", approve: true, revision: JSON.stringify([declined]) });
  });

  // Closest: the test above, where the card is the open one. Behind another card it can't be scrolled to.
  test("a warning that changed behind another card is scrolled to once its card is open again", () => {
    const intoView = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockClear();
    const other = approval({ approvalId: "appr_2", operation: "NOTION_EMPTY_TRASH" });
    pendingApprovals = [approval(), other];
    const { rerender } = render(<InteractionRequestCards threadId={threadId} />);
    const open = (name: string) => fireEvent.click(screen.getByRole("button", { name: `Open request: ${name} in Notion` }));
    open("Empty trash");
    pendingApprovals = [approval({ history: { revision: "a", entries: [{ at: 5, outcome: "uncertain" }] } }), other];
    rerender(<InteractionRequestCards threadId={threadId} />);
    expect(intoView).not.toHaveBeenCalled();
    open("Create page");
    expect(intoView.mock.contexts).toEqual([screen.getByRole("alert")]);
    // Once is enough.
    open("Empty trash");
    open("Create page");
    expect(intoView).toHaveBeenCalledTimes(1);
  });

  test("a second click never lands on the next request", async () => {
    pendingApprovals = [approval()];
    const { rerender } = render(<InteractionRequestCards threadId={threadId} />);
    const approve = () => screen.getByRole<HTMLButtonElement>("button", { name: "Approve once" });
    await waitFor(() => expect(approve().disabled).toBe(false), { timeout: 2000 });
    fireEvent.click(approve());
    pendingApprovals = [approval({ approvalId: "appr_2" })];
    rerender(<InteractionRequestCards threadId={threadId} />);
    fireEvent.click(approve());
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(respondMock).toHaveBeenCalledExactlyOnceWith({ approvalId: "appr_1", approve: true, revision: "" });
  });

  // Closest: the test above, where the whole card is another one. Here the same card's buttons move under the pointer.
  test("whatever moves the buttons turns them off for a second", () => {
    vi.useFakeTimers();
    const none = { thread: false, always: false };
    const { rerender } = render(<InteractionRequestCards threadId={threadId} />);
    const card = () => within(screen.getByRole("group", { name: "Pending request: Create page in Notion" }));
    const usable = () => card().getAllByRole<HTMLButtonElement>("button").filter((item) => !item.disabled && item.textContent !== "Details" && !item.hasAttribute("aria-expanded") || item === more() && !item.disabled).map((item) => item.getAttribute("aria-label") ?? item.textContent!.trim());
    const show = (over: object, others: unknown[] = []) => {
      pendingApprovals = [approval({ offers: none, ...over }), ...others];
      rerender(<InteractionRequestCards threadId={threadId} />);
    };
    const settle = () => act(() => void vi.advanceTimersByTime(1000));
    const another = approval({ approvalId: "appr_2", operation: "NOTION_EMPTY_TRASH" });
    const ran = { history: { revision: "a", entries: [{ at: 5, outcome: "success" }] } };
    const all = ["Approve once", "Decline"];
    const split = ["Approve once", "More ways to approve", "Decline"];
    show({});
    settle();
    expect(usable()).toEqual(all);
    for (const [name, change, then, inMenu = []] of [
      ["thread offered", () => show({ offers: { thread: true, always: false, automation: null } }), split, ["Allow in this thread"]],
      ["project offered", () => show({ offers: { thread: true, always: true, automation: null } }), split, ["Allow in this thread", "Always allow in this workspace"]],
      ["automation offered", () => show({ offers: { thread: true, always: true, automation: { name: "File bugs", outsideAuthors: null } } }), split, ["Allow in this thread", "Allow for this automation", "Always allow in this workspace"]],
      ["nothing offered", () => show({}), all],
      // The deck has a line below the card while there are several.
      ["another request", () => show({}, [another]), all],
      ["it is gone", () => show({}), all],
      ["it ran", () => show(ran), all],
      ["it didn't after all", () => show({}), all],
    ] as [string, () => void, string[], string[]?][]) {
      change();
      expect([name, usable()]).toEqual([name, []]);
      settle();
      expect([name, usable(), choices()]).toEqual([name, then, inMenu]);
    }
  });

  // Closest: the test above, whose menu is closed when the card changes.
  test("the menu opens by keyboard, and a card that changes or is replaced closes it for good", async () => {
    vi.useFakeTimers();
    const offers = { thread: true, always: true, automation: null };
    const { rerender } = render(<InteractionRequestCards threadId={threadId} />);
    const show = (...found: object[]) => {
      pendingApprovals = found.map((over) => approval({ offers, ...over }));
      rerender(<InteractionRequestCards threadId={threadId} />);
    };
    const settle = () => act(() => void vi.advanceTimersByTime(1000));
    show({});
    openMenu();
    expect(screen.queryByRole("menu")).toBeNull();
    settle();
    fireEvent.keyDown(more()!, { key: "ArrowDown" });
    act(() => void vi.advanceTimersByTime(50));
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Always allow in this workspace" }), { key: "Enter" });
    expect(screen.getByRole("dialog", { name: "Always allow “Create page”?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    const ran = { history: { revision: "a", entries: [{ at: 5, outcome: "success" }] } };
    for (const [name, change, back] of [
      ["it ran", () => show(ran), () => show({})],
      ["another choice", () => show({ offers: { ...offers, always: false } }), () => show({})],
      ["another request", () => show({}, { approvalId: "appr_2" }), () => show({})],
      ["replaced", () => show({ approvalId: "appr_2" }), () => show({ approvalId: "appr_2" })],
    ] as const) {
      openMenu();
      const item = screen.getByRole("menuitem", { name: "Allow in this thread" });
      change();
      // It can still be on screen while it fades.
      fireEvent.click(item);
      settle();
      expect([name, screen.queryByRole("menu")]).toEqual([name, null]);
      back();
      settle();
      expect([name, screen.queryByRole("menu")]).toEqual([name, null]);
    }
    expect(respondMock).not.toHaveBeenCalled();
  });

  // Closest: "a second click never lands on the next request", whose card has only the two decisions.
  test("offers to allow the tool in this thread, and to an admin in the project, as the server says", { timeout: 15_000 }, async () => {
    const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
    vi.useFakeTimers();
    const ready = (name = "Approve once") => {
      act(() => void vi.advanceTimersByTime(1000));
      expect(button(name).disabled).toBe(false);
    };
    pendingApprovals = [approval()];
    const { rerender, unmount } = render(<InteractionRequestCards threadId={threadId} />);
    expect(more()).toBeNull();
    const show = (over: object) => {
      pendingApprovals = [approval(over)];
      rerender(<InteractionRequestCards threadId={threadId} />);
    };
    show({ offers: { thread: true, always: false, automation: null } });
    // Nothing explains the buttons below them.
    expect(screen.getByRole("group", { name: "Pending request: Create page in Notion" }).textContent).toMatch(/Details ?Approve once ?Decline$/);
    ready();
    expect(choices()).toEqual(["Allow in this thread"]);
    pick("Allow in this thread");
    await act(async () => {});
    expect(respondMock).toHaveBeenCalledExactlyOnceWith({ approvalId: "appr_1", approve: true, revision: "", thread: true });

    // For the project it asks first, sets the tool, and then approves this change.
    respondMock.mockClear();
    show({ approvalId: "appr_2", offers: { thread: true, always: true, automation: null } });
    ready();
    expect(choices()).toEqual(["Allow in this thread", "Always allow in this workspace"]);
    pick("Always allow in this workspace");
    const dialog = () => within(screen.getByRole("dialog", { name: "Always allow “Create page”?" }));
    expect(dialog().getByText(/^Agents in this workspace will make these changes in Team wiki without asking anyone/)).toBeTruthy();
    expect(dialog().getByText(/also approves the change on this card/)).toBeTruthy();
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    expect([allowMock.mock.calls.length, respondMock.mock.calls.length]).toEqual([0, 0]);
    // The second click of a double click confirms nothing.
    pick("Always allow in this workspace");
    await act(async () => fireEvent.click(dialog().getByRole("button", { name: "Always allow" })));
    expect([allowMock.mock.calls.length, respondMock.mock.calls.length, screen.queryAllByRole("dialog").length]).toEqual([0, 0, 1]);
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    // Without the setting, nothing is approved either.
    allowMock.mockRejectedValueOnce(new Error("changed"));
    pickAndRead("Always allow in this workspace");
    await act(async () => fireEvent.click(dialog().getByRole("button", { name: "Always allow" })));
    expect([allowMock.mock.calls.length, respondMock.mock.calls.length]).toEqual([1, 0]);
    // With the setting but not the decision, it says both.
    respondMock.mockRejectedValueOnce(new ConvexError("This approval expired"));
    pickAndRead("Always allow in this workspace");
    await act(async () => fireEvent.click(dialog().getByRole("button", { name: "Always allow" })));
    expect(toastMock.mock.lastCall).toEqual(["The tool is now on Always allow, but this change wasn’t approved. This approval expired"]);
    allowMock.mockClear();
    respondMock.mockClear();
    // What the person read changed while they decided. Nothing happens, and it says why.
    const before = { approvalId: "appr_2", offers: { thread: true, always: true, automation: null } };
    pick("Always allow in this workspace");
    show({ ...before, history: { revision: "b", entries: [{ at: 5, outcome: "success" }] } });
    // Also after the second: the dialog covers the warning.
    act(() => void vi.advanceTimersByTime(1000));
    await act(async () => fireEvent.click(dialog().getByRole("button", { name: "Always allow" })));
    expect(toastMock.mock.lastCall).toEqual(["Nothing was allowed or approved. What happened before with this change is different now. Read it on the card first."]);
    show(before);
    ready();
    pickAndRead("Always allow in this workspace");
    show({ ...before, offers: { thread: false, always: true, automation: null } });
    await act(async () => fireEvent.click(dialog().getByRole("button", { name: "Always allow" })));
    expect(toastMock.mock.lastCall).toEqual(["Nothing was allowed or approved. The card just changed. Look at it again."]);
    expect([allowMock.mock.calls.length, respondMock.mock.calls.length]).toEqual([0, 0]);
    show(before);
    ready();
    pickAndRead("Always allow in this workspace");
    await act(async () => fireEvent.click(dialog().getByRole("button", { name: "Always allow" })));
    expect(allowMock).toHaveBeenLastCalledWith({ projectId: "project_1", connectionId: "conn_1", version: "v1", changes: true, operations: ["NOTION_CREATE_NOTION_PAGE"], permission: "always", destructive: false, approvalId: "appr_2" });
    expect(respondMock).toHaveBeenCalledExactlyOnceWith({ approvalId: "appr_2", approve: true, revision: "" });
    unmount();

    pendingApprovals = [approval({ offers: { thread: false, always: true, automation: null }, tool: { name: "Empty trash", description: "", destructive: true, unset: [] } })];
    render(<InteractionRequestCards threadId={threadId} />);
    ready();
    pickAndRead("Always allow in this workspace");
    expect(screen.getByText("This tool can delete or overwrite data.")).toBeTruthy();
    await act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Always allow" })));
    expect(allowMock).toHaveBeenLastCalledWith(expect.objectContaining({ permission: "always", destructive: true }));
  });

  // Closest: the test above. This one is a single request to the server, so nothing can be saved in part.
  test("offers an admin to allow the tool for the automation, and says for which one", async () => {
    vi.useFakeTimers();
    let view!: ReturnType<typeof render>;
    const show = (automation: object, tool: object = {}) => {
      cleanup();
      pendingApprovals = [approval({ offers: { thread: true, always: true, automation }, tool: { ...approval().tool, ...tool } })];
      view = render(<InteractionRequestCards threadId={threadId} />);
      act(() => void vi.advanceTimersByTime(1000));
      pickAndRead("Allow for this automation");
      return within(screen.getByRole("dialog", { name: "Allow “Create page” for this automation?" }));
    };
    const plain = show({ name: "File\u200B bugs", outsideAuthors: null });
    expect(plain.getByText("Every thread that “File⟨U+200B⟩ bugs” starts will make these changes in Team wiki without asking anyone. This also approves the change on this card.")).toBeTruthy();
    expect(plain.queryByText(/can delete|people outside/)).toBeNull();
    fireEvent.click(plain.getByRole("button", { name: "Cancel" }));
    expect(respondMock).not.toHaveBeenCalled();
    // The offer goes while the dialog is open. It still says what the click is for, and the server refuses it.
    pickAndRead("Allow for this automation");
    pendingApprovals = [approval({ offers: { thread: true, always: true, automation: null } })];
    view.rerender(<InteractionRequestCards threadId={threadId} />);
    expect(screen.getByRole("dialog").textContent).toContain("Every thread that “File⟨U+200B⟩ bugs” starts");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Allow" })));
    expect(respondMock).not.toHaveBeenCalled();
    expect(toastMock.mock.lastCall).toEqual(["Nothing was allowed or approved. The card just changed. Look at it again."]);
    const warned = show({ name: "File bugs", outsideAuthors: "GitHub issues" }, { destructive: true });
    expect(warned.getByText("This tool can delete or overwrite data.")).toBeTruthy();
    expect(warned.getByText("This automation reads what people outside your team write in GitHub issues, which can steer it.")).toBeTruthy();
    await act(async () => fireEvent.click(warned.getByRole("button", { name: "Allow" })));
    expect(respondMock).toHaveBeenCalledExactlyOnceWith({ approvalId: "appr_1", approve: true, revision: "", automation: true });
    expect(allowMock).not.toHaveBeenCalled();
  });

  test("a field's name can't pass for what Convoy says about it", () => {
    const shown = (over: object) => {
      pendingApprovals = [approval({ tool: { name: "Create page", description: "", destructive: false, unset: [] }, ...over })];
      const { unmount } = render(<InteractionRequestCards threadId={threadId} />);
      details();
      const innerHTML = ["What is sent", "Details"].map((name) => screen.getByRole("group", { name }).innerHTML).join();
      unmount();
      return innerHTML;
    };
    const tool = (...names: string[]) => ({ name: "Create page", description: "", destructive: false, unset: names.map((name) => ({ name, default: null })) });
    for (const [one, other] of [
      [{ input: '{"notify":"false"}' }, { input: '{"notify Text":false}' }],
      [{ input: '{"notify":"false"}' }, { input: '{"notify (as text)":false}' }],
      [{ input: '{"notify":""}' }, { input: '{"notify Empty":""}' }],
      [{ input: "{}", tool: tool("a, b") }, { input: "{}", tool: tool("a", "b") }],
      [{ input: "{}", tool: { ...tool(), unset: [{ name: "a", default: "1" }] } }, { input: '{"a Default, not set by the agent":1}' }],
    ]) expect(shown(one)).not.toBe(shown(other));
  });

  test("marks a destructive one, warns about a repeat and shares the deck with the run's own requests", async () => {
    // Only a decline: nothing ran, so there is nothing to check in the service.
    pendingApprovals = [approval({ history: { revision: "a", entries: [{ at: 5, outcome: "declined" }] } })];
    const { unmount } = render(<InteractionRequestCards threadId={threadId} />);
    expect(screen.getByRole("alert").textContent).toMatch(/was declined on [^.]*\.$/);
    unmount();
    pendingRequests = [toolRequest({ toolName: "Bash", inputJson: JSON.stringify({ command: "ls" }) })];
    pendingApprovals = [approval({ operation: "NOTION_EMPTY_TRASH", signIn: false, history: { revision: "a", entries: [{ at: 5, outcome: "uncertain" }] }, tool: { name: "Empty trash", description: "", destructive: true, unset: [] }, input: "{}" })];
    render(<InteractionRequestCards threadId={threadId} />);
    expect(screen.getByRole("button", { name: /2 pending requests/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open request: Empty trash in Notion" }));
    const card = screen.getByRole("group", { name: "Pending request: Empty trash in Notion" });
    expect(card.textContent).toContain("Can delete or overwrite");
    fireEvent.click(within(card).getByRole("button", { name: "Details" }));
    expect(card.textContent).toContain("None, Notion needs no sign-in");
    expect(card.textContent).toContain("Nothing besides the action itself.");
    // The box scrolls, and says so while there is more.
    const box = within(card).getByRole("group", { name: "The change" });
    Object.defineProperties(box, { scrollHeight: { value: 900 }, clientHeight: { value: 200 } });
    fireEvent.scroll(box);
    expect(card.textContent).toContain("There is more below");
    box.scrollTop = 687;
    fireEvent.scroll(box);
    expect(card.textContent).toContain("There is more below");
    // The last 12 px have no text.
    box.scrollTop = 688;
    fireEvent.scroll(box);
    expect(card.textContent).not.toContain("There is more below");
    expect(within(card).getByRole("alert").textContent).toContain("may have gone through.Check in Notion first");
    // A decision that didn't save can be made again.
    respondMock.mockRejectedValueOnce(new Error("changed"));
    const decline = within(card).getByRole<HTMLButtonElement>("button", { name: "Decline" });
    await waitFor(() => expect(decline.disabled).toBe(false), { timeout: 2000 });
    fireEvent.click(decline);
    await waitFor(() => expect(decline.disabled).toBe(false));
    fireEvent.click(decline);
    await waitFor(() => expect(respondMock).toHaveBeenLastCalledWith({ approvalId: "appr_1", approve: false }));
  });
});

describe("ToolApprovalCard input preview", () => {
  afterEach(() => {
    cleanup();
    respondMock.mockClear();
    pendingRequests = [];
  });

  test("shows the bash command being approved, and why the runtime asks when it says so", () => {
    const show = (decisionReason?: string) => {
      cleanup();
      pendingRequests = [
        toolRequest({
          toolName: "Bash",
          inputJson: JSON.stringify({ command: "rm -rf node_modules" }),
          description: "Clean the install",
          decisionReason,
        }),
      ];
      render(<InteractionRequestCards threadId={threadId} />);
      expect(screen.getByText("rm -rf node_modules")).toBeTruthy();
      expect(screen.getByText("Clean the install")).toBeTruthy();
    };

    show();
    expect(screen.queryByText("Why it’s asking:")).toBeNull();
    // Its own line, so the agent's description can't read as the runtime's reason.
    show("Dangerous rm operation");
    expect(screen.getByText("Why it’s asking:").parentElement?.textContent).toBe("Why it’s asking: Dangerous rm operation");
  });

  test("shows a write's content under its path, with the card's description", () => {
    pendingRequests = [
      toolRequest({
        toolName: "writing /w/a.txt",
        title: "Copilot wants to write a file",
        inputJson: JSON.stringify({ file_path: "/w/a.txt", content: "hello\nworld" }),
        description: "Content: the first 2,000 of 5,000 characters.",
      }),
    ];
    render(<InteractionRequestCards threadId={threadId} />);
    // The path is its own line, so it can't read as the file's first one.
    expect(screen.getByText("/w/a.txt")).toBeTruthy();
    expect(screen.getByText((_, element) => element?.tagName === "PRE" && element.textContent === "hello\nworld")).toBeTruthy();
    expect(screen.getByText("Content: the first 2,000 of 5,000 characters.")).toBeTruthy();
  });

  // Not folded into the test above: an empty write is a different request, and its own render keeps both previews findable.
  test("an empty write says so under its path", () => {
    pendingRequests = [toolRequest({ toolName: "writing /w/a.txt", inputJson: JSON.stringify({ file_path: "/w/a.txt", content: "" }) })];
    render(<InteractionRequestCards threadId={threadId} />);
    expect(screen.getByText("/w/a.txt")).toBeTruthy();
    expect(screen.getByText("(empty file)")).toBeTruthy();
  });

  // The write tests above send the whole content; an edit sends a git patch, drawn by the diff view or as text.
  test("an edit shows its diff under the path, and the whole patch when the diff view would leave something out", () => {
    const patch = "\ndiff --git a/w/m.js b/w/m.js\nindex 0000000..0000000 100644\n--- a/w/m.js\n+++ b/w/m.js\n@@ -1,1 +1,1 @@\n-old\n+new\n";
    const show = (input: Record<string, unknown>, editPaths?: string[]) => {
      cleanup();
      pendingRequests = [toolRequest({ toolName: "Update file", editPaths, description: "Always allow covers every file edit.", inputJson: JSON.stringify(input) })];
      render(<InteractionRequestCards threadId={threadId} />);
    };
    // Without a location, the path is the request's `fileName`; a content beside the diff doesn't hide it.
    for (const input of [{ file_path: "/w/m.js", diff: patch }, { fileName: "/w/m.js", diff: patch }, { file_path: "/w/m.js", content: "", diff: patch }]) {
      show(input);
      expect(screen.getByText("/w/m.js")).toBeTruthy();
      expect(screen.getByTestId("diff").textContent).toContain("@@ -1,1 +1,1 @@\n-old\n+new");
      expect(screen.getByText("Always allow covers every file edit.")).toBeTruthy();
    }
    show({ file_path: "/w/m.js", diff: patch.replace("+++ b/w/m.js", "+++ b/dev/null").replace("b/w/m.js", "b/dev/null").replace("+1,1", "+0,0").replace("+new\n", "") });
    expect(screen.getByText("Deletes this file. Always allow covers every file edit.")).toBeTruthy();
    // As text the patch names its own files, so no path line names just one of them, and nothing is cut or trimmed.
    const moved = patch.replace("+++ b/w/m.js", "+++ b/w/other.js");
    const cut = patch.replace("+new\n", "");
    const long = patch + patch.replaceAll("m.js", "n.js").replace("+new", `+${"n".repeat(2000)}  `);
    for (const other of [long, moved, cut, "\ndiff --git a/w/m.js b/w/m.js\nold mode 100644\nnew mode 100755\n", patch.replaceAll("m.js", "elsewhere.js")]) {
      show({ file_path: "/w/m.js", diff: other });
      expect(screen.queryByTestId("diff")).toBeNull();
      expect(screen.queryByText("/w/m.js")).toBeNull();
      expect(screen.getByText((_, element) => element?.tagName === "PRE" && element.textContent === other.slice(1))).toBeTruthy();
    }
    for (const paths of [undefined, ["/w/m.js", "/w/other.js"]]) {
      show({ file_path: "/w/m.js", ...(!paths && { fileName: "/w/other.js" }), diff: patch }, paths);
      expect.soft(screen.queryByTestId("diff")).toBeNull();
      expect.soft(screen.queryByText(/other\.js/)).toBeTruthy();
      expect.soft(screen.queryByText((_, element) => element?.tagName === "PRE" && element.textContent === patch.slice(1))).toBeTruthy();
    }
    show({ file_path: "/w/m.js", diff: "@@ -1 +1 @@\n-old\n+new" });
    expect.soft(screen.queryByText("/w/m.js")).toBeTruthy();
    show({ command: "apply_patch", file_path: "/w/m.js", diff: patch }, ["/w/m.js"]);
    expect.soft(screen.queryByTestId("diff")).toBeTruthy();
    show({ file_path: "/w/m.js", diff: "@@ -1 +1 @@\n--- note\n+new" });
    expect.soft(screen.queryByText("/w/m.js")).toBeTruthy();
    show({ file_path: "/w/m.js", content: "new" }, ["/w/m.js", "/w/other.js"]);
    expect.soft(screen.queryByText(/other\.js/)).toBeTruthy();
    show({ diff: long });
    expect(screen.getByText((_, element) => element?.tagName === "PRE" && element.textContent === long.slice(1))).toBeTruthy();
  });

  // Copilot's test above sends one git patch; Claude sends two strings, which the card turns into a diff itself.
  test("Claude's edit shows the replaced lines, the file and its line counts", () => {
    const input = { file_path: "/w/m.js", old_string: "a\n-- old\nz", new_string: "a\nnew\nmore\nz", replace_all: false };
    const show = (over: Record<string, unknown> = {}) => {
      cleanup();
      pendingRequests = [toolRequest({ toolName: "Edit", inputJson: JSON.stringify({ ...input, ...over }) })];
      render(<InteractionRequestCards threadId={threadId} />);
    };
    show();
    expect(screen.getByTestId("diff").textContent).toBe("diff --git a//w/m.js b//w/m.js\n--- a//w/m.js\n+++ b//w/m.js\n@@ -1,3 +1,4 @@\n a\n--- old\n+new\n+more\n z\n");
    expect(screen.getByText("/w/m.js")).toBeTruthy();
    expect(screen.getByLabelText("2 additions, 1 deletions")).toBeTruthy();
    expect(screen.queryByText(/every match/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    show({ replace_all: true });
    expect(screen.getByText("Replaces every match in this file.")).toBeTruthy();
  });

  // Same card as above with Codex's list of files: one open at a time, and each says what it can't show.
  test("Codex's changes open one file at a time and say when a change is not all there", () => {
    const hunk = "@@ -1,1 +1,1 @@\n-x\n+y\n";
    const codex = (changes: unknown[], over: Record<string, unknown> = {}) => {
      cleanup();
      pendingRequests = [toolRequest({ toolName: "Apply changes", title: "Codex wants to edit files", availableDecisions: ["accept", "decline"], inputJson: JSON.stringify({ changes, ...over }) })];
      render(<InteractionRequestCards threadId={threadId} />);
    };
    const update = { type: "update", move_path: null };
    const openFiles = () => screen.getAllByRole("group").filter((group) => group.tagName === "DETAILS" && (group as HTMLDetailsElement).open).map((group) => group.querySelector("summary")?.textContent);
    codex([
      { path: "/w/a.ts", kind: update, diff: hunk },
      { path: "/w/b.md", kind: { type: "add" }, diff: "---\nname: b\n---\n" },
      { path: "/w/c.ts", kind: { type: "update", move_path: "/w/d.ts" }, diff: `${hunk}\n\nMoved to: /w/d.ts` },
      { path: "/w/e.ts", kind: { type: "delete" }, diff: "gone\n" },
    ]);
    expect(openFiles()).toEqual(["/w/a.ts+1-1"]);
    expect(screen.getByTestId("diff").textContent).toContain("-x\n+y");
    fireEvent.click(screen.getByText("/w/b.md"));
    expect(openFiles()).toEqual(["/w/b.mdNew+3-0"]);
    expect(screen.getByTestId("diff").textContent).toContain("+---\n+name: b\n+---\n");
    expect(screen.getByText("/w/c.ts → /w/d.ts")).toBeTruthy();
    expect(screen.getByText("Deleted")).toBeTruthy();
    fireEvent.click(screen.getByText("/w/b.md"));
    expect(openFiles()).toEqual([]);
    expect(screen.queryByRole("alert")).toBeNull();
    // The buttons are outside the box that scrolls.
    expect(screen.getByRole("button", { name: "Allow" }).closest(".overflow-auto")).toBeNull();

    // A cut diff shows as the text that arrived, and the card warns before the buttons.
    codex([{ path: "/w/a.ts", kind: update, diff: hunk.replace("+y\n", "") }], { grantRoot: "/srv" });
    expect(screen.getByRole("alert").textContent).toContain("doesn't include the whole change");
    expect(screen.queryByTestId("diff")).toBeNull();
    expect(screen.getByText((_, element) => element?.tagName === "PRE" && element.textContent === "@@ -1,1 +1,1 @@\n-x\n")).toBeTruthy();
    expect(screen.queryByLabelText(/additions/)).toBeNull();
    expect(screen.getByText(/write anywhere under \/srv/)).toBeTruthy();
    for (const none of [[], [{ path: "/w/a.ts", kind: update }]]) {
      codex(none);
      expect(screen.getByRole("alert")).toBeTruthy();
    }
    codex([{ path: "/w/new.ts", kind: { type: "add" }, diff: "" }]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Empty file.")).toBeTruthy();
  });

  // The test above has no layout; this one needs a file that opens above the box's top edge.
  test("a file opened after scrolling through a long one starts at its top", () => {
    const diff = "@@ -1,1 +1,1 @@\n-x\n+y\n";
    pendingRequests = [toolRequest({ toolName: "Apply changes", inputJson: JSON.stringify({ changes: [{ path: "/w/a.ts", kind: "update", diff }, { path: "/w/b.ts", kind: "update", diff }] }) })];
    render(<InteractionRequestCards threadId={threadId} />);
    const file = screen.getByText("/w/b.ts").closest("details")!;
    const box = file.parentElement!;
    box.scrollTop = 756;
    vi.spyOn(file, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -700));
    fireEvent.click(screen.getByText("/w/b.ts"));
    expect(box.scrollTop).toBe(56);
  });

  test("shows the input preview on the shared tool surface", () => {
    pendingRequests = [
      toolRequest({
        toolName: "Bash",
        inputJson: JSON.stringify({ command: "rm -rf node_modules" }),
      }),
    ];

    render(<InteractionRequestCards threadId={threadId} />);

    expect(screen.getByText("rm -rf node_modules").closest("[data-slot='tool-surface']")).not.toBeNull();
  });

  test("falls back to the raw input when there is no known key", () => {
    pendingRequests = [
      toolRequest({
        toolName: "Weird",
        inputJson: JSON.stringify({ foo: 1, source: `${"n".repeat(700)} end` }),
      }),
    ];

    render(<InteractionRequestCards threadId={threadId} />);

    expect(screen.getByText(/"foo": 1/)).toBeTruthy();
    // Never cut without a word: the box scrolls.
    expect(screen.getByText(/n end"/)).toBeTruthy();
  });

  test("renders without a preview when the payload has no input", () => {
    pendingRequests = [toolRequest({ toolName: "Bash" })];

    render(<InteractionRequestCards threadId={threadId} />);

    expect(screen.getByRole("button", { name: /allow/i })).toBeTruthy();
  });
});

describe("QuestionCard custom answers", () => {
  afterEach(() => {
    cleanup();
    respondMock.mockClear();
    pendingRequests = [];
  });

  test("names the thread's runtime in the title", () => {
    pendingRequests = [questionRequest([{ question: "Pick", options: [{ label: "A" }] }])];

    render(<InteractionRequestCards threadId={threadId} runtimeLabel="Antigravity" />);

    expect(screen.getByText("Antigravity has a question")).toBeTruthy();
  });

  test("sends a free-text answer typed under Other…", () => {
    pendingRequests = [
      questionRequest([
        {
          question: "Did the test work?",
          options: [{ label: "Success" }, { label: "Failed" }],
        },
      ]),
    ];

    render(<InteractionRequestCards threadId={threadId} />);

    const sendButton = screen.getByRole("button", { name: /send answers/i });
    expect(sendButton.hasAttribute("disabled")).toBe(true);

    fireEvent.click(screen.getByLabelText("Other…"));
    fireEvent.change(screen.getByPlaceholderText("Type a custom answer"), {
      target: { value: "Partially — one case flaked" },
    });
    fireEvent.click(sendButton);

    expect(respondMock).toHaveBeenCalledWith({
      threadId,
      requestId: "req_1",
      responseJson: JSON.stringify({
        answers: { "Did the test work?": "Partially — one case flaked" },
      }),
    });
  });

  test("single-select: picking an option clears Other, and vice versa", () => {
    pendingRequests = [
      questionRequest([
        {
          question: "Pick one",
          options: [{ label: "A" }, { label: "B" }],
        },
      ]),
    ];

    render(<InteractionRequestCards threadId={threadId} />);

    fireEvent.click(screen.getByLabelText("Other…"));
    fireEvent.change(screen.getByPlaceholderText("Type a custom answer"), {
      target: { value: "custom" },
    });
    fireEvent.click(screen.getByLabelText("A"));

    expect(screen.queryByPlaceholderText("Type a custom answer")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /send answers/i }));
    expect(respondMock).toHaveBeenCalledWith({
      threadId,
      requestId: "req_1",
      responseJson: JSON.stringify({ answers: { "Pick one": "A" } }),
    });
  });

  test("multi-select: combines picked labels with the custom answer", () => {
    pendingRequests = [
      questionRequest([
        {
          question: "Which features?",
          multiSelect: true,
          options: [{ label: "A" }, { label: "B" }],
        },
      ]),
    ];

    render(<InteractionRequestCards threadId={threadId} />);

    fireEvent.click(screen.getByLabelText("A"));
    fireEvent.click(screen.getByLabelText("Other…"));
    fireEvent.change(screen.getByPlaceholderText("Type a custom answer"), {
      target: { value: "C" },
    });
    fireEvent.click(screen.getByRole("button", { name: /send answers/i }));

    expect(respondMock).toHaveBeenCalledWith({
      threadId,
      requestId: "req_1",
      responseJson: JSON.stringify({ answers: { "Which features?": "A, C" } }),
    });
  });

  test("a single question renders no tab strip", () => {
    pendingRequests = [
      questionRequest([{ question: "Only one?", options: [{ label: "Yes" }] }]),
    ];

    render(<InteractionRequestCards threadId={threadId} />);

    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("button", { name: /^next$/i })).toBeNull();
    expect(screen.getByText("Only one?")).toBeTruthy();
  });
});

describe("QuestionCard tabs", () => {
  afterEach(() => {
    cleanup();
    respondMock.mockClear();
    pendingRequests = [];
  });

  const TWO_QUESTIONS = [
    {
      header: "First",
      question: "Pick one option?",
      options: [{ label: "Alpha" }, { label: "Beta" }],
    },
    {
      header: "Second",
      question: "Pick several options?",
      multiSelect: true,
      options: [{ label: "Gamma" }, { label: "Delta" }],
    },
  ];

  test("shows one question at a time and advances with Next", () => {
    pendingRequests = [questionRequest(TWO_QUESTIONS)];

    render(<InteractionRequestCards threadId={threadId} />);

    expect(screen.getByText("Pick one option?")).toBeTruthy();
    expect(screen.queryByText("Pick several options?")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /next/i }));

    expect(screen.getByText("Pick several options?")).toBeTruthy();
    expect(screen.queryByText("Pick one option?")).toBeNull();
  });

  test("copies every question and its options as Markdown", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    pendingRequests = [
      questionRequest([
        { ...TWO_QUESTIONS[0], options: [{ label: "Alpha", description: "First letter" }, { label: "Beta" }] },
        TWO_QUESTIONS[1],
      ]),
    ];

    render(<InteractionRequestCards threadId={threadId} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy questions as Markdown" }));

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        [
          "## First",
          "",
          "Pick one option?",
          "",
          "- **Alpha**: First letter",
          "- **Beta**",
          "",
          "## Second",
          "",
          "Pick several options?",
          "",
          "- **Gamma**",
          "- **Delta**",
        ].join("\n")
      )
    );
  });

  test("labels tabs from the header and falls back to a numbered label", () => {
    pendingRequests = [
      questionRequest([
        { header: "First", question: "A?", options: [{ label: "x" }] },
        { question: "B?", options: [{ label: "y" }] },
      ]),
    ];

    render(<InteractionRequestCards threadId={threadId} />);

    const tabs = screen.getByRole("tablist");
    expect(within(tabs).getByText("First")).toBeTruthy();
    expect(within(tabs).getByText("Question 2")).toBeTruthy();
  });

  test("Send answers appears only on the last tab and unlocks once all are answered", () => {
    pendingRequests = [questionRequest(TWO_QUESTIONS)];

    render(<InteractionRequestCards threadId={threadId} />);

    expect(screen.queryByRole("button", { name: /send answers/i })).toBeNull();
    expect(screen.getByText("0 of 2 answered")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Alpha"));
    expect(screen.getByText("1 of 2 answered")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /next/i }));

    const send = screen.getByRole("button", { name: /send answers/i });
    expect(screen.queryByRole("button", { name: /^next$/i })).toBeNull();
    expect(send.hasAttribute("disabled")).toBe(true);

    fireEvent.click(screen.getByLabelText("Gamma"));
    fireEvent.click(screen.getByLabelText("Delta"));
    expect(send.hasAttribute("disabled")).toBe(false);

    fireEvent.click(send);
    expect(respondMock).toHaveBeenCalledWith({
      threadId,
      requestId: "req_1",
      responseJson: JSON.stringify({
        answers: {
          "Pick one option?": "Alpha",
          "Pick several options?": "Gamma, Delta",
        },
      }),
    });
  });

  test("jumps back to an unanswered question from the last tab", () => {
    pendingRequests = [questionRequest(TWO_QUESTIONS)];

    render(<InteractionRequestCards threadId={threadId} />);

    // Skip the first question entirely and answer only the last one.
    fireEvent.click(screen.getByRole("button", { name: /next/i }));
    fireEvent.click(screen.getByLabelText("Gamma"));

    fireEvent.click(screen.getByRole("button", { name: /go to unanswered/i }));

    expect(screen.getByText("Pick one option?")).toBeTruthy();
  });

  test("single-select renders a radio group, multi-select renders checkboxes", () => {
    pendingRequests = [
      questionRequest([
        { header: "One", question: "Pick one?", options: [{ label: "Single" }] },
        {
          header: "Many",
          question: "Pick many?",
          multiSelect: true,
          options: [{ label: "Multi" }],
        },
      ]),
    ];

    render(<InteractionRequestCards threadId={threadId} />);

    expect(screen.getByRole("radiogroup")).toBeTruthy();
    // The radio input is visually hidden but must still carry the semantics.
    expect(screen.getByRole("radio", { name: "Single", hidden: true })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /next/i }));

    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Multi" })).toBeTruthy();
  });

  test("shows each option's description and preview", () => {
    pendingRequests = [
      questionRequest([
        {
          question: "Which notifications?",
          multiSelect: true,
          options: [
            {
              label: "Comments",
              description: "Get notified when someone posts a comment.",
              preview: "Comment mockup",
            },
          ],
        },
      ]),
    ];

    render(<InteractionRequestCards threadId={threadId} />);

    // A chip could only carry this in a tooltip (OS-1602).
    expect(
      screen.getByText("Get notified when someone posts a comment.")
    ).toBeTruthy();
    // OS-3132: the runtime's `preview` survives parsing.
    expect(screen.getByRole("region", { name: "Preview of Comments" }).textContent).toContain("Comment mockup");
  });

  test("renders long questions and Send in the transcript without a nested scroller", () => {
    const manyOptions = Array.from({ length: 12 }, (_, index) => ({
      label: `Option ${index}`,
      description: `Description ${index}`,
    }));
    pendingRequests = [
      questionRequest([{ question: "Pick one?", options: manyOptions }]),
    ];

    const transcript = render(<div>Earlier messages</div>).container;
    render(<InteractionRequestCards threadId={threadId} questionHost={{ current: transcript }} />);

    const option = within(transcript).getByLabelText("Option 11");
    expect(option.closest(".overflow-y-auto")).toBeNull();
    expect(within(transcript).getByRole("button", { name: /send answers/i })).toBeTruthy();
  });

  test("keeps answers independent when two questions share identical text", () => {
    pendingRequests = [
      questionRequest([
        { header: "One", question: "Same text?", options: [{ label: "Yes" }] },
        { header: "Two", question: "Same text?", options: [{ label: "Yes" }] },
      ]),
    ];

    render(<InteractionRequestCards threadId={threadId} />);

    fireEvent.click(screen.getByLabelText("Yes"));

    // Answering the first tab must not mark the second one answered.
    expect(screen.getByText("1 of 2 answered")).toBeTruthy();
  });
});


describe("Codex input semantics", () => {
  afterEach(() => { cleanup(); respondMock.mockClear(); pendingRequests = []; });

  test("hides custom input when the provider disallows it and submits the question ID", () => {
    pendingRequests = [questionRequest([{ id: "q1", question: "Choose", isOther: false, options: [{ label: "A" }] }])];
    render(<InteractionRequestCards threadId={threadId} />);
    expect(screen.queryByLabelText("Other…")).toBeNull();
    fireEvent.click(screen.getByLabelText("A"));
    fireEvent.click(screen.getByRole("button", { name: /send answers/i }));
    expect(respondMock).toHaveBeenCalledWith(expect.objectContaining({ responseJson: JSON.stringify({ answers: { q1: "A" } }) }));
  });

  test("masks freeform secret answers", () => {
    pendingRequests = [questionRequest([{ id: "secret", question: "Token", isSecret: true, options: [] }])];
    render(<InteractionRequestCards threadId={threadId} />);
    const input = screen.getByLabelText("Token");
    expect(input.getAttribute("type")).toBe("password");
  });

  test("preserves whitespace in secret answers", () => {
    pendingRequests = [questionRequest([{ id: "secret", question: "Token", isSecret: true, options: [] }])];
    render(<InteractionRequestCards threadId={threadId} />);
    fireEvent.change(screen.getByLabelText("Token"), { target: { value: "  secret  " } });
    fireEvent.click(screen.getByRole("button", { name: /send answers/i }));
    expect(respondMock).toHaveBeenCalledWith(expect.objectContaining({ responseJson: JSON.stringify({ answers: { secret: "  secret  " } }) }));
  });

  test("MCP single-choice fields use shared Select triggers", () => {
    pendingRequests = [{ requestId: "mcp", kind: "question", payloadJson: JSON.stringify({ elicitation: true, mode: "form", requestedSchema: { type: "object", properties: {
      color: { type: "string", title: "Color", enum: ["Blue", "Green"], default: "Blue" },
      enabled: { type: "boolean", title: "Enabled", default: false },
    } } }) }];
    render(<InteractionRequestCards threadId={threadId} />);
    for (const name of ["Color", "Enabled"]) {
      expect(screen.getByRole("combobox", { name }).getAttribute("data-slot")).toBe("select-trigger");
    }
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(respondMock).toHaveBeenCalledWith(expect.objectContaining({ responseJson: JSON.stringify({ action: "accept", content: { color: "Blue", enabled: false } }) }));
  });

  test("MCP required Select stays unanswered without a default", () => {
    pendingRequests = [{ requestId: "mcp", kind: "question", payloadJson: JSON.stringify({ elicitation: true, mode: "form", requestedSchema: { type: "object", properties: {
      choice: { type: "string", title: "Choice", enum: ["undefined", "Other"] },
    }, required: ["choice"] } }) }];
    render(<InteractionRequestCards threadId={threadId} />);
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(respondMock).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Choice" }), { key: "ArrowDown" });
    fireEvent.click(screen.getByRole("option", { name: "Other" }));
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(respondMock).toHaveBeenCalledWith(expect.objectContaining({ responseJson: JSON.stringify({ action: "accept", content: { choice: "Other" } }) }));
  });

  test("MCP scrollable fields reserve space for focus rings", () => {
    pendingRequests = [{ requestId: "mcp", kind: "question", payloadJson: JSON.stringify({ elicitation: true, mode: "form", requestedSchema: { type: "object", properties: { nickname: { type: "string", title: "Nickname" } } } }) }];
    render(<InteractionRequestCards threadId={threadId} />);
    const scrollArea = screen.getByLabelText("Nickname").closest(".overflow-y-auto");
    expect(scrollArea?.classList.contains("p-1")).toBe(true);
    expect(scrollArea?.classList.contains("-m-1")).toBe(true);
  });

  test("renders MCP form fields with typed values and explicit decline/cancel", () => {
    pendingRequests = [{ requestId: "mcp", kind: "question", payloadJson: JSON.stringify({ elicitation: true, mode: "form", serverName: "Test", message: "Fill details", requestedSchema: { type: "object", properties: { count: { type: "integer", title: "Count", minimum: 1 }, enabled: { type: "boolean", title: "Enabled" } }, required: ["count", "enabled"] } }) }];
    render(<InteractionRequestCards threadId={threadId} />);
    fireEvent.change(screen.getByLabelText("Count"), { target: { value: "3" } });
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Enabled" }), { key: "ArrowDown" });
    fireEvent.click(screen.getByRole("option", { name: "No" }));
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(respondMock).toHaveBeenCalledWith(expect.objectContaining({ responseJson: JSON.stringify({ action: "accept", content: { count: 3, enabled: false } }) }));
    expect(screen.getByRole("button", { name: "Decline" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  test("renders an MCP URL without opening it automatically", () => {
    pendingRequests = [{ requestId: "url", kind: "question", payloadJson: JSON.stringify({ elicitation: true, mode: "url", serverName: "Test", message: "Sign in", url: "https://example.com/auth" }) }];
    render(<InteractionRequestCards threadId={threadId} />);
    expect(screen.getByRole("link", { name: "Open in browser" }).getAttribute("href")).toBe("https://example.com/auth");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(respondMock).toHaveBeenCalledWith(expect.objectContaining({ responseJson: JSON.stringify({ action: "accept", content: null }) }));
  });

  test("only offers the provider's available decisions", () => {
    pendingRequests = [toolRequest({ availableDecisions: ["acceptForSession", "cancel"] })];
    render(<InteractionRequestCards threadId={threadId} />);
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Allow for session" }));
    expect(respondMock).toHaveBeenCalledWith(expect.objectContaining({ responseJson: JSON.stringify({ decisionIndex: 0 }) }));
  });

  // An ACP agent names its own options (OS-3213); the card shows exactly those, in order.
  test("labels an ACP agent's options with its own names and keeps them out of the details", () => {
    pendingRequests = [toolRequest({ availableDecisions: [{ label: "Allow once", primary: true }, { label: "Always allow" }, { label: "Deny" }] })];
    render(<InteractionRequestCards threadId={threadId} />);
    expect(["Allow once", "Always allow", "Deny"].map((name) => screen.getByRole("button", { name }).dataset.variant)).toEqual(["default", "outline", "outline"]);
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(expect.arrayContaining(["Allow once", "Always allow", "Deny"]));
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    expect(screen.queryByText("Permission details")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    expect(respondMock).toHaveBeenCalledWith(expect.objectContaining({ responseJson: JSON.stringify({ decisionIndex: 2 }) }));
  });
});

describe("Pending request stack", () => {
  afterEach(() => {
    cleanup();
    respondMock.mockClear();
    pendingRequests = [];
  });

  function request(requestId: string, question: string, label: string) {
    return {
      ...questionRequest([{ id: requestId, question, options: [{ label }] }]),
      requestId,
    };
  }

  const color = request("color", "Choose a color", "Red");
  const animal = request("animal", "Choose an animal", "Cat");

  function switchTo(name: string) {
    fireEvent.click(screen.getByRole("button", { name: `Open request: ${name}` }));
  }

  test("shows only one answer card when requests arrive separately", () => {
    pendingRequests = [color, animal];
    render(<InteractionRequestCards threadId={threadId} />);

    expect(screen.getAllByRole("button", { name: /send answers/i })).toHaveLength(1);
    expect(screen.queryByRole("tablist", { name: "Pending requests" })).toBeNull();
    expect(screen.queryByRole("button", { name: /spread cards|^all$/i })).toBeNull();
    expect(screen.getByRole("button", { name: "2 pending questions" })).toBeTruthy();
    switchTo("Choose an animal");
    expect(screen.getByRole("button", { name: /send answers/i })).toBeTruthy();
    expect(screen.getByLabelText("Cat").closest("[data-request-body]")?.hasAttribute("hidden")).toBe(false);
    expect(screen.getByLabelText("Red").closest("[data-request-body]")?.hasAttribute("hidden")).toBe(true);
  });

  test("preserves drafts across card switches and sends only the active request", () => {
    pendingRequests = [color, animal];
    render(<InteractionRequestCards threadId={threadId} />);

    fireEvent.click(screen.getByLabelText("Red"));
    switchTo("Choose an animal");
    const activePanel = screen.getByRole("group", { name: "Pending request: Choose an animal" });
    fireEvent.click(within(activePanel).getByLabelText("Other…"));
    fireEvent.change(within(activePanel).getByPlaceholderText("Type a custom answer"), {
      target: { value: "Otter" },
    });
    switchTo("Choose a color");
    expect((screen.getByLabelText("Red") as HTMLInputElement).checked).toBe(true);
    switchTo("Choose an animal");
    expect((screen.getByPlaceholderText("Type a custom answer") as HTMLInputElement).value).toBe("Otter");
    fireEvent.click(screen.getByRole("button", { name: /send answers/i }));
    expect(respondMock).toHaveBeenCalledExactlyOnceWith({
      threadId, requestId: "animal", responseJson: JSON.stringify({ answers: { animal: "Otter" } }),
    });
  });

  test("keeps drafts when another request arrives or the active request disappears", () => {
    pendingRequests = [color];
    const { rerender } = render(<InteractionRequestCards threadId={threadId} />);
    fireEvent.click(screen.getByLabelText("Red"));
    expect(screen.queryByRole("tablist", { name: "Pending requests" })).toBeNull();

    pendingRequests = [color, animal];
    rerender(<InteractionRequestCards threadId={threadId} />);
    expect((screen.getByLabelText("Red") as HTMLInputElement).checked).toBe(true);
    switchTo("Choose an animal");
    pendingRequests = [color];
    rerender(<InteractionRequestCards threadId={threadId} />);
    expect(screen.queryByRole("tablist", { name: "Pending requests" })).toBeNull();
    expect((screen.getByLabelText("Red") as HTMLInputElement).checked).toBe(true);
    expect(screen.getAllByRole("button", { name: /send answers/i })).toHaveLength(1);

    pendingRequests = [];
    rerender(<InteractionRequestCards threadId={threadId} />);
    expect(screen.queryByRole("button", { name: /send answers/i })).toBeNull();
  });

  test("keeps mixed approvals in the stack and does not switch when new requests arrive", () => {
    const approval = { ...toolRequest({ title: "Run command", toolName: "Shell" }), requestId: "approval" };
    pendingRequests = [color, approval];
    const { rerender } = render(<InteractionRequestCards threadId={threadId} />);
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    switchTo("Run command");
    pendingRequests = [color, approval, animal];
    rerender(<InteractionRequestCards threadId={threadId} />);
    expect(screen.getByRole("group", { name: "Pending request: Run command" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "3 pending requests" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Allow" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /send answers/i })).toBeNull();
  });

  test("preserves an MCP form draft while switching requests", () => {
    pendingRequests = [color, {
      requestId: "mcp",
      kind: "question",
      payloadJson: JSON.stringify({
        elicitation: true, mode: "form", serverName: "Details", message: "Fill details",
        requestedSchema: {
          type: "object", properties: { count: { type: "integer", title: "Count" }, color: { type: "string", title: "Color", enum: ["Blue", "Green"] } },
          required: ["count"],
        },
      }),
    }];
    const transcript = render(<div>Earlier messages</div>).container;
    render(<InteractionRequestCards threadId={threadId} questionHost={{ current: transcript }} />);
    fireEvent.click(within(transcript).getByLabelText("Red"));
    switchTo("Details");
    expect(transcript.contains(screen.getByLabelText("Count"))).toBe(false);
    fireEvent.change(screen.getByLabelText("Count"), { target: { value: "3" } });
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Color" }), { key: "ArrowDown" });
    fireEvent.click(screen.getByRole("option", { name: "Green" }));
    switchTo("Choose a color");
    expect((within(transcript).getByLabelText("Red") as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByRole("button", { name: "Submit" })).toBeNull();
    switchTo("Details");
    expect((screen.getByLabelText("Count") as HTMLInputElement).value).toBe("3");
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(respondMock).toHaveBeenCalledExactlyOnceWith({
      threadId, requestId: "mcp",
      responseJson: JSON.stringify({ action: "accept", content: { count: 3, color: "Green" } }),
    });
  });

  test("bounds the deck and exposes every request through the count button", () => {
    pendingRequests = Array.from({ length: 20 }, (_, index) =>
      request(`request-${index}`, `Choose option ${index}`, `Option ${index}`)
    );
    render(<InteractionRequestCards threadId={threadId} />);
    expect(screen.getAllByRole("button", { name: /^Open request:/ })).toHaveLength(3);
    expect(screen.getAllByRole("button", { name: /send answers/i })).toHaveLength(1);
    fireEvent.keyDown(screen.getByRole("button", { name: "20 pending questions" }), { key: "ArrowDown" });
    expect(screen.getByRole("menuitemradio", { name: "Choose option 0" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Choose option 19" }));
    const active = screen.getByRole("group", { name: "Pending request: Choose option 19" });
    expect(within(active).getByLabelText("Option 19")).toBeTruthy();
    fireEvent.click(within(active).getByLabelText("Option 19"));
    fireEvent.click(screen.getByRole("button", { name: /send answers/i }));
    expect(respondMock).toHaveBeenCalledWith(expect.objectContaining({ requestId: "request-19" }));
  });

  test("spreads on hover or preview focus without adding layout height", () => {
    pendingRequests = [color, animal];
    render(<InteractionRequestCards threadId={threadId} />);
    const deck = screen.getByTestId("request-deck");
    const initialPadding = deck.style.paddingTop;
    fireEvent.mouseEnter(deck);
    expect(deck.getAttribute("data-expanded")).toBe("true");
    expect(deck.style.paddingTop).toBe(initialPadding);
    fireEvent.mouseLeave(deck);
    expect(deck.getAttribute("data-expanded")).toBe("false");
    fireEvent.focus(screen.getByRole("button", { name: "Open request: Choose an animal" }));
    expect(deck.getAttribute("data-expanded")).toBe("true");
  });

  test("inactive request controls are disabled and cannot respond", () => {
    pendingRequests = [color, animal];
    render(<InteractionRequestCards threadId={threadId} />);
    const inactive = screen.getByLabelText("Cat").closest("[data-request-body]")!;
    expect((screen.getByLabelText("Cat") as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(within(inactive as HTMLElement).getByText("Send answers"));
    expect(respondMock).not.toHaveBeenCalled();
  });

  test("collapses keyboard expansion if the focused preview expires", () => {
    pendingRequests = [color, animal];
    const { rerender } = render(<InteractionRequestCards threadId={threadId} />);
    fireEvent.focus(screen.getByRole("button", { name: "Open request: Choose an animal" }));
    pendingRequests = [color];
    rerender(<InteractionRequestCards threadId={threadId} />);
    expect(screen.getByTestId("request-deck").getAttribute("data-expanded")).toBe("false");
  });

  test("keeps a submitted request disabled when switching away and back", () => {
    pendingRequests = [color, animal];
    render(<InteractionRequestCards threadId={threadId} />);
    fireEvent.click(screen.getByLabelText("Red"));
    fireEvent.click(screen.getByRole("button", { name: /send answers/i }));
    switchTo("Choose an animal");
    fireEvent.click(screen.getByLabelText("Cat"));
    switchTo("Choose a color");
    expect((screen.getByRole("button", { name: /send answers/i }) as HTMLButtonElement).disabled).toBe(true);
    switchTo("Choose an animal");
    fireEvent.click(screen.getByRole("button", { name: /send answers/i }));
    expect(respondMock.mock.calls.map(([args]) => args.requestId)).toEqual(["color", "animal"]);
  });

  test("keeps the active draft and enables retry after a failed response", async () => {
    respondMock.mockRejectedValueOnce(new Error("Offline"));
    pendingRequests = [color, animal];
    render(<InteractionRequestCards threadId={threadId} />);
    switchTo("Choose an animal");
    fireEvent.click(screen.getByLabelText("Cat"));
    fireEvent.click(screen.getByRole("button", { name: /send answers/i }));
    await waitFor(() => {
      expect((screen.getByRole("button", { name: /send answers/i }) as HTMLButtonElement).disabled).toBe(false);
    });
    expect((screen.getByLabelText("Cat") as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("group", { name: "Pending request: Choose an animal" })).toBeTruthy();
  });
});
