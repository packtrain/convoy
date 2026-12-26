import { v, type Infer } from "convex/values";

export const credentialKind = v.union(v.literal("oauth"), v.literal("apiKey"));
export const sealedCredential = v.object({ keyId: v.string(), iv: v.bytes(), ciphertext: v.bytes() });
export type SealedCredential = Infer<typeof sealedCredential>;

/** An ID and display name another service gave us: an account, a workspace or a team. */
export const namedResource = v.object({ id: v.string(), name: v.string() });

/** A service in the catalog that a project connects through a gateway account (docs/specs/connectors.md#the-catalog). */
export const gatewayServiceId = v.union(v.literal("linear"), v.literal("sentry"));

/** What a sign-in turned out to reach: the external account, and what in it can be granted. */
export const serviceWorkspace = v.object({ identity: namedResource, resources: v.array(namedResource) });

/** Whether gateway calls reach the service or the local fixture. */
export const gatewayMode = v.union(v.literal("live"), v.literal("fixture"));

/** The gateway account and upstream authorization a connection is bound to for life (docs/adr/0024-connection-routes.md). */
export const connectionRoute = v.object({ gatewayAccountId: v.id("gatewayAccounts"), accountId: v.string(), userId: v.string() });

// Schema-mirror validators shared by every integration provider (docs/adr/0013-one-folder-per-integration-provider.md).

/** One value until a second provider ships; every row carries it from first insert. */
export const integrationProviderValidator = v.literal("github");
export type IntegrationProvider = Infer<typeof integrationProviderValidator>;

export const integrationSetupStatusValidator = v.union(v.literal("pending"), v.literal("claimed"), v.literal("authorized"));
