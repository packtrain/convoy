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

  async function readOnlyConfig({ toolkit, scopes }: GatewayService): Promise<string> {
    const wanted = scopes.join(",");
    const query = new URLSearchParams({ toolkit_slug: toolkit, search: AUTH_CONFIG });
    const existing = list((await call("GET", `/auth_configs?${query}`)).items).find(
      (item) =>
        item.name === AUTH_CONFIG &&
        item.status === "ENABLED" &&
        fields(item.toolkit).slug === toolkit &&
        // Someone may have edited it at Composio, so reuse only what Convoy would create.
        item.is_composio_managed === true &&
        fields(item.credentials ?? {}).scopes === wanted
    );
    if (existing) return text(existing.id);
    const created = await call("POST", "/auth_configs", {
      toolkit: { slug: toolkit },
      auth_config: { type: "use_composio_managed_auth", name: AUTH_CONFIG, credentials: { scopes: wanted } },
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
    /** Which Composio project the key opens. The response also carries secrets, so only these two leave. */
    async identify(): Promise<Resource> {
      const project = fields((await call("GET", "/auth/session/info")).project);
      return { id: text(project.id), name: text(project.name) };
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
      const exact = Array.isArray(scopes) && scopes.length === service.scopes.length && service.scopes.every((scope) => scopes.includes(scope));
      return exact ? "ready" : "mismatch";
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
