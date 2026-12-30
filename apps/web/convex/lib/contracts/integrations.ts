import { v, type Infer } from "convex/values";

export const credentialKind = v.union(v.literal("oauth"), v.literal("apiKey"));
export const sealedCredential = v.object({ keyId: v.string(), iv: v.bytes(), ciphertext: v.bytes() });
export type SealedCredential = Infer<typeof sealedCredential>;

/** An ID and display name another service gave us: an account, a workspace or a team. */
export const namedResource = v.object({ id: v.string(), name: v.string() });

/** One service a gateway can connect, as its catalog describes it (docs/specs/connectors.md#the-catalog). */
export const catalogService = v.object({
  slug: v.string(), name: v.string(), description: v.string(), category: v.string(), keywords: v.string(), signIn: v.boolean(),
});

/** A connection to a whole account, whose tools come from the gateway's catalog. Without it, the reads are Convoy's own. */
export const serviceAccess = v.object({
  name: v.string(),
  /** The tools' version. Only an admin moves it (docs/specs/connectors.md#tool-versions). */
  version: v.string(),
  /** The scopes of a sign-in that was limited to reading. Empty otherwise. */
  scopes: v.array(v.string()),
  /** False when the sign-in could also change data. */
  readOnly: v.boolean(),
  /** Set when Convoy asked only for reading but the gateway added more, so the sign-in isn't for changing data. */
  limited: v.optional(v.literal(true)),
});
/** A changing tool that runs without asking. `destructive`: it was allowed knowing that it can delete or overwrite something. */
export const alwaysAllowed = v.object({ operation: v.string(), destructive: v.boolean() });
/** Whether that still covers the tool as it is marked now. One that became destructive since asks again. */
export const coversTool = (allowed: Infer<typeof alwaysAllowed>, operation: string, destructive: boolean) =>
  allowed.operation === operation && (allowed.destructive || !destructive);
/** One changing tool that an admin picks for an automation, as it was shown. */
export const chosenTool = v.object({ connectionId: v.id("connectorConnections"), operation: v.string(), name: v.string(), destructive: v.boolean() });
export type ChosenTool = Infer<typeof chosenTool>;
/** What a changing tool does when an agent calls it (docs/specs/connectors.md#ask-run-or-refuse). */
export const toolPermission = v.union(v.literal("ask"), v.literal("always"));
export type ToolPermission = Infer<typeof toolPermission>;

/** What such a connection grants, in place of a team or a project. */
export const wholeAccount = { id: "account", name: "Whole account" };

/** What a sign-in turned out to reach: the external account, and what in it can be granted. */
export const serviceWorkspace = v.object({ identity: namedResource, resources: v.array(namedResource) });

/** What one gateway call came to. `uncertain` may have run, so nothing repeats it. */
export const callOutcome = v.union(v.literal("success"), v.literal("denied"), v.literal("provider"), v.literal("credential"), v.literal("uncertain"));

/** `used`: it was handed to the gateway once, whatever came back (docs/specs/connectors.md#approvals). */
export const approvalStatus = v.union(v.literal("pending"), v.literal("approved"), v.literal("declined"), v.literal("used"));
/** The tool as it was shown. `unset` are the inputs the agent left out, with the default that then applies. */
export const approvalTool = v.object({
  name: v.string(), description: v.string(), destructive: v.boolean(),
  unset: v.array(v.object({ name: v.string(), default: v.union(v.string(), v.null()) })),
});

/** Whether gateway calls reach the service or the local fixture. */
export const gatewayMode = v.union(v.literal("live"), v.literal("fixture"));

/** The gateway account and upstream authorization a connection is bound to for life (docs/adr/0024-connection-routes.md). A service without sign-in has no `accountId`. */
export const connectionRoute = v.object({ gatewayAccountId: v.id("gatewayAccounts"), accountId: v.optional(v.string()), userId: v.string() });

// Schema-mirror validators shared by every integration provider (docs/adr/0013-one-folder-per-integration-provider.md).

/** One value until a second provider ships; every row carries it from first insert. */
export const integrationProviderValidator = v.literal("github");
export type IntegrationProvider = Infer<typeof integrationProviderValidator>;

export const integrationSetupStatusValidator = v.union(v.literal("pending"), v.literal("claimed"), v.literal("authorized"));
