import { Plug } from "lucide-react";
import { useConnectorTool } from "@/components/blocks/integrations";
import type { Id } from "@/convex/_generated/dataModel";
import { extractMcpToolResult, formatMcpToolTitle, isConvoyMcpTool, type McpToolPayload } from "@/lib/ai-tools/mcp-tool";
import { isRecord } from "@/lib/type-guards";
import { CollapsibleToolPart } from "./components/collapsible-tool-part";
import { ToolPayloadSection } from "./components/tool-payload-section";
import { ToolSurface } from "./components/tool-surface";

interface McpToolPartProps {
  projectId?: Id<"projects">;
  payload: McpToolPayload;
  onDebug?: () => void;
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

export function McpToolPart(props: McpToolPartProps) {
  const { projectId, payload } = props;
  const { tool } = payload;
  const isRun = tool === "run_connector";
  if (!isConvoyMcpTool(payload) || (!isRun && tool !== "search_connector_tools")) return <McpRow {...props} />;
  const answer = isRun ? extractMcpToolResult(payload.output) : undefined;
  // The change only got a request that a person decides on. Nothing ran.
  const asked = isRecord(answer) && isRecord(answer.approval) && typeof answer.approval.approvalId === "string";
  // A run after an approval names only that. What it ran, and where, is in its answer.
  const call = isRun && !(isRecord(payload.input) && text(payload.input.operation)) ? answer : payload.input;
  if (!projectId || !isRecord(call) || typeof call.connectionId !== "string") return <McpRow {...props} asked={asked} />;
  return <ConnectorRow {...props} projectId={projectId} connectionId={call.connectionId} operation={isRun ? text(call.operation) : ""} asked={asked} />;
}

function ConnectorRow(props: McpToolPartProps & { projectId: Id<"projects">; connectionId: string; operation: string; asked: boolean }) {
  const connector = useConnectorTool(props.projectId, props.connectionId, props.operation);
  return <McpRow {...props} connector={connector} />;
}

function McpRow({ payload, onDebug, connector, asked = false }: McpToolPartProps & { connector?: ReturnType<typeof useConnectorTool>; asked?: boolean }) {
  const generic = connector ? (payload.tool === "run_connector" ? "Run approved change" : "Search tools") : formatMcpToolTitle(payload);
  const action = connector?.title;
  const askedTitle = action ? `Asked to ${action.charAt(0).toLowerCase()}${action.slice(1)}` : "Asked for a change";
  return (
    <CollapsibleToolPart
      icon={Plug}
      iconNode={connector?.icon}
      title={asked ? askedTitle : (action ?? generic)}
      trailing={
        <span
          title={payload.server}
          className="max-w-[45%] shrink-0 truncate rounded border border-border bg-muted px-1.5 text-xs text-muted-foreground"
        >
          {connector?.service ?? payload.server}
        </span>
      }
      state={payload.state}
      errorText={payload.errorText}
      onDebug={onDebug}
      renderChildren={() => (
        <ToolSurface className="flex flex-col gap-3">
          <ToolPayloadSection label="Input" value={payload.input} />
          {/* Errors and the pending state live on the row's icon (OS-1769). */}
          {payload.state === "output-available" ? (
            <ToolPayloadSection label="Output" value={payload.output} />
          ) : null}
        </ToolSurface>
      )}
    />
  );
}
