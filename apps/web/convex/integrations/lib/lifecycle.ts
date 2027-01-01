import type { NamedTableInfo, OrderedQuery } from "convex/server";
import { internal } from "../../_generated/api";
import type { DataModel, Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import { connectionAutomationRequests, deleteAutomationRequest } from "./connectorAutomationRequestsRepo";
import { connectionAutomationTools, deleteAutomationTool } from "./connectorAutomationToolsRepo";
import { isEventOperation } from "../../lib/contracts/integrations";
import { firstEventSource, purgeChoicesBatch } from "./connectorEventsRepo";
import { deleteConnection, getConnection, updateConnection } from "./connectorConnectionsRepo";
import { deleteConnectorSetup } from "./connectorSetupsRepo";
import { connectionGrants, deleteGrant } from "./connectorThreadGrantsRepo";
import { holds, onList } from "./resolution";

type Upstream = Pick<NonNullable<Doc<"connectorConnections">["route"]>, "gatewayAccountId" | "accountId">;

/** A service without sign-in authorized nothing. */
async function revoke(ctx: MutationCtx, { gatewayAccountId, accountId }: Upstream) {
  if (accountId === undefined) return;
  await ctx.scheduler.runAfter(0, internal.integrations.setups.revoke, { gatewayAccountId, accountId });
}

type Connection = Doc<"connectorConnections">;
type Given = "connectorThreadGrants" | "connectorAutomationTools" | "connectorAutomationRequests";

/** How many of each kind a change of the connection deletes itself. A project's deletion does that for 20 connections at once. */
const atOnce = 100;

/** One kind of permission on a connection: how to find, delete and check it. */
function permission<Table extends Given>(
  rowsOf: (ctx: MutationCtx, id: Id<"connectorConnections">) => OrderedQuery<NamedTableInfo<DataModel, Table>>,
  remove: (ctx: MutationCtx, id: Id<Table>) => Promise<void>,
  counts: (connection: Connection, row: Doc<Table>) => boolean
) {
  return {
    /** Deletes those that `keeps` doesn't name. If there are too many it deletes none, and returns when the newest was given. */
    async end(ctx: MutationCtx, id: Id<"connectorConnections">, keeps: (operation: string) => boolean) {
      const rows = await rowsOf(ctx, id).take(atOnce + 1);
      if (rows.length > atOnce) return rows[0]._creationTime;
      for (const row of rows) if (!keeps(row.operation)) await remove(ctx, row._id);
      return null;
    },
    /** Deletes a page of those that don't count anymore, and returns where the next one starts. */
    async sweep(ctx: MutationCtx, id: Id<"connectorConnections">, cursor: string | null) {
      const connection = await getConnection(ctx, id);
      const { page, isDone, continueCursor } = await rowsOf(ctx, id).paginate({ cursor, numItems: 1000 });
      for (const row of page) if (!connection || !counts(connection, row)) await remove(ctx, row._id);
      return isDone ? null : continueCursor;
    },
  };
}

export const permissions = {
  thread: permission(connectionGrants, deleteGrant, (connection, row) => holds(connection, row, false)),
  automation: permission(connectionAutomationTools, deleteAutomationTool, (connection, row) => onList(connection, row, row.destructive)),
  request: permission(connectionAutomationRequests, deleteAutomationRequest, (connection, row) => onList(connection, row, row.destructive)),
};

/**
 * Ends what was allowed and asked for on tools that aren't in `kept`, in the caller's transaction, so nothing comes back with its tool
 * (docs/specs/connectors.md#ending-many-permissions). `row` is the connection before the change. What threads were allowed also ends with a new version.
 */
export async function endPermissions(ctx: MutationCtx, row: Connection, { kept = [], thread = kept, gone = false }: { kept?: string[]; thread?: string[]; gone?: boolean }) {
  let until = 0;
  for (const kind of ["thread", "automation", "request"] as const) {
    const names = kind === "thread" ? thread : kept;
    // An event isn't one of the connection's tools, so it only ends with the connection.
    const newest = await permissions[kind].end(ctx, row._id, (operation) => names.includes(operation) || (!gone && isEventOperation(operation)));
    if (newest === null) continue;
    until = Math.max(until, newest);
    await ctx.scheduler.runAfter(0, internal.integrations.connectors.sweep, { connectionId: row._id, kind, cursor: null });
  }
  if (gone || until === 0) return;
  const ended = (row.writes ?? []).filter((id) => !kept.includes(id));
  await updateConnection(ctx, row._id, { ended: [...(row.ended ?? []).filter(({ operation }) => !ended.includes(operation)), ...ended.map((operation) => ({ operation, until }))] });
}

/** Brings what Composio delivers in step with the project's automations, once the caller's changes are saved (docs/specs/connectors.md#turning-an-event-on-and-off). */
export async function syncEvents(ctx: MutationCtx, projectId: Id<"projects">, renew?: Id<"gatewayAccounts">) {
  await ctx.scheduler.runAfter(0, internal.integrations.events.sync, { projectId, renew });
}

/** Deletes the connection, what threads and automations were allowed on it, its events, and the authorization it had at a gateway. */
export async function removeConnection(ctx: MutationCtx, row: Doc<"connectorConnections">) {
  await deleteConnection(ctx, row._id);
  await endPermissions(ctx, row, { gone: true });
  const isLeft = await purgeChoicesBatch(ctx, row._id);
  if (isLeft || (await firstEventSource(ctx, row._id))) await ctx.scheduler.runAfter(0, internal.integrations.events.purgeConnection, { connectionId: row._id });
  if (row.route) await revoke(ctx, row.route);
}

/** Drops an unused sign-in, and whatever it authorized. */
export async function discardSetup(ctx: MutationCtx, row: Doc<"connectorSetups">) {
  await deleteConnectorSetup(ctx, row._id);
  await revoke(ctx, row);
}
