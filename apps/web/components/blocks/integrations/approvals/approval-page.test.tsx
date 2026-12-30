/** @vitest-environment jsdom */
// New file: interaction-request-cards.test.tsx covers the card in a thread. The page has its own loading, missing and decided states.
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ApprovalPage } from "./approval-page";

const { query, decide } = vi.hoisted(() => ({ query: vi.fn(), decide: vi.fn() }));
const convex = { query };
vi.mock("convex/react", () => ({ useConvex: () => convex, useMutation: () => decide, useAction: () => vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({}),
  usePathname: () => "/o/acme/OS/approvals/appr_1",
  useParams: () => ({ organizationSlug: "acme", projectAlias: "OS", approvalId: "appr_1" }),
}));
afterEach(cleanup);
Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });

const approval = (over: object = {}) => ({
  projectId: "p", connectionId: "c", version: "v1", offers: { thread: false, always: false, automation: null },
  approvalId: "appr_1", provider: "notion", operation: "NOTION_CREATE_PAGE", status: "pending", outcome: null, thread: null, told: false, expiresAt: 9e15, identity: "acme", signIn: true, showProject: true, outdated: false, stillRuns: null, history: { revision: "", entries: [] }, input: '{"title":"Plan"}',
  tool: { name: "Create page", description: "", destructive: false, unset: [] },
  names: { connection: "Team wiki", service: "Notion", gateway: "Production", resource: "Whole account", project: "Website (acme/OS)" },
  ...over,
});

test("a request opened by its link is decided there, and says what came of it", async () => {
  query.mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(approval()).mockResolvedValueOnce(approval({ history: { revision: "a", entries: [{ at: 5, outcome: "success" }] } })).mockResolvedValue(approval({ status: "approved" }));
  decide.mockResolvedValue(null);
  render(<ApprovalPage />);
  expect(screen.getByRole("status", { name: "Loading the request" })).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  const approve = await screen.findByRole<HTMLButtonElement>("button", { name: "Approve once" });
  expect(screen.getByText("acme · Team wiki · Workspace: Website (acme/OS)")).toBeTruthy();
  // The page isn't subscribed, so a refusal reads the request again: the same change may have run since.
  decide.mockRejectedValueOnce(new Error("The same change ran"));
  await waitFor(() => expect(approve.disabled).toBe(false), { timeout: 2000 });
  await act(async () => fireEvent.click(approve));
  expect(screen.getByRole("alert").textContent).toContain("The same change went through");
  const again = screen.getByRole<HTMLButtonElement>("button", { name: "Approve once" });
  expect(again.disabled).toBe(true);
  await waitFor(() => expect(again.disabled).toBe(false), { timeout: 2000 });
  await act(async () => fireEvent.click(again));
  expect(decide).toHaveBeenLastCalledWith({ approvalId: "appr_1", approve: true, revision: "a" });
  // Nothing tells an agent outside a thread.
  expect(await screen.findByText(/Go back to your agent and tell it/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Approve once" })).toBeNull();
  expect(query).toHaveBeenLastCalledWith(expect.anything(), { organizationSlug: "acme", projectAlias: "OS", approvalId: "appr_1" });
  // Until it runs, it can be taken back.
  query.mockResolvedValue(approval({ status: "declined" }));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Withdraw approval" })));
  expect(decide).toHaveBeenLastCalledWith({ approvalId: "appr_1", approve: false });
  expect(await screen.findByText(/It won’t run/)).toBeTruthy();
  const thread = { organizationSlug: "acme", projectAlias: "WEB", threadId: "thread_1" };
  for (const [found, text] of [
    [null, /check in the service whether the change went through before you ask/i],
    [approval({ status: "used", outcome: "uncertain" }), /doesn’t know if the change went through/],
    [approval({ status: "used", outcome: "provider" }), /Part of the change may have happened/],
    [approval({ status: "approved", expiresAt: 1 }), /It expired before it ran/],
    [approval({ status: "approved", outdated: true }), /this approval doesn’t count anymore/],
    [approval({ status: "approved" }), /^Create page in Notion\. Team wiki, Website \(acme\/OS\)/],
    [approval({ status: "approved", names: { ...approval().names, connection: "Team  wiki" } }), /Team⟨2 spaces⟩wiki/],
    [approval({ expiresAt: 1 }), /The time to decide is over/],
    // Its thread couldn't be reached.
    [approval({ status: "declined", thread }), /Go back to your agent/],
    [approval({ status: "declined", stillRuns: "always" }), /OS\)\. This tool is on Always allow for this workspace, so the agent could still make the change\. Go back/],
    [approval({ status: "declined", stillRuns: "thread" }), /OS\)\. You allowed this tool in the thread, so the agent could still make the change\. Go back/],
    [approval({ status: "declined", thread, told: true }), /told the agent in its thread/],
  ] as const) {
    cleanup();
    query.mockResolvedValue(found);
    render(<ApprovalPage />);
    expect(await screen.findByText(text)).toBeTruthy();
  }
  expect(screen.getByRole("link", { name: "Open the thread" }).getAttribute("href")).toContain("/o/acme/WEB/threads/thread_1");
});

test("a page that stays open stops offering what is over, and asks what came of it", async () => {
  for (const [status, offered, over] of [["pending", "Approve once", /The time to decide is over/], ["approved", "Withdraw approval", /The time to run it is over/]] as const) {
    query.mockReset().mockResolvedValue(approval({ status, expiresAt: Date.now() + 60_000 }));
    render(<ApprovalPage />);
    await screen.findByRole("button", { name: offered });
    let answer: (found: object) => void = () => {};
    query.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    // The computer slept past the deadline, so no timer ran.
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 120_000);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    // Until it knows, it doesn't say that nothing ran.
    expect(screen.getByText(over)).toBeTruthy();
    expect(screen.queryByText(/before it ran|ask again/i)).toBeNull();
    const button = screen.queryByRole<HTMLButtonElement>("button", { name: offered });
    expect(button === null || button.disabled).toBe(true);
    expect(query).toHaveBeenCalledTimes(2);
    await act(async () => answer(approval({ status: "used", outcome: "success", expiresAt: 1 })));
    expect(screen.getByText(/The change went through/)).toBeTruthy();
    expect(query).toHaveBeenCalledTimes(2);
    now.mockRestore();
    cleanup();
  }
  // One that was over already is true as it is.
  query.mockReset().mockResolvedValue(approval({ status: "approved", expiresAt: 1 }));
  render(<ApprovalPage />);
  expect(await screen.findByText(/It expired before it ran/)).toBeTruthy();
  expect(query).toHaveBeenCalledTimes(1);
});
