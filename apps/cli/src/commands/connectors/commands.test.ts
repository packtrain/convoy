import { expect, it, vi } from "vitest";
import type { Command } from "commander";
import { api } from "../../convex/_generated/api.js";
import { connectorsCommand } from "./index.js";

const { query, mutation, action } = vi.hoisted(() => ({ query: vi.fn(), mutation: vi.fn(), action: vi.fn() }));
vi.mock("../../cli.js", () => ({ addGlobalOptions: (cmd: Command) => cmd.option("--project <id>") }));
vi.mock("../../lib/one-shot-command.js", () => ({
  runOneShotCommand: (_cmd: Command, run: (context: unknown) => Promise<void>) => run({ client: { query, mutation, action }, config: {} }),
}));

it("passes the discovered IDs to a read without resolving a display name", async () => {
  for (const command of connectorsCommand.commands.filter((item) => item.name() !== "overview")) {
    expect(command.helpInformation().replace(/\s+/g, " ")).toContain("Never ask for credentials");
  }
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const projectId = "proj_web_1";
  const projects = [{ _id: projectId, alias: "WEB" }];
  const connectionId = "account_1";
  action.mockResolvedValue({ count: 12 });
  try {
    query.mockResolvedValueOnce(projects).mockResolvedValueOnce({ accounts: [{ connectionId, agent: false }] });
    await connectorsCommand.parseAsync(["permissions", "--project", "WEB"], { from: "user" });
    expect(query).toHaveBeenCalledWith(api.integrations.connectors.settings, { projectId });
    for (const state of ["on", "off"]) {
      query.mockResolvedValueOnce(projects);
      await connectorsCommand.parseAsync(["access", "--project", "WEB", "--connection", connectionId, "--capability", "agent", "--state", state], { from: "user" });
      expect(mutation).toHaveBeenLastCalledWith(api.integrations.connectors.setAccess, { projectId, connectionId, capability: "agent", enabled: state === "on" });
    }
    query.mockResolvedValueOnce(projects);
    await connectorsCommand.parseAsync(["access", "--project", "WEB", "--connection", connectionId, "--capability", "agent", "--operation", "sentry.get_issue", "sentry.list_issues", "--state", "on"], { from: "user" });
    expect(mutation).toHaveBeenLastCalledWith(api.integrations.connectors.setAccess, expect.objectContaining({ connectionId, operations: ["sentry.get_issue", "sentry.list_issues"], enabled: true }));
    const refreshed = { options: [{ id: "north", name: "North" }], missing: [] };
    query.mockResolvedValueOnce(projects);
    action.mockResolvedValueOnce(refreshed);
    await connectorsCommand.parseAsync(["refresh", "--project", "WEB", "--connection", connectionId], { from: "user" });
    expect(action).toHaveBeenLastCalledWith(api.integrations.connectors.refresh, { projectId, connectionId });
    expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toEqual({ connectionId, ...refreshed });
    query.mockResolvedValueOnce(projects).mockResolvedValueOnce([{ connectionId }]).mockResolvedValueOnce(projects);
    await connectorsCommand.parseAsync(["list", "--project", "WEB"], { from: "user" });
    expect(query).toHaveBeenCalledWith(api.integrations.connectors.list, { projectId });
    expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toEqual([{ connectionId }]);
    await connectorsCommand.parseAsync(["run", "--project", "WEB", "--connection", connectionId, "--resource", "north", "--operation", "read", "--input", '{"issue":"ENG-1"}'], { from: "user" });
    expect(action).toHaveBeenCalledWith(api.integrations.connectors.execute, expect.objectContaining({ projectId, connectionId, resourceId: "north", operation: "read", input: { issue: "ENG-1" } }));
    expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toEqual({ count: 12 });
    query.mockResolvedValueOnce(projects);
    action.mockResolvedValueOnce({ error: "Resource not granted" });
    await expect(connectorsCommand.parseAsync(["run", "--project", "WEB", "--connection", connectionId, "--resource", "north", "--operation", "read"], { from: "user" })).rejects.toThrow("not granted");
    const exit = vi.spyOn(process, "exit").mockImplementation(() => { throw new Error("exit"); });
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    await expect(connectorsCommand.parseAsync(["run", "--project", "WEB", "--connection", connectionId, "--resource", "north", "--operation", "read", "--input", '{"issue":7}'], { from: "user" })).rejects.toThrow("exit");
    expect(String(stderr.mock.calls)).toContain('"issue" must be a string');
    exit.mockRestore(); stderr.mockRestore();
  } finally { log.mockRestore(); }
});

// Closest: the test above, which resolves a project and runs a read. This one takes an organization and only lists.
it("prints an organization's connections", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const rows = [{ connectionId: "account_1", health: "expired" }];
  query.mockResolvedValueOnce({ _id: "org_1" }).mockResolvedValueOnce(rows);
  await connectorsCommand.parseAsync(["overview", "--org", "acme"], { from: "user" });
  expect(query).toHaveBeenLastCalledWith(api.integrations.connectors.overview, { organizationId: "org_1" });
  expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toEqual(rows);
  log.mockRestore();
});
