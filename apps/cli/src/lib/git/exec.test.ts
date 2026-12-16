import { copyFileSync, linkSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ignoreWorkingDirectoryInCommandSearch } from "../paths.js";
import { runGit } from "./exec.js";

// New file: no test covered exec.ts, the single git spawn point.
describe("runGit", () => {
  // Windows looks for a bare command in the working directory before PATH; a branch could ship its own git.exe (OS-2985).
  it.runIf(process.platform === "win32")("never runs a git.exe from the checkout it works in", async () => {
    const checkout = mkdtempSync(join(tmpdir(), "convoy-decoy-"));
    // Node stands in for the decoy: run as `git --version`, it would print its own version.
    try {
      linkSync(process.execPath, join(checkout, "git.exe"));
    } catch {
      copyFileSync(process.execPath, join(checkout, "git.exe"));
    }
    vi.stubEnv("NoDefaultCurrentDirectoryInExePath", undefined);
    try {
      ignoreWorkingDirectoryInCommandSearch();
      expect((await runGit(checkout, ["--version"])).stdout).toMatch(/^git version /);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
