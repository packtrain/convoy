import { describe, expect, test } from "vitest";
import { href } from "@/lib/navigation";
import { buildSetupGroups, resolveGithubSetup, type ProjectSetup } from "./actions";
import type { ProjectRole } from "@/lib/authz/roles";

function destinations(role: ProjectRole, setup: ProjectSetup, listRef: string | null = null) {
  const groups = buildSetupGroups({ organizationSlug: "acme", projectAlias: "WEB", role, listRef, setup });
  return Object.fromEntries(
    groups.flatMap(({ actions }) =>
      actions.map(({ title, target }) => [title, target === "environments" ? target : href(target)])
    )
  );
}

describe("buildSetupGroups", () => {
  test("sends an admin of a new project to the page that completes each action", () => {
    expect(destinations("project-admin", { hasMachine: false, github: "connect" })).toEqual({
      "Invite teammates": "/o/acme/WEB/settings/members",
      "Connect your machine": "/o/acme/WEB/threads",
      "Connect GitHub": "/o/acme/WEB/settings/integrations/github",
      "Project agents": "/o/acme/WEB/settings/agents",
      Automations: "/o/acme/WEB/settings/automations",
      "Task sections": "/o/acme/WEB?listGroupBy=section",
      "Board view": "/o/acme/WEB/kanban",
      "Recurring tasks": "/o/acme/WEB",
    });
  });

  test("offers a member of a set-up project another machine and their own GitHub account, not invites", () => {
    const actions = destinations("member", { hasMachine: true, github: "link" });
    expect(actions).toMatchObject({
      "Add another machine": "environments",
      "Link your GitHub account": "/o/acme/WEB/settings/integrations/github",
    });
    expect(actions).not.toHaveProperty("Invite teammates");
    expect(actions).not.toHaveProperty("Connect GitHub");
  });

  test("leaves a viewer only what they can do, with no empty group", () => {
    expect(destinations("viewer", { hasMachine: false, github: null })).toEqual({ "Board view": "/o/acme/WEB/kanban" });
    const groups = buildSetupGroups({
      organizationSlug: "acme",
      projectAlias: "WEB",
      role: "viewer",
      listRef: null,
      setup: { hasMachine: false, github: null },
    });
    expect(groups.map(({ title }) => title)).toEqual(["Organize"]);
  });

  test("keeps the List on screen in the task view actions", () => {
    expect(destinations("member", { hasMachine: false, github: null }, "NOW")).toMatchObject({
      "Task sections": "/o/acme/WEB?list=NOW&listGroupBy=section",
      "Board view": "/o/acme/WEB/kanban?list=NOW",
      "Recurring tasks": "/o/acme/WEB?list=NOW",
    });
  });
});

describe("resolveGithubSetup", () => {
  const status = (overrides: object) => ({ configured: true, canManage: true, connections: [], ...overrides });
  const active = [{ status: "active" }];

  test.each([
    ["no access", null, undefined, null],
    ["a deployment without the GitHub App", status({ configured: false }), undefined, null],
    ["no repository, admin", status({}), undefined, "connect"],
    ["only a disconnected repository", status({ connections: [{ status: "disconnected" }] }), "active", "connect"],
    ["no repository, member", status({ canManage: false }), undefined, null],
    ["a repository but no account", status({ canManage: false, connections: active }), undefined, "link"],
    ["an account that needs reconnecting", status({ connections: active }), "reconnect", "link"],
    ["a repository and an account", status({ connections: active }), "active", null],
  ] as const)("%s", (_name, github, account, expected) => {
    expect(resolveGithubSetup(github as Parameters<typeof resolveGithubSetup>[0], account)).toBe(expected);
  });
});
