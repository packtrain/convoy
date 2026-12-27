import { api } from "../../_generated/api";
import { should } from "../lib/should";
import type { ToolHandler } from "./context";

export const handleListConnectors: ToolHandler = async ({ ctx, apiKey, getProjectId }) =>
  ctx.runQuery(api.integrations.connectors.list, { apiKey, projectId: await getProjectId() });

export const handleSearchConnectorTools: ToolHandler = async ({ ctx, apiKey, getProjectId, args }) =>
  ctx.runAction(api.integrations.tools.find, {
    apiKey, projectId: await getProjectId(),
    connectionId: should.beId<"connectorConnections">(args, "connectionId"),
    query: should.beOptionalString(args, "query"), operation: should.beOptionalString(args, "operation"),
  });

export const handleRunConnector: ToolHandler = async ({ ctx, apiKey, getProjectId, args, attributionToken }) => {
  const result = await ctx.runAction(api.integrations.connectors.execute, {
    apiKey, projectId: await getProjectId(), attributionToken,
    connectionId: should.beId<"connectorConnections">(args, "connectionId"),
    resourceId: should.beString(args, "resourceId"), operation: should.beString(args, "operation"),
    // Checked against the operation's own schema where it runs.
    input: args.input === undefined ? undefined : JSON.stringify(should.beRecord(args.input, "input")),
  });
  if ("error" in result) return { isError: true, content: [{ type: "text", text: result.error }] };
  if (!("result" in result)) return result;
  // A tool's answer is JSON text, whole unless there is a note. Not indented: that could make it several times longer than its limit.
  const answer = result.note === null ? { ...result, result: JSON.parse(result.result) } : result;
  return { content: [{ type: "text", text: JSON.stringify(answer) }] };
};
