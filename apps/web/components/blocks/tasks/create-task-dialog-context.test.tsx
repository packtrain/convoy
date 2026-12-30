/**
 * @vitest-environment jsdom
 */
// Closest: app-sidebar.test.tsx, which wraps the sidebar in this provider but never reads the List it passes on.
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import { CreateTaskDialogProvider } from "./create-task-dialog-context";

const mocks = vi.hoisted(() => ({ pathname: "" }));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useParams: () => ({ projectAlias: "WEB" }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("convex/react", () => ({
  useQuery: () => [{ _id: "project_web", alias: "WEB", defaultViewList: { type: "list", ref: "SPRINT", name: "Sprint" } }],
}));
vi.mock("./create-task-dialog", () => ({
  CreateTaskDialog: ({ activeListRef }: { activeListRef: string | null }) => <output>{String(activeListRef)}</output>,
}));

afterEach(cleanup);

test.each([
  ["the default view list when the project opened on it", "/o/acme/WEB", "SPRINT"],
  ["the default view list on the board too", "/o/acme/WEB/kanban", "SPRINT"],
  ["the List in the URL", "/o/acme/WEB?list=NOW", "NOW"],
  ["no List from Archived", "/o/acme/WEB?archived=true", "null"],
  ["no List from a page that shows none", "/o/acme/WEB/threads", "null"],
])("Add task starts in %s", (_case, url, expected) => {
  mocks.pathname = url.split("?")[0];
  window.history.replaceState(null, "", url);
  render(
    <CreateTaskDialogProvider organizationId={"org_1" as Id<"organizations">} organizationSlug="acme" activeProjectAlias="WEB">
      {null}
    </CreateTaskDialogProvider>
  );
  expect(screen.getByRole("status").textContent).toBe(expected);
});
