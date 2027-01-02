import { beforeEach, describe, expect, it, vi } from "vitest";

const { runOneShotCommandMock } = vi.hoisted(() => ({ runOneShotCommandMock: vi.fn() }));
vi.mock("../../../lib/one-shot-command.js", () => ({ runOneShotCommand: runOneShotCommandMock }));
vi.mock("../../../cli.js", () => ({ addGlobalOptions: <T>(cmd: T) => cmd }));
vi.mock("../../../lib/project-resolution.js", () => ({ resolveProjectFromCommand: async () => ({ projectId: "proj_1" }) }));

import { api } from "../../../convex/_generated/api.js";
import { artifactFoldersCommand } from "./folders.js";

// pin.test.ts is the closest; it drives one mutation per command and no project.
describe("artifacts folders", () => {
  const mutation = vi.fn();
  const query = vi.fn();
  const run = (...args: string[]) => artifactFoldersCommand.parseAsync(args, { from: "user" });
  const printed = () => JSON.parse(String(vi.mocked(console.log).mock.lastCall?.[0]));

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    runOneShotCommandMock.mockImplementation(async (_cmd, action) => {
      await action({ client: { query, mutation }, config: {} });
    });
  });

  it("lists, creates, updates, moves, and deletes by folder ID", async () => {
    const folders = [{ _id: "folder_1", name: "Reports" }];
    query.mockResolvedValue(folders);
    await run("list", "--json");
    expect(query).toHaveBeenLastCalledWith(api.artifacts.artifactFolders.list, { projectId: "proj_1" });
    expect(printed()).toEqual(folders);

    mutation.mockResolvedValueOnce("folder_2");
    await run("create", "--name", "Weekly", "--parent", "folder_1", "--json");
    expect(mutation).toHaveBeenLastCalledWith(api.artifacts.artifactFolders.create, { projectId: "proj_1", name: "Weekly", parentId: "folder_1" });
    expect(printed()).toEqual({ folderId: "folder_2" });
    artifactFoldersCommand.commands.find((command) => command.name() === "create")?.setOptionValue("parent", undefined);
    await run("create", "--name", "Drafts", "--private", "--color", "#3b82f6", "--json");
    expect(mutation).toHaveBeenLastCalledWith(api.artifacts.artifactFolders.create, { projectId: "proj_1", name: "Drafts", color: "#3b82f6", visibility: "private" });

    await expect(run("update", "folder_2", "--json")).rejects.toThrow("No updates provided. Pass --name, --color, or --clear-color.");
    await run("update", "folder_2", "--name", "Daily", "--json");
    expect(mutation).toHaveBeenLastCalledWith(api.artifacts.artifactFolders.update, { folderId: "folder_2", name: "Daily" });
    // Commander keeps the last parse's options.
    const update = artifactFoldersCommand.commands.find((command) => command.name() === "update");
    update?.setOptionValue("name", undefined);
    await run("update", "folder_2", "--color", "#ef4444", "--json");
    expect(mutation).toHaveBeenLastCalledWith(api.artifacts.artifactFolders.update, { folderId: "folder_2", color: "#ef4444" });
    await expect(run("update", "folder_2", "--color", "#ef4444", "--clear-color", "--json")).rejects.toThrow("Pass either --color or --clear-color, not both.");
    update?.setOptionValue("color", undefined);
    await run("update", "folder_2", "--clear-color", "--json");
    expect(mutation).toHaveBeenLastCalledWith(api.artifacts.artifactFolders.update, { folderId: "folder_2", color: null });

    await expect(run("move", "folder_2", "--json")).rejects.toThrow("Pass --to-folder <folderId> or --to-root");
    await run("move", "folder_2", "--to-folder", "folder_1", "--json");
    expect(mutation).toHaveBeenLastCalledWith(api.artifacts.artifactFolders.move, { folderId: "folder_2", parentId: "folder_1" });
    // Commander keeps the last parse's options.
    artifactFoldersCommand.commands.find((command) => command.name() === "move")?.setOptionValue("toFolder", undefined);
    await run("move", "folder_2", "--to-root", "--json");
    expect(mutation).toHaveBeenLastCalledWith(api.artifacts.artifactFolders.move, { folderId: "folder_2", parentId: null });
    expect(printed()).toEqual({ folderId: "folder_2", parentId: null });

    await run("delete", "folder_2", "--json");
    expect(mutation).toHaveBeenLastCalledWith(api.artifacts.artifactFolders.remove, { folderId: "folder_2" });
    expect(printed()).toEqual({ folderId: "folder_2", deleted: true });

    // Several go in one batch, in the order given.
    const items = [{ kind: "folder", id: "folder_2" }, { kind: "folder", id: "folder_1" }];
    mutation.mockResolvedValueOnce({ moved: [], failed: [] });
    await run("move", "folder_2", "folder_1", "--to-root", "--json");
    expect(mutation).toHaveBeenLastCalledWith(api.artifacts.batch.move, { items, taskId: null, folderId: null });
    mutation.mockResolvedValueOnce({ removed: items, failed: [] });
    await run("delete", "folder_2", "folder_1", "--json");
    expect(mutation).toHaveBeenLastCalledWith(api.artifacts.batch.remove, { items });
    expect(printed()).toEqual({ removed: items, failed: [] });
  });

  it("prints one safe row per folder, and fails for a parent that is gone", async () => {
    query.mockResolvedValueOnce([{ _id: "folder_1", name: "Re\nports\u001b[2J", visibility: "team" }, { _id: "folder_2", name: "Mine", visibility: "private", color: "#3b82f6" }]);
    // Commander keeps the last parse's options.
    artifactFoldersCommand.commands.find((command) => command.name() === "list")?.setOptionValue("json", undefined);
    await run("list");
    expect(vi.mocked(console.log).mock.calls.flat().filter((line) => String(line).includes("folder_"))).toEqual(["  - Re ports (folder_1)", "  - Mine (folder_2) private #3b82f6"]);

    query.mockResolvedValueOnce([{ _id: "folder_3", name: "Weekly", visibility: "team", path: [{ name: "Reports" }, { name: "Q\n3" }] }, { _id: "folder_1", name: "Week", visibility: "private", path: [] }]);
    await run("list", "--search", " we\nek ");
    expect(query).toHaveBeenLastCalledWith(api.artifacts.artifactFolders.search, { projectId: "proj_1", search: "we\nek" });
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Folders matching "we ek"'));
    expect(vi.mocked(console.log).mock.calls.flat().slice(-2)).toEqual(["  - Weekly (folder_3) in Reports / Q 3", "  - Week (folder_1) private at the root"]);
    await expect(run("list", "--parent", "folder_1", "--search", "week")).rejects.toThrow("Pass either --parent or --search, not both");
    for (const option of ["parent", "search"]) artifactFoldersCommand.commands.find((command) => command.name() === "list")?.setOptionValue(option, undefined);

    query.mockReset().mockResolvedValueOnce(null);
    await expect(run("list", "--parent", "folder_gone")).rejects.toThrow("Folder not found");
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("rejects an empty --parent instead of using the root", async () => {
    await expect(run("create", "--name", "Weekly", "--parent", "")).rejects.toThrow("parentId is required");
    expect(mutation).not.toHaveBeenCalled();
  });
});
