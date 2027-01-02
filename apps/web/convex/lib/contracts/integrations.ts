import { parentsOf } from "@convoy/integrations";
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
const eventPrefix = "event:";
/**
 * An event with its exact settings, as an operation: what an admin allows for an automation, next to its tools, and what Composio is asked for once
 * (docs/specs/connectors.md#who-may-use-an-event). A tool's own name never starts like this.
 */
export const eventOperation = ({ event, settings }: { event: string; settings: { name: string; value: SettingValue }[] }) =>
  `${eventPrefix}${event}:${JSON.stringify(settings.map(({ name, value }) => [name, value]))}`;
/** The value of an event's setting. Several texts are one value. */
export const settingValue = v.union(v.string(), v.number(), v.boolean(), v.array(v.string()));
export type SettingValue = Infer<typeof settingValue>;
export const valueText = (value: SettingValue) => (Array.isArray(value) ? value.join(", ") : String(value));
/** What a value of an event's setting is called: its name, with the ID when two have the same one. */
export function choiceName(options: { id: string; name: string }[], value: SettingValue) {
  // A setting that takes a number has its ID as one.
  const name = Array.isArray(value) ? undefined : options.find(({ id }) => id === String(value))?.name;
  return name !== undefined && options.filter((option) => option.name === name).length > 1 ? `${name} (${value})` : name;
}

/** Where the values of a setting are stored. Those of one board's lists are next to those of another board's. */
export function choicesKey({ name, listTool }: { name: string; listTool?: Infer<typeof settingList> }, settings: Record<string, unknown>) {
  const given = parentsOf(listTool).map((setting) => [setting, String(settings[setting] ?? "").trim()]);
  return given.length > 0 ? `${name}:${JSON.stringify(given)}` : name;
}

/** Why an automation doesn't start on its event: no admin allowed it, the connection is gone, or it was limited to something else since. */
export const eventBlock = v.union(v.literal("waiting"), v.literal("gone"), v.literal("resource"));
export type EventBlock = Infer<typeof eventBlock>;
export const isEventOperation = (operation: string) => operation.startsWith(eventPrefix);
export function readEventOperation(operation: string): { event: string; settings: Record<string, SettingValue> } {
  const [event] = operation.slice(eventPrefix.length).split(":", 1);
  return { event, settings: Object.fromEntries(JSON.parse(operation.slice(eventPrefix.length + event.length + 1))) };
}

/** What a changing tool does when an agent calls it (docs/specs/connectors.md#ask-run-or-refuse). */
export const toolPermission = v.union(v.literal("ask"), v.literal("always"));
export type ToolPermission = Infer<typeof toolPermission>;

/** The service's own tool that lists what a setting can be (docs/specs/connectors.md#the-values-of-a-setting). */
export const settingList = v.object({
  tool: v.string(), inputs: v.array(v.object({ name: v.string(), value: v.optional(v.union(v.string(), v.number())), setting: v.optional(v.string()) })),
});
/** One value to fill in for an event, and one event, as a gateway's catalog describes them (docs/specs/connectors.md#events). */
export const eventSetting = v.object({
  name: v.string(), label: v.string(), description: v.string(), required: v.boolean(),
  kind: v.union(v.literal("text"), v.literal("number"), v.literal("integer"), v.literal("boolean"), v.literal("choice")),
  // It takes several of them.
  many: v.optional(v.literal(true)),
  options: v.array(v.string()), default: v.union(v.string(), v.null()), listed: v.boolean(),
  // A setting without it takes a typed ID, also in a catalog stored before OS-3476.
  listTool: v.optional(settingList),
  takesLink: v.optional(v.literal(true)),
});
/** One thing that an event says, by its path in the data (docs/specs/automations.md#the-fields-of-an-event). */
export const eventField = v.object({
  path: v.string(), label: v.string(),
  kind: v.union(
    v.literal("text"), v.literal("name"), v.literal("list"), v.literal("number"), v.literal("boolean"), v.literal("choice"), v.literal("id"), v.literal("link"), v.literal("time")
  ),
  options: v.array(v.string()), listed: v.boolean(), named: v.optional(v.literal(true)),
});
export type EventField = Infer<typeof eventField>;
/** The shared names that its data can fill. Absent in a catalog stored before OS-3475, which is read again after a day. */
const eventShared = v.optional(v.array(v.union(v.literal("title"), v.literal("description"), v.literal("link"), v.literal("author"), v.literal("number"))));
/** The event of a connection, as far as its variables need it. */
export const variableSource = v.object({ provider: v.string(), event: v.string(), fields: v.array(eventField), shared: eventShared });
export type VariableSource = Infer<typeof variableSource>;
export const catalogEvent = v.object({ slug: v.string(), name: v.string(), description: v.string(), version: v.string(), timer: v.boolean(), settings: v.array(eventSetting), fields: v.array(eventField), shared: eventShared });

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
