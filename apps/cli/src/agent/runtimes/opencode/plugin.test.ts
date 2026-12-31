import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import plugin from "./plugin.js";
import { ATTRIBUTION_PLUGIN, TESTED_OPENCODE_PACKAGE } from "./server.js";

// docs/specs/agent-attribution.md: one shared `opencode serve`, so each session's context comes from its metadata.
// New file: server.test.ts covers the process that loads the plugin, not its hooks.
type Session = { parentID?: string; metadata?: Record<string, unknown> };

// opencode names a tool `<server>_<tool>`, each part with [^a-zA-Z0-9_-] replaced by "_".
const SERVERS = ["convoy", "convoy_staging", "convoy.reports", "github"];

async function hooks(sessions: Record<string, Session>, servers: string[] | Error = SERVERS) {
  const client = {
    session: { get: async ({ path }: { path: { id: string } }) => ({ data: sessions[path.id] }) },
    config: {
      get: async () => {
        if (servers instanceof Error) throw servers;
        return { data: { mcp: Object.fromEntries(servers.map((name) => [name, {}])) } };
      },
    },
  };
  return plugin.server({ client });
}

async function shellEnv(sessions: Record<string, Session>, sessionID?: string) {
  const output = { env: {} as Record<string, string> };
  await (await hooks(sessions))["shell.env"]({ sessionID }, output);
  return output.env;
}

async function toolArgs(sessions: Record<string, Session>, tool: string, sessionID: string, servers?: string[] | Error) {
  const output = { args: { content: "hi" } as Record<string, unknown> };
  await (await hooks(sessions, servers))["tool.execute.before"]({ tool, sessionID }, output);
  return output.args;
}

const sessions: Record<string, Session> = {
  a: { metadata: { convoyThreadContext: "ctx-a" } },
  b: { metadata: { convoyThreadContext: "ctx-b" } },
  sub: { parentID: "a" },
  subsub: { parentID: "sub" },
  off: { metadata: { convoyThreadContext: "" } },
  offChild: { parentID: "off" },
};

describe("Convoy opencode plugin", () => {
  it("gives each session's shell commands its own run's context, and a subagent its root's", async () => {
    expect(await shellEnv(sessions, "a")).toEqual({ CONVOY_THREAD_CONTEXT: "ctx-a" });
    expect(await shellEnv(sessions, "b")).toEqual({ CONVOY_THREAD_CONTEXT: "ctx-b" });
    expect(await shellEnv(sessions, "subsub")).toEqual({ CONVOY_THREAD_CONTEXT: "ctx-a" });
  });

  it("sets nothing for a run without a context, an unknown session, or no session", async () => {
    expect(await shellEnv(sessions, "off")).toEqual({});
    expect(await shellEnv(sessions, "offChild")).toEqual({});
    expect(await shellEnv(sessions, "missing")).toEqual({});
    expect(await shellEnv(sessions)).toEqual({});
  });

  it("adds the context to tools of the server named convoy only", async () => {
    expect(await toolArgs(sessions, "convoy_create_task_comment", "sub")).toEqual({ content: "hi", _convoyThreadContext: "ctx-a" });
    for (const tool of ["convoy_staging_create_task_comment", "convoy_reports_export", "github_create_issue", "bash"]) {
      expect(await toolArgs(sessions, tool, "a")).toEqual({ content: "hi" });
    }
  });

  it("adds nothing when the MCP servers cannot be read", async () => {
    expect(await toolArgs(sessions, "convoy_create_task_comment", "a", new Error("config"))).toEqual({ content: "hi" });
  });

  // The hooks and their inputs were probed on 1.19.5, not on 1.19.6; probe again before the next bump.
  it("is loaded from a file that exists, on the tested opencode build", () => {
    expect(existsSync(fileURLToPath(ATTRIBUTION_PLUGIN))).toBe(true);
    expect(TESTED_OPENCODE_PACKAGE).toBe("opencode-ai@1.19.6");
  });
});
