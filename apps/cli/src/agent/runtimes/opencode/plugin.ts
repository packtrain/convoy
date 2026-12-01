/**
 * Loaded into the shared `opencode serve`: credits each session's shell commands and Convoy MCP calls
 * to its own run (docs/specs/agent-attribution.md#the-convoy-cli-supplies-the-mcp-server-on-every-run).
 * It runs inside opencode, so it imports nothing but `constants.js`, which imports nothing.
 */
import { ARG_THREAD_CONTEXT, ENV_THREAD_CONTEXT, OPENCODE_METADATA_THREAD_CONTEXT } from "../../../lib/constants.js";

type SessionInfo = { parentID?: string; metadata?: Record<string, unknown> };
type PluginClient = {
  session: { get(args: { path: { id: string } }): Promise<{ data?: SessionInfo }> };
  config: { get(): Promise<{ data?: { mcp?: Record<string, unknown> } }> };
};

/** The MCP server name `convoy init` writes. */
const CONVOY_SERVER = "convoy";
/** Caps the walk up `parentID` from a subagent session to the run's own. */
const MAX_SESSION_DEPTH = 8;

/** opencode's tool id part: anything outside [a-zA-Z0-9_-] becomes "_". */
const toolIdPart = (name: string): string => name.replace(/[^a-zA-Z0-9_-]/g, "_");

async function threadContext(client: PluginClient, sessionID: string | undefined): Promise<string | undefined> {
  for (let id = sessionID, depth = 0; id && depth < MAX_SESSION_DEPTH; depth += 1) {
    const session = (await client.session.get({ path: { id } }).catch(() => undefined))?.data;
    const context = session?.metadata?.[OPENCODE_METADATA_THREAD_CONTEXT];
    // An empty string is a run without a context: stop, don't borrow the parent's.
    if (typeof context === "string") return context || undefined;
    id = session?.parentID;
  }
  return undefined;
}

/** Tool ids are `<server>_<tool>`, so `convoy_staging_x` may be another server's; only `convoy` may own the tool. */
async function isConvoyTool(client: PluginClient, tool: string): Promise<boolean> {
  if (!tool.startsWith(`${CONVOY_SERVER}_`)) return false;
  const servers = Object.keys((await client.config.get().catch(() => undefined))?.data?.mcp ?? {});
  const owners = servers.map(toolIdPart).filter((server) => tool.startsWith(`${server}_`));
  return owners.length > 0 && owners.every((server) => server === CONVOY_SERVER);
}

async function server({ client }: { client: PluginClient }) {
  return {
    "shell.env": async (input: { sessionID?: string }, output: { env: Record<string, string> }) => {
      const context = await threadContext(client, input.sessionID);
      if (context) output.env[ENV_THREAD_CONTEXT] = context;
    },
    "tool.execute.before": async (input: { tool: string; sessionID: string }, output: { args: unknown }) => {
      if (typeof output.args !== "object" || output.args === null || !(await isConvoyTool(client, input.tool))) return;
      const context = await threadContext(client, input.sessionID);
      if (context) (output.args as Record<string, unknown>)[ARG_THREAD_CONTEXT] = context;
    },
  };
}

export default { id: "convoy-attribution", server };
