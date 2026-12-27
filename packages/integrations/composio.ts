import {
  offeredTools,
  planSignIn,
  strings,
  toCatalogService,
  toCatalogTool,
  toolRefusal,
  type CatalogService,
  type CatalogTool,
  type SignInPlan,
} from "./catalog.ts";
import {
  fields,
  GatewayError,
  invalid,
  list,
  optional,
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
    { missing = "rejected", max = MAX_ANSWER }: { missing?: GatewayFailure; max?: number } = {}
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
      answer = response.ok ? JSON.parse(await readText(response, max)) : null;
    } catch (error) {
      if (error instanceof GatewayError) throw error;
      throw new GatewayError("uncertain", "The gateway did not answer");
    }
    if (response.ok) return fields(answer);
    if (response.status === 404) throw new GatewayError(missing, "The gateway doesn't have this");
    if (response.status === 401) throw new GatewayError("credential", "The gateway rejected the API key");
    if (response.status === 408 || response.status >= 500)
      throw new GatewayError("uncertain", "The gateway failed while handling the request");
    throw new GatewayError("rejected", `The gateway refused the request (${response.status})`);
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

  function tool({ version }: { version: string }, { accountId, userId }: GatewayBinding): GatewayTool {
    return async (slug, input) => {
      const body = {
        ...(accountId === undefined ? {} : { connected_account_id: accountId }),
        user_id: userId,
        version,
        arguments: input,
      };
      const result = await call("POST", `/tools/execute/${encodeURIComponent(slug)}`, body, { max: MAX_RESULT });
      return result.successful === true ? { data: result.data } : { error: result.error };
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

  async function readTools(toolkit: string, version?: string): Promise<CatalogTool[]> {
    const pinned: Record<string, string> = version ? { toolkit_versions: version } : {};
    const tools = await pages("/tools", { toolkit_slug: toolkit, tags: "readOnlyHint", limit: "200", ...pinned }, toCatalogTool);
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

  async function latest(toolkit: string): Promise<string> {
    const { slug, meta } = await call("GET", `/toolkits/${encodeURIComponent(toolkit)}`);
    if (slug !== toolkit) throw invalid();
    return text(fields(meta).version);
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

    /** What a sign-in to the service would ask for, and how many tools it offers. Null for a service outside the catalog. */
    async plan(toolkit: string): Promise<(SignInPlan & Pick<CatalogService, "name" | "signIn"> & { tools: number }) | null> {
      const [detail, tools] = await Promise.all([
        call("GET", `/toolkits/${encodeURIComponent(toolkit)}`, undefined, { missing: "gone" }).catch(orNull),
        readTools(toolkit),
      ]);
      if (!detail) return null;
      const open = list(detail.auth_config_details ?? []).some((method) => method.mode === "NO_AUTH");
      const service = toCatalogService({ ...detail, no_auth: open });
      // Composio ignores case. Convoy stores the name it was asked for.
      if (service?.slug !== toolkit) return null;
      const plan = planSignIn(detail, tools, service.signIn);
      return { ...plan, name: service.name, signIn: service.signIn, tools: offeredTools(tools, plan.scopes ?? []).length };
    },

    /** The newest version of a service's tools. */
    latest,

    /** The tools one version offers, or the newest. */
    async offered(toolkit: string, version: string | undefined, scopes: readonly string[]): Promise<CatalogTool[]> {
      return offeredTools(await readTools(toolkit, version), scopes);
    },

    /**
     * The tools an admin can turn on at `version`: offered there, and still a free read in the newest version, as `runnable` asks.
     * `refusal` says why another one can't run, or null when it only isn't offered anymore.
     */
    async usable(toolkit: string, version: string, scopes: readonly string[]) {
      const [newest, pinned] = await Promise.all([latest(toolkit), readTools(toolkit, version)]);
      const lists = [pinned, ...(newest === version ? [] : [await readTools(toolkit, newest)])].map((tools) => new Map(tools.map((tool) => [tool.slug, tool])));
      // Composio lists only the tools with the mark, so a missing one lost it or is gone.
      const refusal = (slug: string) =>
        lists.map((tools) => tools.get(slug)).reduce<ReturnType<typeof toolRefusal>>((found, tool) => found ?? (tool ? toolRefusal(tool) : "unmarked"), null);
      return { latest: newest, tools: offeredTools(pinned, scopes).filter(({ slug }) => !refusal(slug)), refusal };
    },

    /** One tool as the pinned version describes it. */
    describe: oneTool,

    /** The tool, if it may run now. A published version doesn't change, so the newest one has to have the tool and its mark too. */
    async runnable(slug: string, version: string): Promise<CatalogTool> {
      const [pinned, newest] = await Promise.all([oneTool(slug, version), oneTool(slug)]).catch((error: unknown) => {
        // Nothing ran yet, whatever happened to the question.
        throw error instanceof GatewayError && error.reason === "uncertain" ? new GatewayError("unchecked", error.message) : error;
      });
      const refusal = toolRefusal(pinned) ?? toolRefusal(newest);
      if (refusal) throw new GatewayError(refusal, "The tool may not run");
      return pinned;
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
