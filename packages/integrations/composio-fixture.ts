// Answers Composio's API from memory for development and tests. See docs/specs/connectors.md#price-and-data-handling.

const teams = [
  { id: "team_eng", name: "Engineering", key: "ENG" },
  { id: "team_des", name: "Design", key: "DES" },
];
const projects = [
  { id: "101", name: "Web", slug: "web" },
  { id: "102", name: "API", slug: "api" },
];

const scopes: Record<string, string[]> = { linear: ["read"], sentry: ["org:read", "event:read"], typeform: ["forms:read", "offline"] };

const VERSION = "20261201_00";
type Hint = "readOnlyHint" | "createHint" | "destructiveHint";
/** Notion has no scopes, Typeform separates reading from writing and Hacker News needs no account. */
const toolkits: Record<string, { name: string; category: string; available?: string[]; tools: Record<string, { hints: Hint[]; scope?: string }> }> = {
  linear: { name: "Linear", category: "Project Management", available: ["read", "write"], tools: { LINEAR_LIST_LINEAR_TEAMS: { hints: ["readOnlyHint"], scope: "read" }, LINEAR_LIST_LINEAR_LABELS: { hints: ["readOnlyHint"], scope: "read" }, LINEAR_LIST_LINEAR_STATES: { hints: ["readOnlyHint"], scope: "read" }, LINEAR_LIST_LINEAR_USERS: { hints: ["readOnlyHint"], scope: "read" }, LINEAR_LIST_LINEAR_PROJECTS: { hints: ["readOnlyHint"], scope: "read" } } },
  sentry: { name: "Sentry", category: "Developer Tools", available: ["org:read", "event:read"], tools: { SENTRY_LIST_TEAMS: { hints: ["readOnlyHint"], scope: "org:read" } } },
  notion: {
    name: "Notion",
    category: "Documents",
    available: [],
    tools: {
      NOTION_SEARCH_PAGES: { hints: ["readOnlyHint"] },
      NOTION_GET_PAGE: { hints: ["readOnlyHint"] },
      NOTION_CREATE_PAGE: { hints: ["createHint"] },
      NOTION_EMPTY_TRASH: { hints: ["readOnlyHint", "destructiveHint"] },
    },
  },
  typeform: {
    name: "Typeform",
    category: "Forms & Surveys",
    available: ["forms:read", "forms:write", "offline"],
    tools: {
      TYPEFORM_GET_FORM: { hints: ["readOnlyHint"], scope: "forms:read" },
      TYPEFORM_LIST_DRAFTS: { hints: ["readOnlyHint"], scope: "forms:write" },
      TYPEFORM_CREATE_FORM: { hints: ["createHint"], scope: "forms:write" },
    },
  },
  hackernews: { name: "Hacker News", category: "News & Lifestyle", tools: { HACKERNEWS_GET_USER: { hints: ["readOnlyHint"] } } },
};

const text = { type: "string" };
const object = (properties: Record<string, unknown>) => ({ type: "object", properties });
const named = object({ id: text, name: text });
/** What Linear says about an issue. */
const issue = object({
  id: text, identifier: text, title: text, description: text, url: text, created_at: text, labels: { type: "array", items: named }, state: named,
  priority: { type: "integer" }, priority_label: text, assignee: object({ id: text, name: text, email: text }), project: named,
});
const required = (name: string, title: string, description = "") => ({ type: "object", required: [name], properties: { [name]: { type: "string", title, description } } });
/** What can happen in a service, as Composio describes it. */
const eventTypes: Record<string, Record<string, unknown>[]> = {
  linear: [
    { slug: "LINEAR_PRIVATE_TEAM_ISSUE_CREATED", name: "Private Team Issue Created", type: "poll", config: required("team_id", "Team Id"), payload: issue },
    { slug: "LINEAR_PUBLIC_TEAM_ISSUE_CREATED", name: "Public Team Issue Created", type: "webhook", config: {}, requires_webhook_endpoint_setup: true },
    { slug: "LINEAR_ISSUE_CREATED_TRIGGER", name: "Issue Created Trigger", type: "webhook", config: required("team_id", "Team Id") },
  ],
  notion: [{ slug: "NOTION_PAGE_CREATED", name: "Page Created", type: "webhook", config: {}, requires_webhook_endpoint_setup: true }],
  typeform: [{ slug: "TYPEFORM_NEW_RESPONSE", name: "New Form Response", type: "webhook", config: required("form_id", "Form Id", "The ID from the form's public URL.") }],
};
const toEventType = (row: Record<string, unknown>) => ({ description: `Triggers on ${row.name}.`, version: VERSION, requires_webhook_endpoint_setup: false, ...row });

const toToolkit = (slug: string) => {
  const { name, category, available, tools } = toolkits[slug];
  return {
    slug,
    name,
    no_auth: !available,
    composio_managed_auth_schemes: available ? ["OAUTH2"] : [],
    auth_config_details: [{ mode: available ? "OAUTH2" : "NO_AUTH", fields: {} }],
    composio_managed_auth: available ? [{ is_default: true, scopes: { available } }] : [],
    meta: { version: VERSION, description: `${name} fixture service`, categories: [{ name: category }], tools_count: Object.keys(tools).length },
  };
};

const toTool = (slug: string) => {
  const found = Object.values(toolkits).find(({ tools }) => slug in tools);
  if (!found) return null;
  const { hints, scope } = found.tools[slug];
  return {
    slug,
    name: slug.split("_").slice(1).join(" ").toLowerCase(),
    description: `Fixture tool ${slug}.`,
    version: VERSION,
    tags: hints,
    scopes: scope ? [scope] : [],
    input_parameters: { type: "object", required: ["query"], properties: { query: { type: "string" }, limit: { type: "integer", maximum: 100 }, ...(hints.includes("createHint") && { notify: { type: "boolean", default: true } }) } },
  };
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refused = (status: number) => json({ error: { message: "Refused" } }, status);

/** Each account's one webhook, once something asked for it. */
const webhooks = new Map<string, object>();

/** Keys look like `demo_acme_1234`. `acme` is the account: a second key with it is a rotation. */
export const composioFixture: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const path = url.pathname.replace("/api/v3.1", "");
  const project = /^demo_([a-z0-9]+)_[a-z0-9]+$/.exec(new Headers(init?.headers).get("x-api-key") ?? "")?.[1];
  if (!project) return refused(401);
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  const mine = (id: string) => id.startsWith(`ca_${project}_`);

  // Composio answers this one only for a person's key.
  if (path === "/auth/session/info") return refused(403);
  if (path === "/files/upload/request") return json({ key: `project_scope/ok_fixture/pr_${project}/files/${crypto.randomUUID()}.txt` });
  if (path === "/toolkits") return json({ items: Object.keys(toolkits).map(toToolkit), next_cursor: null });
  if (path.startsWith("/toolkits/")) {
    const slug = path.slice("/toolkits/".length);
    return slug in toolkits ? json(toToolkit(slug)) : refused(404);
  }
  if (path === "/tools") {
    const { tools } = toolkits[url.searchParams.get("toolkit_slug") ?? ""] ?? { tools: {} };
    const wrong = (url.searchParams.get("toolkit_versions") ?? VERSION) !== VERSION;
    return json({ items: wrong ? [] : Object.keys(tools).map(toTool), next_cursor: null });
  }
  if (path.startsWith("/tools/") && init?.method === "GET") {
    const tool = toTool(path.slice("/tools/".length));
    return tool && (url.searchParams.get("version") ?? VERSION) === VERSION ? json(tool) : refused(404);
  }
  if (path === "/triggers_types") return json({ items: (eventTypes[url.searchParams.get("toolkit_slugs") ?? ""] ?? []).map(toEventType), next_cursor: null });
  // Also for a webhook that exists already, Composio answers with its whole secret.
  if (path === "/webhook_subscriptions") {
    if (init?.method !== "POST") return json({ items: [webhooks.get(project) ?? []].flat() });
    const webhook = { id: `ws_${project}`, version: body.version, enabled_events: body.enabled_events, secret: `secret_${project}` };
    webhooks.set(project, webhook);
    return json(webhook, 201);
  }
  if (path.startsWith("/trigger_instances/manage/")) return json({ status: "success" });
  if (path.startsWith("/trigger_instances/")) {
    const slug = path.split("/")[2];
    return mine(body.connected_account_id) ? json({ trigger_id: `ti_${body.connected_account_id}_${slug}_${encodeURIComponent(JSON.stringify(body.trigger_config)).replaceAll("_", "%5F").replaceAll("%", "_")}`, type: "webhook" }) : refused(404);
  }
  if (path === "/auth_configs") {
    if (init?.method === "POST") return json({ auth_config: { id: `ac_${project}_new_${body.toolkit.slug}` } }, 201);
    const slug = url.searchParams.get("toolkit_slug")!;
    const config = { name: url.searchParams.get("search"), status: "ENABLED", is_composio_managed: true, credentials: { scopes: scopes[slug] } };
    return json({ items: [{ id: `ac_${project}_${slug}`, toolkit: { slug }, ...config }] });
  }
  if (path === "/connected_accounts/link") {
    const toolkit = String(body.auth_config_id).split("_").at(-1);
    return json({ connected_account_id: `ca_${project}_${toolkit}_${crypto.randomUUID()}`, redirect_url: body.callback_url }, 201);
  }
  if (path.startsWith("/connected_accounts/")) {
    const id = path.slice("/connected_accounts/".length);
    if (!mine(id)) return refused(404);
    const slug = id.split("_")[2];
    return json({ id, status: "ACTIVE", toolkit: { slug }, requested_scopes: scopes[slug] });
  }
  const slug = path.replace("/tools/execute/", "");
  const service = slug.split("_")[0].toLowerCase();
  if (toTool(slug)) {
    if (body.version !== VERSION) return refused(404);
    const reaches = toolkits[service].available ? mine(body.connected_account_id) && body.connected_account_id.split("_")[2] === service : true;
    if (!reaches) return refused(404);
    if (slug === "LINEAR_LIST_LINEAR_TEAMS") return json({ successful: true, error: null, data: { teams } });
    if (slug === "LINEAR_LIST_LINEAR_LABELS") return json({ successful: true, error: null, data: { labels: ["Bug", "UI", "Bug"].map((name, index) => ({ id: `label_${index}`, name })) } });
    if (slug === "LINEAR_LIST_LINEAR_STATES") return json({ successful: true, error: null, data: { states: [{ id: "state_1", name: "Triage" }, { id: "state_2", name: `Done in ${body.arguments.team_id}` }] } });
    if (slug === "LINEAR_LIST_LINEAR_USERS") return json({ successful: true, error: null, data: { users: ["Sam", "Lee"].map((name) => ({ id: `user_${name}`, name })) } });
    if (slug === "LINEAR_LIST_LINEAR_PROJECTS") return json({ successful: true, error: null, data: { projects: ["Launch", "Search"].map((name) => ({ id: `project_${name}`, name })) } });
    return json({ successful: true, error: null, data: { account: project, tool: slug, arguments: body.arguments, note: "A fixture answer. No request left Convoy." } });
  }
  // An authorization works only with its own service's tools.
  if (!mine(body.connected_account_id) || body.connected_account_id.split("_")[2] !== service) return refused(404);
  return slug === "LINEAR_RUN_QUERY_OR_MUTATION" ? linear(project, body.arguments.variables) : sentry(project, slug, body.arguments);
};

/** Composio repeats Linear's error in `data`, flattened to one line. */
const missing =
  "Message: Entity not found: Issue | Code: INPUT_ERROR | Path: issue | Locations: line 1 col 24 | Details: Could not find referenced Issue. | EXPLANATION: The provided issue ID parameter does not correspond to an existing issue.";
const linearAnswer = (data: unknown) =>
  json({ successful: true, error: null, data: { composio_execution_message: null, data, errors: null, extensions: null } });

function linear(project: string, { id }: { id?: string }) {
  if (!id) {
    const organization = { id: `org_${project}`, name: `${project} workspace` };
    return linearAnswer({ organization, teams: { nodes: teams } });
  }
  const listed = teams.find((item) => item.id === id);
  const team = listed ?? teams.find((item) => id.toUpperCase().startsWith(`${item.key}-`));
  if (!team) return json({ successful: false, error: missing, data: { message: missing, status_code: 200 } });
  const issue = (identifier: string) => ({
    identifier,
    team: { id: team.id },
    title: `${team.name} fixture issue`,
    description: "A fixture issue. No request left Convoy.",
    url: `https://linear.app/${project}/issue/${identifier}`,
    updatedAt: "2026-12-26T00:00:00.000Z",
    priorityLabel: "Medium",
    state: { name: "In Progress" },
    assignee: null,
  });
  const data = listed
    ? { team: { id, issues: { nodes: [issue(`${team.key}-1`), issue(`${team.key}-2`)] } } }
    : { issue: issue(id.toUpperCase()) };
  return linearAnswer(data);
}

function sentry(organization: string, slug: string, input: { project?: number[]; issue_id?: string }) {
  const issue = (shortId: string, project: (typeof projects)[number]) => ({
    shortId,
    project,
    title: "TypeError: fixture is not a function",
    culprit: `src/${project.slug}.ts in load`,
    metadata: { type: "TypeError", value: "fixture is not a function", filename: `src/${project.slug}.ts`, function: "load" },
    level: "error",
    status: "unresolved",
    priority: "medium",
    assignedTo: null,
    count: "150",
    userCount: 12,
    firstSeen: "2026-12-20T00:00:00Z",
    lastSeen: "2026-12-26T00:00:00Z",
    permalink: `https://${organization}.sentry.io/issues/${shortId}/`,
  });
  switch (slug) {
    case "SENTRY_LIST_ORGANIZATIONS":
      return json({ successful: true, data: [{ id: `sentry_${organization}`, slug: organization, name: `${organization} organization` }] });
    case "SENTRY_RETRIEVE_ORGANIZATION_PROJECTS":
      return json({ successful: true, data: projects });
    case "SENTRY_LIST_AN_ORGANIZATIONS_ISSUES": {
      const project = projects.find((item) => item.id === String(input.project?.[0]))!;
      const prefix = project.slug.toUpperCase();
      return json({ successful: true, data: [issue(`${prefix}-1`, project), issue(`${prefix}-2`, project)] });
    }
    case "SENTRY_GET_ORGANIZATION_ISSUE_DETAILS": {
      const id = String(input.issue_id).toUpperCase();
      const project = projects.find((item) => id.startsWith(`${item.slug.toUpperCase()}-`));
      return project
        ? json({ successful: true, data: issue(id, project) })
        : json({ successful: false, error: "The requested resource does not exist", data: {} });
    }
  }
  return refused(404);
}
