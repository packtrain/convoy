import { beforeEach, describe, expect, it, vi } from "vitest";

// Closest: tasks/create.test.ts's import-issue block, the same one-shot setup; vi.mock is per file, so it is repeated here.
const { runOneShotCommandMock } = vi.hoisted(() => ({
  runOneShotCommandMock: vi.fn(),
}));

vi.mock("../../lib/one-shot-command.js", () => ({
  runOneShotCommand: runOneShotCommandMock,
}));

vi.mock("../../cli.js", () => ({
  addGlobalOptions: <T extends { option: (...args: string[]) => T }>(cmd: T) =>
    cmd
      .option("--profile <name>", "Profile key (for profile lookup)")
      .option("--url <url>", "Convex backend URL (overrides config)")
      .option("--api-key <key>", "API key (overrides config)")
      .option("--project <id>", "Project ID (overrides config)"),
}));

import { api } from "../../convex/_generated/api.js";
import { resetCommandOptions } from "../test-helpers.js";
import { linkPrCommand } from "./link-pr.js";

const accessibleProjects = [
  {
    _id: "proj_web_1",
    name: "Web",
    alias: "WEB",
    organizationId: "org_acme",
    organizationName: "Acme",
    organizationSlug: "acme",
    role: { name: "org-owner", permissions: ["*"] },
  },
];

// link-pr resolves the project, then calls one action.
describe("issues link-pr command", () => {
  const query = vi.fn();
  const action = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    resetCommandOptions(linkPrCommand);
    query.mockResolvedValueOnce(accessibleProjects);
    runOneShotCommandMock.mockImplementation(async (_cmd, run) => {
      await run({
        client: { query, action, mutation: vi.fn(), subscribe: vi.fn(), close: vi.fn(), client: {} as never },
        config: { convexUrl: "https://example.convex.cloud", apiKey: "sk_user_test", projectId: undefined },
      });
    });
    Reflect.set(linkPrCommand, "optsWithGlobals", () => ({ project: "WEB" }));
  });

  const run = (issue: string, pr: string) => Reflect.get(linkPrCommand, "_actionHandler").call(linkPrCommand, [issue, pr]);
  const result = (status: "linked" | "alreadyLinked") => ({ status, pullRequest: { number: 45, title: "Fix it", state: "open", draft: false } });

  it.each(["45", "#45", "Acme/Web#45", "https://github.com/acme/web/pull/45/files"])("links PR %s to the issue", async (pr) => {
    action.mockResolvedValueOnce(result("linked"));

    await run("acme/web#412", pr);

    expect(action).toHaveBeenCalledWith(api.integrations.github.issues.linkPullRequest, {
      projectId: "proj_web_1",
      issue: { owner: "acme", name: "web", number: 412 },
      pullRequestNumber: 45,
    });
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("Linked #45 to acme/web#412"));
  });

  it("says when the PR is already linked", async () => {
    action.mockResolvedValueOnce(result("alreadyLinked"));

    await run("acme/web#412", "45");

    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("#45 is already linked to acme/web#412"));
  });

  it("rejects a PR in another repository, or one it can't parse, before any call", async () => {
    await expect(run("acme/web#412", "acme/api#45")).rejects.toThrow(/must be in acme\/web/);
    await expect(run("acme/web#412", "pull 45")).rejects.toThrow(/PR number/);
    expect(query).not.toHaveBeenCalled();
    expect(action).not.toHaveBeenCalled();
  });
});
