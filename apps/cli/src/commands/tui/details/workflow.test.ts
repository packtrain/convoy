import { expect, it } from "vitest";
import { stubPlatform } from "../../../__tests__/test-helpers.js";
import { rowActions } from "./workflow.js";
import type { DetailRow } from "../formatters.js";

const row = (runtime: DetailRow["runtime"], profile = "a", credential = "native"): DetailRow => ({ id: `${profile}:${runtime}`, runtime, profile, credential, unassigned: credential === "none" });
const docker = { mode: "shared" as const, transport: "docker", maintenance: { runtimes: {} } as never, credentials: {} as never };

it("offers Sign in, Update and the project's credential actions on one row (OS-2502)", () => {
  expect(rowActions(row("codex"), docker)).toEqual({ actions: ["signin", "update", "assign", "unassign"], notes: [] });
  expect(rowActions(row("claude-code", "a", "none"), { ...docker, mode: "isolated" }).actions).toEqual(["signin", "update", "assign"]);
  expect(rowActions(row("codex"), { mode: "shared", transport: "unix", credentials: {} as never }).actions).toEqual(["signin", "assign", "unassign"]);
});

it("names the reason for each action a row cannot offer (OS-2502)", () => {
  stubPlatform("linux");
  const local = { mode: "shared" as const, transport: "pipe", credentials: {} as never };
  expect(rowActions(row("cursor"), local)).toEqual({ actions: ["assign", "unassign"], notes: ["Sign in: run NO_OPEN_BROWSER=1 cursor-agent login in a terminal"] });
  // cmd.exe and PowerShell have no NAME=value prefix (OS-2785).
  stubPlatform("win32");
  expect(rowActions(row("cursor"), local).notes).toEqual(["Sign in: run cursor-agent login in a terminal"]);
  // A shared SSH target runs the command on Linux (OS-2981).
  expect(rowActions(row("cursor"), { ...local, transport: "ssh" }).notes).toEqual(["Sign in: run NO_OPEN_BROWSER=1 cursor-agent login in a terminal"]);
  expect(rowActions(row("cursor"), { mode: "isolated", transport: "ssh" }).notes).toEqual([
    "Sign in: run convoy project login a --runtime cursor in a terminal", "Credentials need a shared environment, a managed Docker target or a Linux project environment"]);
  expect(rowActions(row("opencode"), local).notes).toEqual(["Sign in: run opencode auth login in a terminal", "OpenCode keys: use convoy keys"]);
});

it("offers no credential change the service can't take now, and says why (OS-2981)", () => {
  expect(rowActions(row("codex"), docker, "Start the service to change credentials.")).toEqual({ actions: ["signin", "update"], notes: ["Start the service to change credentials."] });
});

it("offers Unassign by the binding, not its label, so a key named none keeps it (OS-2502)", () => {
  expect(rowActions({ ...row("codex", "a", "none"), unassigned: false }, docker).actions).toEqual(["signin", "update", "assign", "unassign"]);
  expect(rowActions({ ...row("codex", "a", "none"), unassigned: true }, docker).actions).toEqual(["signin", "update", "assign"]);
});
