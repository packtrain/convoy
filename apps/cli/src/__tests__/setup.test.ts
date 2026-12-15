import { mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { delimiter, join } from "node:path";
import { expect, it, vi } from "vitest";
import { getConfigPath } from "../lib/config/toml.js";
import { fakeCommandPath, pinCommands } from "./test-helpers.js";

it("runs each test file in a disposable profile that HOME stubs still steer", () => {
  const root = join(homedir(), "..");
  expect(homedir()).not.toBe(userInfo().homedir);
  expect(getConfigPath()).toBe(join(homedir(), ".config", "convoy", "config.toml"));
  for (const key of ["USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME"]) expect(process.env[key]?.startsWith(root)).toBe(true);
  if (process.platform === "win32") expect(tmpdir().startsWith(root)).toBe(true);
  vi.stubEnv("HOME", join(tmpdir(), "stubbed"));
  expect(homedir()).toBe(join(tmpdir(), "stubbed"));
});

it.skipIf(process.platform === "win32")("fails closed when a fake command would not shadow the real one", () => {
  const directory = mkdtempSync(join(homedir(), "fake-")); // removed with the disposable profile
  expect(() => fakeCommandPath(directory, ["ssh"])).toThrow("Fake ssh resolves to");
  writeFileSync(join(directory, "ssh"), "#!/bin/sh\n", { mode: 0o755 });
  expect(fakeCommandPath(directory, ["ssh"]).split(delimiter)[0]).toBe(directory);
});

it.skipIf(process.platform === "win32")("pins a command to its fixture and refuses it after teardown", async () => {
  const actual = await import("node:child_process");
  let folder: string | undefined = mkdtempSync(join(homedir(), "pin-"));
  writeFileSync(join(folder, "ssh"), "#!/bin/sh\necho fixture\n", { mode: 0o755 });
  const pinned = pinCommands(actual, ["ssh"], () => folder);
  expect(pinned.spawnSync("ssh", [], { encoding: "utf8" }).stdout).toBe("fixture\n");
  expect(pinned.spawnSync("echo", ["host"], { encoding: "utf8" }).stdout).toBe("host\n");
  folder = undefined;
  expect(() => pinned.spawnSync("ssh", [])).toThrow("ran after its test ended");
  expect(() => pinned.spawn("ssh", [])).toThrow("ran after its test ended");
  expect(() => pinned.execFile("ssh", [], () => {})).toThrow("ran after its test ended");
});
