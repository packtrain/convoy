import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import type { ConfigFile } from "../types.js";
const fixture = vi.hoisted(() => ({ config: { profiles: {} } as ConfigFile }));
vi.mock("../toml.js", () => ({
  getConfigPath: () => "unused",
  readConfig: () => fixture.config,
  withConfigLock: (fn: (c: ConfigFile) => unknown) => fn(fixture.config),
}));
import { CredentialStore } from "./store.js";
import { mutateCredentials, authDescriptor, applyTeamBindings, dropTeamBindings, teamDefaultRuntimes } from "./resolution.js";
// On Windows each write runs two PowerShell checks, about 1.5 s (cli-windows.md#managed-keys); these tests write dozens.
if (process.platform === "win32") vi.setConfig({ testTimeout: 300_000 });
import type { Binding } from "./validators.js";
import { projectIdentity } from "../../../commands/project/validators.js";
const identity = projectIdentity("https://example.convex.cloud", "org", "project");
const environment = {
  capabilities: ["credentials-v1"],
  workspace: "/work",
  registrations: [{ identity, path: "/work/a", uid: 20000, active: false, status: "stopped" as const }],
};
let dir: string;
let store: CredentialStore;
beforeEach(() => {
  dir = mkdtempSync(join(homedir(), "keys-mutate-"));
  store = new CredentialStore(dir);
  const profile = {
    name: "A",
    url: "https://example.convex.cloud",
    api_key: "convoy-key",
    project_id: "project",
    paths: ["/work/a"],
    project_isolation: { identity, organization_id: "org" },
  };
  fixture.config = { profiles: { a: profile, alias: profile } };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
describe("credential mutations", () => {
  it("shares identity across aliases and rotates with explicit rollback", () => {
    mutateCredentials({ action: "add", name: "work", secret: "first" }, environment, store);
    mutateCredentials({ action: "bind", profile: "a", binding: { mode: "managed", name: "work" } }, environment, store);
    mutateCredentials({ action: "bind", profile: "alias", binding: { mode: "managed", name: "work" } }, environment, store);
    expect(Object.keys(store.read().bindings)).toEqual([identity]);
    // A choice made for the registration that had this key before never lands on its replacement (OS-2981).
    const bind = { action: "bind", profile: "a", binding: { mode: "disabled" } } as const;
    expect(() => mutateCredentials({ ...bind, identity: "0".repeat(64) }, environment, store)).toThrow("Project registration changed.");
    expect(store.read().bindings[identity]).toEqual({ mode: "managed", name: "work" });
    mutateCredentials({ ...bind, binding: { mode: "managed", name: "work" }, identity }, environment, store);
    mutateCredentials({ action: "rotate", name: "work", secret: "second" }, environment, store);
    expect(authDescriptor(store.read(), identity)?.revision).toBe(2);
    mutateCredentials({ action: "rollback", name: "work", revision: 1 }, environment, store);
    expect(authDescriptor(store.read(), identity)?.revision).toBe(1);
  });
  it("preserves previous state on invalid rotation and rejects referenced/active deletion", () => {
    mutateCredentials({ action: "add", name: "work", secret: "first" }, environment, store);
    const before = readFileSync(store.file, "utf8");
    expect(() => mutateCredentials({ action: "rotate", name: "work", secret: "" }, environment, store)).toThrow();
    expect(readFileSync(store.file, "utf8")).toBe(before);
    mutateCredentials({ action: "bind", profile: "a", binding: { mode: "managed", name: "work" } }, environment, store);
    expect(() => mutateCredentials({ action: "remove", name: "work" }, environment, store)).toThrow("work is assigned to a project");
    mutateCredentials({ action: "bind", profile: "a", binding: { mode: "disabled" } }, environment, store);
    expect(() =>
      mutateCredentials(
        { action: "remove", name: "work" },
        { ...environment, registrations: environment.registrations.map((r) => ({ ...r, active: true })) },
        store
      )
    ).toThrow("Project /work/a is running");
    // The service vouches for its own running workers that hold no grant of the entry.
    mutateCredentials(
      { action: "remove", name: "work" },
      { ...environment, registrations: environment.registrations.map((r) => ({ ...r, active: true })) },
      store,
      [identity]
    );
    expect(store.read().entries.work).toBeUndefined();
    mutateCredentials({ action: "add", name: "work", secret: "again" }, environment, store);
    mutateCredentials({ action: "remove", name: "work" }, environment, store);
    expect(authDescriptor(store.read(), identity)).toEqual({ mode: "disabled" });
  });
  it("rejects legacy collisions without rewriting managed credentials", () => {
    mutateCredentials({ action: "add", name: "work", secret: "first" }, environment, store);
    const before = readFileSync(store.file, "utf8");
    expect(readFileSync(store.file, "utf8")).toBe(before);
    fixture.config.keys = { work: { provider: "anthropic" } };
    expect(() => mutateCredentials({ action: "disable", name: "work" }, environment, store)).toThrow("conflicts");
    expect(readFileSync(store.file, "utf8")).toBe(before);
  });
  it("does not bind another identity when a profile is reused", () => {
    mutateCredentials({ action: "bind", profile: "a", binding: { mode: "disabled" } }, environment, store);
    fixture.config.profiles.a = { ...fixture.config.profiles.a, project_id: "different" };
    expect(() => mutateCredentials({ action: "bind", profile: "a", binding: { mode: "native" } }, environment, store)).toThrow(
      "registered isolated"
    );
    expect(store.read().bindings[identity]).toEqual({ mode: "disabled" });
  });
});

describe("shared environments (OS-2248)", () => {
  const shared = { name: "S", url: "https://example.convex.cloud", api_key: "k", project_id: "project", paths: ["/code/s"], project_mode: "shared" as const, project_organization: "org" };
  beforeEach(() => {
    const { project_mode: _mode, project_organization: _org, ...ordinary } = shared;
    fixture.config = { profiles: { s: shared, ordinary } };
  });
  it("adds any key and binds it to a shared registration without launcher capabilities", () => {
    mutateCredentials({ action: "add", name: "bedrock-a", secret: "first", aws: { provider: "bedrock", region: "us-east-1" } }, "shared", store);
    mutateCredentials({ action: "add", name: "claude-api", secret: "second", provider: "anthropic" }, "shared", store);
    mutateCredentials({ action: "bind", profile: "s", runtime: "claude-code", binding: { mode: "managed", name: "bedrock-a" } }, "shared", store);
    mutateCredentials({ action: "bind", profile: "s", runtime: "opencode", binding: { mode: "managed", name: "claude-api" } }, "shared", store);
    expect(authDescriptor(store.read(), identity)).toMatchObject({ mode: "native", claude: { mode: "managed", name: "bedrock-a" }, opencode: { anthropic: { name: "claude-api" } } });
  });
  it("refuses an unregistered profile", () => {
    expect(() => mutateCredentials({ action: "bind", profile: "ordinary", binding: { mode: "native" } }, "shared", store)).toThrow("registered shared project");
  });
  it("removes an unassigned key without a launcher registry", () => {
    mutateCredentials({ action: "add", name: "work", secret: "first" }, "shared", store);
    mutateCredentials({ action: "remove", name: "work" }, "shared", store);
    expect(store.read().entries.work).toBeUndefined();
  });
});

it("does not re-enable a disabled entry during rollback", () => {
  mutateCredentials({ action: "add", name: "work", secret: "first" }, environment, store);
  mutateCredentials({ action: "rotate", name: "work", secret: "second" }, environment, store);
  mutateCredentials({ action: "disable", name: "work" }, environment, store);
  mutateCredentials({ action: "rollback", name: "work", revision: 1 }, environment, store);
  expect(store.read().entries.work).toMatchObject({ enabled: false, current: 1 });
});

describe("managed AWS credentials (OS-2107)", () => {
  const aws = { provider: "mantle" as const, region: "eu-west-1" };
  const awsEnvironment = { ...environment, capabilities: ["credentials-v1", "credentials-aws-v1"] };
  it("stores the provider and region, and keeps them across rotation", () => {
    mutateCredentials({ action: "add", name: "work", secret: "first", aws }, awsEnvironment, store);
    mutateCredentials({ action: "rotate", name: "work", secret: "second" }, awsEnvironment, store);
    expect(store.read().entries.work).toMatchObject({ aws, current: 2 });
  });
  it("refuses an older launcher and an invalid region", () => {
    expect(() => mutateCredentials({ action: "add", name: "work", secret: "first", aws }, environment, store)).toThrow("updated launcher");
    expect(() =>
      mutateCredentials({ action: "add", name: "work", secret: "first", aws: { ...aws, region: "eu west" } }, awsEnvironment, store)
    ).toThrow("Invalid managed credential request");
  });
});

describe("team environment keys (OS-2685)", () => {
  const aws = { provider: "bedrock" as const, region: "us-west-2" };
  const claudeEnvironment = { ...environment, capabilities: ["credentials-v1", "credentials-aws-v1", "credentials-claude-v1"] };
  const member = (userId: string) => projectIdentity("https://example.convex.cloud", "org", "project", { kind: "member", userId });
  it("the team default binds every member workspace and each new one, guards removal, and unassigning clears every copy", () => {
    fixture.config = { profiles: { ...fixture.config.profiles, alice: { name: "OS", url: "https://example.convex.cloud", api_key: "worker", project_id: "project",
      paths: ["/work/os"], project_isolation: { identity: member("alice"), organization_id: "org", execution_identity: { kind: "member", user_id: "alice" } } } } };
    mutateCredentials({ action: "add", name: "team", secret: "first", aws }, claudeEnvironment, store);
    mutateCredentials({ action: "add", name: "own", secret: "first", aws }, claudeEnvironment, store);
    // A user's own isolated project keeps its own binding.
    mutateCredentials({ action: "bind", profile: "a", runtime: "claude-code", binding: { mode: "managed", name: "own" } }, claudeEnvironment, store);
    mutateCredentials({ action: "team-bind", runtime: "claude-code", name: "team" }, claudeEnvironment, store);
    expect(store.read().teamBindings).toEqual({ "claude-code": { mode: "managed", name: "team" } });
    // What the service reports to Organization settings: a disabled default is no key (CR OS-2690 round 1 #1).
    expect(teamDefaultRuntimes(store.read())).toEqual(["claude-code"]);
    mutateCredentials({ action: "disable", name: "team" }, claudeEnvironment, store);
    expect(teamDefaultRuntimes(store.read())).toEqual([]);
    mutateCredentials({ action: "rotate", name: "team", secret: "second" }, claudeEnvironment, store);
    expect(teamDefaultRuntimes(store.read())).toEqual(["claude-code"]);
    expect(store.read().claudeBindings).toEqual({ [identity]: { mode: "managed", name: "own" }, [member("alice")]: { mode: "managed", name: "team" } });
    // Bob's setup copies the default before his workspace registers.
    applyTeamBindings(member("bob"), store);
    expect(authDescriptor(store.read(), member("bob"))?.claude).toMatchObject({ mode: "managed", name: "team" });
    // The default is machine-wide: Alice's Space in another project gets it too (OS-2690).
    const aliceElsewhere = projectIdentity("https://example.convex.cloud", "org", "project-b", { kind: "member", userId: "alice" });
    applyTeamBindings(aliceElsewhere, store);
    expect(authDescriptor(store.read(), aliceElsewhere)?.claude).toMatchObject({ mode: "managed", name: "team" });
    expect(() => mutateCredentials({ action: "remove", name: "team" }, claudeEnvironment, store)).toThrow("assigned to a project");

    // Unassigning clears it from Bob's unregistered workspace too, so a retry has nothing withdrawn to run on (CR round 1 #6).
    mutateCredentials({ action: "team-bind", runtime: "claude-code", remove: true }, claudeEnvironment, store);
    expect(store.read().teamBindings).toEqual({});
    expect(store.read().claudeBindings).toEqual({ [identity]: { mode: "managed", name: "own" } });
    applyTeamBindings(member("bob"), store);
    expect(authDescriptor(store.read(), member("bob"))).toBeUndefined();

    expect(() => mutateCredentials({ action: "team-bind", runtime: "claude-code", name: "missing" }, claudeEnvironment, store)).toThrow("missing or disabled");
    expect(() => mutateCredentials({ action: "team-bind", runtime: "claude-code", name: "" }, claudeEnvironment, store)).toThrow("Invalid managed credential request");
    mutateCredentials({ action: "add", name: "openai", secret: "first" }, claudeEnvironment, store);
    expect(() => mutateCredentials({ action: "team-bind", runtime: "claude-code", name: "openai" }, claudeEnvironment, store)).toThrow("Mantle or Bedrock");
  });
  it("only copies follow the default; an explicit choice stays through a retry, a new default and unassigning, and nothing changed writes nothing (CR round 2 #8)", () => {
    fixture.config = { profiles: { ...fixture.config.profiles, alice: { name: "OS", url: "https://example.convex.cloud", api_key: "worker", project_id: "project",
      paths: ["/work/os"], project_isolation: { identity: member("alice"), organization_id: "org", execution_identity: { kind: "member", user_id: "alice" } } } } };
    const claude = (userId: string) => store.read().claudeBindings?.[member(userId)];
    const withAlice = { ...claudeEnvironment, registrations: [...claudeEnvironment.registrations, { identity: member("alice"), path: "/work/os", uid: 20001, active: false, status: "stopped" as const }] };
    mutateCredentials({ action: "add", name: "team", secret: "first", aws }, claudeEnvironment, store);
    mutateCredentials({ action: "add", name: "other", secret: "first", aws }, claudeEnvironment, store);
    mutateCredentials({ action: "team-bind", runtime: "claude-code", name: "team" }, claudeEnvironment, store);
    applyTeamBindings(member("carol"), store);
    // Alice's admin assigns the default's own key explicitly; it is no longer a copy.
    mutateCredentials({ action: "bind", profile: "alice", runtime: "claude-code", binding: { mode: "managed", name: "team" } }, withAlice, store);
    mutateCredentials({ action: "team-bind", runtime: "claude-code", name: "other" }, claudeEnvironment, store);
    applyTeamBindings(member("alice"), store);
    expect([claude("alice"), claude("carol")]).toEqual([{ mode: "managed", name: "team" }, { mode: "managed", name: "other" }]);
    mutateCredentials({ action: "team-bind", runtime: "claude-code", remove: true }, claudeEnvironment, store);
    expect([claude("alice"), claude("carol")]).toEqual([{ mode: "managed", name: "team" }, undefined]);
    mutateCredentials({ action: "bind", profile: "alice", runtime: "claude-code", binding: { mode: "disabled" } }, withAlice, store);
    mutateCredentials({ action: "team-bind", runtime: "claude-code", name: "team" }, claudeEnvironment, store);
    applyTeamBindings(member("alice"), store);
    expect(claude("alice")).toEqual({ mode: "disabled" });
    // Carol's retry follows the new default.
    applyTeamBindings(member("carol"), store);
    expect(claude("carol")).toEqual({ mode: "managed", name: "team" });

    const written = () => readFileSync(store.file, "utf8");
    const before = written();
    applyTeamBindings(member("carol"), store);
    applyTeamBindings(member("alice"), store);
    expect(written()).toBe(before);
    // A failed setup gives Carol's copy back; Alice's explicit choice stays (CR round 3 #4).
    dropTeamBindings(member("carol"), store);
    dropTeamBindings(member("alice"), store);
    expect([claude("alice"), claude("carol"), store.read().teamCopies?.["claude-code"]]).toEqual([{ mode: "disabled" }, undefined, []]);
    // Team keys are for a team environment, which is isolated.
    expect(() => mutateCredentials({ action: "team-bind", runtime: "claude-code", name: "team" }, "shared", store)).toThrow("Team keys apply to team environments");
  });
});

describe("managed Claude Code credentials (OS-2108)", () => {
  const aws = { provider: "bedrock" as const, region: "us-west-2" };
  const claudeEnvironment = { ...environment, capabilities: ["credentials-v1", "credentials-aws-v1", "credentials-claude-v1"] };
  const bindClaude = (binding: { mode: "managed"; name: string } | { mode: "disabled" } | { mode: "native" }, env = claudeEnvironment) =>
    mutateCredentials({ action: "bind", profile: "a", runtime: "claude-code", binding }, env, store);
  it("binds Claude Code separately from Codex and guards removal", () => {
    mutateCredentials({ action: "add", name: "work", secret: "first", aws }, claudeEnvironment, store);
    bindClaude({ mode: "managed", name: "work" });
    expect(store.read().bindings).toEqual({});
    expect(store.read().claudeBindings).toEqual({ [identity]: { mode: "managed", name: "work" } });
    expect(() => mutateCredentials({ action: "remove", name: "work" }, claudeEnvironment, store)).toThrow("assigned to a project");
    bindClaude({ mode: "disabled" });
    mutateCredentials({ action: "remove", name: "work" }, claudeEnvironment, store);
  });
  it("refuses an OpenAI entry and an older launcher", () => {
    mutateCredentials({ action: "add", name: "openai", secret: "first" }, claudeEnvironment, store);
    expect(() => bindClaude({ mode: "managed", name: "openai" })).toThrow("Mantle or Bedrock");
    mutateCredentials({ action: "add", name: "work", secret: "first", aws }, claudeEnvironment, store);
    expect(() => bindClaude({ mode: "managed", name: "work" }, { ...environment, capabilities: ["credentials-v1", "credentials-aws-v1"] })).toThrow(
      "updated launcher"
    );
  });
});

describe("managed Anthropic API keys (OS-2016)", () => {
  const anthropicEnvironment = { ...environment, capabilities: ["credentials-v1", "credentials-claude-v1", "credentials-anthropic-v1"] };
  const bind = (runtime: "codex" | "claude-code", env = anthropicEnvironment) =>
    mutateCredentials({ action: "bind", profile: "a", runtime, binding: { mode: "managed", name: "work" } }, env, store);
  it("binds an Anthropic key to Claude Code only and keeps its provider across rotation", () => {
    mutateCredentials({ action: "add", name: "work", secret: "first", provider: "anthropic" }, anthropicEnvironment, store);
    expect(() => bind("codex")).toThrow("OpenAI");
    bind("claude-code");
    mutateCredentials({ action: "rotate", name: "work", secret: "second" }, anthropicEnvironment, store);
    expect(store.read().entries.work).toMatchObject({ provider: "anthropic", current: 2 });
    expect(store.read().bindings).toEqual({});
    expect(store.read().claudeBindings).toEqual({ [identity]: { mode: "managed", name: "work" } });
  });
  it("refuses a launcher without the Anthropic capability and an entry that is also AWS", () => {
    const older = { ...environment, capabilities: ["credentials-v1", "credentials-claude-v1"] };
    expect(() => mutateCredentials({ action: "add", name: "work", secret: "first", provider: "anthropic" }, older, store)).toThrow("updated launcher");
    expect(() =>
      mutateCredentials({ action: "add", name: "work", secret: "first", provider: "anthropic", aws: { provider: "mantle", region: "us-east-1" } },
        { ...anthropicEnvironment, capabilities: [...anthropicEnvironment.capabilities, "credentials-aws-v1"] }, store)
    ).toThrow("Invalid managed credential request");
    mutateCredentials({ action: "add", name: "work", secret: "first", provider: "anthropic" }, anthropicEnvironment, store);
    expect(() => bind("claude-code", older)).toThrow("updated launcher");
  });
});

describe("managed Cursor account keys (OS-2017)", () => {
  const cursorEnvironment = { ...environment, capabilities: ["credentials-v1", "credentials-claude-v1", "credentials-anthropic-v1", "credentials-cursor-v1"] };
  const bind = (runtime: "codex" | "claude-code" | "cursor", name = "work", env = cursorEnvironment) =>
    mutateCredentials({ action: "bind", profile: "a", runtime, binding: { mode: "managed", name } }, env, store);
  it("binds a Cursor key to Cursor only, beside the other runtimes, and guards removal", () => {
    mutateCredentials({ action: "add", name: "work", secret: "first", provider: "cursor" }, cursorEnvironment, store);
    expect(() => bind("codex")).toThrow("Codex needs");
    expect(() => bind("claude-code")).toThrow("Claude Code needs");
    bind("cursor");
    expect(store.read().bindings).toEqual({});
    expect(store.read().claudeBindings).toBeUndefined();
    expect(store.read().cursorBindings).toEqual({ [identity]: { mode: "managed", name: "work" } });
    expect(authDescriptor(store.read(), identity)).toMatchObject({ mode: "native", cursor: { mode: "managed", name: "work", revision: 1 } });
    expect(() => mutateCredentials({ action: "remove", name: "work" }, cursorEnvironment, store)).toThrow("assigned to a project");
    mutateCredentials({ action: "bind", profile: "a", runtime: "cursor", binding: { mode: "native" } }, cursorEnvironment, store);
    mutateCredentials({ action: "remove", name: "work" }, cursorEnvironment, store);
  });
  it("refuses other providers' keys for Cursor and a launcher without the Cursor capability", () => {
    mutateCredentials({ action: "add", name: "openai", secret: "first" }, cursorEnvironment, store);
    mutateCredentials({ action: "add", name: "claude", secret: "first", provider: "anthropic" }, cursorEnvironment, store);
    expect(() => bind("cursor", "openai")).toThrow("Cursor needs");
    expect(() => bind("cursor", "claude")).toThrow("Cursor needs");
    const older = { ...environment, capabilities: ["credentials-v1", "credentials-claude-v1", "credentials-anthropic-v1"] };
    expect(() => mutateCredentials({ action: "add", name: "work", secret: "first", provider: "cursor" }, older, store)).toThrow("updated launcher");
    mutateCredentials({ action: "add", name: "work", secret: "first", provider: "cursor" }, cursorEnvironment, store);
    expect(() => bind("cursor", "work", older)).toThrow("updated launcher");
  });
});

describe("managed OpenCode provider keys (OS-2018)", () => {
  const opencodeEnvironment = { ...environment, capabilities: ["credentials-v1", "credentials-claude-v1", "credentials-anthropic-v1", "credentials-opencode-v1"] };
  const bind = (binding: Binding, env = opencodeEnvironment) =>
    mutateCredentials({ action: "bind", profile: "a", runtime: "opencode", binding }, env, store);
  it("fills one slot per provider, disables and restores native login, and guards removal", () => {
    mutateCredentials({ action: "add", name: "openai", secret: "first" }, opencodeEnvironment, store);
    mutateCredentials({ action: "add", name: "claude", secret: "first", provider: "anthropic" }, opencodeEnvironment, store);
    bind({ mode: "managed", name: "openai" });
    bind({ mode: "managed", name: "claude" });
    expect(store.read().bindings).toEqual({});
    expect(store.read().opencodeBindings).toEqual({ [identity]: { openai: "openai", anthropic: "claude" } });
    expect(authDescriptor(store.read(), identity)).toMatchObject({ mode: "native", opencode: {
      openai: { mode: "managed", name: "openai", revision: 1 }, anthropic: { mode: "managed", name: "claude", revision: 1 },
    } });
    expect(() => mutateCredentials({ action: "remove", name: "claude" }, opencodeEnvironment, store)).toThrow("assigned to a project");
    bind({ mode: "disabled" });
    expect(store.read().opencodeBindings).toEqual({ [identity]: {} });
    expect(authDescriptor(store.read(), identity)).toEqual({ mode: "native", opencode: {} });
    bind({ mode: "native" });
    expect(store.read().opencodeBindings).toEqual({});
    expect(authDescriptor(store.read(), identity)).toBeUndefined();
    mutateCredentials({ action: "remove", name: "claude" }, opencodeEnvironment, store);
  });
  it("refuses Mantle and Cursor keys and a launcher without the OpenCode capability", () => {
    const all = { ...opencodeEnvironment, capabilities: [...opencodeEnvironment.capabilities, "credentials-aws-v1", "credentials-cursor-v1"] };
    mutateCredentials({ action: "add", name: "mantle", secret: "first", aws: { provider: "mantle", region: "us-east-1" } }, all, store);
    mutateCredentials({ action: "add", name: "cursor", secret: "first", provider: "cursor" }, all, store);
    expect(() => bind({ mode: "managed", name: "mantle" })).toThrow("OpenCode needs a managed OpenAI, Anthropic or Bedrock API key.");
    expect(() => bind({ mode: "managed", name: "cursor" })).toThrow("OpenCode needs");
    mutateCredentials({ action: "add", name: "openai", secret: "first" }, all, store);
    expect(() => bind({ mode: "managed", name: "openai" }, { ...environment, capabilities: ["credentials-v1"] })).toThrow("Managed OpenCode credentials require an updated launcher");
  });
  it("fills the Bedrock slot beside the others, only on a launcher with credentials-opencode-v2 (OS-2205)", () => {
    const v1 = { ...opencodeEnvironment, capabilities: [...opencodeEnvironment.capabilities, "credentials-aws-v1"] };
    const v2 = { ...v1, capabilities: [...v1.capabilities, "credentials-opencode-v2"] };
    mutateCredentials({ action: "add", name: "bedrock", secret: "first", aws: { provider: "bedrock", region: "eu-west-1" } }, v1, store);
    mutateCredentials({ action: "add", name: "openai", secret: "first" }, v1, store);
    expect(() => bind({ mode: "managed", name: "bedrock" }, v1)).toThrow("Managed OpenCode Bedrock credentials require an updated launcher");
    bind({ mode: "managed", name: "openai" }, v1);
    bind({ mode: "managed", name: "bedrock" }, v2);
    expect(store.read().opencodeBindings).toEqual({ [identity]: { openai: "openai", "amazon-bedrock": "bedrock" } });
    expect(authDescriptor(store.read(), identity)?.opencode?.["amazon-bedrock"]).toMatchObject({ mode: "managed", name: "bedrock", revision: 1 });
    expect(() => mutateCredentials({ action: "remove", name: "bedrock" }, v2, store)).toThrow("assigned to a project");
  });
});

describe("managed Gemini API keys for Antigravity (OS-2476)", () => {
  const geminiEnvironment = { ...environment, capabilities: ["credentials-v1", "credentials-claude-v1", "credentials-anthropic-v1", "credentials-cursor-v1", "credentials-antigravity-v1"] };
  const bind = (runtime: "codex" | "claude-code" | "cursor" | "antigravity" | "opencode", name = "work", env = geminiEnvironment) =>
    mutateCredentials({ action: "bind", profile: "a", runtime, binding: { mode: "managed", name } }, env, store);
  it("binds a Gemini key to Antigravity only, beside the other runtimes, and guards removal", () => {
    mutateCredentials({ action: "add", name: "work", secret: "first", provider: "gemini" }, geminiEnvironment, store);
    expect(() => bind("codex")).toThrow("Codex needs");
    expect(() => bind("claude-code")).toThrow("Claude Code needs");
    expect(() => bind("cursor")).toThrow("Cursor needs");
    expect(() => bind("opencode", "work", { ...geminiEnvironment, capabilities: [...geminiEnvironment.capabilities, "credentials-opencode-v1"] })).toThrow("OpenCode needs");
    bind("antigravity");
    expect(store.read().bindings).toEqual({});
    expect(store.read().antigravityBindings).toEqual({ [identity]: { mode: "managed", name: "work" } });
    expect(authDescriptor(store.read(), identity)).toMatchObject({ mode: "native", antigravity: { mode: "managed", name: "work", revision: 1 } });
    expect(() => mutateCredentials({ action: "remove", name: "work" }, geminiEnvironment, store)).toThrow("assigned to a project");
    mutateCredentials({ action: "bind", profile: "a", runtime: "antigravity", binding: { mode: "native" } }, geminiEnvironment, store);
    mutateCredentials({ action: "remove", name: "work" }, geminiEnvironment, store);
  });
  it("refuses other providers' keys for Antigravity and a launcher without the Antigravity capability", () => {
    mutateCredentials({ action: "add", name: "openai", secret: "first" }, geminiEnvironment, store);
    mutateCredentials({ action: "add", name: "cursor", secret: "first", provider: "cursor" }, geminiEnvironment, store);
    expect(() => bind("antigravity", "openai")).toThrow("Antigravity needs a managed Gemini API key.");
    expect(() => bind("antigravity", "cursor")).toThrow("Antigravity needs");
    const older = { ...environment, capabilities: ["credentials-v1", "credentials-cursor-v1"] };
    expect(() => mutateCredentials({ action: "add", name: "work", secret: "first", provider: "gemini" }, older, store)).toThrow("Managed Gemini keys require an updated launcher");
    mutateCredentials({ action: "add", name: "work", secret: "first", provider: "gemini" }, geminiEnvironment, store);
    expect(() => bind("antigravity", "work", older)).toThrow("Managed Antigravity credentials require an updated launcher");
  });
});

describe("keyless AWS entries on the instance role (OS-2732)", () => {
  const iam = { provider: "bedrock" as const, region: "us-east-1", auth: "iam" as const };
  const iamEnvironment = { ...environment, capabilities: ["credentials-v1", "credentials-aws-v1", "credentials-claude-v1", "credentials-opencode-v1", "credentials-opencode-v2", "credentials-iam-v1"] };
  const bind = (runtime: "codex" | "claude-code" | "opencode", env = iamEnvironment) =>
    mutateCredentials({ action: "bind", profile: "a", runtime, binding: { mode: "managed", name: "role" } }, env, store);
  it("stores no secret, binds to Claude Code and Codex, and re-enables through rotate without a new revision", () => {
    mutateCredentials({ action: "add", name: "role", aws: iam }, iamEnvironment, store);
    expect(store.read().entries.role).toMatchObject({ aws: iam, enabled: true, current: 1 });
    expect(store.read().entries.role?.revisions).toEqual([{ revision: 1, createdAt: expect.any(Number) }]);
    expect(() => bind("opencode")).toThrow("OpenCode needs");
    bind("claude-code");
    bind("codex");
    expect(authDescriptor(store.read(), identity)).toMatchObject({ mode: "managed", name: "role", revision: 1, claude: { mode: "managed", name: "role", revision: 1 } });
    expect(() => mutateCredentials({ action: "rotate", name: "role" }, iamEnvironment, store)).toThrow("already enabled");
    // A reused name gets advice that works for a keyless entry, not "rotate".
    expect(() => mutateCredentials({ action: "add", name: "role", aws: iam }, iamEnvironment, store)).toThrow("Managed credential role already exists and uses the instance role. Choose another name, or assign it with keys use.");
    expect(() => mutateCredentials({ action: "rotate", name: "role", secret: "token" }, iamEnvironment, store)).toThrow("instance role");
    mutateCredentials({ action: "disable", name: "role" }, iamEnvironment, store);
    expect(authDescriptor(store.read(), identity)?.claude?.mode).toBe("disabled");
    mutateCredentials({ action: "rotate", name: "role" }, iamEnvironment, store);
    expect(store.read().entries.role).toMatchObject({ enabled: true, current: 1, revisions: [{ revision: 1 }] });
  });
  it("needs a secret exactly when the entry is keyed, and the credentials-iam-v1 launcher", () => {
    expect(() => mutateCredentials({ action: "add", name: "role", secret: "token", aws: iam }, iamEnvironment, store)).toThrow("Invalid managed credential request");
    expect(() => mutateCredentials({ action: "add", name: "role", aws: { provider: "bedrock", region: "us-east-1" } }, iamEnvironment, store)).toThrow("Invalid managed credential request");
    const older = { ...iamEnvironment, capabilities: iamEnvironment.capabilities.filter((c) => c !== "credentials-iam-v1") };
    expect(() => mutateCredentials({ action: "add", name: "role", aws: iam }, older, store)).toThrow("updated launcher");
    mutateCredentials({ action: "add", name: "role", aws: iam }, iamEnvironment, store);
    expect(() => bind("claude-code", older)).toThrow("updated launcher");
    expect(() => bind("codex", older)).toThrow("updated launcher");
    mutateCredentials({ action: "add", name: "keyed", secret: "token", aws: { provider: "bedrock", region: "us-east-1" } }, iamEnvironment, store);
    expect(() => mutateCredentials({ action: "rotate", name: "keyed" }, iamEnvironment, store)).toThrow("replacement key");
  });
  it("adds and binds on a shared registration without launcher capabilities", () => {
    const shared = { name: "S", url: "https://example.convex.cloud", api_key: "k", project_id: "project", paths: ["/code/s"], project_mode: "shared" as const, project_organization: "org" };
    fixture.config = { profiles: { s: shared } };
    mutateCredentials({ action: "add", name: "role", aws: iam }, "shared", store);
    mutateCredentials({ action: "bind", profile: "s", runtime: "claude-code", binding: { mode: "managed", name: "role" } }, "shared", store);
    expect(authDescriptor(store.read(), identity)).toMatchObject({ claude: { mode: "managed", name: "role" } });
  });
});

describe("extra Claude Code keys a message can pick (OS-2835)", () => {
  const aws = { provider: "bedrock" as const, region: "us-west-2" };
  const keysEnvironment = { ...environment, capabilities: ["credentials-v1", "credentials-aws-v1", "credentials-claude-v1", "credentials-claude-keys-v1"] };
  const extra = (name: string, remove?: true, env = keysEnvironment) =>
    mutateCredentials({ action: "extra", profile: "a", name, ...(remove ? { remove } : {}) }, env, store);
  it("adds each key once beside the binding, guards removal, and takes it back", () => {
    mutateCredentials({ action: "add", name: "work", secret: "first", aws }, keysEnvironment, store);
    mutateCredentials({ action: "add", name: "team", secret: "second", aws: { provider: "mantle", region: "us-east-1" } }, keysEnvironment, store);
    mutateCredentials({ action: "bind", profile: "a", runtime: "claude-code", binding: { mode: "managed", name: "work" } }, keysEnvironment, store);
    // Nor for another registration under this key (OS-2981).
    expect(() => mutateCredentials({ action: "extra", profile: "a", identity: "0".repeat(64), name: "team" }, keysEnvironment, store)).toThrow("Project registration changed.");
    extra("team");
    extra("team");
    expect(store.read().claudeKeys).toEqual({ [identity]: ["team"] });
    expect(store.read().claudeBindings).toEqual({ [identity]: { mode: "managed", name: "work" } });
    expect(() => mutateCredentials({ action: "remove", name: "team" }, keysEnvironment, store)).toThrow("team is assigned to a project");
    extra("team", true);
    expect(store.read().claudeKeys).toEqual({});
    expect(() => extra("team", true)).toThrow("team is not an extra Claude Code key of this project");
    mutateCredentials({ action: "remove", name: "team" }, keysEnvironment, store);
  });
  it("refuses keys Claude Code cannot take, disabled entries and a launcher without credentials-claude-keys-v1", () => {
    mutateCredentials({ action: "add", name: "openai", secret: "first" }, keysEnvironment, store);
    expect(() => extra("openai")).toThrow("Claude Code needs");
    mutateCredentials({ action: "add", name: "work", secret: "first", aws }, keysEnvironment, store);
    expect(() => extra("work", undefined, { ...keysEnvironment, capabilities: ["credentials-v1", "credentials-aws-v1", "credentials-claude-v1"] }))
      .toThrow("updated launcher");
    mutateCredentials({ action: "disable", name: "work" }, keysEnvironment, store);
    expect(() => extra("work")).toThrow("missing or disabled");
    expect(store.read().claudeKeys).toBeUndefined();
  });
  it("refuses a name a model value cannot carry or the sign-in key's, and caps a project at 16 without refusing a repeat", () => {
    const longest = "k".repeat(64), names = Array.from({ length: 16 }, (_, i) => `k${i + 1}`);
    mutateCredentials({ action: "add", name: longest, secret: "first", aws }, keysEnvironment, store);
    // One write for the project's first 15 keys and the other entries: on Windows each write takes over a second.
    store.mutate((data) => {
      for (const name of [...names, "k".repeat(65), "claude-subscription"]) data.entries[name] = structuredClone(data.entries[longest]);
      data.claudeKeys = { [identity]: names.slice(0, 15) };
    });
    expect(() => extra("k".repeat(65))).toThrow("at most 64 characters");
    expect(() => extra("claude-subscription")).toThrow("claude-subscription is reserved");
    extra(longest);
    extra("k1");
    expect(() => extra("k16")).toThrow("at most 16");
    expect(store.read().claudeKeys?.[identity]).toHaveLength(16);
  });
});
