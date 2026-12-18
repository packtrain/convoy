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
import { createSectionCommand } from "./create.js";
import { updateSectionCommand } from "./update.js";
import { deleteSectionCommand } from "./delete.js";

const SECTIONS = [
  { _id: "section_launch", name: "Launch", color: "#ef4444", rank: "0|a" },
  { _id: "section_qa", name: "QA", color: null, rank: "0|b" },
];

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
  const mutation = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    for (const command of [listSectionsCommand, createSectionCommand, updateSectionCommand, deleteSectionCommand]) resetCommandOptions(command);
    runOneShotCommandMock.mockImplementation(async (_cmd, run) => {
      await run({
        client: { query, mutation, subscribe: vi.fn(), close: vi.fn(), client: {} as never },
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

  it("creates a section in a List with a color", async () => {
    query.mockResolvedValueOnce(accessibleProjects);
    mutation.mockResolvedValueOnce("section_new");
    createSectionCommand.setOptionValue("list", "NOW");
    createSectionCommand.setOptionValue("name", "QA");
    createSectionCommand.setOptionValue("color", "#ef4444");

    await invoke(createSectionCommand);

    expect(mutation).toHaveBeenCalledWith(api.tasks.sections.create, { projectId: "proj_web_1", listRef: "NOW", name: "QA", color: "#ef4444" });
    expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain("section_new");
  });

  it("renames, clears the color and moves a section before another, resolving both by name with one read", async () => {
    query.mockResolvedValueOnce(accessibleProjects).mockResolvedValueOnce(SECTIONS);
    updateSectionCommand.setOptionValue("list", "NOW");
    updateSectionCommand.setOptionValue("name", "Quality");
    updateSectionCommand.setOptionValue("clearColor", true);
    updateSectionCommand.setOptionValue("before", "launch");

    await invoke(updateSectionCommand, ["qa"]);

    expect(query).toHaveBeenCalledTimes(2);
    expect(query).toHaveBeenLastCalledWith(api.tasks.sections.list, { projectId: "proj_web_1", listRef: "NOW" });
    expect(mutation).toHaveBeenCalledWith(api.tasks.sections.update, { sectionId: "section_qa", name: "Quality", color: null });
    expect(mutation).toHaveBeenCalledWith(api.tasks.sections.reorder, { sectionId: "section_qa", beforeSectionId: "section_launch" });
  });

  it("moves a section first or after another", async () => {
    query.mockResolvedValue(SECTIONS).mockResolvedValueOnce(accessibleProjects);
    updateSectionCommand.setOptionValue("first", true);
    await invoke(updateSectionCommand, ["QA"]);
    expect(mutation).toHaveBeenLastCalledWith(api.tasks.sections.reorder, { sectionId: "section_qa", afterSectionId: null });
    expect(mutation).toHaveBeenCalledTimes(1);

    resetCommandOptions(updateSectionCommand);
    query.mockResolvedValueOnce(accessibleProjects);
    updateSectionCommand.setOptionValue("after", "QA");
    await invoke(updateSectionCommand, ["section_launch"]);
    expect(mutation).toHaveBeenLastCalledWith(api.tasks.sections.reorder, { sectionId: "section_launch", afterSectionId: "section_qa" });
  });

  it("rejects an update with nothing to change or with two positions or two colors", async () => {
    await expect(invoke(updateSectionCommand, ["QA"])).rejects.toThrow("No updates provided");
    updateSectionCommand.setOptionValue("first", true);
    updateSectionCommand.setOptionValue("after", "Launch");
    await expect(invoke(updateSectionCommand, ["QA"])).rejects.toThrow("Pass only one of --after, --before and --first");
    resetCommandOptions(updateSectionCommand);
    updateSectionCommand.setOptionValue("color", "#ef4444");
    updateSectionCommand.setOptionValue("clearColor", true);
    await expect(invoke(updateSectionCommand, ["QA"])).rejects.toThrow("Pass --color or --clear-color, not both");
    expect(query).not.toHaveBeenCalled();
    expect(mutation).not.toHaveBeenCalled();
  });

  it("rejects a section as its own neighbor before renaming it", async () => {
    query.mockResolvedValueOnce(accessibleProjects).mockResolvedValueOnce(SECTIONS);
    updateSectionCommand.setOptionValue("name", "Quality");
    updateSectionCommand.setOptionValue("before", "section_qa");

    await expect(invoke(updateSectionCommand, ["qa"])).rejects.toThrow("A section can't be placed next to itself");
    expect(mutation).not.toHaveBeenCalled();
  });

  it("deletes a section by name and fails on a name the List doesn't have", async () => {
    query.mockResolvedValue(SECTIONS).mockResolvedValueOnce(accessibleProjects);
    await invoke(deleteSectionCommand, ["qa"]);
    expect(mutation).toHaveBeenCalledWith(api.tasks.sections.remove, { sectionId: "section_qa" });
    expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain("No section");

    query.mockResolvedValueOnce(accessibleProjects);
    await expect(invoke(deleteSectionCommand, ["Nope"])).rejects.toThrow('Section "Nope" is not in this List');
    expect(mutation).toHaveBeenCalledTimes(1);
  });
});
