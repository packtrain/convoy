/**
 * @vitest-environment jsdom
 */
import { act, renderHook, render } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { CurrentOrgProjectProvider } from "@/lib/routing/current-org-project-context";
import { ResourceMentionPill } from "./pill";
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
const LISTS = "tasks/lists:listNames";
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
    [LISTS]: [{ _id: "l1", name: "Sprint 2", color: "#3b82f6" }, { _id: "l2", name: "Inbox" }, { _id: "backlog", name: "Backlog" }],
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
  // OS-3511: Lists keep the order the project gave them.
  expect(result.current.items.list).toEqual([{ kind: "list", id: "l1", label: "Sprint 2", color: "#3b82f6" }, { kind: "list", id: "l2", label: "Inbox" }, { kind: "list", id: "backlog", label: "Backlog" }]);
  // OS-3441: people have no creation date to show.
  expect(result.current.items.person).toEqual([
    { kind: "person", id: "p1xxxx1", label: "Sam Lee", hint: "sam@acme.com", distinction: "xxxx1" },
    { kind: "person", id: "p1xxxx2", label: "Sam Lee", hint: "sam@contoso.com", distinction: "xxxx2" },
  ]);
});

// The composer reuses these subscriptions only while the arguments are the same.
test.each([
  ["project-admin", "OS", 5],
  // CR round 1: the URL may spell the alias in lowercase.
  ["project-admin", "os", 5],
  ["viewer", "OS", 0],
])("the layout keeps the open project's lists subscribed for a role that can run threads: %s at /%s", (myRole, alias, count) => {
  convex.alias = alias;
  convex.data[WORKFLOWS] = new Error("Too many bytes read");
  convex.data[PROJECTS] = [{ _id: "other", alias: "XX", myRole }, { _id: projectId, alias: "OS", myRole }];
  render(<ResourceMentionSubscriptions organizationId={"org_1" as Id<"organizations">} organizationSlug="acme" />);
  expect(Object.values(convex.live)).toEqual(Array(count).fill({ projectId }));
});

// OS-3511. Closest: the subscriptions test above, which renders no pill.
test("a List's pill has the icon and color the List dropdown gives it, and no query without a workspace", () => {
  convex.data[PROJECTS] = [{ _id: projectId, alias: "OS", myRole: "viewer" }];
  const pill = (id: string) => <ResourceMentionPill mention={{ kind: "list", id, label: "Thing" }} />;
  const icon = (container: HTMLElement) => container.querySelector("svg")!;
  const inApp = (id: string) =>
    icon(render(<CurrentOrgProjectProvider organizationId={"org_1" as Id<"organizations">} organizationSlug="acme" projectAlias="OS">{pill(id)}</CurrentOrgProjectProvider>).container);
  expect(inApp("l1").classList).toContain("lucide-circle");
  expect(inApp("l1").style.color).toBe("rgb(59, 130, 246)");
  expect(convex.live).toEqual({ [LISTS]: { projectId } });
  expect(inApp("l2").style.color).toBe("");
  expect(inApp("backlog").classList).toContain("lucide-circle-dashed");
  expect(inApp("archived").classList).toContain("lucide-archive");
  // A shared thread's page has neither a workspace nor a signed-in reader.
  convex.live = {};
  expect(icon(render(pill("l1")).container).classList).toContain("lucide-circle");
  expect(convex.live).toEqual({});
});
