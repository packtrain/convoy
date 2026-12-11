/**
 * The agent's own files (docs/specs/agent-files.md#mcp). No tool takes an agent id: the target is the
 * Project agent in the request's CLI thread context, so a call from outside an agent thread fails.
 */
import { api } from "../../_generated/api";
import type { AgentFileEdit } from "../../agents/lib/validators";
import { InvalidParamsError, should, throwInvalidParams } from "../lib/should";
import type { ToolHandler, ToolResult } from "./context";

export const handleListAgentFiles: ToolHandler = async ({ ctx, apiKey, attributionToken }) =>
  ctx.runQuery(api.agents.agentFiles.listOwn, { apiKey, attributionToken });

export const handleReadAgentFile: ToolHandler = async ({ ctx, apiKey, attributionToken, args }) =>
  ctx.runQuery(api.agents.agentFiles.readOwn, { apiKey, attributionToken, path: should.beString(args, "path") });

function parseEdit(edit: Record<string, unknown>): AgentFileEdit {
  const path = should.beString(edit, "path");
  const op = should.beString(edit, "op");
  switch (op) {
    case "write":
    case "append":
      return { op, path, content: should.bePossiblyEmptyString(edit, "content") };
    case "replace": {
      const replaceAll = should.beOptionalBoolean(edit, "replaceAll");
      return {
        op,
        path,
        oldString: should.beString(edit, "oldString"),
        newString: should.bePossiblyEmptyString(edit, "newString"),
        ...(replaceAll !== undefined && { replaceAll }),
      };
    }
    case "move":
      return { op, path, newPath: should.beString(edit, "newPath") };
    case "delete":
      return { op, path };
    default:
      throwInvalidParams("op must be one of: write, append, replace, move, delete");
  }
}

export const handleEditAgentFiles: ToolHandler = async ({ ctx, apiKey, attributionToken, args }) => {
  if (!Array.isArray(args.edits) || args.edits.length === 0) throwInvalidParams("edits must be a non-empty array of edit objects");
  const edits = args.edits.map((item, index) => {
    try {
      return parseEdit(should.beRecord(item, "edit"));
    } catch (error) {
      if (error instanceof InvalidParamsError) throwInvalidParams(`edits[${index}]: ${error.message}`);
      throw error;
    }
  });

  const result = await ctx.runMutation(api.agents.agentFiles.editOwn, { apiKey, attributionToken, edits });
  // A replace miss is the agent's to recover from (re-read, retry), so it is an error result, not a JSON-RPC failure.
  if (!result.ok) return { isError: true, content: [{ type: "text", text: JSON.stringify(result, null, 2) }] } satisfies ToolResult;
  return result;
};
