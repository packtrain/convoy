import { describe, expect, test } from "vitest";
import { CLI_MODES_BY_RUNTIME, CLI_RUNTIME_SLUGS } from "@/convex/cli/lib/runtimes/contracts";
import {
  CLI_TYPE_MAP,
  CLI_TYPE_SELECTOR_ORDER,
  DEFAULT_CLAUDE_CODE_MODEL,
  isCliSelectable,
  getCliEffortOptions,
  getCliModelGroups,
  getCliModelOption,
  getCliModelOptions,
  getCliModes,
  splitCliModelKey,
  getOtherKeyModels,
  getCliKeyType,
  getCliProviderNotice,
  getCliTriggerLabel,
  getDefaultCliEffort,
  getDefaultCliModel,
  getDefaultMode,
  isSupportedCliEffort,
  isSupportedCliModel,
  type AvailableCliInfo,
} from "./registry";

describe("cli runtime ui registry", () => {
  // Strict agent sends validate modes against the backend copy (OS-2964).
  test("offers exactly the modes the backend accepts per runtime", () => {
    for (const cliType of CLI_RUNTIME_SLUGS) {
      expect(getCliModes(cliType).map((mode) => mode.value).sort()).toEqual([...CLI_MODES_BY_RUNTIME[cliType]].sort());
    }
  });

  test("prefers agent as default for claude-code and codex", () => {
    expect(getDefaultMode("claude-code")).toBe("agent");
    expect(getDefaultMode("codex")).toBe("agent");
  });

  test("offers Antigravity in the selector with its modes and the Default model slot", () => {
    expect(CLI_TYPE_SELECTOR_ORDER).toContain("antigravity");
    expect(isCliSelectable("antigravity")).toBe(true);
    expect(isCliSelectable("gemini")).toBe(false);
    expect(getCliModes("antigravity").map((mode) => mode.label)).toEqual(["Act", "Ask to approve"]);
    expect(getDefaultMode("antigravity")).toBe("agent");
    // The account's models come from the per-machine catalog (OS-2470).
    expect(getDefaultCliModel("antigravity")).toBe("default");
    expect(CLI_TYPE_MAP.antigravity).toBe("Antigravity");
    expect(CLI_TYPE_MAP.gemini).toBe("Gemini CLI");
  });

  test("offers Copilot behind its Developer setting, with Act and Ask to approve and the machine's models (OS-3213, OS-3217)", () => {
    expect(CLI_TYPE_SELECTOR_ORDER).toContain("github-copilot");
    expect(isCliSelectable("github-copilot")).toBe(false);
    expect(isCliSelectable("github-copilot", { githubCopilot: false })).toBe(false);
    expect(isCliSelectable("github-copilot", { githubCopilot: true })).toBe(true);
    expect(isCliSelectable("antigravity")).toBe(true);
    expect(getCliModes("github-copilot").map((mode) => mode.label)).toEqual(["Act", "Ask to approve"]);
    // As every agent's Act: the risk, not how it answers.
    expect(getCliModes("github-copilot")[0]!.description).toMatch(/^Full access/);
    expect(getDefaultMode("github-copilot")).toBe("agent");
    expect(getCliModelOptions("github-copilot").map((option) => option.value)).toEqual(["default"]);
    expect(getCliModelOptions("github-copilot", [{ type: "github-copilot", version: "1.0.129", models: [{ slug: "auto", name: "Auto" }] }])
      .map((option) => option.value)).toEqual(["default", "auto"]);
    expect(CLI_TYPE_MAP["github-copilot"]).toBe("Copilot");
  });

  test("returns undefined when cli type has no configured modes", () => {
    expect(getDefaultMode("other")).toBeUndefined();
  });

  test("returns default models for runtimes with model catalogs", () => {
    expect(getDefaultCliModel("claude-code")).toBe(DEFAULT_CLAUDE_CODE_MODEL);
    expect(getDefaultCliModel("codex")).toBe("default");
    expect(getDefaultCliModel("droid")).toBeUndefined();
  });

  test("recognizes supported model values per cli type", () => {
    expect(isSupportedCliModel("claude-code", "default")).toBe(true);
    expect(isSupportedCliModel("claude-code", "opus")).toBe(true);
    expect(isSupportedCliModel("claude-code", "sonnet-1m")).toBe(true);
    expect(isSupportedCliModel("claude-code", "opus-1m")).toBe(true);
    expect(isSupportedCliModel("claude-code", "opus-4-7")).toBe(true);
    expect(isSupportedCliModel("claude-code", "opus-4-7-1m")).toBe(true);
    expect(isSupportedCliModel("claude-code", "invalid")).toBe(false);
    expect(isSupportedCliModel("codex", "opus")).toBe(false);
    expect(isSupportedCliModel("codex", "default")).toBe(true);
    expect(isSupportedCliModel("codex", "gpt-6.3-astra")).toBe(true);
    expect(isSupportedCliModel("codex", "gpt-6.2-astra")).toBe(true);
    expect(isSupportedCliModel("codex", "gpt-6.2-sol")).toBe(true);
    expect(isSupportedCliModel("codex", "gpt-6-astra")).toBe(true);
    expect(isSupportedCliModel("codex", "gpt-6.1-sol")).toBe(true);
    expect(isSupportedCliModel("codex", "gpt-6-sol")).toBe(true);
    expect(isSupportedCliModel("codex", "gpt-6-luna")).toBe(true);
    expect(isSupportedCliModel("codex", "gpt-5.5")).toBe(true);
  });

  test("uses provider-aware model labels when available", () => {
    const availableClis: AvailableCliInfo[] = [
      {
        type: "claude-code",
        version: "2.1.52",
        provider: "bedrock" as const,
      },
    ];

    expect(
      getCliModelOption("claude-code", "sonnet", availableClis)?.label
    ).toBe(
      "Sonnet 5"
    );
    expect(
      getCliTriggerLabel("claude-code", "sonnet-1m", availableClis)
    ).toBe(
      "Sonnet 5 (1M)"
    );
  });

  test("splits a Claude model value into its slot and key, and names each key's type (OS-2802)", () => {
    expect(splitCliModelKey("claude-code", "opus-5-5@work")).toEqual({ model: "opus-5-5", key: "work" });
    expect(splitCliModelKey("claude-code", "opus-5-5")).toEqual({ model: "opus-5-5" });
    // Codex splits only a known slot (OS-2845).
    expect(splitCliModelKey("codex", "gpt-6@work")).toEqual({ model: "gpt-6@work" });
    expect(splitCliModelKey("codex", "gpt-6-sol@work")).toEqual({ model: "gpt-6-sol", key: "work" });
    expect(getCliTriggerLabel("claude-code", "opus-5-5@work", [{ type: "claude-code", version: "2.1.325", keys: [{ name: "work", provider: "bedrock" }] }])).toBe("Opus 5.5");

    const availableClis = [{
      type: "claude-code" as const,
      version: "2.1.325",
      provider: "bedrock" as const,
      keys: [
        { name: "work", provider: "bedrock" as const },
        { name: "proxy", provider: "mantle" as const },
        { name: "sub", provider: "anthropic" as const },
        { name: "api", provider: "anthropic" as const, auth: "api-key" as const },
        { name: "next", provider: "unknown" as const },
      ],
    }];
    const title = (key?: string) => getCliKeyType("claude-code", availableClis, key)?.title;
    expect(title()).toBe("AWS Bedrock");
    expect(title("work")).toBe("AWS Bedrock");
    expect(title("proxy")).toBe("AWS Bedrock (Mantle)");
    expect(title("sub")).toBe("This machine's Claude sign-in");
    expect(title("api")).toBe("Anthropic API key");
    const onApiKey = [{ type: "claude-code" as const, version: "2.1.325", provider: "anthropic" as const, auth: "api-key" as const }];
    expect(getCliKeyType("claude-code", onApiKey)?.title).toBe("Anthropic API key");
    expect(title("next")).toBeUndefined();
    expect(title("gone")).toBeUndefined();
    expect(getCliKeyType("codex", availableClis)).toBeUndefined();
    const codex = [{ type: "codex" as const, version: "0.169.0", keys: [
      { name: "mantle", provider: "mantle" as const, region: "us-east-1" },
      { name: "next", provider: "unknown" as const },
    ] }];
    expect(getCliKeyType("codex", codex)?.title).toBe("This machine's Codex sign-in");
    expect(getCliKeyType("codex", codex, "mantle")?.title).toBe("AWS Bedrock (Mantle)");
    expect(getCliKeyType("codex", codex, "next")).toBeUndefined();
    // The provider notice follows the selected key (OS-2845).
    expect(getCliProviderNotice("codex", codex)).toBeUndefined();
    expect(getCliProviderNotice("codex", codex, "mantle")?.label).toBe("AWS Bedrock (Mantle) · us-east-1");
  });

  test("lists the failed run's model on each other key, retired slots included (OS-2837)", () => {
    const availableClis = [{ type: "claude-code" as const, version: "2.1.325", provider: "bedrock" as const, keys: [
      { name: "work", provider: "bedrock" as const },
      { name: "proxy", provider: "mantle" as const },
    ] }];
    const others = (cliModel?: string, clis: AvailableCliInfo[] = availableClis) => getOtherKeyModels("claude-code", cliModel, clis);
    expect(others("opus-5-5")).toEqual([{ key: "work", cliModel: "opus-5-5@work" }, { key: "proxy", cliModel: "opus-5-5@proxy" }]);
    expect(others("opus-4-7@work")).toEqual([{ cliModel: "opus-4-7" }, { key: "proxy", cliModel: "opus-4-7@proxy" }]);
    // No stored model: the picker's first, as the picker shows it.
    expect(others(undefined)).toEqual([{ key: "work", cliModel: "default@work" }, { key: "proxy", cliModel: "default@proxy" }]);
    // The key is gone: Default is still a way out.
    expect(others("opus-5-5@gone", [{ type: "claude-code", version: "2.1.325", provider: "bedrock" }])).toEqual([{ cliModel: "opus-5-5" }]);
    expect(others("opus-5-5", [{ type: "claude-code", version: "2.1.325", provider: "bedrock" }])).toEqual([]);
    // Codex: the ChatGPT sign-in is Default; a model a key lacks falls back to the AWS default (OS-2846).
    const codex = (cliModel?: string) =>
      getOtherKeyModels("codex", cliModel, [{ type: "codex", version: "0.169.0", keys: [{ name: "m", provider: "mantle" }] }]);
    expect(codex("gpt-6-sol")).toEqual([{ key: "m", cliModel: "gpt-6-sol@m" }]);
    expect(codex("gpt-6-sol@m")).toEqual([{ cliModel: "gpt-6-sol" }]);
    expect(codex("default")).toEqual([{ key: "m", cliModel: "gpt-6-sol@m" }]);
    expect(codex("gpt-6.1-sol")).toEqual([{ key: "m", cliModel: "gpt-6-sol@m" }]);
  });

  test("falls back to generic model labels when runtime metadata is absent", () => {
    expect(getCliModelOption("claude-code", "opus-1m")?.label).toBe("Opus (1M)");
    expect(getCliModelOption("claude-code", "opus-4-7")?.label).toBe("Opus 4.7");
    expect(getCliTriggerLabel("claude-code", "default")).toBe("Claude Code");
    expect(getCliModelOptions("droid")).toEqual([]);
    expect(getCliTriggerLabel("codex", undefined)).toBe("Codex");
  });

  test("codex exposes its model catalog and trigger labels", () => {
    expect(getCliModelOptions("codex").map((option) => option.value)).toEqual([
      "default",
      "gpt-6.3-astra",
      "gpt-6.2-sol",
      "gpt-6.1-sol",
      "gpt-6-sol",
      "gpt-6-luna",
      "gpt-5.6-sol",
      "gpt-5.6-terra",
      "gpt-5.6-luna",
    ]);
    expect(getCliTriggerLabel("codex", "default")).toBe("Codex");
    expect(getCliTriggerLabel("codex", "gpt-6.3-astra")).toBe("GPT-6.3 Astra");
    expect(getCliTriggerLabel("codex", "gpt-6.2-astra")).toBe("GPT-6.2 Astra");
    expect(getCliTriggerLabel("codex", "gpt-6.2-sol")).toBe("GPT-6.2 Sol");
    expect(getCliTriggerLabel("codex", "gpt-6-astra")).toBe("GPT-6 Astra");
    expect(getCliTriggerLabel("codex", "gpt-6.1-sol")).toBe("GPT-6.1 Sol");
    expect(getCliTriggerLabel("codex", "gpt-6-sol")).toBe("GPT-6 Sol");
    expect(getCliTriggerLabel("codex", "gpt-6-luna")).toBe("GPT-6 Luna");
    expect(getCliTriggerLabel("codex", "gpt-5.6-sol")).toBe("GPT-5.6 Sol");
  });

  test("exposes reasoning-effort catalogs per cli type", () => {
    expect(getCliEffortOptions("claude-code").map((option) => option.value)).toEqual([
      "default",
      "low",
      "medium",
      "high",
      "xhigh",
      "ultracode",
    ]);
    expect(getCliEffortOptions("codex").map((option) => option.value)).toEqual([
      "default",
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
    expect(getCliEffortOptions("droid")).toEqual([]);
    expect(getDefaultCliEffort("claude-code")).toBe("default");
    expect(getDefaultCliEffort("droid")).toBeUndefined();
    expect(isSupportedCliEffort("claude-code", "xhigh")).toBe(true);
    expect(isSupportedCliEffort("claude-code", "minimal")).toBe(false);
    expect(isSupportedCliEffort("codex", "minimal")).toBe(false);
    expect(isSupportedCliEffort("codex", "low")).toBe(true);
  });

  // OS-1790: the removed `threads/types` wrapper dropped this context, so
  // per-model variants silently resolved to an empty list.
  test("forwards effort context so per-model variants resolve (opencode)", () => {
    const availableClis: AvailableCliInfo[] = [
      {
        type: "opencode",
        version: "1.14.19",
        models: [
          {
            slug: "anthropic/claude-sonnet-5",
            name: "Claude Sonnet 5",
            variants: ["low", "high"],
          },
        ],
      },
    ];

    expect(
      getCliEffortOptions("opencode", {
        cliModel: "anthropic/claude-sonnet-5",
        availableClis,
      }).map((option) => option.value)
    ).toEqual(["default", "low", "high"]);
  });

  // New test: the nearest one (opencode effort context, above) covers efforts, not grouping.
  test("opencode nests models by provider only when more than one provider is connected", () => {
    const options = (slugs: string[]) =>
      getCliModelOptions("opencode", [
        { type: "opencode", version: "1.17.13", models: slugs.map((slug) => ({ slug, name: slug })) },
      ]);

    const single = options(["opencode/big-pickle", "opencode/flint-1.1-free"]);
    expect(getCliModelGroups("opencode", single)).toEqual([{ key: "top", options: single }]);

    const multiple = getCliModelGroups("opencode", options(["opencode/big-pickle", "amazon-bedrock/claude-sonnet-5"]));
    expect(multiple?.map((group) => group.label)).toEqual([undefined, "OpenCode", "Amazon Bedrock"]);
  });

  test.each(["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6-astra"])("codex forwards %s model context to the reasoning picker", (cliModel) => {
    const context = { cliModel };
    expect(getCliEffortOptions("codex", context).map((option) => option.value))
      .toEqual(["default", "low", "medium", "high", "xhigh", "max", "ultra"]);
    expect(isSupportedCliEffort("codex", "ultra", context)).toBe(true);
    expect(isSupportedCliEffort("codex", "ultra", { cliModel: "gpt-5.5" }))
      .toBe(false);
  });

  test("codex supports agent, ask-to-approve, sandboxed auto, and plan modes", () => {
    const codexModes = getCliModes("codex").map((mode) => mode.value);
    expect(codexModes).toEqual(["agent", "default", "auto", "plan"]);
  });
});
