/**
 * @vitest-environment jsdom
 */
import { act, renderHook, render } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { ResourceMentionSubscriptions } from "./subscriptions";
import { useResourceMentions } from "./use-resource-mentions";

const convex = vi.hoisted(() => ({ data: {} as Record<string, unknown>, live: {} as Record<string, unknown>, alias: "OS" }));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  type Query = Parameters<typeof getFunctionName>[0];
  return {
    useQuery: (ref: Query) => convex.data[getFunctionName(ref)],
    useQueries: (queries: Record<string, { query: Query; args: unknown }>) => {
      convex.live = Object.fromEntries(Object.values(queries).map(({ query, args }) => [getFunctionName(query), args]));
      return Object.fromEntries(Object.entries(queries).map(([key, { query }]) => [key, convex.data[getFunctionName(query)]]));
    },
  };
});
vi.mock("@/lib/navigation", () => ({ useRouteParams: () => ({ projectAlias: convex.alias }) }));

const AGENTS = "agents/projectAgents:listByProject";
const WORKFLOWS = "workflows/core:listByProject";
const AUTOMATIONS = "automations/core:listNames";
const PEOPLE = "projects/members:listAssignable";
const PROJECTS = "projects/core:listByOrganization";
const projectId = "project_1" as Id<"projects">;
const agent = (id: string, name: string) => ({ _id: id, name, description: "Reviews", appearance: { color: "#888888" }, createdAt: 0 });

beforeEach(() => {
  convex.live = {};
  convex.data = {
    [AGENTS]: [agent("a1xxxx1", "Reviewer"), agent("a1xxxx2", "reviewer"), agent("a3", "Builder")],
    [WORKFLOWS]: [{ _id: "w1", name: "Deploy", createdAt: 0 }],
    [PEOPLE]: [
      { _id: "p1xxxx1", name: "Sam Lee", email: "sam@acme.com", role: "member" },
      { _id: "p1xxxx2", name: "Sam Lee", email: "sam@contoso.com", role: "viewer" },
    ],
    [AUTOMATIONS]: [{ _id: "u1", name: "Nightly", paused: true, triggerKind: "pull_request.opened", createdAt: 0 }],
  };
});

test("reads only the list an open query searches, and tells same-name results apart", () => {
  const { result } = renderHook(() => useResourceMentions(projectId));
  expect(convex.live).toEqual({});

  act(() => result.current.setScope("agent"));
  expect(convex.live).toEqual({ [AGENTS]: { projectId } });
  const { agent: agents, workflow } = result.current.items;
  expect(workflow).toBeNull();
  // Same name, description and creation time: the end of the ID still differs.
  expect(agents).toMatchObject([
    { label: "Builder", hint: "Reviews" },
    { label: "reviewer", distinction: expect.stringMatching(/ · xxxx2$/) },
    { label: "Reviewer", distinction: expect.stringMatching(/ · xxxx1$/) },
  ]);
  expect(agents).toHaveProperty([0], expect.not.objectContaining({ distinction: expect.anything() }));

  // CR round 1: a failed list is that list's own problem.
  convex.data[WORKFLOWS] = new Error("Too many bytes read");
  act(() => result.current.setScope("all"));
  expect(result.current.items.workflow).toBeInstanceOf(Error);
  expect(result.current.items.automation).toMatchObject([{ id: "u1", hint: "Pull request opened", paused: true }]);
  // OS-3441: people have no creation date to show.
  expect(result.current.items.person).toEqual([
    { kind: "person", id: "p1xxxx1", label: "Sam Lee", hint: "sam@acme.com", distinction: "xxxx1" },
    { kind: "person", id: "p1xxxx2", label: "Sam Lee", hint: "sam@contoso.com", distinction: "xxxx2" },
  ]);
});

// The composer reuses these subscriptions only while the arguments are the same.
test.each([
  ["project-admin", "OS", 4],
  // CR round 1: the URL may spell the alias in lowercase.
  ["project-admin", "os", 4],
  ["viewer", "OS", 0],
])("the layout keeps the open project's lists subscribed for a role that can run threads: %s at /%s", (myRole, alias, count) => {
  convex.alias = alias;
  convex.data[WORKFLOWS] = new Error("Too many bytes read");
  convex.data[PROJECTS] = [{ _id: "other", alias: "XX", myRole }, { _id: projectId, alias: "OS", myRole }];
  render(<ResourceMentionSubscriptions organizationId={"org_1" as Id<"organizations">} organizationSlug="acme" />);
  expect(Object.values(convex.live)).toEqual(Array(count).fill({ projectId }));
});
