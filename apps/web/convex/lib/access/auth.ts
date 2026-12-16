import { ConvexError } from "convex/values";
import type { UserIdentity } from "convex/server";
import { getAuthUserId } from "@convex-dev/auth/server";
import { getApiKeyById, findApiKeyByHash } from "../../apiKeys/lib/apiKeysRepo";
import type { WorkerKeyStatus } from "../../apiKeys/lib/validators";
import { env, type MutationCtx, type QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { hashApiKey, isApiKeyExpired } from "./apiKeys";
import { getUserByTokenIdentifier } from "../../users/lib/usersRepo";
import { normalizeEmail } from "../shared/strings";
import type { ApiKeyScope, AuthenticatedAccess, TeamWorker } from "./permissions";

export function normalizeApiKeyScope(
  apiKey: Pick<Doc<"apiKeys">, "scope">
): ApiKeyScope {
  if (!apiKey.scope) {
    return { kind: "unscoped" };
  }

  return {
    kind: "organization",
    organizationId: apiKey.scope.organizationId,
    projectIds: [...new Set(apiKey.scope.projectIds)],
  };
}

/** New Convex Auth accounts need AUTH_MODE=convex on the deployment; tokens dispatch on issuer alone. */
export function isConvexAuthDeployment(): boolean {
  return env.AUTH_MODE === "convex";
}

/** Convex Auth sign-up without a mailbox check (docs/specs/auth-adapters.md#email-verification). */
export function isEmailVerificationOff(): boolean {
  return env.AUTH_EMAIL_VERIFICATION === "off";
}

/** Convex Auth tokens are issued by the `auth` component of this deployment. */
export function isConvexAuthIdentity(identity: UserIdentity): boolean {
  return identity.issuer === `${env.CONVEX_CLOUD_URL}/components/auth`;
}

/**
 * The user behind a verified JWT. Dispatches on the issuer: a Convex Auth token
 * names a session, any other issuer's token is matched by `tokenIdentifier`.
 */
export async function resolveIdentityUser(
  ctx: QueryCtx | MutationCtx,
  identity: UserIdentity
): Promise<Doc<"users"> | null> {
  if (isConvexAuthIdentity(identity)) {
    const userId = await getAuthUserId(ctx);
    return userId ? await ctx.db.get("users", userId) : null;
  }
  return getUserByTokenIdentifier(ctx, identity.tokenIdentifier);
}

/** The JWT caller's normalized address. A Convex Auth token carries none, so it comes from `users.email`. */
export async function getIdentityEmail(ctx: QueryCtx | MutationCtx): Promise<string | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;
  const email = isConvexAuthIdentity(identity) ? (await resolveIdentityUser(ctx, identity))?.email : identity.email;
  return email ? normalizeEmail(email) : null;
}

/** `bridge`: the agent bridge's own calls, the only ones a team worker key may make (cli-team-environments.md#spaces). */
export type AccessOptions = { bridge?: boolean };
export const BRIDGE: AccessOptions = { bridge: true };

export async function getAuthenticatedAccess(
  ctx: MutationCtx | QueryCtx,
  apiKey?: string,
  options?: AccessOptions
): Promise<{ user: Doc<"users">; principal: AuthenticatedAccess }> {
  const access = await getOptionalAuthenticatedAccess(ctx, apiKey, options);
  if (!access) {
    // User-facing (ConvexError): same message as domain catalogs'
    // NOT_AUTHENTICATED, which this shared module must not import.
    throw new ConvexError("Not authenticated");
  }
  return access;
}

export async function getOptionalAuthenticatedAccess(
  ctx: QueryCtx | MutationCtx,
  apiKey?: string,
  options?: AccessOptions
): Promise<{ user: Doc<"users">; principal: AuthenticatedAccess } | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (identity) {
    const user = await resolveIdentityUser(ctx, identity);
    if (!user) {
      return null;
    }
    return {
      user,
      principal: { userId: user._id, apiKeyScope: null },
    };
  }

  if (apiKey) {
    const keyHash = await hashApiKey(apiKey);
    const apiKeyDoc = await ctx.db
      .query("apiKeys")
      .withIndex("by_keyHash", (q) => q.eq("keyHash", keyHash))
      .unique();

    // A team environment's key has no owner and acts as no user (cli-team-environments.md#identities).
    if (!isOwnedApiKey(apiKeyDoc)) return null;
    const checked = await checkApiKey(ctx, apiKeyDoc);
    if (!checked.valid || (checked.teamWorker && !options?.bridge)) return null;

    const user = await ctx.db.get("users", apiKeyDoc.userId);
    if (!user) {
      return null;
    }

    return {
      user,
      principal: {
        userId: user._id,
        apiKeyScope: normalizeApiKeyScope(apiKeyDoc),
        ...(checked.teamWorker && { teamWorker: checked.teamWorker }),
      },
    };
  }

  return null;
}

/**
 * Get the authenticated user from the context.
 * Supports JWTs (Clerk or Convex Auth) and API keys.
 *
 * @param ctx - The Convex context
 * @param apiKey - Optional API key (for HTTP/MCP access)
 * @returns The authenticated user document
 * @throws Error if not authenticated
 */
export async function getAuthenticatedUser(
  ctx: MutationCtx | QueryCtx,
  apiKey?: string
): Promise<Doc<"users">> {
  const access = await getAuthenticatedAccess(ctx, apiKey);
  return access.user;
}

/**
 * Get the authenticated user from the context, or null if not authenticated.
 * Supports JWTs (Clerk or Convex Auth) and API keys.
 *
 * Priority:
 * 1. JWT (ctx.auth.getUserIdentity())
 * 2. API key (if provided and valid)
 *
 * @param ctx - The Convex context
 * @param apiKey - Optional API key (for HTTP/MCP access)
 * @returns The user document, or null if not authenticated
 */
export async function getOptionalAuthenticatedUser(
  ctx: QueryCtx | MutationCtx,
  apiKey?: string
): Promise<Doc<"users"> | null> {
  const access = await getOptionalAuthenticatedAccess(ctx, apiKey);
  return access?.user ?? null;
}

/** Resolve the supplied key once, retaining JWT-owner checks when both are present. */
export async function getAuthenticatedApiKey(ctx: QueryCtx | MutationCtx, apiKey: string) {
  const key = await findApiKeyByHash(ctx, await hashApiKey(apiKey));
  // A team worker key mints and reuses nothing.
  const checked = isOwnedApiKey(key) ? await checkApiKey(ctx, key) : null;
  if (!isOwnedApiKey(key) || !checked?.valid || checked.teamWorker) throw new ConvexError("Not authenticated");
  const user = await ctx.db.get("users", key.userId);
  if (!user) throw new ConvexError("Not authenticated");
  if (await ctx.auth.getUserIdentity()) {
    const jwt = await getAuthenticatedAccess(ctx);
    if (jwt.user._id !== key.userId) throw new ConvexError("Not authenticated");
  }
  return { key, principal: { userId: key.userId, apiKeyScope: normalizeApiKeyScope(key) } };
}

/** A key a user owns; a team environment's key has none and authenticates as nobody. */
export type OwnedApiKey = Doc<"apiKeys"> & { userId: Id<"users"> };

export function isOwnedApiKey(key: Doc<"apiKeys"> | null): key is OwnedApiKey {
  return key?.userId !== undefined;
}

/** A manual key, or an environment key minting its isolated projects' workers (cli-user-environments.md). */
export function isWorkerSourceKey(key: Doc<"apiKeys">): boolean {
  return (key.kind === undefined || key.kind === "environment") && key.sourceKeyId === undefined;
}

/** Shared validity projection for authentication and API Keys; see permissions-system.md. */
export function getWorkerKeyStatus(
  key: Doc<"apiKeys">,
  source: Doc<"apiKeys"> | null | undefined,
  now = Date.now(),
): WorkerKeyStatus {
  if (isApiKeyExpired(key, now)) return "expired";
  if (!key.userId || !key.sourceKeyId || !key.scope || key.scope.projectIds.length !== 1) return "invalid";
  if (!source) return "source-deleted";
  // A team environment's machine key has no owner and mints its members' workers (cli-team-environments.md).
  const sourceOwnerMatches = source.userId === undefined ? source.kind === "environment" : source.userId === key.userId;
  if (!isWorkerSourceKey(source) || !sourceOwnerMatches) return "invalid";
  if (isApiKeyExpired(source, now)) return "source-expired";
  if (source.scope && (source.scope.organizationId !== key.scope.organizationId ||
      (source.scope.projectIds.length > 0 && !source.scope.projectIds.includes(key.scope.projectIds[0])))) return "source-scope";
  return "active";
}

export async function isApiKeyValid(ctx: QueryCtx | MutationCtx, key: Doc<"apiKeys"> | null): Promise<boolean> {
  return (await checkApiKey(ctx, key)).valid;
}

/** Validity, and whether a team environment's ownerless machine key minted it; one read of a worker's source, as before. */
export async function checkApiKey(ctx: QueryCtx | MutationCtx, key: Doc<"apiKeys"> | null): Promise<{ valid: boolean; teamWorker?: TeamWorker }> {
  if (!key || isApiKeyExpired(key)) return { valid: false };
  if (key.kind !== "project-worker") return { valid: key.sourceKeyId === undefined };
  const source = key.sourceKeyId ? await getApiKeyById(ctx, key.sourceKeyId) : null;
  if (getWorkerKeyStatus(key, source) !== "active") return { valid: false };
  return source && source.userId === undefined ? { valid: true, teamWorker: { apiKeyId: key._id, sourceKeyId: source._id } } : { valid: true };
}
