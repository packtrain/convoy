import { describe, expect, test } from "vitest";
import { buildAddToGroupDraftSeed, defaultWorkingDirectory, resolveNewThreadDraftState } from "./draft-flow";

describe("buildAddToGroupDraftSeed", () => {
  const profiles = [
    {
      _id: "profile-1",
      isOnline: true,
      paths: [
        { id: "path-1" },
        { id: "wt-1", kind: "worktree" as const, parentPathId: "path-1" },
      ],
    },
  ];
  const baseChat = {
    _id: "thread-1",
    profileId: "profile-1",
    pathId: "path-1",
    cliType: "claude-code" as const,
  };

  test("seeds the source thread's settings with an empty composer", () => {
    const seed = buildAddToGroupDraftSeed(
      {
        ...baseChat,
        metadata: { cli: { lastUsedMode: "plan" } },
        agent: { projectAgentId: "agent-1", isDeleted: false },
      },
      profiles
    );

    expect(seed.text).toBe("");
    expect(seed.composerContent).toBeUndefined();
    expect(seed.profileId).toBe("profile-1");
    expect(seed.pathId).toBe("path-1");
    expect(seed.baseRef).toBeUndefined();
    expect(seed.cliType).toBe("claude-code");
    expect(seed.mode).toBe("plan");
    expect(seed.projectAgentId).toBe("agent-1");
    expect(seed.attachments).toEqual({ pending: false });
    expect(seed.seededFrom).toBe("thread-1");
  });

  test("a worktree source selects the existing worktree instead of spawning a new one", () => {
    const source = { ...baseChat, pathId: "wt-1" };
    const remembered = {
      lastCliType: "codex" as const,
      modelsByCliType: { codex: "gpt-6.3-astra" },
      effortsByCliType: { codex: "high" },
      combosByCliType: {},
    };
    const seed = buildAddToGroupDraftSeed(source, [
      { ...profiles[0], availableClis: [{ type: "codex", version: "0.156.1" }] },
    ], remembered);

    expect(seed).toMatchObject({ cliType: "codex", cliModel: "gpt-6.3-astra", cliEffort: "high" });
    expect(buildAddToGroupDraftSeed(source, profiles, remembered)).toEqual(buildAddToGroupDraftSeed(source, profiles));

    expect(seed.pathId).toBe("path-1");
    expect(seed.baseRef).toEqual({ type: "worktree", pathId: "wt-1" });
  });

  test("drops a deleted agent and falls back on unsupported last-used values", () => {
    const seed = buildAddToGroupDraftSeed(
      {
        ...baseChat,
        metadata: { cli: { lastUsedMode: "not-a-mode" } },
        agent: { projectAgentId: "agent-1", isDeleted: true },
      },
      profiles
    );

    expect(seed.projectAgentId).toBeUndefined();
    expect(seed.mode).not.toBe("not-a-mode");
  });

  test("a stale profile or path seeds the raw ids without a worktree mapping", () => {
    const seed = buildAddToGroupDraftSeed({ ...baseChat, profileId: "gone", pathId: "wt-1" }, profiles);

    expect(seed.profileId).toBe("gone");
    expect(seed.pathId).toBe("wt-1");
    expect(seed.baseRef).toBeUndefined();
  });
});

describe("resolveNewThreadDraftState Codex on AWS (OS-2105)", () => {
  const profile = (provider?: "mantle") => ({
    _id: "profile-1",
    isOnline: true,
    availableClis: [{ type: "codex" as const, version: "0.156.1", ...(provider ? { provider, region: "us-east-1" } : {}) }],
    paths: [{ id: "path-1" }],
  });
  const resolve = (provider: "mantle" | undefined, cliModel: string, remembered: Record<string, string> = {}) =>
    resolveNewThreadDraftState({
      profiles: [profile(provider)],
      draft: { text: "", cliType: "codex", cliModel, profileId: "profile-1", pathId: "path-1" } as never,
      preselection: null,
      fallbackCliType: "codex",
      fallbackProfileId: "profile-1",
      fallbackPathId: "path-1",
      rememberedCliModels: remembered,
    }).cliModel;

  test("starts a fresh thread on GPT-6 Sol instead of the hidden Default", () => {
    expect(resolve("mantle", "default")).toBe("gpt-6-sol");
    expect(resolve("mantle", "default", { codex: "default" })).toBe("gpt-6-sol");
  });

  test("keeps a model the user picked and the native Default", () => {
    expect(resolve("mantle", "gpt-6-luna")).toBe("gpt-6-luna");
    expect(resolve("mantle", "gpt-6.1-sol")).toBe("gpt-6.1-sol");
    expect(resolve(undefined, "default", { codex: "gpt-6-luna" })).toBe("default");
  });
});

describe("resolveNewThreadDraftState detected repos (OS-2647)", () => {
  test("a draft on a repo entry keeps the repo", () => {
    const state = resolveNewThreadDraftState({
      profiles: [{ _id: "profile-1", isOnline: true, availableClis: [{ type: "codex", version: "0.156.1" }],
        paths: [{ id: "top" }, { id: "repo", kind: "repo", parentPathId: "top" }] }],
      draft: { text: "", cliType: "codex", profileId: "profile-1", pathId: "repo" } as never,
      preselection: null,
      fallbackCliType: "codex",
      fallbackProfileId: "profile-1",
      fallbackPathId: "top",
      rememberedCliModels: {},
    });
    expect(state.pathId).toBe("repo");
  });
});

describe("resolveNewThreadDraftState runtime (OS-3244)", () => {
  const resolve = (from: { draft?: "github-copilot"; remembered?: "github-copilot" }) =>
    resolveNewThreadDraftState({
      profiles: [{ _id: "profile-1", isOnline: true, availableClis: [{ type: "claude-code", version: "2.0.0" }, { type: "github-copilot", version: "1.0.129" }],
        paths: [{ id: "path-1" }] }],
      draft: { text: "", updatedAt: 0, cliType: from.draft, profileId: "profile-1", pathId: "path-1" },
      preselection: null,
      fallbackCliType: "claude-code",
      fallbackProfileId: "profile-1",
      fallbackPathId: "path-1",
      rememberedCliModels: {},
      rememberedCliType: from.remembered,
    }).cliType;

  test.each([{ draft: "github-copilot" }, { remembered: "github-copilot" }] as const)("picks Copilot from %o over the fallback", (from) => {
    expect(resolve(from)).toBe("github-copilot");
  });
});

// New case: the closest, the runtime tests above, have the fallback runtime installed.
test("a computer without the fallback runtime starts on one it has (OS-3155)", () => {
  const resolve = (availableClis: { type: "codex" | "claude-code"; version: string }[] | undefined, cliType?: "claude-code", preferredAgent?: "codex") =>
    resolveNewThreadDraftState({
      profiles: [{ _id: "profile-1", isOnline: true, availableClis, preferredAgent, paths: [{ id: "path-1" }] }],
      draft: { text: "", updatedAt: 0, cliType },
      preselection: null,
      fallbackCliType: "claude-code",
      fallbackProfileId: "profile-1",
      fallbackPathId: "path-1",
      rememberedCliModels: {},
    }).cliType;
  expect(resolve([{ type: "codex", version: "0.179.0" }])).toBe("codex");
  expect(resolve([{ type: "codex", version: "0.179.0" }, { type: "claude-code", version: "2.1.0" }])).toBe("claude-code");
  const both = [{ type: "codex" as const, version: "1" }, { type: "claude-code" as const, version: "2" }];
  expect(resolve(both, undefined, "codex")).toBe("codex");
  expect(resolve(both, "claude-code", "codex")).toBe("claude-code");
  expect(resolve([both[1]], undefined, "codex")).toBe("claude-code");
  // Offline before it reported anything: unchanged. A draft's pick it doesn't have is no different (OS-3362).
  expect(resolve(undefined)).toBe("claude-code");
  expect(resolve([{ type: "codex", version: "0.179.0" }], "claude-code")).toBe("codex");
});

// New case: the runtime tests above never read the model, effort and mode saved with a runtime the computer lacks.
describe("a draft's runtime the machine doesn't offer (OS-3362)", () => {
  const resolve = (availableClis: { type: "codex" | "claude-code" | "github-copilot"; version: string }[] | undefined, rememberedCliType?: "codex") =>
    resolveNewThreadDraftState({
      profiles: [{ _id: "profile-1", isOnline: true, availableClis, paths: [{ id: "path-1" }] }],
      draft: { text: "", updatedAt: 0, cliType: "github-copilot", cliModel: "gpt-6-sol", cliEffort: "high" },
      preselection: null,
      fallbackCliType: "claude-code",
      fallbackProfileId: "profile-1",
      fallbackPathId: "path-1",
      rememberedCliModels: { codex: "gpt-6-luna" },
      rememberedCliType,
    });
  const team = [{ type: "claude-code" as const, version: "2.1.0" }, { type: "codex" as const, version: "0.179.0" }];

  test("starts as an untouched draft would, without its model and effort", () => {
    expect(resolve(team)).toMatchObject({ cliType: "claude-code", cliModel: "default", cliEffort: "default" });
    // Codex has a model of the same name, which this draft never picked.
    expect(resolve(team, "codex")).toMatchObject({ cliType: "codex", cliModel: "gpt-6-luna", cliEffort: "default" });
  });

  test("keeps it where it is offered, or while the machine has reported none", () => {
    for (const clis of [[...team, { type: "github-copilot" as const, version: "1.0.129" }], [], undefined]) {
      expect(resolve(clis)).toMatchObject({ cliType: "github-copilot", cliModel: "gpt-6-sol" });
    }
  });
});

// New case: no test here reads defaultWorkingDirectory; the ones above are given the fallback.
describe("defaultWorkingDirectory (OS-3393)", () => {
  const repo = (id: string) => ({ id, kind: "repo" as const, parentPathId: "acme" });
  const machine = (id: string, scope: "user" | "team" | undefined, ...repos: string[]) => ({
    _id: id, isOnline: true, environment: scope && { scope }, paths: [{ id: "acme" }, ...repos.map(repo), { id: "wt", kind: "worktree" as const, parentPathId: repos[0] ?? "acme" }],
  });

  test.each([
    ["a personal folder with one repository", undefined, ["api"], "api"],
    ["a team machine with one repository", "team", ["api"], "api"],
    ["a personal folder with several", "user", ["api", "web"], "acme"],
    ["a team machine with several", "team", ["api", "web"], ""],
    ["a folder without repositories", undefined, [], "acme"],
    ["an empty team machine", "team", [], "acme"],
  ] as const)("%s", (_case, scope, repos, pathId) => {
    expect(defaultWorkingDirectory([machine("box", scope, ...repos)])).toEqual({ profileId: "box", pathId });
  });

  test("stays on the given machine, else the first online one", () => {
    const profiles = [{ ...machine("off", undefined), isOnline: false }, machine("mac", undefined, "api"), machine("box", "team", "api", "web")];
    expect(defaultWorkingDirectory(profiles)).toEqual({ profileId: "mac", pathId: "api" });
    expect(defaultWorkingDirectory(profiles, "box")).toEqual({ profileId: "box", pathId: "" });
    expect(defaultWorkingDirectory(profiles, "gone")).toEqual({ profileId: "mac", pathId: "api" });
    expect(defaultWorkingDirectory([])).toEqual({ profileId: "", pathId: "" });
  });
});
