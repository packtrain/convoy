import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Command } from "commander";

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
import { listSectionsCommand } from "./list.js";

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

function invoke(command: Command, args: unknown[] = []) {
  Reflect.set(command, "optsWithGlobals", () => ({ project: "WEB" }));
  return Reflect.get(command, "_actionHandler").call(command, args);
}

describe("sections commands", () => {
  const query = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    resetCommandOptions(listSectionsCommand);
    runOneShotCommandMock.mockImplementation(async (_cmd, run) => {
      await run({
        client: { query, mutation: vi.fn(), subscribe: vi.fn(), close: vi.fn(), client: {} as never },
        config: { convexUrl: "https://example.convex.cloud", apiKey: "sk_user_test", projectId: undefined },
      });
    });
  });

  it("lists a List's sections in rank order with ID and color", async () => {
    query.mockResolvedValueOnce(accessibleProjects).mockResolvedValueOnce([
      { _id: "section_launch", name: "Launch", color: "#ef4444", rank: "0|a" },
      { _id: "section_later", name: "Later", color: null, rank: "0|b" },
    ]);
    listSectionsCommand.setOptionValue("list", "NOW");

    await invoke(listSectionsCommand);

    expect(query).toHaveBeenCalledWith(api.tasks.sections.list, { projectId: "proj_web_1", listRef: "NOW" });
    const output = vi.mocked(console.log).mock.calls.flatMap((call) => call).join("\n");
    expect(output).toContain("Launch");
    expect(output).toContain("section_launch");
    expect(output).toContain("#ef4444");
    expect(output.indexOf("Launch")).toBeLessThan(output.indexOf("Later"));
  });

  it("reads the default List without --list and says when it has no sections", async () => {
    query.mockResolvedValueOnce(accessibleProjects).mockResolvedValueOnce([]);

    await invoke(listSectionsCommand);

    expect(query).toHaveBeenCalledWith(api.tasks.sections.list, { projectId: "proj_web_1" });
    const output = vi.mocked(console.log).mock.calls.flatMap((call) => call).join("\n");
    expect(output).toContain("No sections in this List.");
  });
});
