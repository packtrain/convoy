import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createRunnerForCliType,
  getAgentPromptDelivery,
  hasOrganizationKey,
  getChunkStreamPolicy,
  normalizeCliRuntimeModel,
  prepareRunExecution,
} from "./registry.js";

describe("agentPromptDelivery", () => {
  it("declares a delivery mode for every runtime", () => {
    expect(getAgentPromptDelivery("claude-code")).toBe("system-append");
    expect(getAgentPromptDelivery("codex")).toBe("system-append");
    expect(getAgentPromptDelivery("opencode")).toBe("first-message");
    expect(getAgentPromptDelivery("cursor")).toBe("first-message");
    expect(getAgentPromptDelivery("antigravity")).toBe("system-append");
  });

  it("returns undefined for unknown cli types", () => {
    expect(getAgentPromptDelivery("droid")).toBeUndefined();
  });
});

describe("sandbox support (OS-1242)", () => {
  it("fails runs fast on runtimes without OS sandbox support", async () => {
    for (const cliType of ["cursor", "opencode", "antigravity"]) {
      const runner = createRunnerForCliType(cliType, {
        sandbox: { writableRoots: ["/repos/a"] },
      });
      expect(runner).not.toBeNull();
      const execution = runner!.execute("/repos/a", "prompt", {
        threadId: "thread_test",
        cliType,
      });
      await expect(execution.next()).rejects.toThrow(/does not support OS sandboxing/);
    }
  });
});

describe("team workspaces (OS-2685)", () => {
  it("refuse a run without an organization key, so a sign-in in the workspace is never used", async () => {
    const refused = createRunnerForCliType("claude-code", { team: true })!.execute("/w", "prompt", { threadId: "t", cliType: "claude-code" });
    await expect(refused.next()).rejects.toThrow("Team environments run on an organization key. Assign one with convoy keys use.");
    const disabled = createRunnerForCliType("codex", { team: true, codexAuth: { mode: "native" } })!.execute("/w", "prompt", { threadId: "t", cliType: "codex" });
    await expect(disabled.next()).rejects.toThrow("organization key");
    // An AWS key bound to Codex counts, keyed or on the instance role (CR round 1 #10).
    expect(hasOrganizationKey("codex", { codexAuth: { mode: "bedrock", secret: "s", region: "us-east-1" } })).toBe(true);
    expect(hasOrganizationKey("codex", { codexAuth: { mode: "mantle", region: "us-east-1", auth: "iam" } })).toBe(true);
    expect(hasOrganizationKey("codex", { codexAuth: { mode: "disabled" } })).toBe(false);
    // A managed key runs as usual; outside a team workspace nothing changes.
    expect(createRunnerForCliType("claude-code", { team: true, claudeAuth: { mode: "anthropic", secret: "sk-ant-api-x" } })).toHaveProperty("steer");
    expect(createRunnerForCliType("claude-code", { team: true })).not.toHaveProperty("steer");
  });
});

describe("prepareRunExecution", () => {
  it("adds the pr(github) and issue(github) lines after the task line", async () => {
    const result = await prepareRunExecution("codex", {
      messages: [
        {
          id: "msg_1",
          createdAt: Date.UTC(2026, 2, 19, 10, 0, 0),
          taskRef: "OS-123",
          pullRequest: { owner: "contoso", name: "convoy", number: 482 },
          issue: { owner: "contoso", name: "convoy", number: 412 },
          contentText: "Review this PR",
          attachments: [],
        },
      ],
    });

    expect(result.prompt).toContain(
      "task(convoy): OS-123\npr(github): contoso/convoy#482 https://github.com/contoso/convoy/pull/482\n" +
        "issue(github): contoso/convoy#412 https://github.com/contoso/convoy/issues/412\ncontent:"
    );
  });

  it("adds task(convoy) marker for generic runtimes", async () => {
    const result = await prepareRunExecution("codex", {
      messages: [
        {
          id: "msg_1",
          createdAt: Date.UTC(2026, 2, 19, 10, 0, 0),
          taskRef: "OS-123",
          contentText: "Review this change",
          attachments: [],
        },
      ],
    });

    expect(result.prompt).toContain("task(convoy): OS-123");
    expect(result.prompt).toContain("content:\nReview this change");
  });

  it("formats opencode runs through the shared message format", async () => {
    const result = await prepareRunExecution("opencode", {
      messages: [
        {
          id: "msg_1",
          createdAt: Date.UTC(2026, 2, 19, 10, 0, 0),
          contentText: "Hello",
          attachments: [],
        },
      ],
    });

    expect(result.inputFormat).toBe("prompt");
    expect(result.prompt).toContain("content:\nHello");
  });
});

describe("claude-code model values (OS-2802)", () => {
  it("keeps a slot with an optional @key and drops anything else", () => {
    expect(normalizeCliRuntimeModel("claude-code", "opus-5-5")).toBe("opus-5-5");
    expect(normalizeCliRuntimeModel("claude-code", "opus-5-5@work-bedrock")).toBe("opus-5-5@work-bedrock");
    expect(normalizeCliRuntimeModel("claude-code", "opus-5-5@")).toBeUndefined();
    expect(normalizeCliRuntimeModel("claude-code", "opus-5-5@a@b")).toBeUndefined();
    expect(normalizeCliRuntimeModel("claude-code", "gpt-6@work-bedrock")).toBeUndefined();
  });
});

describe("cursor runtime registration", () => {
  it("creates a runner for the cursor cliType", () => {
    expect(createRunnerForCliType("cursor", {})).not.toBeNull();
  });

  it("normalizes cursor models to the curated slots", () => {
    expect(normalizeCliRuntimeModel("cursor", "default")).toBe("default");
    expect(normalizeCliRuntimeModel("cursor", "claude-sonnet-5")).toBe(
      "claude-sonnet-5",
    );
    expect(normalizeCliRuntimeModel("cursor", "sonnet-4")).toBeUndefined();
  });

  it("delivers a solo runtime command as the raw prompt", async () => {
    const result = await prepareRunExecution("cursor", {
      messages: [
        {
          id: "msg_1",
          createdAt: Date.UTC(2026, 2, 19, 10, 0, 0),
          contentText: "/plan refactor the parser ",
          runtimeCommand: true,
          attachments: [],
        },
      ],
    });

    expect(result.prompt).toBe("/plan refactor the parser");
    expect(result.runtimeCommand).toBeUndefined();
  });

  it("formats multi-message cursor runs through the shared envelope", async () => {
    const result = await prepareRunExecution("cursor", {
      messages: [
        {
          id: "msg_1",
          createdAt: Date.UTC(2026, 2, 19, 10, 0, 0),
          contentText: "Hello",
          attachments: [],
        },
        {
          id: "msg_2",
          createdAt: Date.UTC(2026, 2, 19, 10, 1, 0),
          contentText: "/plan not-a-solo-command",
          attachments: [],
        },
      ],
    });

    expect(result.prompt).toContain("Convoy user messages for this run:");
    expect(result.prompt).toContain("content:\nHello");
  });

  it("exposes a chunk stream policy that defers cursor micro-chunks", () => {
    const policy = getChunkStreamPolicy("cursor");
    expect(policy).not.toBeNull();
    expect(policy?.isDeferrable({ type: "assistant", data: "{}" })).toBe(true);
    expect(policy?.isDeferrable({ type: "result", data: "{}" })).toBe(false);
  });
});

describe("opencode runtime registration", () => {
  it("creates a runner for the opencode cliType", () => {
    expect(createRunnerForCliType("opencode", {})).not.toBeNull();
  });

  it("normalizes opencode models to the default slot or provider/model slugs", () => {
    expect(normalizeCliRuntimeModel("opencode", "default")).toBe("default");
    expect(normalizeCliRuntimeModel("opencode", "anthropic/claude-sonnet-5")).toBe(
      "anthropic/claude-sonnet-5",
    );
    expect(normalizeCliRuntimeModel("opencode", "opus")).toBeUndefined();
  });

  it("exposes a chunk stream policy that defers opencode deltas", () => {
    const policy = getChunkStreamPolicy("opencode");
    expect(policy).not.toBeNull();
    expect(
      policy?.isDeferrable({ type: "text.delta", data: "{}" }),
    ).toBe(true);
    expect(
      policy?.isDeferrable({ type: "message.part.updated", data: "{}" }),
    ).toBe(false);

    const merged = policy?.coalesce(
      {
        type: "text.delta",
        data: JSON.stringify({ sessionID: "s", partID: "p", text: "he" }),
      },
      {
        type: "text.delta",
        data: JSON.stringify({ sessionID: "s", partID: "p", text: "llo" }),
      },
    );
    expect(merged).toEqual({
      type: "text.delta",
      data: JSON.stringify({ sessionID: "s", partID: "p", text: "hello" }),
    });

    expect(
      policy?.coalesce(
        {
          type: "text.delta",
          data: JSON.stringify({ sessionID: "s", partID: "p1", text: "a" }),
        },
        {
          type: "text.delta",
          data: JSON.stringify({ sessionID: "s", partID: "p2", text: "b" }),
        },
      ),
    ).toBeNull();
  });
});

describe("codex runtime registration", () => {
  it("exposes a chunk stream policy that defers codex deltas (OS-1761)", () => {
    const policy = getChunkStreamPolicy("codex");
    expect(policy).not.toBeNull();
    expect(
      policy?.isDeferrable({ type: "item/agentMessage/delta", data: "{}" }),
    ).toBe(true);
    expect(policy?.isDeferrable({ type: "item/completed", data: "{}" })).toBe(
      false,
    );
  });
});


describe("project runtime detection", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("rejects an undetected runtime through execution rather than throwing during dispatch", async () => {
    vi.stubEnv("CONVOY_PROJECT_IDENTITY", "a".repeat(64));
    vi.stubEnv("CONVOY_PROJECT_RUNTIMES", "codex");
    const runner = createRunnerForCliType("claude-code", {});
    expect(runner).not.toBeNull();
    await expect(runner!.execute("/tmp", "hello", { threadId: "a", cliType: "claude-code" }).next()).rejects.toThrow(/claude-code is not available in this project\. Isolated projects run Codex, Claude Code, Cursor, Antigravity, OpenCode installed/);
    expect(createRunnerForCliType("codex", {})).not.toBeNull();
  });
  it("fails closed when the launcher detected no runtime", async () => {
    vi.stubEnv("CONVOY_PROJECT_IDENTITY", "a".repeat(64));
    vi.stubEnv("CONVOY_PROJECT_RUNTIMES", "");
    const runner = createRunnerForCliType("codex", {});
    await expect(runner!.execute("/tmp", "hello", { threadId: "a", cliType: "codex" }).next()).rejects.toThrow(/not available/);
  });
});
