import { describe, expect, test } from "vitest";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";
import { CLI_TYPE_SELECTOR_ORDER, isCliSelectable } from "@/lib/cli-runtime-ui/registry";
import { SETUP_CLI_TYPES } from "./first-thread";
import { listSetupAgents, listSetupTargets, pickOption } from "./targets";

type Profile = FunctionReturnType<typeof api.cli.profiles.listByProject>[number];

function profile(overrides: Partial<Profile>): Profile {
  return {
    profileKey: undefined,
    hostname: undefined,
    keyUsageLimits: undefined,
    lastConnectedAt: undefined,
    sessionStartedAt: undefined,
    appVersion: undefined,
    environmentId: undefined,
    environment: undefined,
    _id: "p1" as Profile["_id"],
    name: "Local Dev",
    paths: [{ id: "repo", path: "/home/ada/app", label: "app" }],
    createdAt: 0,
    isOnline: true,
    availableClis: [],
    ...overrides,
  };
}

// Spec: docs/specs/onboarding.md#connect-your-machine
describe("listSetupTargets", () => {
  test("offers only online profiles' configured folders", () => {
    const targets = listSetupTargets([
      profile({
        paths: [
          { id: "repo", path: "/home/ada/app", label: "app" },
          { id: "wt", path: "/home/ada/app-wt", label: "wt", kind: "worktree", parentPathId: "repo" },
        ],
      }),
      profile({ _id: "p2" as Profile["_id"], name: "Laptop", isOnline: false }),
    ]);
    expect(targets.map((target) => [target.machine, target.folder])).toEqual([["Local Dev", "/home/ada/app"]]);
  });
});

describe("listSetupAgents", () => {
  test("lists selectable agents in selector order and marks signed-out ones", () => {
    const [target] = listSetupTargets([
      profile({
        availableClis: [
          { type: "codex", version: "1", login: "signed-out" },
          { type: "amp", version: "1" },
          { type: "claude-code", version: "1" },
          { type: "github-copilot", version: "1.0.129" },
        ],
      }),
    ]);
    expect(listSetupAgents(target)).toEqual([
      { type: "claude-code", signedOut: false, loginCommand: undefined },
      { type: "codex", signedOut: true, loginCommand: "codex login --device-auth" },
    ]);
    // Copilot only where its Developer setting is on (OS-3213).
    expect(listSetupAgents(target!, { githubCopilot: true }).map((agent) => agent.type)).toEqual(["claude-code", "codex", "github-copilot"]);
  });
});

test("setup runtimes are the agent selector's runtimes", () => {
  expect([...SETUP_CLI_TYPES]).toEqual(CLI_TYPE_SELECTOR_ORDER.filter((type) => isCliSelectable(type, { githubCopilot: true })));
});

describe("pickOption", () => {
  test("keeps a chosen option, else picks the only one, else none", () => {
    expect(pickOption(["a", "b"], (option) => option === "b")).toBe("b");
    expect(pickOption(["a"], () => false)).toBe("a");
    expect(pickOption(["a", "b"], () => false)).toBeUndefined();
  });
});
