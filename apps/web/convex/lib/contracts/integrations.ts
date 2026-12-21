import { v, type Infer } from "convex/values";

export const credentialKind = v.union(v.literal("oauth"), v.literal("apiKey"));
export const sealedCredential = v.object({ keyId: v.string(), iv: v.bytes(), ciphertext: v.bytes() });
export type SealedCredential = Infer<typeof sealedCredential>;

// Schema-mirror validators shared by every integration provider (docs/adr/0013-one-folder-per-integration-provider.md).

/** One value until a second provider ships; every row carries it from first insert. */
export const integrationProviderValidator = v.literal("github");
export type IntegrationProvider = Infer<typeof integrationProviderValidator>;

export const integrationSetupStatusValidator = v.union(v.literal("pending"), v.literal("claimed"), v.literal("authorized"));
