import { readDelivery } from "@convoy/integrations";
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { jsonError, jsonResponse } from "../lib/http/responses";
import { openCredential, seal } from "./lib/credentials";

/** Where Composio delivers, followed by the gateway account (docs/specs/connectors.md#receiving-an-event). */
export const eventsPath: string = "/api/integrations/composio/events/";

/** Characters. What a service says about one item is a few KB. Stored, a batch of the largest has to fit in one transaction (`purgeEventsBatch`). */
const maxBody = 256 * 1024;

export async function handleConnectionEvent(ctx: ActionCtx, request: Request): Promise<Response> {
  const account = await ctx.runQuery(internal.integrations.events.receiver, { gatewayAccountId: new URL(request.url).pathname.split("/").at(-1)! });
  if (!account) return jsonError("Unknown account", 404);
  // A character is at most 3 bytes.
  if (Number(request.headers.get("content-length")) > 3 * maxBody) return jsonError("Too large", 413);
  const body = await request.text();
  if (body.length > maxBody) return jsonError("Too large", 413);
  const { gatewayAccountId, webhook, binding } = account;
  const { credential, rewrap } = await openCredential(webhook, binding);
  const delivery = await readDelivery(body, request.headers, credential.token, Date.now());
  if (!delivery) return jsonError("Not a signed event", 401);
  // A number can be longer once it was read: 1e20.
  const data = JSON.stringify(delivery.data);
  if (data.length > maxBody) return jsonError("Too large", 413);
  // The encryption key was replaced since. The delivery counts anyway.
  const renewed = rewrap && (await seal(credential, binding).catch(() => null));
  if (renewed) await ctx.runMutation(internal.integrations.events.saveWebhook, { gatewayAccountId, webhook: renewed });
  const known = await ctx.runMutation(internal.integrations.events.accept, { gatewayAccountId, delivery: { ...delivery, data } });
  // Composio repeats what isn't answered with 200 and a body. An event can arrive before Convoy saved its trigger.
  return known ? jsonResponse({ received: true }) : jsonError("Unknown trigger", 404);
}
