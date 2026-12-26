import { v, type Infer } from "convex/values";

export const credentialKind = v.union(v.literal("oauth"), v.literal("apiKey"));
export const sealedCredential = v.object({ keyId: v.string(), iv: v.bytes(), ciphertext: v.bytes() });
export type SealedCredential = Infer<typeof sealedCredential>;

/** An ID and display name another service gave us: an account, a workspace or a team. */
export const namedResource = v.object({ id: v.string(), name: v.string() });

/** What a Linear sign-in turned out to reach. */
export const linearWorkspace = v.object({ identity: namedResource, teams: v.array(namedResource) });

/** Whether gateway calls reach the service or the local fixture. */
export const gatewayMode = v.union(v.literal("live"), v.literal("fixture"));

/** The gateway account and upstream authorization a connection is bound to for life (docs/adr/0024-connection-routes.md). */
export const connectionRoute = v.object({ gatewayAccountId: v.id("gatewayAccounts"), accountId: v.string(), userId: v.string() });

// Schema-mirror validators shared by every integration provider (docs/adr/0013-one-folder-per-integration-provider.md).

/** One value until a second provider ships; every row carries it from first insert. */
export const integrationProviderValidator = v.literal("github");
export type IntegrationProvider = Infer<typeof integrationProviderValidator>;

export const integrationSetupStatusValidator = v.union(v.literal("pending"), v.literal("claimed"), v.literal("authorized"));
