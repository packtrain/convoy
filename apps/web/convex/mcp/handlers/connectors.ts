import { api } from "../../_generated/api";
import { InvalidParamsError, should } from "../lib/should";
import type { ToolHandler } from "./context";

export const handleListConnectors: ToolHandler = async ({ ctx, apiKey, getProjectId }) =>
  ctx.runQuery(api.integrations.connectors.list, { apiKey, projectId: await getProjectId() });

export const handleSearchConnectorTools: ToolHandler = async ({ ctx, apiKey, getProjectId, args }) =>
  ctx.runAction(api.integrations.tools.find, {
    apiKey, projectId: await getProjectId(),
    connectionId: should.beId<"connectorConnections">(args, "connectionId"),
    query: should.beOptionalString(args, "query"), operation: should.beOptionalString(args, "operation"),
  });

/** The approval says what runs. Any other field next to it would look as if it could change that. */
function approvalOnly(args: Record<string, unknown>) {
  const extra = Object.keys(args).filter((name) => name !== "approvalId" && name !== "projectId");
  if (extra.length > 0) throw new InvalidParamsError(`Pass approvalId alone, or with projectId. The approval already says everything else, so nothing ran: ${extra.join(", ")}.`);
  return should.beId<"connectorApprovals">(args, "approvalId");
}

export const handleRunConnector: ToolHandler = async ({ ctx, apiKey, getProjectId, args, attributionToken }) => {
  const caller = { apiKey, projectId: await getProjectId(), attributionToken };
  const result = args.approvalId !== undefined
    ? await ctx.runAction(api.integrations.approvals.run, { ...caller, approvalId: approvalOnly(args) })
    : await ctx.runAction(api.integrations.connectors.execute, {
        ...caller,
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
