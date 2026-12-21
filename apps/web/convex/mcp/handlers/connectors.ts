import { api } from "../../_generated/api";
import { should } from "../lib/should";
import type { ToolHandler } from "./context";

export const handleListConnectors: ToolHandler = async ({ ctx, apiKey, getProjectId }) =>
  ctx.runQuery(api.integrations.connectors.list, { apiKey, projectId: await getProjectId() });

export const handleRunConnector: ToolHandler = async ({ ctx, apiKey, getProjectId, args, attributionToken }) => {
  const result = await ctx.runMutation(api.integrations.connectors.run, {
    apiKey, projectId: await getProjectId(), attributionToken,
    connectionId: should.beId<"connectorConnections">(args, "connectionId"),
    resourceId: should.beString(args, "resourceId"), operation: should.beString(args, "operation"),
  });
  if ("error" in result) return { isError: true, content: [{ type: "text", text: result.error }] };
  return result;
};
