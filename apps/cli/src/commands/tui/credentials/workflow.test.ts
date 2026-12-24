import { expect, it } from "vitest";
import type { ManagedCredentialStatus } from "../../../lib/config/credentials/validators.js";
import { assignedRows, bindingRows, choices, draftMutations, entryRuntimes, pendingProfiles, rollbackRevision } from "./workflow.js";
import { bindingLabel, delivery, draftNote, entryLine, providerLabel } from "./formatters.js";

const openai = { name: "work-openai", provider: "openai", auth: "api-key", billing: "API usage", enabled: true, revision: 3, retainedRevisions: [1, 3] };
const mantle = { name: "work-mantle", provider: "mantle", region: "us-east-1", auth: "api-key", billing: "AWS", enabled: false, revision: 1, retainedRevisions: [1] };
const status: ManagedCredentialStatus = { service: true, compatible: true, configurationError: false, entries: [openai, mantle], projects: [
  { identity: "a".repeat(64), profiles: ["a"], state: "online", verified: false, pending: false,
    desired: { mode: "managed", name: "work-openai", revision: 3, claude: { mode: "managed", name: "work-mantle", revision: 1 } },
    applied: { mode: "managed", name: "work-openai", revision: 3, claude: { mode: "managed", name: "work-mantle", revision: 1 } } },
  { identity: "b".repeat(64), profiles: ["b"], state: "online", verified: false, pending: true, desired: { mode: "disabled" }, applied: { mode: "native" } },
] };
const A = "a".repeat(64);
const workers = [{ profile: "a", identity: "a".repeat(64), status: "online" as const, attempts: 1 }, { profile: "b", status: "online" as const, attempts: 1 }, { profile: "c", status: "online" as const, attempts: 1 }];

it("derives saved bindings per project and runtime, matching by identity or profile key", () => {
  const rows = bindingRows(status, workers);
  expect(rows.map(row => [row.key, row.saved])).toEqual([
    [`a:codex:${A}`, { mode: "managed", name: "work-openai" }], [`a:claude-code:${A}`, { mode: "managed", name: "work-mantle" }], [`a:cursor:${A}`, { mode: "native" }], [`a:antigravity:${A}`, { mode: "native" }],
    ["b:codex", { mode: "disabled" }], ["b:claude-code", { mode: "native" }], ["b:cursor", { mode: "native" }], ["b:antigravity", { mode: "native" }],
    ["c:codex", { mode: "native" }], ["c:claude-code", { mode: "native" }], ["c:cursor", { mode: "native" }], ["c:antigravity", { mode: "native" }],
  ]);
  expect(assignedRows(rows, "work-mantle").map(row => row.key)).toEqual([`a:claude-code:${A}`]);
});

it("shows another registration's keys to no project that took its name, and reloads the one it read (OS-2981)", () => {
  const replaced = [{ ...workers[0], identity: "c".repeat(64) }];
  expect(bindingRows(status, replaced).map(row => [row.saved, row.project])).toEqual(Array(4).fill([{ mode: "native" }, undefined]));
  const pending = { ...status, projects: [{ ...status.projects[0], pending: true, applied: undefined }] };
  expect(pendingProfiles(bindingRows(pending, workers.slice(0, 1)))).toEqual([{ profile: "a", identity: A }]);
  expect(pendingProfiles(bindingRows(pending, replaced))).toEqual([]);
});

it("reports service delivery per runtime instead of inferring it from a save", () => {
  const rows = bindingRows(status, workers);
  expect(delivery(rows[0])).toBe("applied");
  expect(delivery(rows[4])).toBe("pending reconnect · [u] Reload project");
  expect(delivery(rows[5])).toBe("applied");
  expect(delivery(rows[8])).toBe("default native login");
  expect(delivery({ ...rows[0], project: { ...rows[0].project!, pending: undefined, state: "offline" } })).toBe("applied unknown (offline)");
  expect(delivery({ ...rows[0], project: { ...rows[0].project!, authResult: { result: "authentication-failed", at: 1 } } })).toBe("failed: authentication-failed");
});

it("shows a failed or blocked worker's connection state instead of asking for a reload", () => {
  // localManagedStatus() omits `applied` for stopped, failed and blocked workers.
  for (const state of ["failed", "blocked"]) {
    const [codex, claude] = bindingRows({ ...status, projects: [{ ...status.projects[0], state, applied: undefined, pending: true }] }, workers.slice(0, 1));
    expect([delivery(codex), delivery(claude)]).toEqual([`connection ${state}`, `connection ${state}`]);
  }
});

it("reports Codex auth outcomes only on the Codex row", () => {
  const project = { ...status.projects[0], verified: true, authResult: { result: "request-succeeded" as const, at: 1 } };
  const [codex, claude] = bindingRows({ ...status, projects: [project] }, workers.slice(0, 1));
  expect([delivery(codex), delivery(claude)]).toEqual(["applied · request succeeded", "applied"]);
  const failed = { ...project, verified: false, authResult: { result: "authentication-failed" as const, at: 1 } };
  expect(delivery({ ...claude, project: failed })).toBe("applied");
});

it("detects AWS entries by provider", () => {
  const regionless = { ...mantle, region: undefined };
  expect(entryRuntimes(regionless)).toEqual(["codex", "claude-code"]);
  expect(providerLabel(regionless)).toContain("Mantle");
});

it("offers an instance-role entry to Codex and Claude Code and labels it (OS-2732, OS-2733)", () => {
  const role = { ...mantle, provider: "bedrock", auth: "iam", enabled: true };
  expect(entryRuntimes(role)).toEqual(["codex", "claude-code"]);
  // Auth leads the provider and the revision is left out, so truncation cuts the Region first (UX round 1).
  expect(entryLine(role, 2)).toBe("work-mantle · AWS Bedrock us-east-1 instance role · enabled · 2 assigned");
  // A long name gives way, so the provider and the state stay (OS-2981).
  const long = entryLine({ ...role, name: "n".repeat(80) }, 2, 76);
  expect(long).toMatch(/^n+… · AWS Bedrock us-east-1 instance role · enabled · 2 assigned$/); expect(long).toHaveLength(76);
  // The revision goes whole when the row is too narrow for it (OS-2981).
  // Then the count goes and the role's name shortens, so the state is never cut (OS-2981).
  expect(entryLine({ ...role, enabled: false }, 2, 54)).toBe("work-mantle · AWS Bedrock us-east-1 role · disabled");
  // A longer provider gives up its Region last.
  expect(entryLine({ ...role, provider: "mantle", enabled: false }, 2, 54)).toBe("work-mantle · AWS Bedrock (Mantle) role · disabled");
  const key = { ...role, name: "team", provider: "anthropic" as const, region: undefined, auth: "api-key" as const, revision: 12 };
  expect(entryLine(key, 0, 54)).toBe("team · Anthropic key · enabled · 0 assigned · rev 12");
  expect(entryLine(key, 0, 51)).toBe("team · Anthropic key · enabled · 0 assigned");
  expect(bindingLabel({ mode: "managed", name: "work-mantle" }, [role])).toBe("work-mantle · instance role");
  expect(bindingLabel({ mode: "managed", name: "work-mantle" }, [{ ...role, enabled: false }])).toBe("work-mantle · instance role (disabled)");
  expect(bindingLabel({ mode: "managed", name: "work-mantle" }, [mantle])).toBe("work-mantle (disabled)");
});

it("offers an Anthropic entry to Claude Code only (OS-2016)", () => {
  const anthropic = { ...mantle, provider: "anthropic", region: undefined };
  expect(entryRuntimes(anthropic)).toEqual(["claude-code"]);
  expect(providerLabel(anthropic)).toBe("Anthropic");
});

it("offers only compatible, enabled entries and keeps a disabled entry from gaining assignments", () => {
  const rows = bindingRows(status, workers);
  // Keys sit next to native login, so one → from the default selects a key.
  expect(choices(rows[8], status.entries)).toEqual([{ mode: "native" }, { mode: "managed", name: "work-openai" }, { mode: "disabled" }]);
  expect(choices(rows[1], status.entries)).toEqual([{ mode: "native" }, { mode: "managed", name: "work-mantle" }, { mode: "disabled" }]);
  expect(choices(rows[9], status.entries)).toEqual([{ mode: "native" }, { mode: "disabled" }]);
  expect(choices(rows[9], status.entries, mantle)).toEqual([{ mode: "native" }]);
  expect(choices(rows[1], status.entries, mantle)).toEqual([{ mode: "disabled" }, { mode: "managed", name: "work-mantle" }]);
});

it("turns only changed draft rows into bind requests and names replacements", () => {
  const rows = bindingRows({ ...status, entries: [openai, { ...mantle, enabled: true }] }, workers);
  const draft = { [`a:codex:${A}`]: { mode: "managed" as const, name: "work-openai" }, "b:claude-code": { mode: "managed" as const, name: "work-mantle" }, "c:codex": { mode: "disabled" as const } };
  expect(draftMutations(rows, draft).map(change => change.request)).toEqual([
    { action: "bind", profile: "b", runtime: "claude-code", binding: { mode: "managed", name: "work-mantle" } },
    { action: "bind", profile: "c", binding: { mode: "disabled" } },
  ]);
  expect(draftNote(rows[0], { mode: "managed", name: "other" })).toBe("unsaved · replaces work-openai");
  expect(draftNote(rows[4], { mode: "managed", name: "work-openai" })).toBe("unsaved · was unassigned");
});

it("rolls back to the newest retained revision older than the current one", () => {
  expect(rollbackRevision(openai)).toBe(1);
  expect(rollbackRevision(mantle)).toBeUndefined();
});

it("gives Cursor its own row, offered Cursor keys only (OS-2017)", () => {
  const cursor = { ...openai, name: "work-cursor", provider: "cursor", billing: "Cursor account" };
  expect(entryRuntimes(cursor)).toEqual(["cursor"]);
  expect(entryRuntimes(openai)).toEqual(["codex"]);
  expect(providerLabel(cursor)).toBe("Cursor account key");
  const desired = { mode: "native" as const, cursor: { mode: "managed" as const, name: "work-cursor", revision: 3 } };
  const project = { ...status.projects[0], desired, applied: { mode: "native" as const }, pending: true };
  const [codexRow, , cursorRow] = bindingRows({ ...status, entries: [openai, cursor], projects: [project] }, workers.slice(0, 1));
  expect(cursorRow.saved).toEqual({ mode: "managed", name: "work-cursor" });
  expect([delivery(codexRow), delivery(cursorRow)]).toEqual(["applied", "pending reconnect · [u] Reload project"]);
  expect(choices(cursorRow, [openai, cursor])).toEqual([{ mode: "native" }, { mode: "managed", name: "work-cursor" }, { mode: "disabled" }]);
  expect(draftMutations([cursorRow], { [`a:cursor:${A}`]: { mode: "native" } }).map(change => change.request)).toEqual([
    { action: "bind", profile: "a", identity: A, runtime: "cursor", binding: { mode: "native" } },
  ]);
});

it("gives Antigravity its own row, offered Gemini keys only (OS-2476)", () => {
  const gemini = { ...openai, name: "work-gemini", provider: "gemini" };
  expect(entryRuntimes(gemini)).toEqual(["antigravity"]);
  expect(providerLabel(gemini)).toBe("Gemini");
  const desired = { mode: "native" as const, antigravity: { mode: "managed" as const, name: "work-gemini", revision: 3 } };
  const project = { ...status.projects[0], desired, applied: { mode: "native" as const }, pending: true };
  const [codexRow, , , antigravityRow] = bindingRows({ ...status, entries: [openai, gemini], projects: [project] }, workers.slice(0, 1));
  expect(antigravityRow.saved).toEqual({ mode: "managed", name: "work-gemini" });
  expect([delivery(codexRow), delivery(antigravityRow)]).toEqual(["applied", "pending reconnect · [u] Reload project"]);
  expect(choices(antigravityRow, [openai, gemini])).toEqual([{ mode: "native" }, { mode: "managed", name: "work-gemini" }, { mode: "disabled" }]);
  expect(draftMutations([antigravityRow], { [`a:antigravity:${A}`]: { mode: "disabled" } }).map(change => change.request)).toEqual([
    { action: "bind", profile: "a", identity: A, runtime: "antigravity", binding: { mode: "disabled" } },
  ]);
});
