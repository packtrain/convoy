import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { isOpencodeVersionSupported } from "./server.js";
import {
  loadAdvertisedModels,
  mapInventoryToAdvertisedModels,
  MAX_ADVERTISED_MODELS,
  MINIMUM_OPENCODE_VERSION,
} from "./detect.js";

describe("isOpencodeVersionSupported", () => {
  it("accepts the minimum version and anything newer", () => {
    expect(isOpencodeVersionSupported(MINIMUM_OPENCODE_VERSION, MINIMUM_OPENCODE_VERSION)).toBe(true);
    expect(isOpencodeVersionSupported("1.14.20", MINIMUM_OPENCODE_VERSION)).toBe(true);
    expect(isOpencodeVersionSupported("1.17.13", MINIMUM_OPENCODE_VERSION)).toBe(true);
    expect(isOpencodeVersionSupported("2.0.0", MINIMUM_OPENCODE_VERSION)).toBe(true);
  });

  it("rejects older or malformed versions", () => {
    expect(isOpencodeVersionSupported("1.14.18", MINIMUM_OPENCODE_VERSION)).toBe(false);
    expect(isOpencodeVersionSupported("1.13.99", MINIMUM_OPENCODE_VERSION)).toBe(false);
    expect(isOpencodeVersionSupported("0.9.0", MINIMUM_OPENCODE_VERSION)).toBe(false);
    expect(isOpencodeVersionSupported("not-a-version", MINIMUM_OPENCODE_VERSION)).toBe(false);
  });
});

describe("loadAdvertisedModels", () => {
  // A disabled project has no provider to list, so the start would buy an empty list (OS-2018).
  it("advertises no models for a disabled project without starting a server", async () => {
    const getServer = vi.fn();
    await expect(loadAdvertisedModels({ getServer, auth: { mode: "disabled" } })).resolves.toEqual([]);
    expect(getServer).not.toHaveBeenCalled();
  });

  // The disabled case above starts no server. This one runs the real one against a stand-in `opencode`, which records its config.
  it.skipIf(process.platform === "win32")("asks a server of its own without the Convoy plugin, which would wait for an npm install (OS-3359)", async () => {
    const directory = mkdtempSync(join(tmpdir(), "opencode-detect-"));
    const executable = join(directory, "opencode.mjs"), seen = join(directory, "config");
    writeFileSync(executable, `#!${process.execPath}
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(seen)}, process.env.OPENCODE_CONFIG_CONTENT ?? "");
const port = Number(process.argv.find(arg => arg.startsWith("--port=")).slice(7));
createServer((request, response) => {
  if (!request.headers.authorization) return response.writeHead(401).end();
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify({ all: [{ id: "p", name: "P", models: { m: { id: "m", name: "M" } } }], connected: ["p"], default: {} }));
}).listen(port, "127.0.0.1", () => console.log("opencode server listening on http://127.0.0.1:" + port));
`, { mode: 0o755 });
    vi.stubEnv("CONVOY_OPENCODE_EXECUTABLE", executable);
    vi.stubEnv("OPENCODE_CONFIG_CONTENT", '{"plugin":["mine"]}');
    try {
      await expect(loadAdvertisedModels()).resolves.toEqual([{ slug: "p/m", name: "M" }]);
      expect(readFileSync(seen, "utf8")).toBe('{"plugin":["mine"]}');
    } finally {
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("mapInventoryToAdvertisedModels", () => {
  it("advertises only connected providers' models with variant keys", () => {
    const models = mapInventoryToAdvertisedModels({
      all: [
        {
          id: "anthropic",
          name: "Anthropic",
          models: {
            "claude-sonnet-5": {
              id: "claude-sonnet-5",
              name: "Claude Sonnet 5",
              variants: { low: {}, high: {} },
            },
          },
        },
        {
          id: "openai",
          name: "OpenAI",
          models: {
            "gpt-5.5": { id: "gpt-5.5", name: "GPT-5.5" },
          },
        },
      ],
      connected: ["anthropic"],
      defaults: {},
    });

    expect(models).toEqual([
      {
        slug: "anthropic/claude-sonnet-5",
        name: "Claude Sonnet 5",
        variants: ["low", "high"],
      },
    ]);
  });

  it("returns an empty list when nothing is connected", () => {
    expect(
      mapInventoryToAdvertisedModels({
        all: [
          {
            id: "openai",
            name: "OpenAI",
            models: { "gpt-5.5": { id: "gpt-5.5", name: "GPT-5.5" } },
          },
        ],
        connected: [],
        defaults: {},
      }),
    ).toEqual([]);
  });
});

describe("advertised model cap", () => {
  /** `count` models on one provider, named so the slice order is visible. */
  const provider = (id: string, count: number) => ({
    id,
    name: id,
    models: Object.fromEntries(
      Array.from({ length: count }, (_, index) => [
        `m${index}`,
        { id: `m${index}`, name: `${id} ${index}` },
      ]),
    ),
  });

  it("keeps every connected provider represented when the inventory exceeds the cap", () => {
    // The real shape that broke a flat slice: one provider dwarfs the rest
    // (OS-1721 measured 114 bedrock / 13 openai / 7 opencode).
    const models = mapInventoryToAdvertisedModels({
      all: [provider("bedrock", 600), provider("openai", 13), provider("local", 7)],
      connected: ["bedrock", "openai", "local"],
      defaults: {},
    });

    expect(models).toHaveLength(MAX_ADVERTISED_MODELS);
    const providers = new Set(models.map((model) => model.slug.split("/")[0]));
    expect(providers).toEqual(new Set(["bedrock", "openai", "local"]));
    // A small provider is advertised whole rather than sampled away.
    expect(models.filter((model) => model.slug.startsWith("local/"))).toHaveLength(7);
  });

  it("leaves an inventory under the cap untouched", () => {
    const models = mapInventoryToAdvertisedModels({
      all: [provider("openai", 3), provider("local", 2)],
      connected: ["openai", "local"],
      defaults: {},
    });

    expect(models.map((model) => model.slug)).toEqual([
      "openai/m0",
      "openai/m1",
      "openai/m2",
      "local/m0",
      "local/m1",
    ]);
  });
});

// A pinned Bedrock Runtime endpoint cannot serve models OpenCode routes through the Mantle SDK (OS-2205).
describe("managed Bedrock inventory", () => {
  const model = (id: string, npm: string) => [id, { id, name: id, api: { id, url: "", npm } }] as const;
  const inventory = {
    all: [{
      id: "amazon-bedrock",
      name: "Amazon Bedrock",
      models: Object.fromEntries([
        ...Array.from({ length: 160 }, (_, index) => model(`mantle${index}`, "@ai-sdk/amazon-bedrock/mantle")),
        model("anthropic.claude-haiku-5-5", "@ai-sdk/amazon-bedrock"),
      ]),
    }],
    connected: ["amazon-bedrock"],
    defaults: {},
  };

  it("drops Mantle-SDK models before the cap when a managed Bedrock key is delivered", () => {
    const managed = mapInventoryToAdvertisedModels(inventory, { mode: "managed", keys: { "amazon-bedrock": { secret: "token", region: "us-east-1" } } });
    expect(managed.map((entry) => entry.slug)).toEqual(["amazon-bedrock/anthropic.claude-haiku-5-5"]);
  });

  it("keeps native and other-slot inventories unchanged", () => {
    expect(mapInventoryToAdvertisedModels(inventory)).toHaveLength(MAX_ADVERTISED_MODELS);
    expect(mapInventoryToAdvertisedModels(inventory, { mode: "managed", keys: { openai: "sk" } })).toHaveLength(MAX_ADVERTISED_MODELS);
  });
});
