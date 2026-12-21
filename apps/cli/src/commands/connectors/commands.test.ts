import { expect, it, vi } from "vitest";
import type { Command } from "commander";
import { api } from "../../convex/_generated/api.js";
import { connectorsCommand } from "./index.js";

const { query, mutation } = vi.hoisted(() => ({ query: vi.fn(), mutation: vi.fn() }));
vi.mock("../../cli.js", () => ({ addGlobalOptions: (cmd: Command) => cmd.option("--project <id>") }));
vi.mock("../../lib/one-shot-command.js", () => ({
  runOneShotCommand: (_cmd: Command, run: (context: unknown) => Promise<void>) => run({ client: { query, mutation }, config: {} }),
}));

it("passes the discovered IDs to a read without resolving a display name", async () => {
  for (const command of connectorsCommand.commands) {
    expect(command.helpInformation().replace(/\s+/g, " ")).toContain("Never ask for credentials");
  }
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const projectId = "proj_web_1";
  const projects = [{ _id: projectId, alias: "WEB" }];
  const connectionId = "account_1";
  mutation.mockResolvedValue({ count: 12 });
  try {
    query.mockResolvedValueOnce(projects).mockResolvedValueOnce({ accounts: [{ connectionId, agent: false }] });
    await connectorsCommand.parseAsync(["permissions", "--project", "WEB"], { from: "user" });
    expect(query).toHaveBeenCalledWith(api.integrations.connectors.settings, { projectId });
    for (const state of ["on", "off"]) {
      query.mockResolvedValueOnce(projects);
      await connectorsCommand.parseAsync(["access", "--project", "WEB", "--connection", connectionId, "--capability", "agent", "--state", state], { from: "user" });
      expect(mutation).toHaveBeenLastCalledWith(api.integrations.connectors.setAccess, { projectId, connectionId, capability: "agent", enabled: state === "on" });
    }
    query.mockResolvedValueOnce(projects).mockResolvedValueOnce([{ connectionId }]).mockResolvedValueOnce(projects);
    await connectorsCommand.parseAsync(["list", "--project", "WEB"], { from: "user" });
    expect(query).toHaveBeenCalledWith(api.integrations.connectors.list, { projectId });
    expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toEqual([{ connectionId }]);
    await connectorsCommand.parseAsync(["run", "--project", "WEB", "--connection", connectionId, "--resource", "north", "--operation", "read"], { from: "user" });
    expect(mutation).toHaveBeenCalledWith(api.integrations.connectors.run, expect.objectContaining({ projectId, connectionId, resourceId: "north", operation: "read" }));
    expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toEqual({ count: 12 });
    query.mockResolvedValueOnce(projects);
    mutation.mockResolvedValueOnce({ error: "Resource not granted" });
    await expect(connectorsCommand.parseAsync(["run", "--project", "WEB", "--connection", connectionId, "--resource", "north", "--operation", "read"], { from: "user" })).rejects.toThrow("not granted");
  } finally { log.mockRestore(); }
});
