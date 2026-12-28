/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import type { McpToolPayload } from "@/lib/ai-tools/mcp-tool";
import { McpToolPart } from "./mcp-tool-part";

vi.mock("@/components/blocks/integrations", () => import("../../integrations/connectors/use-connector-tool"));
const queries = vi.hoisted(() => vi.fn());
vi.mock("convex/react", async (importOriginal) => ({
  ...await importOriginal<typeof import("convex/react")>(),
  useQueries: queries,
}));

afterEach(cleanup);

const projectId = "project" as Id<"projects">;
const payload: McpToolPayload = {
  server: "convoy", tool: "run_connector", state: "output-available", toolCallId: "call",
  input: { connectionId: "northwind", operation: "LINEAR_LIST_LINEAR_ISSUES" },
  output: { count: 10 },
};
const row = (changes: Partial<McpToolPayload> = {}) => <McpToolPart projectId={projectId} payload={{ ...payload, ...changes }} />;

// DynamicToolPart tests cover raw tools. MCP rows also resolve the project's connections.
test("shows the connected service for runs and searches and keeps the raw disclosure", () => {
  queries.mockReturnValue({ connections: [
    { connectionId: "notes", provider: "notion", service: "Notion" },
    { connectionId: "northwind", provider: "linear", service: "Linear" },
  ] });
  const { rerender } = render(row());
  const run = screen.getByRole("button", { name: /^List issues\s*Linear$/ });
  expect(run.querySelector("svg:not(.lucide)")).toBeTruthy();
  fireEvent.click(run);
  expect(screen.getByText(/LINEAR_LIST_LINEAR_ISSUES/)).toBeTruthy();
  expect(screen.getByText(/"count": 10/)).toBeTruthy();
  rerender(row({ tool: "search_connector_tools", input: { connectionId: "northwind", query: "teams" } }));
  expect(screen.getByRole("button", { name: /^Search tools\s*Linear$/ })).toBeTruthy();
  rerender(row({ input: { connectionId: "notes", operation: "NOTION_SEARCH_PAGES" } }));
  expect(screen.getByRole("button", { name: /^Search pages\s*Notion$/ }).querySelector("img")?.getAttribute("src")).toBe("/api/connector-logo/notion");
});

// The same calls as above, but the answer is a request that a person has to approve first.
test("a change that was only asked for doesn't read like one that was made", () => {
  queries.mockReturnValue({ connections: [{ connectionId: "notes", provider: "notion", service: "Notion" }] });
  const input = { connectionId: "notes", operation: "NOTION_CREATE_PAGE" };
  const asked = { connectionId: "notes", resourceId: "account", approval: { approvalId: "a1", status: "pending", next: "Nothing ran yet." } };
  const { rerender } = render(row({ input, output: asked }));
  expect(screen.getByRole("button", { name: /^Asked to create page\s*Notion$/ })).toBeTruthy();
  // As Claude Code stores it.
  rerender(row({ input, output: [{ type: "text", text: JSON.stringify(asked) }] }));
  expect(screen.getByRole("button", { name: /^Asked to create page\s*Notion$/ })).toBeTruthy();
  // Also when the connection is gone, and for a call that asks for the approval's state.
  rerender(row({ input: { ...input, connectionId: "gone" }, output: { ...asked, connectionId: "gone" } }));
  expect(screen.getByRole("button", { name: /^Asked for a change\s*convoy$/ })).toBeTruthy();
  rerender(row({ input: { approvalId: "a1" }, output: asked }));
  expect(screen.getByRole("button", { name: /^Asked for a change\s*Notion$/ })).toBeTruthy();
  // Another server's answer, and a service's own answer with a field of that name.
  rerender(row({ server: "other", input, output: asked }));
  expect(screen.getByRole("button", { name: /^Run connector\s*other$/ })).toBeTruthy();
  rerender(row({ input, output: { connectionId: "notes", result: { approval: "granted" }, note: null } }));
  expect(screen.getByRole("button", { name: /^Create page\s*Notion$/ })).toBeTruthy();
});

// Closest: the test above, whose calls name their connection. This one has only the approval's ID, and its answer says the rest.
test("a run after an approval shows the service and what it did", () => {
  queries.mockReturnValue({ connections: [{ connectionId: "northwind", provider: "linear", service: "Linear" }, { connectionId: "notes", provider: "notion", service: "Notion" }] });
  const input = { projectId: "project", approvalId: "a1" };
  // The service's own answer has fields of the same names. They don't count.
  const answer = { connectionId: "northwind", resourceId: "account", operation: "LINEAR_CREATE_LINEAR_ISSUE", result: { connectionId: "notes", operation: "NOTION_SEARCH_PAGES" }, note: null };
  const { rerender } = render(row({ input, output: answer }));
  const text = [{ type: "text", text: JSON.stringify(answer) }];
  for (const output of [answer, text, { content: text }, JSON.stringify({ content: text })]) {
    rerender(row({ input, output }));
    expect(screen.getByRole("button", { name: /^Create issue\s*Linear$/ }).querySelector("svg:not(.lucide)")).toBeTruthy();
  }
  // One from before the answer said what ran.
  rerender(row({ input, output: { ...answer, operation: undefined } }));
  expect(screen.getByRole("button", { name: /^Run approved change\s*Linear$/ })).toBeTruthy();
  // Nothing says which connection it was, or the project doesn't have it.
  for (const over of [{ output: undefined, state: "input-available" }, { output: undefined, state: "output-error", errorText: "Used" }, { output: { ...answer, connectionId: "gone" } }] as const) {
    rerender(row({ input, ...over }));
    expect(screen.getByRole("button", { name: /Run connector\s*convoy/ })).toBeTruthy();
  }
});

// Unlike the resolved calls above, these must keep the original MCP server and icon.
test("keeps generic rows for unrelated servers, discovery and unavailable connections", () => {
  queries.mockReturnValue({ connections: [{ connectionId: "northwind", provider: "linear", service: "Linear" }] });
  const { rerender } = render(row({ server: "other" }));
  expect(screen.getByRole("button", { name: /^Run connector\s*other$/ })).toBeTruthy();
  // A long server name is cut.
  expect(screen.getByTitle("other")).toBeTruthy();
  rerender(row({ tool: "list_connectors", input: {} }));
  expect(screen.getByRole("button", { name: /^List connectors\s*convoy$/ })).toBeTruthy();
  rerender(row({ input: { connectionId: "missing", operation: "LINEAR_LIST_LINEAR_TEAMS" } }));
  expect(screen.getByRole("button", { name: /^Run connector\s*convoy$/ }).querySelector(".lucide-plug")).toBeTruthy();
  queries.mockReturnValue({ connections: new Error("unavailable") });
  rerender(row());
  expect(screen.getByRole("button", { name: /^Run connector\s*convoy$/ })).toBeTruthy();
});
