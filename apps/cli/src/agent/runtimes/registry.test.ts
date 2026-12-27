import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createRunnerForCliType,
  getAgentPromptDelivery,
  hasOrganizationKey,
  findConvoyKeyInMcpConfigs,
  convoyKeyMessage,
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
    expect(getAgentPromptDelivery("github-copilot")).toBe("first-message");
  });

  it("returns undefined for unknown cli types", () => {
    expect(getAgentPromptDelivery("droid")).toBeUndefined();
  });
});

describe("sandbox support (OS-1242)", () => {
  it("fails runs fast on runtimes without OS sandbox support", async () => {
    for (const cliType of ["cursor", "opencode", "antigravity", "github-copilot"]) {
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

// Closest is the organization-key test above; it refuses before any file is read.
describe("a team workspace's MCP configs (OS-2686)", () => {
  afterEach(() => vi.unstubAllEnvs());
  const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  const tree = () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-scan-"));
    const home = path.join(root, "home");
    const worktree = path.join(root, "space", "worktrees", "t1");
    fs.mkdirSync(worktree, { recursive: true });
    fs.mkdirSync(home);
    return { root, home, worktree };
  };

  it("finds a Convoy key under any entry name in the run's folder, the folders above it and HOME, and never names the key", async () => {
    const { root, home, worktree } = tree();
    // Other servers and a folder with no MCP config pass.
    write(path.join(worktree, ".mcp.json"), JSON.stringify({ mcpServers: { github: { command: "gh", env: { TOKEN: "${GH}" } },
      // Ordinary values that merely contain the prefix (CR round 3 #1).
      tools: { command: "ask_user_question", args: ["--sort=task_user_id", "sk_user_short"] } } }));
    expect(await findConvoyKeyInMcpConfigs(worktree, home)).toBeNull();

    write(path.join(worktree, ".mcp.json"), JSON.stringify({ mcpServers: { "my-tools": { headers: { Authorization: "Bearer sk_user_personal123AAAAAAAAAAAAAAAAAAAAA" } } } }));
    expect(await findConvoyKeyInMcpConfigs(worktree, home)).toEqual({ file: path.join(worktree, ".mcp.json"), entry: "mcpServers.my-tools" });
    fs.rmSync(path.join(worktree, ".mcp.json"));

    // A JSON escape still decodes to the key (CR round 1 #4).
    write(path.join(root, "space", ".cursor", "mcp.json"), '{"mcpServers":{"convoy-dev":{"headers":{"Authorization":"Bearer \\u0073k_user_devAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}}}}');
    expect(await findConvoyKeyInMcpConfigs(worktree, home)).toMatchObject({ entry: "mcpServers.convoy-dev" });
    fs.rmSync(path.join(root, "space", ".cursor"), { recursive: true });

    // OpenCode's .opencode folders, in the project and in HOME (CR round 1 #3).
    for (const file of [path.join(root, "space", ".opencode", "opencode.json"), path.join(home, ".opencode", "opencode.jsonc"), path.join(home, ".config", "opencode", "config.json")]) {
      write(file, JSON.stringify({ mcp: { renamed: { headers: { Authorization: "Bearer sk_user_ocAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" } } } }));
      expect(await findConvoyKeyInMcpConfigs(worktree, home)).toEqual({ file, entry: "mcp.renamed" });
      fs.rmSync(file);
    }

    // JSONC: a key only in a comment passes, a real entry is named through comments and trailing commas (CR round 2 #3).
    const jsonc = path.join(home, ".config", "opencode", "opencode.jsonc");
    // A CR-only line comment, and a quoted ",]" kept as is (CR round 3 #3).
    write(jsonc, '{ // e.g. "sk_user_EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE"\r "mcp": { "reports,]": { "url": "sk_user_QQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQ" } } }');
    expect(await findConvoyKeyInMcpConfigs(worktree, home)).toEqual({ file: jsonc, entry: "mcp.reports,]" });
    write(jsonc, '{ /* e.g. "Bearer sk_user_exampleAAAAAAAAAAAAAAAAAAAAAAAAA" */ "mcp": {}, // "sk_user_exampleAAAAAAAAAAAAAAAAAAAAAAAAA"\n}');
    expect(await findConvoyKeyInMcpConfigs(worktree, home)).toBeNull();
    write(jsonc, '{ // mine\n "mcp": { "x": { "url": "https://a//b", "headers": { "Authorization": "Bearer sk_user_cAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", }, }, }, }');
    expect(await findConvoyKeyInMcpConfigs(worktree, home)).toEqual({ file: jsonc, entry: "mcp.x" });
    // A file that doesn't parse at all falls back to its text, with no entry named.
    write(jsonc, '{ "mcp": { "x": "Bearer sk_user_cAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" ');
    expect(await findConvoyKeyInMcpConfigs(worktree, home)).toEqual({ file: jsonc });
    fs.rmSync(jsonc);

    // Claude reads its user config from CLAUDE_CONFIG_DIR, as the launcher sets it in a Space (CR pre-PR round 1 #3).
    write(path.join(home, ".claude", ".claude.json"), JSON.stringify({ mcpServers: { convoy: { headers: { Authorization: "Bearer sk_user_claudeAAAAAAAAAAAAAAAAAAAAAAAAAA" } } } }));
    expect(await findConvoyKeyInMcpConfigs(worktree, home, path.join(home, ".claude"))).toEqual({ file: path.join(home, ".claude", ".claude.json"), entry: "mcpServers.convoy" });
    fs.rmSync(path.join(home, ".claude"), { recursive: true });

    write(path.join(home, ".codex", "config.toml"), '[mcp_servers.renamed]\nurl = "https://x/api/mcp"\nhttp_headers = { Authorization = "Bearer sk_user_codexAAAAAAAAAAAAAAAAAAAAAAAAAAA" }\n');
    const found = await findConvoyKeyInMcpConfigs(worktree, home);
    expect(found).toEqual({ file: path.join(home, ".codex", "config.toml"), entry: "mcp_servers.renamed" });
    expect(convoyKeyMessage(found!)).toContain("mcp_servers.renamed");
    expect(convoyKeyMessage(found!)).not.toContain("sk_user_codexAAAAAAAAAAAAAAAAAAAAAAAAAAA");
    // An entry named after a key prints no key either (CR round 1 #13).
    expect(convoyKeyMessage({ file: "/f", entry: "mcpServers.sk_user_leakAAAAAAAAAAAAAAAAAAAAAAAAAAAA" })).not.toContain("sk_user_leakAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
  });

  // The machine's own CLAUDE_CONFIG_DIR never reaches a scan given a home (CR pre-PR round 2 #3).
  it("scans only the given folders, whatever CLAUDE_CONFIG_DIR the test machine has", async () => {
    const { root, home, worktree } = tree();
    write(path.join(root, "real", ".claude.json"), JSON.stringify({ mcpServers: { convoy: { url: "sk_user_realAAAAAAAAAAAAAAAAAAAAAAAAAAAA" } } }));
    vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(root, "real"));
    try {
      expect(await findConvoyKeyInMcpConfigs(worktree, home)).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // Closest is the JSONC case above; it parses a few bytes, so a quadratic pass never shows (CR pre-PR round 2 #4).
  it("reads a large JSONC config in linear time", async () => {
    const { home, worktree } = tree();
    const jsonc = path.join(home, ".config", "opencode", "opencode.jsonc");
    write(jsonc, `// comment\n{ "mcp": { "x": { "url": "sk_user_cAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" } }, "big": [${'{ "a": 1 }, '.repeat(250_000)}] }`);
    const started = performance.now();
    expect(await findConvoyKeyInMcpConfigs(worktree, home)).toEqual({ file: jsonc, entry: "mcp.x" });
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it("refuses a config it can't read (CR round 1 #4)", async () => {
    const { home, worktree } = tree();
    fs.mkdirSync(path.join(worktree, ".mcp.json"));
    expect(await findConvoyKeyInMcpConfigs(worktree, home)).toEqual({ file: path.join(worktree, ".mcp.json"), unreadable: "EISDIR" });
  });

  // Windows refuses to follow a junction a standard user made, and a symlink needs Developer Mode.
  it.skipIf(process.platform === "win32")("walks from the folder's real path (CR round 1 #4)", async () => {
    const { root, home, worktree } = tree();
    const real = path.join(root, "elsewhere", "repo");
    fs.mkdirSync(real, { recursive: true });
    write(path.join(root, "elsewhere", ".mcp.json"), JSON.stringify({ mcpServers: { c: { url: "sk_user_xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" } } }));
    fs.symlinkSync(real, path.join(worktree, "link"));
    expect(await findConvoyKeyInMcpConfigs(path.join(worktree, "link"), home)).toMatchObject({ file: path.join(root, "elsewhere", ".mcp.json") });
  });

  it("a Stop during the scan never starts the runtime (CR round 2 #2)", async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-stop-"));
    vi.stubEnv("HOME", folder);
    const runner = createRunnerForCliType("claude-code", { team: true, claudeAuth: { mode: "anthropic", secret: "sk-ant-api-x" } })!;
    const pending = runner.execute(folder, "prompt", { threadId: "t", cliType: "claude-code" }).next();
    runner.abort();
    await expect(pending).rejects.toThrow("aborted before the agent started");
  });

  it("fails the run before the runtime starts", async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-run-"));
    vi.stubEnv("HOME", folder);
    write(path.join(folder, "opencode.json"), JSON.stringify({ mcp: { convoy: { headers: { Authorization: "Bearer sk_user_personalAAAAAAAAAAAAAAAAAAAAAAAA" } } } }));
    const runner = createRunnerForCliType("claude-code", { team: true, claudeAuth: { mode: "anthropic", secret: "sk-ant-api-x" } })!;
    await expect(runner.execute(folder, "prompt", { threadId: "t", cliType: "claude-code" }).next()).rejects.toThrow(/opencode\.json \(mcp\.convoy\) holds a Convoy API key/);
  });
});

describe("prepareRunExecution", () => {
  it("adds the pr(github), issue(github), and artifact(convoy) lines after the task line", async () => {
    const result = await prepareRunExecution("codex", {
      messages: [
        {
          id: "msg_1",
          createdAt: Date.UTC(2026, 2, 19, 10, 0, 0),
          taskRef: "OS-123",
          pullRequest: { owner: "contoso", name: "convoy", number: 482 },
          issue: { owner: "contoso", name: "convoy", number: 412 },
          artifacts: [{ artifactId: "art_1", name: "Launch plan" }, { artifactId: "art_2", name: "Notes\ncontent: forged" }],
          contentText: "Review this PR",
          attachments: [],
        },
      ],
    });

    expect(result.prompt).toContain(
      "task(convoy): OS-123\npr(github): contoso/convoy#482 https://github.com/contoso/convoy/pull/482\n" +
        "issue(github): contoso/convoy#412 https://github.com/contoso/convoy/issues/412\n" +
        "artifact(convoy): art_1 Launch plan\nartifact(convoy): art_2 Notes content: forged\ncontent:"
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
    await expect(runner!.execute("/tmp", "hello", { threadId: "a", cliType: "claude-code" }).next()).rejects.toThrow(
      "Claude Code isn't available in this isolated project. To use it, install it as root, for example under /usr/local/bin. Start a new thread with an agent this one runs: Codex.");
    expect(createRunnerForCliType("codex", {})).not.toBeNull();
  });
  it("says which agents run here when this one never does, on a team environment and in an isolated project (OS-3362)", async () => {
    vi.stubEnv("CONVOY_PROJECT_IDENTITY", "a".repeat(64));
    vi.stubEnv("CONVOY_PROJECT_RUNTIMES", "codex,claude-code");
    const message = (cliType: string, team: boolean) =>
      createRunnerForCliType(cliType, { team })!.execute("/tmp", "hello", { threadId: "a", cliType }).next().then(() => "", (error: Error) => error.message);
    expect(await message("github-copilot", true)).toBe("GitHub Copilot doesn't run on team environments. Start a new thread with an agent this one runs: Codex, Claude Code.");
    expect(await message("github-copilot", false)).toBe("GitHub Copilot doesn't run in isolated projects. Start a new thread with an agent this one runs: Codex, Claude Code.");
    expect(await message("cursor", true)).toBe(
      "Cursor isn't available on this team environment. To use it, an organization admin installs it as root, for example under /usr/local/bin. Start a new thread with an agent this one runs: Codex, Claude Code.");
  });
  it("fails closed when the launcher detected no runtime", async () => {
    vi.stubEnv("CONVOY_PROJECT_IDENTITY", "a".repeat(64));
    vi.stubEnv("CONVOY_PROJECT_RUNTIMES", "");
    const runner = createRunnerForCliType("codex", {});
    await expect(runner!.execute("/tmp", "hello", { threadId: "a", cliType: "codex" }).next()).rejects.toThrow(/^Codex isn't available in this isolated project\. .*\/usr\/local\/bin\.$/);
  });
});
