import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Command } from "commander";
import { api } from "../../convex/_generated/api.js";
import { gatewaysCommand } from "./index.js";

const { query, mutation, action, secrets } = vi.hoisted(() => ({ query: vi.fn(), mutation: vi.fn(), action: vi.fn(), secrets: [] as string[] }));
vi.mock("../../cli.js", () => ({ addGlobalOptions: (cmd: Command) => cmd.option("--project <id>") }));
vi.mock("../../lib/organization-resolution.js", () => ({ resolveOrganizationId: async () => "org_1" }));
vi.mock("../../lib/one-shot-command.js", () => ({
  runOneShotCommand: (_cmd: Command, run: (context: unknown) => Promise<void>) => run({ client: { query, mutation, action, secrets }, config: {} }),
}));

const { gateways } = api.integrations;
const run = (...args: string[]) => gatewaysCommand.parseAsync(args, { from: "user" });
const log = vi.spyOn(console, "log");
beforeEach(() => void log.mockImplementation(() => undefined));
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

// New: the connectors commands take no secret and revoke nothing other people depend on.
it("reads the key from the environment and never prints it", async () => {
  vi.stubEnv("GATEWAY_KEY", "ak_secret");
  action.mockResolvedValue("gateway_1");
  await run("add", "--name", "Production", "--from-env", "GATEWAY_KEY");
  expect(action).toHaveBeenCalledWith(gateways.add, { organizationId: "org_1", name: "Production", gatewayKey: "ak_secret" });
  await run("rotate", "--account", "gateway_1", "--from-env", "GATEWAY_KEY");
  expect(action).toHaveBeenLastCalledWith(gateways.rotate, { organizationId: "org_1", gatewayAccountId: "gateway_1", gatewayKey: "ak_secret" });
  expect(JSON.stringify(log.mock.calls)).not.toContain("ak_secret");
  // The client takes these out of what it logs and throws (convex-client.test.ts).
  expect(secrets).toContain("ak_secret");
});

it("prints what stops and changes nothing until --yes", async () => {
  const listed = { accounts: [{ gatewayAccountId: "gateway_1", projects: [{ projectId: "proj_1", alias: "WEB", connections: 1 }, { projectId: "proj_2", alias: "API", connections: 1 }, { projectId: "proj_3", alias: "IDLE", connections: 0 }] }] };
  const automations = [{ name: "Digest", paused: true }];
  // One project per call, since a single one can be close to the read limit of a transaction.
  query.mockImplementation(async (_ref, args) => ("projectId" in args ? { connections: [{ connectionId: `in_${args.projectId}` }], automations } : listed));
  const off = ["access", "--account", "gateway_1", "--project", "web", "--state", "off"];
  await expect(run(...off)).rejects.toThrow("--yes");
  expect(String(log.mock.calls.at(-1)?.[0])).toContain("Digest");
  await expect(run("disconnect", "--account", "gateway_1")).rejects.toThrow(/stay in Composio.*--yes/);
  expect(mutation).not.toHaveBeenCalled();

  await run(...off, "--yes");
  expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toMatchObject({ enabled: false, stopped: { automations: [{ name: "Digest", project: "WEB" }] } });
  expect(mutation).toHaveBeenLastCalledWith(gateways.update, { organizationId: "org_1", gatewayAccountId: "gateway_1", disable: ["proj_1"], reviewed: ["in_proj_1"] });
  await run("disconnect", "--account", "gateway_1", "--yes");
  expect(mutation).toHaveBeenLastCalledWith(gateways.disconnect, { organizationId: "org_1", gatewayAccountId: "gateway_1", reviewed: ["in_proj_1", "in_proj_2"] });
  await expect(run("disconnect", "--account", "gateway_2", "--yes")).rejects.toThrow("gateway_2");
  await expect(run("access", "--account", "gateway_1", "--project", "OTHER", "--state", "on")).rejects.toThrow("OTHER");
});
