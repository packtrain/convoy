/**
 * @vitest-environment jsdom
 */
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import { MobileMenuPanel } from "./mobile-menu-panel";

const project = vi.hoisted(() => ({ _id: "project_web", organizationId: "org_1", alias: "WEB" }));

vi.mock("@/lib/routing/use-current-project", () => ({ useCurrentProject: () => ({ project, projects: [project] }) }));
vi.mock("@/components/blocks/sidebar/nav-main", () => ({
  NavMain: ({ onAddTask }: { onAddTask: () => void }) => <button onClick={onAddTask}>Add task</button>,
}));
vi.mock("@/components/blocks/sidebar/nav-lists", () => ({ NavLists: () => <a href="#inbox">Inbox</a> }));
vi.mock("@/components/blocks/sidebar/nav-footer", () => ({
  NavFooter: ({ onToggleNotifications }: { onToggleNotifications: () => void }) => <button onClick={onToggleNotifications}>Notifications</button>,
}));
vi.mock("@/components/blocks/sidebar/nav-projects", () => ({ NavProjects: () => <div>Projects nav</div> }));
vi.mock("@/components/blocks/sidebar/pinned-projects", () => ({
  PinnedProjects: ({ currentProjectId }: { currentProjectId?: string }) => <a href="#pin">Pins around {currentProjectId}</a>,
}));
vi.mock("@/components/blocks/sidebar/nav-user", () => ({ NavUser: () => <div>User nav</div> }));
vi.mock("@/components/blocks/sidebar/notifications-subpage", () => ({
  NotificationsSubpage: (props: { project: { _id: string } }) => <div>Notifications of {props.project._id}</div>,
}));
vi.mock("@/components/blocks/getting-started", () => ({
  GettingStartedCard: ({ compact }: { compact?: boolean }) => <div>Getting started {compact ? "row" : "card"}</div>,
}));

afterEach(cleanup);

test("shows the sidebar's rows, opens the project's notifications, and closes on a link", () => {
  const onClose = vi.fn();
  const onAddTask = vi.fn();
  const { container } = render(
    <MobileMenuPanel organizationId={"org_1" as Id<"organizations">} organizationSlug="acme" onAddTask={onAddTask} onClose={onClose} />
  );
  expect(container.textContent).toBe("Projects navPins around project_webAdd taskInboxGetting started rowNotificationsUser nav");

  fireEvent.click(screen.getByRole("button", { name: "Add task" }));
  expect(onAddTask).toHaveBeenCalledOnce();

  fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
  expect(screen.getByText("Notifications of project_web")).toBeDefined();
  expect(onClose).not.toHaveBeenCalled();

  fireEvent.click(screen.getByText("Inbox"));
  expect(onClose).toHaveBeenCalledOnce();
});
