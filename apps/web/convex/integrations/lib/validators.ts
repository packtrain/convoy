import { v, type Infer } from "convex/values";
import type { Doc } from "../../_generated/dataModel";

import { credentialKind } from "../../lib/contracts/integrations";

export const connectionInfo = v.object({
  connectionId: v.id("connectorConnections"), provider: v.string(), name: v.string(),
  kind: credentialKind, resources: v.array(v.string()), operations: v.array(v.string()),
});
export type ConnectionInfo = Infer<typeof connectionInfo>;

export function toConnectionInfo(row: Doc<"connectorConnections">, operations: string[]): ConnectionInfo {
  const { _id, provider, name, kind, resources } = row;
  return { connectionId: _id, provider, name, kind, resources, operations };
}
