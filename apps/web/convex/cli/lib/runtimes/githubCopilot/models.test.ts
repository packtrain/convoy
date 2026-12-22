import { describe, expect, test } from "vitest";
import {
  getCliEffortOptions,
  getCliModelOption,
  getCliModelOptions,
  isSupportedCliEffort,
  isSupportedCliModel,
  parseAvailableCli,
  resolveCliRunEffort,
  resolveCliRunModel,
  type CliRuntimeAvailableCli,
} from "../registry";

// Antigravity's models.test.ts covers the shared ACP catalog rules; this pins Copilot's ids, labels and parse.
// Shapes from Copilot 1.0.129's `configOptions` (docs/specs/cli-acp-runtime.md#models-and-reasoning-effort).
const availableClis: CliRuntimeAvailableCli[] = [
  {
    type: "github-copilot",
    version: "1.0.129",
    models: [
      { slug: "gpt-5.4", name: "gpt-5.4", variants: ["low", "medium", "high", "xhigh"] },
      { slug: "My Ollama/llama3", name: "llama3" },
    ],
  },
];
const on = (cliModel: string) => ({ cliModel, availableClis });

describe("github-copilot models", () => {
  test("offers Default plus the advertised models; Default runs Copilot's own", () => {
    expect(getCliModelOptions({ cliType: "github-copilot", availableClis }).map((option) => [option.value, option.label])).toEqual([
      ["default", "Default"],
      ["gpt-5.4", "gpt-5.4"],
      ["My Ollama/llama3", "llama3"],
    ]);
    expect(getCliModelOptions({ cliType: "github-copilot" }).map((option) => option.value)).toEqual(["default"]);
    expect(resolveCliRunModel({ cliType: "github-copilot", cliModel: "default", availableClis })).toBeUndefined();
  });

  test("a BYOK id may hold spaces; a stored id no longer advertised runs as-is", () => {
    expect(resolveCliRunModel({ cliType: "github-copilot", cliModel: "My Ollama/llama3", availableClis })).toBe("My Ollama/llama3");
    expect(getCliModelOption({ cliType: "github-copilot", value: "gpt-retired", availableClis })).toMatchObject({ label: "gpt-retired" });
    expect(isSupportedCliModel("github-copilot", " lead")).toBe(false);
    // MCP and `convoy threads send` trim the id, so a trailing space would pick another model.
    expect(isSupportedCliModel("github-copilot", "Fake/trailing ")).toBe(false);
    expect(isSupportedCliModel("github-copilot", "a\nb")).toBe(false);
    expect(isSupportedCliModel("github-copilot", "x".repeat(201))).toBe(false);
  });

  test("reasoning effort follows the model's advertised levels", () => {
    expect(getCliEffortOptions("github-copilot", on("gpt-5.4")).map((option) => [option.value, option.description])).toEqual([
      ["default", "Use the model's default reasoning effort"],
      ["low", "Low reasoning effort"],
      ["medium", "Medium reasoning effort"],
      ["high", "High reasoning effort"],
      ["xhigh", "Extra high reasoning effort"],
    ]);
    expect(getCliEffortOptions("github-copilot", on("My Ollama/llama3"))).toEqual([]);
    expect(isSupportedCliEffort("github-copilot", "max", on("gpt-5.4"))).toBe(false);
    expect(resolveCliRunEffort({ cliType: "github-copilot", cliEffort: "high", context: on("gpt-5.4") })).toBe("high");
  });

  // A level the catalog lacks (an MCP send, a catalog that changed) still reaches the runner, which fails it clearly.
  test("an explicit level on an explicit model runs even when the catalog lacks it", () => {
    expect(resolveCliRunEffort({ cliType: "github-copilot", cliEffort: "max", context: on("gpt-5.4") })).toBe("max");
    expect(resolveCliRunEffort({ cliType: "github-copilot", cliEffort: "high", context: on("My Ollama/llama3") })).toBe("high");
    expect(resolveCliRunEffort({ cliType: "github-copilot", cliEffort: "default", context: on("gpt-5.4") })).toBeUndefined();
  });

  test("Default as the model accepts only the Default effort, so a level left from the previous model is dropped", () => {
    expect(resolveCliRunEffort({ cliType: "github-copilot", cliEffort: "high", context: on("default") })).toBeUndefined();
    // The composer falls back and a strict send rejects on this check; dispatch drops the level anyway.
    expect(isSupportedCliEffort("github-copilot", "high", on("default"))).toBe(false);
    expect(isSupportedCliEffort("github-copilot", "default", on("default"))).toBe(true);
    expect(isSupportedCliEffort("github-copilot", "high")).toBe(true);
  });

  test("models two providers both name llama3 show their ids", () => {
    const clis: CliRuntimeAvailableCli[] = [
      { type: "github-copilot", version: "1.0.129", models: [{ slug: "One/llama3", name: "llama3" }, { slug: "Two/llama3", name: "llama3" }, { slug: "auto", name: "Auto" }] },
    ];
    expect(getCliModelOptions({ cliType: "github-copilot", availableClis: clis }).map((option) => option.label)).toEqual([
      "Default",
      "llama3 (One/llama3)",
      "llama3 (Two/llama3)",
      "Auto",
    ]);
    expect(getCliModelOption({ cliType: "github-copilot", value: "Two/llama3", availableClis: clis })?.label).toBe("llama3 (Two/llama3)");
    // The built-in Default slot counts as a name too.
    const named: CliRuntimeAvailableCli[] = [{ type: "github-copilot", version: "1.0.129", models: [{ slug: "Fake/Default", name: "Default" }] }];
    expect(getCliModelOptions({ cliType: "github-copilot", availableClis: named }).map((option) => option.label)).toEqual(["Default", "Default (Fake/Default)"]);
    expect(getCliModelOption({ cliType: "github-copilot", value: "Fake/Default", availableClis: named })?.label).toBe("Default (Fake/Default)");
  });

  test("an advertised id that can't round-trip is not offered", () => {
    const clis: CliRuntimeAvailableCli[] = [
      { type: "github-copilot", version: "1.0.129", models: [{ slug: "default", name: "default" }, { slug: " lead", name: "lead" }, { slug: "auto", name: "Auto" }] },
    ];
    expect(getCliModelOptions({ cliType: "github-copilot", availableClis: clis }).map((option) => option.value)).toEqual(["default", "auto"]);
  });

  test("parses the advertised catalog fail-soft, and keeps an unknown catalog absent", () => {
    expect(parseAvailableCli({ type: "github-copilot", version: "1.0.129", models: [{ slug: "auto", name: "Auto" }, { slug: 7 }] })).toEqual({
      success: true,
      value: { type: "github-copilot", version: "1.0.129", models: [{ slug: "auto", name: "Auto" }] },
    });
    // MCP lists the stored catalog as is, so ids that can't round-trip are dropped here; an emptied list stays known.
    expect(parseAvailableCli({ type: "github-copilot", version: "1.0.129", models: [{ slug: "default", name: "default" }, { slug: " lead", name: "lead" }] })).toEqual({
      success: true,
      value: { type: "github-copilot", version: "1.0.129", models: [] },
    });
    expect(parseAvailableCli({ type: "github-copilot", version: "1.0.129" })).toEqual({
      success: true,
      value: { type: "github-copilot", version: "1.0.129" },
    });
  });
});
