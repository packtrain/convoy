import { validate } from "convex-helpers/validators";
import { v } from "convex/values";
import type { Id } from "../../_generated/dataModel";
import { env } from "../../_generated/server";
import {
  attributionTokenPayloadValidator,
  toAttribution,
  type Attribution,
  type AttributionTokenPayload,
} from "../contracts/attribution";

/**
 * Signed attribution tokens (docs/specs/agent-attribution.md#the-signed-cli-thread-context): a CLI thread
 * context, or the MCP endpoint's own `mcpClient` one. `<base64url JSON>.<base64url HMAC-SHA256>`; signed, not encrypted; no lifetime.
 */

/** Carries the signed CLI thread context on MCP calls from a thread (docs/specs/agent-attribution.md#how-a-write-carries-it). */
export const THREAD_CONTEXT_HEADER = "X-Convoy-Thread-Context";

/** opencode's stand-in for the header: a tool argument the endpoint takes out before the tool runs. */
export const THREAD_CONTEXT_ARGUMENT = "_convoyThreadContext";

/** Removes the context argument from a `tools/call` body and returns it. */
export function takeThreadContextArgument(body: unknown): string | undefined {
  const args = (body as { params?: { arguments?: unknown } } | null)?.params?.arguments;
  if (typeof args !== "object" || args === null) return undefined;
  const record = args as Record<string, unknown>;
  const context = record[THREAD_CONTEXT_ARGUMENT];
  delete record[THREAD_CONTEXT_ARGUMENT];
  return typeof context === "string" ? context : undefined;
}

/** Spread into a mutation's args: the CLI thread context a `convoy` command passes (docs/specs/agent-attribution.md#how-a-write-carries-it). */
export const attributionTokenArgs = { attributionToken: v.optional(v.string()) };

function secret(): string | undefined {
  return env.THREAD_CONTEXT_SECRET?.trim() || undefined;
}

/** False when the backend has no secret: attribution is off and nothing is minted. */
export function isThreadContextEnabled(): boolean {
  return secret() !== undefined;
}

function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));
}

function hmacKey(key: string): Promise<CryptoKey> {
  const material = new TextEncoder().encode(`convoy-thread-context:${key}`);
  return crypto.subtle.importKey("raw", material, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

/** Null when the backend has no secret: attribution is off. */
export async function signThreadContext(payload: AttributionTokenPayload): Promise<string | null> {
  const key = secret();
  if (!key) return null;
  const body = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(key), new TextEncoder().encode(body)));
  return `${body}.${toBase64Url(signature)}`;
}

/** The attribution a token proves for `userId`, or undefined. Never throws: a bad token never fails a write. */
export async function verifyThreadContext(
  token: string | undefined,
  userId: Id<"users">,
): Promise<Attribution | undefined> {
  const key = secret();
  if (!key || !token) return undefined;
  try {
    const [body, signature, extra] = token.trim().split(".");
    if (!body || !signature || extra !== undefined) return undefined;
    const valid = await crypto.subtle.verify("HMAC", await hmacKey(key), fromBase64Url(signature), new TextEncoder().encode(body));
    if (!valid) return undefined;
    const payload: unknown = JSON.parse(new TextDecoder().decode(fromBase64Url(body)));
    // A token minted before a shape change must not fail the insert.
    if (!validate(attributionTokenPayloadValidator, payload)) return undefined;
    return payload.userId === userId ? toAttribution(payload) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The `attributionToken` an MCP request passes to its tools: the first candidate (header, then argument) that is
 * a CLI thread context valid for the key's member, else an `mcpClient` one signed here (docs/specs/agent-attribution.md#how-a-write-carries-it).
 */
export async function resolveMcpAttributionToken(candidates: Array<string | null | undefined>, userId: Id<"users">): Promise<string | undefined> {
  for (const candidate of candidates) {
    const context = candidate?.trim();
    if (context && (await verifyThreadContext(context, userId))?.kind === "thread") return context;
  }
  return (await signThreadContext({ kind: "mcpClient", userId, issuedAt: Date.now() })) ?? undefined;
}
