import { composio, composioFixture, GatewayError, type CatalogTool, type GatewayFailure } from "@convoy/integrations";
import { ConvexError, type Infer } from "convex/values";
import { z } from "zod";
import { internal } from "../../_generated/api";
import { env, type ActionCtx } from "../../_generated/server";
import type { Doc } from "../../_generated/dataModel";
import type { gatewayMode, SealedCredential } from "../../lib/contracts/integrations";
import { errors } from "../errors";
import { openCredential } from "./credentials";
import type { GatewayKey } from "./validators";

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
export type ComposioClient = ReturnType<typeof composioClient>;

export function gatewayBinding(account: Pick<Doc<"gatewayAccounts">, "_id" | "organizationId">) {
  return `composio:${account.organizationId}:${account._id}`;
}

/** What the secret of the account's events is sealed with. */
export const webhookBinding = (account: Pick<Doc<"gatewayAccounts">, "_id" | "organizationId">) => `composio-webhook:${account.organizationId}:${account._id}`;

export async function openComposio(sealed: SealedCredential, binding: string) {
  return composioClient((await openCredential(sealed, binding)).credential.token);
}

/** For an account whose health was checked: a disconnected one has no key. */
export function toGatewayKey(account: Doc<"gatewayAccounts">): GatewayKey {
  return { gatewayAccountId: account._id, sealed: account.sealed!, binding: gatewayBinding(account), keyVersion: account.keyVersion };
}

/** What a failed call means for the caller, and for the audit. */
export const gatewayFailures = {
  credential: { outcome: "credential", error: errors.expired },
  rejected: { outcome: "provider", error: errors.refused },
  uncertain: { outcome: "uncertain", error: errors.uncertain },
  unmarked: { outcome: "denied", error: errors.unmarked },
  paid: { outcome: "denied", error: errors.paid },
  gone: { outcome: "denied", error: errors.gone },
  unchecked: { outcome: "provider", error: errors.unchecked },
  large: { outcome: "provider", error: errors.large },
} as const satisfies Record<GatewayFailure, { outcome: string; error: string }>;

/** Asks the gateway for an admin or an agent. A refused key also stops the account, as it does for a read. */
export async function withComposio<Result>(ctx: ActionCtx, key: GatewayKey, ask: (client: ComposioClient) => Promise<Result>) {
  try {
    return await ask(await openComposio(key.sealed, key.binding));
  } catch (error) {
    if (!(error instanceof GatewayError)) throw error;
    const { gatewayAccountId, keyVersion } = key;
    if (error.reason === "credential") await ctx.runMutation(internal.integrations.setups.rejectKey, { gatewayAccountId, keyVersion });
    // Asking has no effect, so an unknown outcome is only a missing answer.
    throw new ConvexError(error.reason === "uncertain" ? errors.gatewayUnreachable : gatewayFailures[error.reason].error);
  }
}

/** The most characters of a tool's answer an agent gets. */
const longest = 60_000;

type ToolAnswer = { outcome: "success"; found: { result: string; note: string | null } } | { outcome: "provider"; error: string };

/** What a tool from the catalog answered, for the agent and for the audit. */
export function toToolResult(answer: Awaited<ReturnType<ComposioClient["run"]>>): ToolAnswer {
  if ("error" in answer) {
    const { error } = answer;
    const said = (typeof error === "string" ? error : JSON.stringify(error ?? null)).slice(0, 500);
    return { outcome: "provider", error: `The service answered: ${said}` };
  }
  const result = JSON.stringify(answer.data ?? null);
  const note = `Cut to the first ${longest} of ${result.length} characters. Ask for less, for example with a smaller page or a narrower search.`;
  return { outcome: "success", found: result.length > longest ? { result: result.slice(0, longest), note } : { result, note: null } };
}

/** What is wrong with the input, for the agent to correct. Null when the tool's own schema accepts it. */
export function inputProblem({ input: schema }: Pick<CatalogTool, "input">, input: Record<string, unknown>): string | null {
  const { properties, additionalProperties } = schema;
  if (typeof properties === "object" && properties && !additionalProperties) {
    const unknown = Object.keys(input).filter((name) => !Object.hasOwn(properties, name));
    if (unknown.length > 0) return `Unknown input: ${unknown.join(", ")}. This tool takes: ${Object.keys(properties).join(", ") || "nothing"}`;
  }
  let shape;
  try {
    shape = z.fromJSONSchema(schema);
  } catch {
    // About 1 schema in 1,000 uses something zod can't express. The service checks those itself.
    return null;
  }
  const checked = shape.safeParse(input);
  return checked.success ? null : z.prettifyError(checked.error);
}
