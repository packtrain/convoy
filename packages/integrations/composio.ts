import {
  addedScopes,
  offeredTools,
  planSignIn,
  strings,
  toCatalogService,
  toCatalogTool,
  worst,
  type CatalogService,
  type CatalogTool,
  type SignInPlan,
} from "./catalog.ts";
import { findList, listsIds, parentsOf, readRows, type SettingList } from "./event-choices.ts";
import { delivered, eventChoice, exactNumber, inner, isIdName, readExact, toCatalogEvent, toSchema, typeOf, type CatalogEvent, type EventSetting, type EventSettings } from "./events.ts";
import {
  fields,
  GatewayError,
  invalid,
  list,
  optional,
  parsed,
  text,
  type Fields,
  type GatewayBinding,
  type GatewayFailure,
  type GatewayOperation,
  type GatewayService,
  type GatewayTool,
  type Workspace,
} from "./gateway.ts";
import type { Resource } from "./index.ts";
import { linear, type LinearIssue, type LinearIssueSummary } from "./linear.ts";
import { sentry, type SentryIssue } from "./sentry.ts";

// Composio's v3.1 API: accounts, sign-ins and the reviewed reads. See docs/specs/connectors.md#composio.

const API = "https://backend.composio.dev/api/v3.1";
const TIMEOUT_MS = 30_000;
const longestReason = 300;
/** For one page of a list. */
const MAX_ANSWER = 16_000_000;
/** For what a tool answers. Agents get far less of it. */
const MAX_RESULT = 2_000_000;

/** What an operation answers. */
export type GatewayIssue = LinearIssue | SentryIssue;
export type GatewayIssues = LinearIssueSummary[] | SentryIssue[];
export type GatewayResult = { issue: GatewayIssue } | { issues: GatewayIssues };

/** The services with reads written for them, each held to one resource. Everything else comes from Composio's catalog. */
export const gatewayServices = { linear, sentry } as const satisfies Record<string, GatewayService<GatewayResult>>;
export type GatewayServices = typeof gatewayServices;
export type GatewayServiceId = keyof GatewayServices;

export function gatewayService(id: string): GatewayService<GatewayResult> | null {
  return Object.hasOwn(gatewayServices, id) ? gatewayServices[id as GatewayServiceId] : null;
}

export function gatewayOperation(service: GatewayService<GatewayResult>, id: string): GatewayOperation<GatewayResult> | null {
  return Object.hasOwn(service.operations, id) ? service.operations[id] : null;
}

/** A sign-in to one toolkit. Null scopes leave the choice to Composio. */
export type SignIn = { toolkit: string; scopes: readonly string[] | null };

/** Composio lists scopes in any order. Anything but exactly the ones asked for is a different grant. */
function exactScopes(scopes: readonly string[] | null, found: unknown): boolean {
  return !scopes || (Array.isArray(found) && found.length === scopes.length && scopes.every((scope) => found.includes(scope)));
}

/** Reads the whole answer unless it's over the limit, so one tool can't use up the memory. */
async function readText(response: Response, max: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let size = 0;
  let answer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return answer + decoder.decode();
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new GatewayError("large", "The gateway's answer is too large");
    }
    answer += decoder.decode(value, { stream: true });
  }
}

/** Why Composio refused, in one short line. Null when its answer doesn't say. */
async function whyRefused(response: Response): Promise<string | null> {
  try {
    const { message } = fields(fields(JSON.parse(await readText(response, 100_000))).error);
    const line = text(message).replace(/[\s\p{C}]+/gu, " ").trim();
    return (line.length > longestReason ? `${line.slice(0, longestReason - 1)}…` : line) || null;
  } catch {
    return null;
  }
}

/** Composio passes a service's own HTTP status on in some answers. */
function brokeOff(data: unknown): boolean {
  const status = typeof data === "object" && data !== null && "status_code" in data ? Number(data.status_code) : 0;
  return status === 408 || status >= 500;
}

/** For something Composio may not have. */
function orNull(error: unknown) {
  if (error instanceof GatewayError && error.reason === "gone") return null;
  throw error;
}

export function composio(key: string, request: typeof fetch = fetch) {
  async function call(
    method: "GET" | "POST" | "DELETE",
    path: string,
    body?: unknown,
    { missing = "rejected", odd = "rejected", max = MAX_ANSWER, read = JSON.parse }: { missing?: GatewayFailure; odd?: GatewayFailure; max?: number; read?: (json: string) => unknown } = {}
  ): Promise<Fields> {
    let response: Response;
    let answer: unknown;
    try {
      response = await request(API + path, {
        method,
        headers: { "x-api-key": key, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      answer = response.ok ? read(await readText(response, max)) : null;
    } catch (error) {
      if (error instanceof GatewayError) throw error;
      throw new GatewayError("uncertain", "The gateway did not answer");
    }
    if (response.ok) {
      if (typeof answer !== "object" || answer === null || Array.isArray(answer)) throw new GatewayError(odd, "Unexpected gateway response");
      return fields(answer);
    }
    if (response.status === 404) throw new GatewayError(missing, "The gateway doesn't have this", { said: await whyRefused(response) });
    if (response.status === 401) throw new GatewayError("credential", "The gateway rejected the API key");
    if (response.status === 408 || response.status >= 500)
      throw new GatewayError("uncertain", "The gateway failed while handling the request");
    throw new GatewayError("rejected", `The gateway refused the request (${response.status})`, { said: await whyRefused(response), isBusy: response.status === 429 });
  }

  async function authConfig({ toolkit, scopes }: SignIn): Promise<string> {
    const name = scopes ? "Convoy read-only" : "Convoy";
    const query = new URLSearchParams({ toolkit_slug: toolkit, search: name });
    const existing = list((await call("GET", `/auth_configs?${query}`)).items).find(
      (item) =>
        item.name === name &&
        item.status === "ENABLED" &&
        fields(item.toolkit).slug === toolkit &&
        // Someone may have edited it at Composio, so reuse only what Convoy would create.
        item.is_composio_managed === true &&
        exactScopes(scopes, fields(item.credentials ?? {}).scopes)
    );
    if (existing) return text(existing.id);
    const credentials = scopes ? { credentials: { scopes: scopes.join(",") } } : {};
    const created = await call("POST", "/auth_configs", {
      toolkit: { slug: toolkit },
      auth_config: { type: "use_composio_managed_auth", name, ...credentials },
    });
    return text(fields(created.auth_config).id);
  }

  function tool({ version }: { version: string }, { accountId, userId }: GatewayBinding, { max = MAX_RESULT, read }: { max?: number; read?: (json: string) => unknown } = {}): GatewayTool {
    return async (slug, input) => {
      const body = {
        ...(accountId === undefined ? {} : { connected_account_id: accountId }),
        user_id: userId,
        version,
        arguments: input,
      };
      const result = await call("POST", `/tools/execute/${encodeURIComponent(slug)}`, body, { max, read, odd: "uncertain" });
      if (result.successful === true) return { data: result.data };
      if (result.successful === false) return { error: result.error, unclear: brokeOff(result.data) };
      throw new GatewayError("uncertain", "The gateway didn't say if the tool ran");
    };
  }

  /** Every page of a list. Each row is mapped at once, because Composio's are many times larger than what Convoy keeps. */
  async function pages<Row>(path: string, query: Record<string, string>, to: (row: Fields) => Row): Promise<Row[]> {
    const rows: Row[] = [];
    let cursor: string | null = null;
    do {
      const page = await call("GET", `${path}?${new URLSearchParams({ ...query, ...(cursor ? { cursor } : {}) })}`);
      rows.push(...list(page.items).map(to));
      cursor = optional(page.next_cursor);
    } while (cursor);
    return rows;
  }

  /** All of them: one that lost its read-only mark has to be told from one that is gone. */
  async function listTools(toolkit: string, version?: string): Promise<CatalogTool[]> {
    const pinned: Record<string, string> = version ? { toolkit_versions: version } : {};
    const tools = await pages("/tools", { toolkit_slug: toolkit, limit: "200", ...pinned }, toCatalogTool);
    if (version !== undefined && tools.some((tool) => tool.version !== version)) throw invalid();
    return tools;
  }

  /** Fails with `gone` for anything but the tool and the version asked for. */
  async function oneTool(slug: string, version?: string): Promise<CatalogTool> {
    const query = version ? `?version=${encodeURIComponent(version)}` : "";
    const found = toCatalogTool(await call("GET", `/tools/${encodeURIComponent(slug)}${query}`, undefined, { missing: "gone" }));
    if (found.slug !== slug || (version !== undefined && found.version !== version))
      throw new GatewayError("gone", "The gateway answered with another tool or version");
    return found;
  }

  async function current(toolkit: string) {
    const detail = await call("GET", `/toolkits/${encodeURIComponent(toolkit)}`);
    if (detail.slug !== toolkit) throw invalid();
    return { version: text(fields(detail.meta).version), extra: addedScopes(detail) };
  }

  return {
    /**
     * The Composio project the key opens, or null if Composio stops saying. A project key can't ask for it, so this reads
     * the storage path of an upload that never happens. See docs/specs/connectors.md#gateway-accounts.
     */
    async identify(): Promise<Resource | null> {
      const { key: path } = await call("POST", "/files/upload/request", {
        toolkit_slug: linear.toolkit,
        tool_slug: "LINEAR_RUN_QUERY_OR_MUTATION",
        filename: "convoy-key-check.txt",
        mimetype: "text/plain",
        md5: "d41d8cd98f00b204e9800998ecf8427e",
      });
      const found = text(path).split("/").filter((part) => /^pr_[\w-]+$/.test(part));
      return found.length === 1 ? { id: found[0], name: found[0] } : null;
    },

    /** Every service a project can connect. Six pages, so callers store it. */
    async catalog(): Promise<CatalogService[]> {
      return (await pages("/toolkits", { limit: "500" }, toCatalogService)).filter((service) => service !== null);
    },

    /**
     * What a sign-in to the service would ask for, and how many tools it could use: ones that only read, and `writes`. `allTools`
     * are the ones that only read with the widest sign-in.
     * With `write` it leaves the scopes to Composio, which is the only sign-in that can change data. Null for a service outside the catalog.
     */
    async plan(toolkit: string, write = false, includeTools = false): Promise<(SignInPlan & Pick<CatalogService, "name" | "signIn"> & {
      tools: number; allTools: number; writes: number;
      available?: { tool: CatalogTool; requiresWrite: boolean }[];
    }) | null> {
      const [detail, tools] = await Promise.all([
        call("GET", `/toolkits/${encodeURIComponent(toolkit)}`, undefined, { missing: "gone" }).catch(orNull),
        listTools(toolkit),
      ]);
      if (!detail) return null;
      const open = list(detail.auth_config_details ?? []).some((method) => method.mode === "NO_AUTH");
      const service = toCatalogService({ ...detail, no_auth: open });
      // Composio ignores case. Convoy stores the name it was asked for.
      if (service?.slug !== toolkit) return null;
      const plan = planSignIn(detail, tools, service.signIn);
      if (write && plan.scopes) Object.assign(plan, { scopes: null, readOnly: false });
      const offered = offeredTools(tools, []);
      const reads = new Set(offeredTools(offered, plan.scopes ?? []).filter(({ effect }) => effect === "read"));
      const allTools = offered.filter(({ effect }) => effect === "read").length;
      return {
        ...plan, name: service.name, signIn: service.signIn, tools: reads.size, allTools, writes: offered.length - allTools,
        ...(includeTools && { available: offered.map((tool) => ({ tool, requiresWrite: plan.scopes !== null && !reads.has(tool) })) }),
      };
    },

    /** The newest version of a service's tools, and the scopes that Composio adds to every sign-in. */
    current,

    /** The tools one version offers, or the newest. */
    async offered(toolkit: string, version: string | undefined, scopes: readonly string[]): Promise<CatalogTool[]> {
      return offeredTools(await listTools(toolkit, version), scopes);
    },

    /**
     * The tools an admin can turn on at `version`: offered there, and still there and free in the newest version, as `runnable` asks.
     * Each one's effect is the worse of the two. `changing` are those that change data, also ones this sign-in's scopes don't cover.
     * `refusal` says why a tool can't run at all.
     */
    async usable(toolkit: string, version: string, scopes: readonly string[]) {
      const [{ version: newest }, pinned] = await Promise.all([current(toolkit), listTools(toolkit, version)]);
      const [old, now] = [pinned, newest === version ? pinned : await listTools(toolkit, newest)].map((tools) => new Map(tools.map((tool) => [tool.slug, tool])));
      const refusal = (slug: string) => {
        const both = [old.get(slug), now.get(slug)];
        if (both.includes(undefined)) return "gone" as const;
        return both.some((tool) => tool!.paid) ? ("paid" as const) : null;
      };
      const effect = (slug: string) => worst(old.get(slug)?.effect ?? "read", now.get(slug)?.effect ?? "read");
      const free = (granted: readonly string[]) =>
        offeredTools(pinned, granted).filter(({ slug }) => !refusal(slug)).map((tool) => ({ ...tool, effect: effect(tool.slug) }));
      const changing = new Set(free([]).filter((tool) => tool.effect !== "read").map(({ slug }) => slug));
      return { latest: newest, tools: free(scopes), changing, refusal, effect };
    },

    /**
     * The tool, if it may run now, with what it does at most. A published version doesn't change, so the newest one has to have it too.
     * Only with `write` may it be one that isn't marked read-only.
     */
    async runnable(slug: string, version: string, { write = false } = {}): Promise<CatalogTool> {
      const [pinned, newest] = await Promise.all([oneTool(slug, version), oneTool(slug)]).catch((error: unknown) => {
        // Nothing ran yet, whatever happened to the question.
        throw error instanceof GatewayError && error.reason === "uncertain" ? new GatewayError("unchecked", error.message) : error;
      });
      const effect = worst(pinned.effect, newest.effect);
      if (effect !== "read" && !write) throw new GatewayError("unmarked", "The tool may not run");
      if (pinned.paid || newest.paid) throw new GatewayError("paid", "The tool may not run");
      return { ...pinned, effect };
    },

    /** Runs a tool that `runnable` returned, once. `error` is the service's own text. */
    run({ slug, version }: Pick<CatalogTool, "slug" | "version">, binding: GatewayBinding, input: Fields) {
      return tool({ version }, binding)(slug, input);
    },

    async connect(service: SignIn, userId: string, callbackUrl: string) {
      const link = await call("POST", "/connected_accounts/link", {
        auth_config_id: await authConfig(service),
        user_id: userId,
        callback_url: callbackUrl,
      });
      return { accountId: text(link.connected_account_id), url: text(link.redirect_url) };
    },

    /** `mismatch` when the finished sign-in isn't known to have exactly the scopes asked for. */
    async signIn(service: SignIn, accountId: string): Promise<{ status: "ready" | "unfinished" | "mismatch"; scopes: string[] }> {
      const account = await call("GET", `/connected_accounts/${encodeURIComponent(accountId)}`);
      const { status, toolkit, requested_scopes: requested, requested_user_scopes: user } = account;
      if (status !== "ACTIVE" || fields(toolkit).slug !== service.toolkit) return { status: "unfinished", scopes: [] };
      const scopes = [...new Set([requested, user].flatMap(strings))];
      // A user scope beyond the ones asked for is a wider grant too.
      const exact = exactScopes(service.scopes, requested) && (!service.scopes || scopes.length === service.scopes.length);
      return { status: exact ? "ready" : "mismatch", scopes };
    },

    /** Also asks Composio to revoke the service's token. */
    async revoke(accountId: string): Promise<void> {
      await call("DELETE", `/connected_accounts/${encodeURIComponent(accountId)}?revoke_on_delete=true`);
    },

    /**
     * What can happen in a service and Convoy can offer. Composio describes them with the newest version. The service's tools are read only for settings that
     * take an ID. `isWhole` is false when that failed, which only leaves such an ID to be typed.
     */
    async events(service: Pick<CatalogService, "slug" | "name">): Promise<{ events: CatalogEvent[]; isWhole: boolean }> {
      const events = (await pages("/triggers_types", { toolkit_slugs: service.slug, limit: "200" }, (row) => toCatalogEvent(row, service))).filter((event) => event !== null);
      const isOpen = ({ name, kind, many, listed }: EventSetting) => !listed && !many && isIdName(name) && ["text", "number", "integer"].includes(kind);
      if (!events.some(({ settings }) => settings.some(isOpen))) return { events, isWhole: true };
      const tools = await pages("/tools", { toolkit_slug: service.slug, limit: "200" }, (row) => ({ ...toCatalogTool(row), listsIds: listsIds(row.output_parameters) })).catch((error: unknown) => {
        if (error instanceof GatewayError && error.reason !== "credential") return null;
        throw error;
      });
      if (!tools) return { events, isWhole: false };
      const withTools = (settings: EventSetting[]) => {
        const found = new Map(settings.filter(isOpen).map((setting) => [setting.name, findList(service.slug, setting, settings, tools)]));
        const parents = (name: string) => parentsOf(found.get(name));
        return settings.map((setting) => {
          const listTool = found.get(setting.name);
          // One step of choosing first is clear. Two that wait for each other could never be filled in.
          return listTool && !parents(setting.name).some((parent) => parents(parent).length > 0) ? { ...setting, listTool } : setting;
        });
      };
      return { events: events.map((event) => ({ ...event, settings: withTools(event.settings) })), isWhole: true };
    },

    /** What a setting can be, read with the tool that `findList` found. Null when the event's `settings` lack one that the tool needs. */
    async listWith(service: string, { tool: slug, inputs }: SettingList, binding: GatewayBinding, setting: string, settings: EventSettings): Promise<Resource[] | null> {
      const values = inputs.map(({ name, value, setting: parent }) => ({ name, parent, value: parent === undefined ? value : settings[parent] }));
      if (values.some(({ value }) => value === undefined || String(value).trim() === "")) return null;
      const { version, input: schema } = await this.runnable(slug, (await current(service)).version);
      const refused = () => new GatewayError("rejected", "The service refused to list the values");
      // One service takes a board's ID as a number here and as a text there.
      const isNumber = (name: string) => ["integer", "number"].includes(String(typeOf(toSchema(inner(schema.properties)[name]))));
      const toInput = (items: typeof values) => Object.fromEntries(items.map(({ name, value }) => {
        const number = isNumber(name) ? exactNumber(String(value)) : undefined;
        if (number === null) throw refused();
        return [name, number === undefined ? String(value) : Number(number)];
      }));
      // Services send much more about each board than its name, and only that is kept.
      const ask = async (items: typeof values) => {
        const answer = await tool({ version }, binding, { max: MAX_ANSWER, read: readExact })(slug, toInput(items));
        if ("error" in answer) throw refused();
        return readRows(typeof answer.data === "string" ? readExact(answer.data) : answer.data, setting);
      };
      // The size of a page is a guess where the tool doesn't say how large it can be.
      const isGuess = ({ name, parent, value }: (typeof values)[number]) => parent === undefined && typeof value === "number" && !toSchema(inner(schema.properties)[name]).maximum;
      const rows = await ask(values).catch((error: unknown) => {
        if (values.some(isGuess) && error instanceof GatewayError && error.reason === "rejected" && !error.isBusy) return ask(values.filter((item) => !isGuess(item)));
        throw error;
      });
      if (!rows) throw refused();
      return rows;
    },

    /** The values a setting can have, or with the event's `settings` a field of its data. Null when nothing says how to read them (`event-extras.ts`). */
    async choices(service: string, name: string, binding: GatewayBinding, settings?: EventSettings): Promise<Resource[] | null> {
      const choice = eventChoice(service, name, settings !== undefined);
      const given = Object.fromEntries((choice?.given ?? []).map((setting) => [setting, settings?.[setting]]));
      if (!choice || Object.values(given).includes(undefined)) return null;
      const { version } = await this.runnable(choice.tool, (await current(service)).version);
      const answer = await tool({ version }, binding)(choice.tool, { ...choice.input, ...given });
      if ("error" in answer) throw new GatewayError("rejected", "The service refused to list the values");
      return list(fields(parsed(answer.data))[choice.list]).map((row) => ({ id: text(row[choice.id]), name: text(row[choice.name]) }));
    },

    /**
     * The secret that signs the account's deliveries. Composio has one webhook for the whole account, so another app's stays as it is:
     * each event names its own address (`turnOn`). Fails with `gone` when that webhook uses another format or leaves events out.
     */
    async webhookSecret(url: string): Promise<string> {
      const [existing] = list((await call("GET", "/webhook_subscriptions")).items);
      if (existing && (existing.version !== "V3" || !strings(existing.enabled_events).includes(delivered))) throw new GatewayError("gone", "The gateway account's webhook has another format");
      return text((existing ?? (await call("POST", "/webhook_subscriptions", { webhook_url: url, version: "V3", enabled_events: [delivered] }))).secret);
    },

    /** Asks for an event's deliveries. The same event with the same settings stays one, whatever its state was. An answer without its ID leaves open whether it is on. Without `triggerId` Composio doesn't have the connection or the event, so nothing is, and `said` is its reason. */
    async turnOn({ slug, version, service }: Pick<CatalogEvent, "slug" | "version"> & { service: string }, { accountId, userId }: GatewayBinding, settings: EventSettings, url: string): Promise<{ triggerId: string } | { said: string | null }> {
      const answer = await call("POST", `/trigger_instances/${encodeURIComponent(slug)}/upsert`, {
        connected_account_id: accountId,
        user_id: userId,
        trigger_config: settings,
        egress_url: url,
        toolkit_versions: { [service]: version },
      }, { odd: "uncertain", missing: "gone" }).catch((error: unknown) => {
        if (error instanceof GatewayError && error.reason === "gone") return error;
        throw error;
      });
      if (answer instanceof GatewayError) return { said: answer.said };
      const triggerId = optional(answer.trigger_id);
      if (!triggerId) throw new GatewayError("uncertain", "The gateway didn't say which event is on");
      return { triggerId };
    },

    /** False when Composio didn't have it anymore. */
    async turnOff(triggerId: string): Promise<boolean> {
      return !!await call("DELETE", `/trigger_instances/manage/${encodeURIComponent(triggerId)}`, undefined, { missing: "gone" }).catch(orNull);
    },

    workspace(service: GatewayService, binding: GatewayBinding): Promise<Workspace> {
      return service.workspace(tool(service, binding));
    },

    /** One call to one reviewed tool. `input` has to come from the operation's own `parse`. */
    read(
      service: GatewayService<GatewayResult>,
      operation: GatewayOperation<GatewayResult>,
      binding: GatewayBinding,
      grant: { identityId: string; resourceId: string },
      input: Record<string, string>
    ): Promise<GatewayResult | null> {
      return operation.read(tool(service, binding), grant, input);
    },
  };
}
