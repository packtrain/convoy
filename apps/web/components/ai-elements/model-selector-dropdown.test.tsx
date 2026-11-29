/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { Command } from "@/components/ui/command";
import { ModelSelectorDropdownInput } from "./model-selector-dropdown";

afterEach(cleanup);

// Closest test, dropdown-search-input.test.tsx, covers the input itself, not that this menu uses it.
test("the search input is the flat one the status dropdown uses", () => {
  render(<Command><ModelSelectorDropdownInput placeholder="Search working directories..." /></Command>);
  const input = screen.getByPlaceholderText("Search working directories...");
  expect(input.closest('[data-slot="dropdown-search-input-wrapper"]')).not.toBeNull();
});
