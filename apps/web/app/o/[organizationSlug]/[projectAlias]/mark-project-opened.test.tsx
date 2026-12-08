/**
 * @vitest-environment jsdom
 */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { CurrentOrgProjectProvider } from "@/lib/routing/current-org-project-context";
import type { Id } from "@/convex/_generated/dataModel";
import { MarkProjectOpened } from "./mark-project-opened";

const useQueryMock = vi.fn();
const markOpenedMock = vi.fn(() => Promise.resolve(null));

vi.mock("convex/react", () => ({
  useQuery: (...args: unknown[]) => useQueryMock(...args),
  useMutation: () => markOpenedMock,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
});

const orgId = "org-1" as Id<"organizations">;
const tree = () => (
  <CurrentOrgProjectProvider organizationId={orgId} organizationSlug="acme" projectAlias="WEB">
    <MarkProjectOpened />
  </CurrentOrgProjectProvider>
);

test("stamps the project once it resolves, and once per mount", async () => {
  useQueryMock.mockReturnValue(undefined);
  const { rerender } = render(tree());
  expect(useQueryMock).toHaveBeenCalledWith(expect.anything(), { organizationId: orgId, alias: "WEB" });
  expect(markOpenedMock).not.toHaveBeenCalled();

  useQueryMock.mockReturnValue({ _id: "project-1" });
  await act(async () => rerender(tree()));
  await act(async () => rerender(tree()));
  expect(markOpenedMock).toHaveBeenCalledTimes(1);
  expect(markOpenedMock).toHaveBeenCalledWith({ id: "project-1" });
});

test("skips the call while this browser stamped the project in the last 24 hours", async () => {
  useQueryMock.mockReturnValue({ _id: "project-1" });
  await act(async () => render(tree()));
  expect(markOpenedMock).toHaveBeenCalledTimes(1);
  cleanup();

  await act(async () => render(tree()));
  expect(markOpenedMock).toHaveBeenCalledTimes(1);
  cleanup();

  localStorage.setItem("convoy.project-opened:project-1", String(Date.now() - 24 * 60 * 60_000 - 1));
  await act(async () => render(tree()));
  expect(markOpenedMock).toHaveBeenCalledTimes(2);
});
