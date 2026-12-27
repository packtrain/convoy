import {
  fields,
  GatewayError,
  list,
  text,
  type Fields,
  type GatewayBinding,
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
const AUTH_CONFIG = "Convoy read-only";
const TIMEOUT_MS = 30_000;

/** What an operation answers. */
export type GatewayIssue = LinearIssue | SentryIssue;
export type GatewayIssues = LinearIssueSummary[] | SentryIssue[];
export type GatewayResult = { issue: GatewayIssue } | { issues: GatewayIssues };

/** Every service Convoy reviewed, and nothing else: an operation Composio adds isn't one until someone writes it here. */
export const gatewayServices = { linear, sentry } as const satisfies Record<string, GatewayService<GatewayResult>>;
export type GatewayServices = typeof gatewayServices;
export type GatewayServiceId = keyof GatewayServices;

export function gatewayService(id: string): GatewayService<GatewayResult> | null {
  return Object.hasOwn(gatewayServices, id) ? gatewayServices[id as GatewayServiceId] : null;
}

export function gatewayOperation(service: GatewayService<GatewayResult>, id: string): GatewayOperation<GatewayResult> | null {
  return Object.hasOwn(service.operations, id) ? service.operations[id] : null;
}

/** Composio lists scopes in any order. Anything but exactly the reviewed ones is a different grant. */
function exactScopes({ scopes }: GatewayService, found: unknown): boolean {
  return Array.isArray(found) && found.length === scopes.length && scopes.every((scope) => found.includes(scope));
}

export function composio(key: string, request: typeof fetch = fetch) {
  async function call(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<Fields> {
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
      answer = response.ok ? await response.json() : null;
    } catch {
      throw new GatewayError("uncertain", "The gateway did not answer");
    }
    if (response.ok) return fields(answer);
    if (response.status === 401) throw new GatewayError("credential", "The gateway rejected the API key");
    if (response.status === 408 || response.status >= 500)
      throw new GatewayError("uncertain", "The gateway failed while handling the request");
    throw new GatewayError("rejected", `The gateway refused the request (${response.status})`);
  }

  async function readOnlyConfig(service: GatewayService): Promise<string> {
    const { toolkit, scopes } = service;
    const query = new URLSearchParams({ toolkit_slug: toolkit, search: AUTH_CONFIG });
    const existing = list((await call("GET", `/auth_configs?${query}`)).items).find(
      (item) =>
        item.name === AUTH_CONFIG &&
        item.status === "ENABLED" &&
        fields(item.toolkit).slug === toolkit &&
        // Someone may have edited it at Composio, so reuse only what Convoy would create.
        item.is_composio_managed === true &&
        exactScopes(service, fields(item.credentials ?? {}).scopes)
    );
    if (existing) return text(existing.id);
    const created = await call("POST", "/auth_configs", {
      toolkit: { slug: toolkit },
      auth_config: { type: "use_composio_managed_auth", name: AUTH_CONFIG, credentials: { scopes: scopes.join(",") } },
    });
    return text(fields(created.auth_config).id);
  }

  function tool({ version }: GatewayService, binding: GatewayBinding): GatewayTool {
    return async (slug, input) => {
      const result = await call("POST", `/tools/execute/${slug}`, {
        connected_account_id: binding.accountId,
        user_id: binding.userId,
        version,
        arguments: input,
      });
      return result.successful === true ? { data: result.data } : { error: result.error };
    };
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

    async connect(service: GatewayService, userId: string, callbackUrl: string) {
      const link = await call("POST", "/connected_accounts/link", {
        auth_config_id: await readOnlyConfig(service),
        user_id: userId,
        callback_url: callbackUrl,
      });
      return { accountId: text(link.connected_account_id), url: text(link.redirect_url) };
    },

    /** `mismatch` when the finished sign-in isn't known to have exactly the service's read scopes. */
    async signIn(service: GatewayService, accountId: string): Promise<"ready" | "unfinished" | "mismatch"> {
      const { status, toolkit, requested_scopes: scopes } = await call("GET", `/connected_accounts/${encodeURIComponent(accountId)}`);
      if (status !== "ACTIVE" || fields(toolkit).slug !== service.toolkit) return "unfinished";
      return exactScopes(service, scopes) ? "ready" : "mismatch";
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
