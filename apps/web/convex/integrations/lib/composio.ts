import { composio, composioFixture } from "@convoy/integrations";
import { ConvexError, type Infer } from "convex/values";
import { env } from "../../_generated/server";
import type { Doc } from "../../_generated/dataModel";
import type { gatewayMode, SealedCredential } from "../../lib/contracts/integrations";
import { errors } from "../errors";
import { openCredential } from "./credentials";

/** Development fixtures run only where a deployment names itself (docs/specs/connectors.md#price-and-data-handling). */
export function fixturesEnabled() {
  return (
    (env.CONNECTOR_ENV === "dev" || env.CONNECTOR_ENV === "test") &&
    !!env.REFERENCE_CONNECTOR_URL &&
    env.REFERENCE_CONNECTOR_URL === env.CONVEX_CLOUD_URL
  );
}

/** Null keeps every gateway call off (docs/specs/connectors.md#price-and-data-handling). */
export function composioMode(): Infer<typeof gatewayMode> | null {
  if (env.COMPOSIO_MODE === "live") return "live";
  return env.COMPOSIO_MODE === "fixture" && fixturesEnabled() ? "fixture" : null;
}

export function composioClient(key: string) {
  const mode = composioMode();
  if (!mode) throw new ConvexError(errors.gatewayOff);
  return mode === "fixture" ? composio(key, composioFixture) : composio(key);
}

export function gatewayBinding(account: Pick<Doc<"gatewayAccounts">, "_id" | "organizationId">) {
  return `composio:${account.organizationId}:${account._id}`;
}

export async function openComposio(sealed: SealedCredential, binding: string) {
  return composioClient((await openCredential(sealed, binding)).credential.token);
}
