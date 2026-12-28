import { expect, it, vi } from "vitest";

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
import { listEnvironmentsCommand } from "./list.js";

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

const GB = 1024 ** 3;
const environments = [
  { _id: "env_1", name: "Build box", mode: "isolated", scope: "team", isOnline: true, level: "busy", running: 3, queued: 1, sampledAt: 1,
    totals: { hostKind: "machine", environment: { cpu: { used: 3, total: 4 }, memory: { used: 6 * GB, total: 8 * GB } } } },
  { _id: "env_2", name: "Old CLI", mode: "shared", scope: "user", isOnline: true, running: 0, queued: 0 },
  // A team name is another person's text.
  { _id: "env_3", name: "Lap\ntop \u001b[2J\u202e(env_9)", mode: "shared", scope: "user", isOnline: false, running: 0, queued: 0 },
];

// Closest is profiles/list.test.ts, which mocks another command's query.
it("prints each environment's level, threads and numbers", async () => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  resetCommandOptions(listEnvironmentsCommand);
  const query = vi.fn().mockResolvedValueOnce(accessibleProjects).mockResolvedValueOnce(environments);
  runOneShotCommandMock.mockImplementation(async (_cmd, run) => {
    await run({ client: { query }, config: { convexUrl: "https://example.convex.cloud", apiKey: "sk_user_test", projectId: undefined } });
  });
  Reflect.set(listEnvironmentsCommand, "optsWithGlobals", () => ({ project: "WEB" }));

  await Reflect.get(listEnvironmentsCommand, "_actionHandler").call(listEnvironmentsCommand, []);

  expect(query).toHaveBeenCalledWith(api.cli.environmentLoad.listByProject, { projectId: "proj_web_1" });
  // eslint-disable-next-line no-control-regex
  const lines = vi.mocked(console.log).mock.calls.flat().join("\n").replace(/\u001b\[\d+m/g, "").split("\n").map((line) => line.trim()).filter((line) => line.includes("env_"));
  expect(lines).toEqual([
    "Build box (env_1) busy team, 3 running, 1 queued, CPU 75%, memory 6.0 of 8.0 GB",
    "Old CLI (env_2) online (load not measured) shared, 0 running",
    "Lap top  (env_9) (env_3) offline shared, 0 running",
  ]);
});
