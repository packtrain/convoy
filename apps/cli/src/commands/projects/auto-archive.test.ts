import { beforeEach, describe, expect, it, vi } from "vitest";

const { runOneShotCommandMock } = vi.hoisted(() => ({
  runOneShotCommandMock: vi.fn(),
}));

vi.mock("../../lib/one-shot-command.js", () => ({
  runOneShotCommand: runOneShotCommandMock,
}));

vi.mock("../../cli.js", () => ({
  addGlobalOptions: <T>(cmd: T) => cmd,
}));

import { getFunctionName } from "convex/server";
import { api } from "../../convex/_generated/api.js";
import { resetCommandOptions } from "../test-helpers.js";
import { autoArchiveProjectCommand } from "./auto-archive.js";

// Closest: archive.test.ts, whose commands take no value and read nothing back.
describe("projects auto-archive", () => {
  const query = vi.fn();
  const mutation = vi.fn();
  let project: { autoArchiveDays?: number } | null;

  const run = (...args: string[]) => autoArchiveProjectCommand.parseAsync(["node", "auto-archive", ...args]);
  const output = () => vi.mocked(console.log).mock.calls.flat().join("\n");

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    resetCommandOptions(autoArchiveProjectCommand);
    runOneShotCommandMock.mockImplementation(async (_cmd, action) => {
      await action({ client: { query, mutation }, config: {} });
    });
    project = {};
    query.mockImplementation(async (ref) =>
      getFunctionName(ref) === "projects/core:getById"
        ? project
        : [{ _id: "proj_web", name: "Web", alias: "WEB", organizationId: "org_acme", organizationName: "Acme", organizationSlug: "acme" }]
    );
    mutation.mockResolvedValue(null);
  });

  it("prints the setting without --after, and changes nothing", async () => {
    await run("web");
    expect(output()).toContain("WEB: closed tasks are never archived automatically");

    project = { autoArchiveDays: 30 };
    await run("web");
    expect(output()).toContain("WEB: closed tasks are archived after 30 days");
    expect(mutation).not.toHaveBeenCalled();
  });

  it("sets a number of days", async () => {
    await run("WEB", "--after", "1");
    expect(mutation).toHaveBeenCalledWith(api.projects.core.update, { id: "proj_web", autoArchiveDays: 1 });
    expect(output()).toContain("WEB: closed tasks are archived after 1 day");
    expect(output()).not.toContain("1 days");
  });

  it("clears it with never", async () => {
    await run("WEB", "--after", "never");
    expect(mutation).toHaveBeenCalledWith(api.projects.core.update, { id: "proj_web", autoArchiveDays: null });
    expect(output()).toContain("never archived automatically");
  });

  it("--json prints the days, null for never", async () => {
    await run("WEB", "--json");
    expect(JSON.parse(output())).toEqual({ projectId: "proj_web", autoArchiveDays: null });
    vi.mocked(console.log).mockClear();
    await run("WEB", "--after", "45", "--json");
    expect(JSON.parse(output())).toEqual({ projectId: "proj_web", autoArchiveDays: 45 });
  });

  it.each(["0", "-1", "1.5", "soon", "", "1e3", "99999999999999999999"])("rejects --after %j before calling the server", async (after) => {
    await expect(run("WEB", `--after=${after}`)).rejects.toThrow(/whole number of days, or never/);
    expect(mutation).not.toHaveBeenCalled();
  });

  it("passes a permission error through", async () => {
    mutation.mockRejectedValue(new Error("Permission denied"));
    await expect(run("WEB", "--after", "30")).rejects.toThrow("Permission denied");
  });

  it("fails when the project cannot be read", async () => {
    project = null;
    await expect(run("k17unlistedprojectid")).rejects.toThrow(/not found/i);
  });

  it("sends an unlisted ID to the server, but not a listed one under the wrong organization", async () => {
    await run("k17unlistedprojectid", "--after", "30");
    expect(mutation).toHaveBeenCalledWith(api.projects.core.update, { id: "k17unlistedprojectid", autoArchiveDays: 30 });
    mutation.mockClear();

    await expect(run("proj_web", "--org", "beta", "--after", "1")).rejects.toThrow('Project "proj_web" was not found for organization "beta"');
    expect(mutation).not.toHaveBeenCalled();
  });
});
