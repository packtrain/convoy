/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import { expectEmptyState, expectVerticallyCentered } from "@/test-utils/empty-state";
import { NotificationsSubpage } from "./notifications-subpage";

const unreadOnlyMock = vi.hoisted(() => ({ current: true }));
const resultsMock = vi.hoisted(() => ({ current: [] as unknown[] }));

vi.mock("convex/react", () => ({
  useQuery: () => 0,
  useMutation: () => vi.fn(),
  usePaginatedQuery: () => ({ results: resultsMock.current, status: "Exhausted", loadMore: vi.fn() }),
}));
vi.mock("@/convex/_generated/api", () => ({
  api: { notifications: { core: { unreadCount: "unreadCount", markAllAsRead: "markAllAsRead", list: "list" } } },
}));
vi.mock("@/lib/notifications/filter-storage", () => ({
  readNotificationsUnreadOnly: () => unreadOnlyMock.current,
  writeNotificationsUnreadOnly: vi.fn(),
}));
vi.mock("@/lib/notifications/hooks/use-notification-preferences", () => ({
  useNotificationPreferences: () => ({ loading: true, isEnabled: () => true, setChannel: vi.fn() }),
}));

function renderSubpage() {
  return render(<NotificationsSubpage project={{ _id: "proj_1" as Id<"projects">, organizationId: "org_1" as Id<"organizations"> }} onBack={vi.fn()} />);
}

describe("NotificationsSubpage", () => {
  afterEach(() => {
    cleanup();
    unreadOnlyMock.current = true;
    resultsMock.current = [];
  });

  // docs/specs/agent-attribution.md#notifications
  test("a notification about an agent's write shows the runtime icon, not a letter", () => {
    resultsMock.current = [{
      _id: "notification_1",
      _creationTime: Date.now(),
      userId: "user_2",
      type: "task.status_changed",
      actorUserId: "user_1",
      attribution: { kind: "thread", projectId: "proj_1", threadId: "thread_1", messageId: "message_1", cliType: "codex" },
      projectId: "proj_1",
      subject: { kind: "task", id: "task_1" },
      read: false,
      snapshot: { taskRef: "OS-1", taskTitle: "Ship it", actorName: "Codex for Alice", newStatus: "In Progress" },
      orgSlug: "acme",
      projectAlias: "OS",
    }];
    const { container } = renderSubpage();

    expect(container.textContent).toContain("Codex for Alice");
    expect(container.querySelector("[data-slot='avatar-fallback'] svg")).not.toBeNull();
    // A notification is a direct link: it opens the task page (docs/specs/task-page.md#entry-points).
    expect(container.querySelector("a[href='/o/acme/OS/tasks/OS-1']")).not.toBeNull();
  });

  // docs/specs/cli-thread-cancel-processing.md#stopping-from-the-cli-and-mcp-os-2875
  test("an unread agent stop reads as a stop in muted text, without the failure wash", () => {
    resultsMock.current = [{
      _id: "notification_1",
      _creationTime: Date.now(),
      userId: "user_1",
      type: "thread.failed",
      projectId: "proj_1",
      subject: { kind: "thread", id: "thread_1" },
      read: false,
      snapshot: { threadTitle: "Worker", threadCliType: "claude-code", actorName: "Claude Code", threadStoppedByAgent: true },
      orgSlug: "acme",
      projectAlias: "OS",
    }];
    const { container, getByText } = renderSubpage();

    const verb = getByText("was stopped by another agent");
    expect(verb.className).toContain("text-muted-foreground");
    expect(container.textContent).not.toContain("failed");
    expect(container.querySelector(".bg-destructive\\/5")).toBeNull();
  });

  // docs/specs/notifications.md#automation-paused. Extends the agent-write test: another subject kind's icon and link.
  test("an Automation the run limit paused shows the Automations icon and links to its page", () => {
    resultsMock.current = [{
      _id: "notification_1",
      _creationTime: Date.now(),
      userId: "user_1",
      type: "automation.paused",
      projectId: "proj_1",
      subject: { kind: "automation", id: "auto_1" },
      read: false,
      snapshot: { actorName: "Review PRs", automationRuns: 100 },
      orgSlug: "acme",
      projectAlias: "OS",
    }];
    const { container } = renderSubpage();

    expect(container.textContent).toContain("Review PRs");
    expect(container.textContent).toContain("was paused after 100 runs in an hour");
    expect(container.querySelector("[data-slot='avatar-fallback'] svg")).not.toBeNull();
    expect(container.querySelector("a[href='/o/acme/OS/settings/automations/auto_1']")).not.toBeNull();

    // docs/specs/automations.md#a-list-an-automation-uses-is-archived-or-deleted: the same row, another reason.
    resultsMock.current = [{ ...(resultsMock.current[0] as object), type: "automation.list_unavailable", snapshot: { actorName: "Import bugs" } }];
    const { container: listRow } = renderSubpage();
    expect(listRow.textContent).toContain("can't create its task: its List is archived or deleted");
  });

  // docs/specs/notifications.md#artifact-comments. Closest is the Automation row above: another subject kind's line and link.
  test("an artifact comment row names the artifact and opens it on the comment", () => {
    resultsMock.current = [{
      _id: "notification_1",
      _creationTime: Date.now(),
      userId: "user_1",
      type: "artifact.commented",
      projectId: "proj_1",
      subject: { kind: "artifact", id: "artifact_1" },
      read: false,
      snapshot: { actorName: "Anna", artifactName: "Runbook", artifactCommentId: "comment_1" },
      orgSlug: "acme",
      projectAlias: "OS",
    }];
    const { container } = renderSubpage();

    expect(container.textContent).toContain("Anna");
    expect(container.textContent).toContain("commented on");
    expect(container.textContent).toContain("Runbook");
    expect(container.querySelector("a[href='/o/acme/OS/artifacts/artifact_1?comment=comment_1']")).not.toBeNull();
  });

  test("an empty unread inbox is the shared empty state, centered in the panel", () => {
    const { container } = renderSubpage();

    const content = container.querySelector<HTMLElement>("[data-slot=sidebar-content]")!;
    const empty = expectEmptyState("You're all caught up", { boundary: content });
    expectVerticallyCentered(empty, content);
    // Not the first-run line: read notifications exist behind the filter.
    expect(empty.textContent).toContain("No unread notifications.");
  });

  test("an empty inbox with read items shown says there are no notifications yet", () => {
    unreadOnlyMock.current = false;
    renderSubpage();

    expect(expectEmptyState("No notifications yet")).toBeDefined();
  });
});
