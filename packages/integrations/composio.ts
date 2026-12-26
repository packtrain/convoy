import type { Resource } from "./index.ts";

// Composio's v3.1 API: accounts, Linear sign-in and the one reviewed read. See docs/specs/connectors.md#composio.

const API = "https://backend.composio.dev/api/v3.1";
const AUTH_CONFIG = "Convoy read-only";
const LINEAR_VERSION = "20261211_01";
const TIMEOUT_MS = 30_000;

/** `rejected` means nothing ran, or it ran and failed. `uncertain` means Convoy can't tell, so never repeat it. */
export type GatewayFailure = "credential" | "rejected" | "uncertain";

export class GatewayError extends Error {
  readonly reason: GatewayFailure;
  constructor(reason: GatewayFailure, message: string) {
    super(message);
    this.reason = reason;
  }
}

/** The upstream authorization one connection uses, and the user it was created for. */
export type GatewayBinding = { accountId: string; userId: string };
export type LinearIssue = {
  id: string;
  title: string;
  description: string | null;
  state: string | null;
  assignee: string | null;
  priority: string | null;
  url: string | null;
  updatedAt: string | null;
};

type Fields = Record<string, unknown>;
const invalid = () => new GatewayError("rejected", "Unexpected gateway response");

function fields(value: unknown): Fields {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid();
  return value as Fields;
}

function text(value: unknown): string {
  if (typeof value !== "string" || !value) throw invalid();
  return value;
}

const optional = (value: unknown) => (typeof value === "string" ? value : null);
const optionalName = (value: unknown) => (value ? optional(fields(value).name) : null);

function resources(value: unknown): Resource[] {
  if (!Array.isArray(value)) throw invalid();
  return value.map((item) => ({ id: text(fields(item).id), name: text(fields(item).name) }));
}

/** Whether the error is Linear's answer for an issue that doesn't exist, as text or as a GraphQL error on `issue` itself. */
function missingIssue(error: unknown): boolean {
  const { message, path } = typeof error === "string" ? { message: error, path: undefined } : fields(error ?? {});
  return typeof message === "string" && /\bentity not found: issue\b/i.test(message) && (path === undefined || String(path) === "issue");
}

/** Null when the issue doesn't exist. Any other refusal throws, so it can't pass for an absence. */
function refuse(errors: unknown[]): null {
  if (errors.every(missingIssue)) return null;
  throw new GatewayError("rejected", "Linear refused the request");
}

/** Tool output isn't documented, so accept JSON text and the GraphQL `data` wrapper at any depth. */
function unwrap(value: unknown): Fields | null {
  let parsed = value;
  try {
    if (typeof value === "string") parsed = JSON.parse(value);
  } catch {
    throw invalid();
  }
  const outer = fields(parsed);
  if (Array.isArray(outer.errors) && outer.errors.length > 0) return refuse(outer.errors);
  return "data" in outer ? unwrap(outer.data) : outer;
}

export const linearIssueOperation = {
  id: "linear.get_issue",
  description: 'Read one Linear issue in a granted team. Input: {"issue":"ENG-123"}.',
  parse(input: unknown): { issue: string } {
    const issue = typeof input === "object" && input !== null && "issue" in input ? input.issue : undefined;
    if (
      typeof issue !== "string" ||
      !/^([a-z][a-z0-9]{0,9}-\d{1,9}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(issue)
    )
      throw new GatewayError("rejected", 'Pass the issue ID as input, such as {"issue":"ENG-123"}');
    return { issue };
  },
};

export function composio(key: string, request: typeof fetch = fetch) {
  async function call(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<Fields> {
    let response: Response;
    let parsed: unknown;
    try {
      response = await request(API + path, {
        method,
        headers: { "x-api-key": key, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      parsed = response.ok ? await response.json() : null;
    } catch {
      throw new GatewayError("uncertain", "The gateway did not answer");
    }
    if (response.ok) return fields(parsed);
    if (response.status === 401) throw new GatewayError("credential", "The gateway rejected the API key");
    if (response.status === 408 || response.status >= 500)
      throw new GatewayError("uncertain", "The gateway failed while handling the request");
    throw new GatewayError("rejected", `The gateway refused the request (${response.status})`);
  }

  async function readOnlyConfig(toolkit: string): Promise<string> {
    const query = new URLSearchParams({ toolkit_slug: toolkit, search: AUTH_CONFIG });
    const { items } = await call("GET", `/auth_configs?${query}`);
    if (!Array.isArray(items)) throw invalid();
    const existing = items
      .map(fields)
      .find(
        (item) =>
          item.name === AUTH_CONFIG &&
          item.status === "ENABLED" &&
          fields(item.toolkit).slug === toolkit &&
          // Someone may have edited it at Composio, so reuse only what Convoy would create.
          item.is_composio_managed === true &&
          fields(item.credentials ?? {}).scopes === "read"
      );
    if (existing) return text(existing.id);
    const created = await call("POST", "/auth_configs", {
      toolkit: { slug: toolkit },
      auth_config: { type: "use_composio_managed_auth", name: AUTH_CONFIG, credentials: { scopes: "read" } },
    });
    return text(fields(created.auth_config).id);
  }

  /** Null only when Linear says the issue doesn't exist. */
  async function linear(binding: GatewayBinding, query: string, variables: Fields = {}): Promise<Fields | null> {
    const result = await call("POST", "/tools/execute/LINEAR_RUN_QUERY_OR_MUTATION", {
      connected_account_id: binding.accountId,
      user_id: binding.userId,
      version: LINEAR_VERSION,
      arguments: { query_or_mutation: query, variables },
    });
    return result.successful === true ? unwrap(result.data) : refuse([result.error]);
  }

  return {
    /** Which Composio project the key opens. The response also carries secrets, so only these two leave. */
    async identify(): Promise<Resource> {
      const project = fields((await call("GET", "/auth/session/info")).project);
      return { id: text(project.id), name: text(project.name) };
    },

    async connectLinear(userId: string, callbackUrl: string) {
      const link = await call("POST", "/connected_accounts/link", {
        auth_config_id: await readOnlyConfig("linear"),
        user_id: userId,
        callback_url: callbackUrl,
      });
      return { accountId: text(link.connected_account_id), url: text(link.redirect_url) };
    },

    /** `broad` when the finished sign-in isn't known to be limited to `read`. */
    async linearSignIn(accountId: string): Promise<"ready" | "unfinished" | "broad"> {
      const { status, toolkit, requested_scopes: scopes } = await call("GET", `/connected_accounts/${encodeURIComponent(accountId)}`);
      if (status !== "ACTIVE" || fields(toolkit).slug !== "linear") return "unfinished";
      return Array.isArray(scopes) && scopes.length > 0 && scopes.every((scope) => scope === "read") ? "ready" : "broad";
    },

    /** Also asks Composio to revoke the Linear token. */
    async revoke(accountId: string): Promise<void> {
      await call("DELETE", `/connected_accounts/${encodeURIComponent(accountId)}?revoke_on_delete=true`);
    },

    // ponytail: first 100 teams; page when a workspace has more.
    async linearWorkspace(binding: GatewayBinding): Promise<{ identity: Resource; teams: Resource[] }> {
      const data = fields(
        await linear(binding, "query { organization { id name } teams(first: 100) { nodes { id name } } }")
      );
      const [identity] = resources([data.organization]);
      return { identity, teams: resources(fields(data.teams).nodes) };
    },

    /** Null when the issue is outside the granted team, exactly as when it doesn't exist. */
    async linearIssue(binding: GatewayBinding, teamId: string, issue: string): Promise<LinearIssue | null> {
      const data = await linear(
        binding,
        "query ($id: String!) { issue(id: $id) { identifier title description url updatedAt priorityLabel state { name } assignee { name } team { id } } }",
        { id: issue }
      );
      if (!data || data.issue === null) return null;
      const row = fields(data.issue);
      if (text(fields(row.team).id) !== teamId) return null;
      return {
        id: text(row.identifier),
        title: text(row.title),
        description: optional(row.description),
        state: optionalName(row.state),
        assignee: optionalName(row.assignee),
        priority: optional(row.priorityLabel),
        url: optional(row.url),
        updatedAt: optional(row.updatedAt),
      };
    },
  };
}
