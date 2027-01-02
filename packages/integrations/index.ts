export type OAuth = { kind: "oauth"; token: string; refreshToken: string; expiresAt: number };
export type Credential = OAuth | { kind: "apiKey"; token: string };
export type Resource = { id: string; name: string };
type Awaitable<Value> = Value | Promise<Value>;

export interface Action<Input, Output> {
  description: string;
  parse(value: unknown): Input;
  run(credential: Credential, resourceId: string, input: Input): Awaitable<Output>;
}

export interface EventSource<Data> {
  verifyAndNormalize(
    body: string,
    signature: ArrayBuffer,
    key: CryptoKey
  ): Promise<{
    id: string;
    resourceId: string;
    data: Data;
  } | null>;
}

export interface Connector {
  id: string;
  actions: Record<string, Action<unknown, unknown>>;
  events: Record<string, EventSource<unknown>>;
  discover(credential: Credential): Awaitable<readonly Resource[]>;
  refresh?(credential: OAuth, now: number): Awaitable<OAuth>;
  revoke?(credential: Credential): Awaitable<void>;
}

export function registry<Provider extends Pick<Connector, "id">>(
  providers: readonly Provider[]
): ReadonlyMap<string, Provider> {
  const entries = new Map<string, Provider>();
  for (const provider of providers) {
    if (entries.has(provider.id)) throw new Error("Duplicate provider");
    entries.set(provider.id, provider);
  }
  return entries;
}

export async function execute<Input, Output>(
  provider: Connector,
  action: Action<Input, Output>,
  request: {
    credential: Credential;
    resourceId: string;
    now: number;
    input?: unknown;
    save: (next: OAuth) => Awaitable<void>;
  }
) {
  const input = action.parse(request.input);
  let { credential } = request;
  if (credential.kind === "oauth" && credential.expiresAt <= request.now) {
    if (!provider.refresh) throw new Error("Reconnect required");
    credential = await provider.refresh(credential, request.now);
    await request.save(credential);
  }
  return action.run(credential, request.resourceId, input);
}

const sites = [
  { id: "north", name: "North" },
  { id: "south", name: "South" },
];

function issue(kind: Credential["kind"], expiresAt = 0): Credential {
  const token = crypto.randomUUID();
  return kind === "apiKey" ? { kind, token } : { kind, token, refreshToken: crypto.randomUUID(), expiresAt };
}

export function referenceAccount(active?: Credential) {
  function discover(credential: Credential) {
    if (!active || credential.token !== active.token) throw new Error("Unavailable");
    const allowed = active.kind === "oauth" ? sites : sites.filter((site) => site.id === "south");
    return allowed.map((site) => ({ ...site }));
  }
  return {
    id: "reference",
    connect(kind: Credential["kind"]) {
      active = issue(kind);
      return active;
    },
    discover,
    revoke(credential: Credential) {
      discover(credential);
      active = undefined;
    },
    refresh(credential: OAuth, now: number): OAuth {
      if (active?.kind !== "oauth" || credential.refreshToken !== active.refreshToken)
        throw new Error("Reconnect required");
      active = {
        kind: "oauth",
        token: crypto.randomUUID(),
        refreshToken: crypto.randomUUID(),
        expiresAt: now + 3600000,
      };
      return active;
    },
    actions: {
      read: {
        description: "Read the fixture count for one granted site.",
        parse(value: unknown) {
          if (value !== undefined) throw new Error("No parameters expected");
        },
        run(credential: Credential, resourceId: string) {
          if (!discover(credential).some((site) => site.id === resourceId)) throw new Error("Unavailable");
          return { resourceId, count: resourceId === "north" ? 12 : 7 };
        },
      },
    },
    events: {
      changed: {
        async verifyAndNormalize(body: string, signature: ArrayBuffer, key: CryptoKey) {
          if (!(await crypto.subtle.verify("HMAC", key, signature, new TextEncoder().encode(body)))) return null;
          try {
            const { id, site, count } = JSON.parse(body);
            if (
              typeof id !== "string" ||
              !id ||
              !sites.some((item) => item.id === site) ||
              !Number.isSafeInteger(count)
            )
              return null;
            return { id, resourceId: String(site), data: { count: Number(count) } };
          } catch {
            return null;
          }
        },
      },
    },
  } satisfies Connector & { connect: typeof issue };
}

export function referenceFixture(mode: "native" | "tools" | "hybrid", active?: Credential) {
  const account = referenceAccount(active);
  const actions: Record<string, typeof account.actions.read> = mode === "native" ? {} : account.actions;
  const events: Record<string, typeof account.events.changed> = mode === "hybrid" ? account.events : {};
  return {
    ...account,
    id: mode === "hybrid" ? account.id : `reference-${mode}`,
    readSite: account.actions.read,
    actions,
    events,
  } satisfies Connector & { readSite: typeof account.actions.read };
}

export * from "./composio.ts";
export { isReadScope, toolEffect, type CatalogService, type CatalogTool, type SignInPlan, type ToolEffect } from "./catalog.ts";
export { checkSettings, eventChoice, eventItem, eventItemKey, eventLines, eventParts, eventPrices, eventTitle, exactNumber, fieldValues, idInLink, isIdName, rawData, readData, readDelivery, readsOutsiders, takesLink, toCatalogEvent, type CatalogEvent, type Delivery, type EventField, type EventSetting, type EventSettings } from "./events.ts";
export { belongsTo, parentsOf, type SettingList } from "./event-choices.ts";
export { GatewayError, type GatewayFailure } from "./gateway.ts";
export { composioFixture } from "./composio-fixture.ts";
