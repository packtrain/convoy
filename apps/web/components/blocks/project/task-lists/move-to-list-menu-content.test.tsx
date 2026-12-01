// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { MoveToListMenuContent } from "./move-to-list-menu-content";
import type { TaskListResultsController } from "./use-task-list-results";

vi.mock("./use-task-list-results", () => ({
  useActiveTaskListResults: () => undefined,
}));

const list = (id: string, ref: string, name: string) =>
  ({ _id: id, ref, name, isDefault: false, color: null }) as never;
const results = {
  query: "",
  setQuery: () => {},
  resetQuery: () => {},
  results: [list("sprintlist1", "SPRINT", "Sprint"), list("laterlist1", "LATER", "Later")],
  isLoading: false,
  isLoadingMore: false,
  hasMore: false,
  loadMore: () => {},
} as unknown as TaskListResultsController;

function renderMenu() {
  const onMoveToList = vi.fn();
  const onAfterSelect = vi.fn();
  render(
    <MoveToListMenuContent
      projectId={"project" as Id<"projects">}
      resultsController={results}
      onMoveToList={onMoveToList}
      onAfterSelect={onAfterSelect}
    />
  );
  return { onMoveToList, onAfterSelect };
}

test("choosing a List moves at once, without a section step", () => {
  const { onMoveToList, onAfterSelect } = renderMenu();
  fireEvent.click(screen.getByText("Sprint"));
  expect(onMoveToList).toHaveBeenCalledWith("SPRINT");
  expect(onAfterSelect).toHaveBeenCalled();
  expect(screen.queryByText("Section in Sprint")).toBeNull();
});

test("the List search uses the shared borderless dropdown search row", () => {
  renderMenu();
  const input = screen.getByPlaceholderText("Search lists...");
  expect(input.closest('[data-slot="dropdown-search-input-wrapper"]')).not.toBeNull();
});
