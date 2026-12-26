/**
 * @vitest-environment jsdom
 */
import type { ReactNode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { claimNotificationDelivery } from "@/lib/notifications/delivery-storage";
import { freshToastItems, MAX_DELIVERY_AGE_MS, NotificationToasts, toastTitle } from "./notification-toasts";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

let feed: unknown = { items: [], watermark: 0 };
let pathname = "/o/acme/web";
const toastMock = vi.fn();
const playSoundMock = vi.fn();
const pushMock = vi.fn();
const dismissMock = vi.fn();

const useQueryMock = vi.fn<(...args: unknown[]) => unknown>(() => feed);
let project: { _id: string } | null = { _id: "proj_1" };
vi.mock("convex/react", () => ({ useQuery: (...args: unknown[]) => useQueryMock(...args) }));
vi.mock("@/lib/routing/use-current-project", () => ({ useCurrentProject: () => ({ project }) }));
vi.mock("@/convex/_generated/api", () => ({
  api: { notifications: { core: { recent: "recent" } } },
}));
vi.mock("sonner", () => ({
  toast: Object.assign((...args: unknown[]) => toastMock(...args), { dismiss: (id: unknown) => dismissMock(id) }),
}));
vi.mock("@/lib/notifications/sound", () => ({
  playNotificationSound: (...args: unknown[]) => playSoundMock(...args),
}));
vi.mock("@/lib/routing/current-org-project-context", () => ({
  useCurrentOrgProject: () => ({ organizationId: "org_1" }),
}));
// Real appRoute: the "already on that thread" check compares its pathname.
vi.mock("@/lib/navigation", async () => ({
  appRoute: (await import("@/lib/navigation/routes")).appRoute,
  useNavigation: () => ({ push: pushMock }),
  useNavigationLocation: () => ({ pathname }),
}));

const item = (id: string, creationTime: number, read = false, readAt?: number) => ({
  id,
  _creationTime: creationTime,
  read,
  ...(readAt !== undefined ? { readAt } : {}),
});

describe("freshToastItems", () => {
  test("keeps unread rows newer than the cursor, oldest first; drops user-read rows", () => {
    const items = [item("d", 40), item("c", 30, true, 30), item("b", 20), item("a", 10)];
    expect(freshToastItems(items, 10, 40).map((row) => row.id)).toEqual(["b", "d"]);
  });

  test("keeps born-read rows (toast-only: read without readAt)", () => {
    const items = [item("b", 20, true), item("a", 10)];
    expect(freshToastItems(items, 5, 20).map((row) => row.id)).toEqual(["a", "b"]);
  });

  test("returns nothing when the cursor is at the newest row", () => {
    expect(freshToastItems([item("a", 10)], 10, 10)).toEqual([]);
  });

  // The burst a tab frozen since this morning would otherwise deliver on wake.
  test("drops rows already older than the delivery window", () => {
    const now = MAX_DELIVERY_AGE_MS + 100;
    const items = [item("fresh", now - 1_000), item("stale", 99)];
    expect(freshToastItems(items, 0, now).map((row) => row.id)).toEqual(["fresh"]);
  });

  test("keeps rows from a clock running behind the server", () => {
    expect(freshToastItems([item("a", 5_000)], 0, 1_000).map((row) => row.id)).toEqual(["a"]);
  });
});

// The real feed item is much wider; these are the only fields `toastTitle` reads.
type TitleItem = Parameters<typeof toastTitle>[0];
const threadItem = (snapshot: Record<string, unknown>) =>
  ({ type: "thread.completed", subject: { kind: "thread", id: "t1" }, snapshot }) as unknown as TitleItem;

describe("toastTitle", () => {
  test("replaces the generic runtime label with its icon", () => {
    const { container } = render(
      <>{toastTitle(threadItem({ actorName: "Claude Code", threadCliType: "claude-code" }))}</>
    );
    expect(container.querySelector("svg")).not.toBeNull();
    expect(screen.queryByText("Claude Code")).toBeNull();
    expect(screen.getByText("finished a run")).toBeTruthy();
  });

  test("keeps a Project agent's own name beside the icon", () => {
    const { container } = render(
      <>{toastTitle(threadItem({ actorName: "Reviewer", threadCliType: "claude-code" }))}</>
    );
    expect(container.querySelector("svg")).not.toBeNull();
    expect(screen.getByText("Reviewer")).toBeTruthy();
  });

  test("falls back to plain text for a runtime with no icon", () => {
    const { container } = render(<>{toastTitle(threadItem({ actorName: "Someone", threadCliType: "other" }))}</>);
    expect(container.querySelector("svg")).toBeNull();
    expect(container.textContent).toBe("Someone finished a run");
  });

  test("an agent's stop reads as a stop, not a failure (OS-2875)", () => {
    const item = { type: "thread.failed", subject: { kind: "thread", id: "t1" }, snapshot: { actorName: "Someone", threadCliType: "other", threadStoppedByAgent: true } } as unknown as TitleItem;
    const { container } = render(<>{toastTitle(item)}</>);
    expect(container.textContent).toBe("Someone was stopped by another agent");
  });

  test("task rows stay plain text", () => {
    const taskItem = {
      type: "task.created",
      subject: { kind: "task", id: "k1" },
      snapshot: { actorName: "Ada", taskRef: "OS-12" },
    } as unknown as TitleItem;
    const { container } = render(<>{toastTitle(taskItem)}</>);
    expect(container.textContent).toBe("Ada created OS-12");
  });
});

const feedRow = (overrides: Record<string, unknown>) => ({
  _id: "n1",
  _creationTime: Date.now(),
  read: false,
  orgSlug: "acme",
  projectAlias: "web",
  type: "thread.completed",
  subject: { kind: "thread", id: "t1" },
  snapshot: { actorName: "Claude Code", threadTitle: "Fix the build" },
  ...overrides,
});

/** Mounts on an empty feed (cursor snaps to 0), then delivers `row`. */
function deliver(row: Record<string, unknown>) {
  feed = { items: [], watermark: 0 };
  const { rerender } = render(<NotificationToasts />);
  feed = { items: [row], watermark: row._creationTime as number };
  rerender(<NotificationToasts />);
}

// Closest: the sound tests deliver a thread row; an automation row has its own text, link, and no sound.
describe("NotificationToasts automation rows", () => {
  test("an Automation the run limit paused toasts its name and count, opens its page, and plays no sound", () => {
    deliver(
      feedRow({ type: "automation.paused", subject: { kind: "automation", id: "auto_1" }, snapshot: { actorName: "Review PRs", automationRuns: 2 } })
    );
    const [title, options] = toastMock.mock.calls[0] as [ReactNode, { description: ReactNode; action: { onClick: () => void } }];
    expect(render(<>{title}</>).container.textContent).toBe("Review PRs was paused after 2 runs in an hour");
    expect(render(<>{options.description}</>).container.textContent).toContain("Open it to resume.");
    options.action.onClick();
    expect(pushMock).toHaveBeenCalledWith(expect.objectContaining({ pathname: "/o/acme/web/settings/automations/auto_1" }));
    expect(playSoundMock).not.toHaveBeenCalled();
  });

  test("an Automation whose List is gone toasts that it can't create its task and opens its page", () => {
    deliver(feedRow({ type: "automation.list_unavailable", subject: { kind: "automation", id: "auto_1" }, snapshot: { actorName: "Import bugs" } }));
    const [title, options] = toastMock.mock.calls[0] as [ReactNode, { description: ReactNode; action: { onClick: () => void } }];
    expect(render(<>{title}</>).container.textContent).toBe("Import bugs can't create its task: its List is archived or deleted");
    expect(render(<>{options.description}</>).container.textContent).toContain("Pick another List, or unarchive it.");
    options.action.onClick();
    expect(pushMock).toHaveBeenCalledWith(expect.objectContaining({ pathname: "/o/acme/web/settings/automations/auto_1" }));
  });
});

// Closest: the automation row above; an artifact row names the artifact and opens it on the comment.
describe("NotificationToasts artifact rows", () => {
  test("an artifact comment toasts the commenter and the artifact's name, opens it on the comment, and plays no sound", () => {
    deliver(
      feedRow({
        type: "artifact.commented",
        subject: { kind: "artifact", id: "artifact_1" },
        snapshot: { actorName: "Anna", artifactName: "Runbook", artifactCommentId: "comment_1" },
      })
    );
    const [title, options] = toastMock.mock.calls[0] as [ReactNode, { description: ReactNode; action: { onClick: () => void } }];
    expect(render(<>{title}</>).container.textContent).toBe("Anna commented on an artifact");
    expect(render(<>{options.description}</>).container.textContent).toContain("Runbook");
    options.action.onClick();
    expect(pushMock).toHaveBeenCalledWith(expect.objectContaining({ pathname: "/o/acme/web/artifacts/artifact_1" }));
    expect((pushMock.mock.calls[0][0] as { query: URLSearchParams }).query.get("comment")).toBe("comment_1");
    expect(playSoundMock).not.toHaveBeenCalled();
  });
});

describe("NotificationToasts sound (OS-1754)", () => {
  test("plays once for an agent-run row it toasts, passing the type and row id", () => {
    deliver(feedRow({}));
    expect(toastMock).toHaveBeenCalledTimes(1);
    expect(playSoundMock.mock.calls).toEqual([["thread.completed", "n1"]]);
  });

  // The tier mapping lives in lib/notifications/sound.ts; here it's forwarding.
  test("forwards the attention types", () => {
    deliver(feedRow({ type: "thread.waiting_input" }));
    expect(playSoundMock.mock.calls).toEqual([["thread.waiting_input", "n1"]]);
  });

  test("does not toast a row another tab already toasted, but still offers the sound", () => {
    claimNotificationDelivery("toast", "n1");
    deliver(feedRow({}));
    expect(toastMock).not.toHaveBeenCalled();
    // Decoupled on purpose: the tab that toasted may be unable to play (OS-1754).
    expect(playSoundMock.mock.calls).toEqual([["thread.completed", "n1"]]);
  });

  test("stays silent for a row that went stale while the tab slept", () => {
    deliver(feedRow({ _creationTime: Date.now() - MAX_DELIVERY_AGE_MS - 1 }));
    expect(toastMock).not.toHaveBeenCalled();
    expect(playSoundMock).not.toHaveBeenCalled();
  });

  test("toasts a row once when two tabs receive it", () => {
    deliver(feedRow({}));
    deliver(feedRow({}));
    expect(toastMock).toHaveBeenCalledTimes(1);
  });

  test("stays silent while that thread's page is open", () => {
    pathname = "/o/acme/web/threads/t1";
    deliver(feedRow({}));
    // An inline fork is on screen with its parent.
    deliver(feedRow({ _id: "n2", subject: { kind: "thread", id: "fork1" }, snapshot: { threadTitle: "Why?", inlineForkOf: "t1" } }));
    pathname = "/o/acme/web";
    expect(toastMock).not.toHaveBeenCalled();
    expect(playSoundMock).not.toHaveBeenCalled();
  });

  // Without the claim, a frozen background tab thaws on focus and replays the
  // row the user already saw on the thread page (within the delivery window).
  test("consumes a row suppressed on a visible thread page, so no other tab replays it", () => {
    pathname = "/o/acme/web/threads/t1";
    deliver(feedRow({}));
    pathname = "/o/acme/web";
    expect(claimNotificationDelivery("toast", "n1")).toBe(false);
    expect(claimNotificationDelivery("sound", "n1")).toBe(false);
  });

  test("does not consume a row suppressed on a hidden thread page — another tab must deliver it", () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    pathname = "/o/acme/web/threads/t1";
    deliver(feedRow({}));
    pathname = "/o/acme/web";
    expect(toastMock).not.toHaveBeenCalled();
    expect(playSoundMock).not.toHaveBeenCalled();
    expect(claimNotificationDelivery("toast", "n1")).toBe(true);
    expect(claimNotificationDelivery("sound", "n1")).toBe(true);
  });

  test("stays silent for task rows", () => {
    deliver(
      feedRow({
        type: "task.created",
        subject: { kind: "task", id: "k1" },
        snapshot: { actorName: "Ada", taskRef: "OS-12", taskTitle: "Ship it" },
      })
    );
    expect(toastMock).toHaveBeenCalledTimes(1);
    expect(playSoundMock).not.toHaveBeenCalled();
  });

  // Extends the task-row test above: the View action's target (docs/specs/task-page.md#entry-points).
  test("a task toast opens the task page, or the project when the row has no ref", () => {
    const taskRow = (snapshot: Record<string, unknown>) =>
      feedRow({ type: "task.created", subject: { kind: "task", id: "k1" }, snapshot: { actorName: "Ada", taskTitle: "Ship it", ...snapshot } });
    const view = () => (toastMock.mock.lastCall?.[1] as { action: { onClick: () => void } }).action.onClick();
    deliver(taskRow({ taskRef: "WEB-12" }));
    view();
    expect(pushMock).toHaveBeenLastCalledWith(expect.objectContaining({ pathname: "/o/acme/web/tasks/WEB-12" }));
    cleanup();

    deliver({ ...taskRow({}), _id: "n2" });
    view();
    expect(pushMock).toHaveBeenLastCalledWith(expect.objectContaining({ pathname: "/o/acme/web" }));
  });

  test("stays silent for a row the recipient can no longer view", () => {
    deliver(feedRow({ orgSlug: undefined, projectAlias: undefined }));
    expect(toastMock).not.toHaveBeenCalled();
    expect(playSoundMock).not.toHaveBeenCalled();
  });

  // Closest existing test: "plays once for an agent-run row it toasts" above
  // checks sound forwarding; this covers the clickable toast surface and target route.
  test("stretches a non-button hit area across the whole toast that opens the target link", () => {
    deliver(feedRow({}));
    const options = toastMock.mock.calls[0]?.[1] as {
      classNames?: { toast?: string; actionButton?: string };
      description?: ReactNode;
      action?: { label: string; onClick: () => void };
    };
    expect(options.classNames?.toast).toContain("cursor-pointer");
    expect(options.action?.label).toBe("View");
    // Sonner never starts a swipe on a <button>, so the hit area must not be one (OS-2715).
    expect(options.classNames?.actionButton ?? "").not.toContain("after:");
    const { container } = render(<>{options.description}</>);
    const hitArea = container.querySelector<HTMLElement>(".absolute.inset-0");
    expect(hitArea).not.toBeNull();
    expect(hitArea?.closest("button")).toBeNull();

    // A drag (a swipe on desktop) ends in a click on the same element; it must not navigate.
    fireEvent.pointerDown(hitArea!, { clientX: 10, clientY: 10 });
    fireEvent.click(hitArea!, { clientX: 80, clientY: 10 });
    expect(pushMock).not.toHaveBeenCalled();

    fireEvent.pointerDown(hitArea!, { clientX: 10, clientY: 10 });
    fireEvent.click(hitArea!, { clientX: 12, clientY: 11 });
    expect(pushMock).toHaveBeenCalledWith(expect.objectContaining({ pathname: "/o/acme/web/threads/t1" }));
    expect(dismissMock).toHaveBeenCalledWith("n1");
  });

  // Closest existing test: "does not toast a row another tab already toasted" above;
  // this one skips for focus, not a claim, so the sound still plays.
  test("does not toast while the user types on a touch device, but still plays the sound", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: coarse)" }));
    const composer = document.createElement("textarea");
    document.body.append(composer);
    composer.focus();
    deliver(feedRow({}));
    composer.remove();
    expect(toastMock).not.toHaveBeenCalled();
    expect(playSoundMock.mock.calls).toEqual([["thread.completed", "n1"]]);
  });
});

// Closest: `deliver` above, which stays on one project.
describe("NotificationToasts project scope (OS-3305)", () => {
  test("reads the current project's feed, and a switch does not toast the next project's backlog", () => {
    feed = { items: [], watermark: 0 };
    const { rerender } = render(<NotificationToasts />);
    expect(useQueryMock.mock.lastCall?.[1]).toMatchObject({ organizationId: "org_1", projectId: "proj_1" });

    const backlog = feedRow({ _id: "backlog" });
    feed = { items: [backlog], watermark: backlog._creationTime };
    project = { _id: "proj_2" };
    rerender(<NotificationToasts />);
    project = { _id: "proj_1" };
    expect(useQueryMock.mock.lastCall?.[1]).toMatchObject({ projectId: "proj_2" });
    expect(toastMock).not.toHaveBeenCalled();
  });
});
