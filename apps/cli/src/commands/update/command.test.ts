import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const { mockSpawnSync } = vi.hoisted(() => ({ mockSpawnSync: vi.fn() }));

const { open, request, installed, result } = vi.hoisted(() => ({ result: vi.fn(), open: vi.fn(), request: vi.fn(), installed: vi.fn() }));
vi.mock("node:fs", () => ({ readFileSync: result }));
vi.mock("../../lib/paths.js", () => ({ publishFile: vi.fn() }));
vi.mock("../service/client.js", () => ({ ServiceClient: { open } }));
vi.mock("../service/paths.js", () => ({ acquireLock: () => () => {}, servicePaths: () => ({ socket: "local", directory: "service" }) }));
vi.mock("../../lib/version.js", () => ({ getCliVersion: () => "1.0.0", installationId: (path: string) => path, installedVersion: installed }));
vi.mock("node:child_process", () => ({ spawnSync: mockSpawnSync }));
import { ServiceUnavailableError } from "../service/errors.js";
function running(capabilities = ["update-v1"]) {
  open.mockResolvedValue({ hello: { installation: join("global", "@useconvoy", "cli"), version: "1.0.0", epoch: "first", capabilities }, request, close: vi.fn() });
  request.mockResolvedValue({ profiles: [{ profile: "a", status: "online" }, { profile: "b", status: "failed" }], pendingVersion: "2.0.0" });
  request.mockResolvedValueOnce({ profiles: [{ profile: "a", status: "online" }] });
  result.mockReturnValue(JSON.stringify({ epoch: "first", finished: true }));
  installed.mockReturnValue("2.0.0");
}

import { runUpdate } from "./command.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe("runUpdate", () => {
  it("runs the documented global npm install and returns npm's exit code", async () => {
    running();
    vi.spyOn(console, "log").mockImplementation(() => {});
    mockSpawnSync.mockReturnValue({ status: 0, stdout: "global" });

    expect(await runUpdate()).toBe(0);
    expect(open).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledWith({ op: "status" });
    expect(request.mock.invocationCallOrder[0]).toBeLessThan(mockSpawnSync.mock.invocationCallOrder[0]);
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ op: "update", version: "2.0.0", online: ["a"] }));
    expect(mockSpawnSync).toHaveBeenCalledWith(
      "npm",
      ["install", "-g", "@useconvoy/cli@latest"],
      expect.objectContaining({ stdio: "inherit" })
    );
  });

  // npm succeeds here, unlike an install failure. One project never comes back.
  it("reports a missing profile after a successful install", async () => {
    running();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mockSpawnSync.mockReturnValue({ status: 0, stdout: "global" });
    result.mockReturnValue(JSON.stringify({ epoch: "first", finished: true, error: "Profiles did not reconnect: a" }));
    expect(await runUpdate()).toBe(1);
    expect(error.mock.calls.flat().join(" ")).toContain("Profiles did not reconnect: a");
  });

  it("propagates a failing npm exit code", async () => {
    running();
    vi.spyOn(console, "log").mockImplementation(() => {});
    mockSpawnSync.mockReturnValue({ status: 243 });

    expect(await runUpdate()).toBe(243);
    expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ op: "update" }));
  });

  it("fails with a message when npm cannot be launched", async () => {
    running();
    vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mockSpawnSync.mockReturnValue({ status: null, error: new Error("ENOENT") });

    expect(await runUpdate()).toBe(1);
    expect(error.mock.calls.flat().join("\n")).toContain("ENOENT");
  });
});

// The install succeeds in each case, but only a compatible, outdated service can restart.
it.each(["stopped", "legacy", "current"])("leaves a %s service alone", async state => {
  running(state === "legacy" ? [] : undefined);
  if (state === "current") installed.mockReturnValue("1.0.0");
  if (state === "stopped") open.mockRejectedValue(new ServiceUnavailableError("stopped"));
  mockSpawnSync.mockReturnValue({ status: 0, stdout: "global" });
  expect(await runUpdate()).toBe(state === "legacy" ? 1 : 0);
  expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ op: "update" }));
});

// Unlike a current installation, a pending one must not run npm again.
it("joins a pending update before installing", async () => {
  running();
  request.mockReset().mockResolvedValue({ pendingVersion: "2.0.0" });
  mockSpawnSync.mockReturnValue({ status: 0, stdout: "global" });
  expect(await runUpdate()).toBe(0);
  expect(mockSpawnSync).not.toHaveBeenCalled();
});
it("refuses an installation at another npm root even at the same version", async () => {
  running();
  installed.mockReturnValue("1.0.0");
  mockSpawnSync.mockReturnValue({ status: 0, stdout: "/different" });
  expect(await runUpdate()).toBe(1);
});
