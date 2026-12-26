import { beforeEach, describe, expect, it, vi } from "vitest";

const { runOneShotCommandMock, statMock, readFileMock } = vi.hoisted(() => ({
  runOneShotCommandMock: vi.fn(),
  statMock: vi.fn(),
  readFileMock: vi.fn(),
}));

vi.mock("node:fs/promises", () => ({ stat: statMock, readFile: readFileMock }));
vi.mock("../../../lib/one-shot-command.js", () => ({ runOneShotCommand: runOneShotCommandMock }));
vi.mock("../../../cli.js", () => ({
  addGlobalOptions: <T extends { option: (...args: string[]) => T }>(cmd: T) => cmd.option("--project <id>", "Project ID (overrides config)"),
}));

import { api } from "../../../convex/_generated/api.js";
import { uploadArtifactImageCommand } from "./upload-image.js";

describe("tasks artifacts upload-image command", () => {
  const mutation = vi.fn();
  const log = vi.fn();
  const run = (file: string) => Reflect.get(uploadArtifactImageCommand, "_actionHandler").call(uploadArtifactImageCommand, ["task_1", file]);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(log);
    statMock.mockResolvedValue({ isFile: () => true, size: 3 });
    readFileMock.mockResolvedValue(Buffer.from("png"));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ storageId: "storage_1" }))));
    runOneShotCommandMock.mockImplementation(async (_cmd, body) => {
      await body({ client: { query: vi.fn(), mutation }, config: { convexUrl: "https://example.convex.cloud", apiKey: "sk", projectId: "proj" } });
    });
    uploadArtifactImageCommand.setOptionValue("json", false);
    uploadArtifactImageCommand.setOptionValue("output", "text");
  });

  it("uploads the image as a project file and prints the Markdown that shows it", async () => {
    mutation.mockResolvedValueOnce("https://upload.example/u").mockResolvedValueOnce({ ok: true, fileId: "file_1", url: "/files/file_1" });

    await run("shots/home [v2].png");

    expect(mutation).toHaveBeenNthCalledWith(1, api.projects.files.generateUploadUrl, { taskId: "task_1" });
    expect(fetch).toHaveBeenCalledWith("https://upload.example/u", expect.objectContaining({ headers: { "Content-Type": "image/png" } }));
    expect(mutation).toHaveBeenNthCalledWith(2, api.projects.files.createProjectFile, { taskId: "task_1", storageId: "storage_1", fileName: "home [v2].png" });
    expect(log).toHaveBeenCalledWith("  ![home \\[v2\\].png](/files/file_1)");
  });

  it("refuses a file that isn't an image before any request", async () => {
    await expect(run("notes.pdf")).rejects.toThrow("notes.pdf is not an image");
    expect(mutation).not.toHaveBeenCalled();
  });

  it("refuses a name the server would refuse before uploading", async () => {
    // On Windows a backslash separates folders, so it never reaches the name.
    const name = process.platform === "win32" ? "odd\tname.png" : "odd\\name.png";
    await expect(run(name)).rejects.toThrow(`${name} is not a valid file name`);
    expect(mutation).not.toHaveBeenCalled();
  });

  it("surfaces the server's refusal", async () => {
    mutation.mockResolvedValueOnce("https://upload.example/u").mockResolvedValueOnce({ ok: false, error: "Files are limited to 50 MB" });
    await expect(run("big.png")).rejects.toThrow("Files are limited to 50 MB");
  });
});
