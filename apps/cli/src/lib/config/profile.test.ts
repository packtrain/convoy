import { normalize } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Command } from "commander";
import { resolveConfigFromProfile, resolveConfigFromProfileCommand, resolveProfile } from "./profile.js";
import { convoyMcpHeaders } from "../constants.js";
import { requireCredentials } from "./validate.js";
const profiles = vi.hoisted(() => new Map<string, { url: string; api_key: string; paths: string[]; project_id?: string }>());
vi.mock("./toml.js", () => ({
  getProfileByKey: (key: string) => profiles.get(key),
  listAllProfiles: () => [...profiles].map(([key, profile]) => ({ key, profile })),
  getDefaultProfileKey: () => undefined,
  readConfig: () => ({ profiles: {} }),
}));
beforeEach(() => { profiles.clear(); vi.stubEnv("CONVOY_PROFILE", ""); });
afterEach(() => vi.unstubAllEnvs());
describe("devcontainer profile resolution", () => {
  it.each(["os-prod", "os-devcontainer", "team-work"])("maps host workspace paths for %s", (key) => {
    profiles.set(key, { url: "https://example.convex.cloud", api_key: "test", paths: ["/Users/alex/work/app"] });
    vi.stubEnv("CONVOY_HOST_WORKSPACE", "/Users/alex/work/app");
    vi.stubEnv("CONVOY_CONTAINER_WORKSPACE", "/workspace");
    expect(resolveProfile("/workspace/apps/cli").key).toBe(key);
    expect(resolveProfile("/workspace/apps/cli").profile?.paths).toEqual([normalize("/workspace")]);
    expect(resolveProfile("/workspace-other").key).toBeUndefined();
  });
  it("reports folders outside the workspace mapping without failing resolution", () => {
    vi.stubEnv("CONVOY_HOST_WORKSPACE", "/Users/alex/work/app");
    vi.stubEnv("CONVOY_CONTAINER_WORKSPACE", "/workspace");
    profiles.set("partial", { url: "https://example.convex.cloud", api_key: "test", paths: ["/Users/alex/work/app/web", "/Users/alex/other"] });
    profiles.set("lost", { url: "https://example.convex.cloud", api_key: "test", paths: ["/Users/alex/other"] });
    expect(resolveProfile("/workspace", { profile: "partial" })).toMatchObject({ profile: { paths: [normalize("/workspace/web")] }, skippedPaths: ["/Users/alex/other"] });
    expect(resolveProfile("/workspace", { profile: "lost" })).toMatchObject({ profile: { paths: [] }, skippedPaths: ["/Users/alex/other"] });
  });
  it("keeps host profiles unchanged outside a devcontainer", () => {
    vi.stubEnv("CONVOY_HOST_WORKSPACE", "");
    profiles.set("host", { url: "https://example.convex.cloud", api_key: "test", paths: ["/Users/alex/other"] });
    expect(resolveProfile("/tmp", { profile: "host" })).toMatchObject({ profile: { paths: ["/Users/alex/other"] }, skippedPaths: [] });
  });
  it("reports a missing explicit profile without switching backends", () => {
    vi.stubEnv("CONVOY_PROFILE", "missing");
    expect(() => resolveProfile("/workspace")).toThrow('Convoy profile "missing" was not found');
  });
});

// Closest is the devcontainer resolution above; none of its profiles is a team Space's.
describe("a team Space's agent credential (OS-2686)", () => {
  it("appends the run's thread context to the Space's key-less profile; a personal profile sends its key as is", () => {
    profiles.set("space", { url: "https://example.convex.cloud", api_key: "sk_agent_", paths: ["/srv/space"] });
    profiles.set("laptop", { url: "https://example.convex.cloud", api_key: "sk_user_mine", paths: ["/Users/alex/app"] });
    vi.stubEnv("CONVOY_HOST_WORKSPACE", "");
    vi.stubEnv("CONVOY_THREAD_CONTEXT", "body.sig");
    expect(resolveConfigFromProfile("/srv/space").apiKey).toBe("sk_agent_body.sig");
    expect(resolveConfigFromProfile("/Users/alex/app").apiKey).toBe("sk_user_mine");
    // No context, or a blank one: refused, rather than reading as an empty project (CR round 3 #2).
    for (const context of ["", "  "]) {
      vi.stubEnv("CONVOY_THREAD_CONTEXT", context);
      const config = resolveConfigFromProfile("/srv/space");
      expect(() => requireCredentials(config)).toThrow("has no Convoy context");
    }
    vi.stubEnv("CONVOY_THREAD_CONTEXT", "body.sig");
    // The supplied MCP server sends the same credential, so the worker key never reaches a run's config.
    expect(convoyMcpHeaders({ url: "https://x/api/mcp", apiKey: "sk_agent_" }, "body.sig")).toEqual({ Authorization: "Bearer sk_agent_body.sig", "X-Convoy-Thread-Context": "body.sig" });
    expect(convoyMcpHeaders({ url: "https://x/api/mcp", apiKey: "sk_user_mine" }, "body.sig").Authorization).toBe("Bearer sk_user_mine");
  });
});

// `artifacts create --project` (docs/specs/project-artifacts.md#cli): a bare flag parses as true and names no project.
describe("resolveConfigFromProfileCommand", () => {
  it("keeps the nearest named project for a bare --project, and takes a named one", async () => {
    profiles.set("work", { url: "https://example.convex.cloud", api_key: "test", paths: [], project_id: "proj_profile" });
    const resolve = async (argv: string[]) => {
      let config: ReturnType<typeof resolveConfigFromProfileCommand> | undefined;
      const create = new Command("create").action((_options, cmd: Command) => {
        config = resolveConfigFromProfileCommand(cmd, "/tmp");
      });
      create.option("--project [id]");
      // As bin/convoy.ts: root options parse only before the subcommand.
      const root = new Command().enablePositionalOptions().option("--profile <name>").option("--project <id>");
      await root.addCommand(create).parseAsync(argv, { from: "user" });
      return config?.projectId;
    };
    expect(await resolve(["--profile", "work", "create", "--project"])).toBe("proj_profile");
    expect(await resolve(["--profile", "work", "create", "--project", "proj_named"])).toBe("proj_named");
    // A bare target never erases a project named earlier.
    expect(await resolve(["--profile", "work", "--project", "proj_root", "create", "--project"])).toBe("proj_root");
  });
});
