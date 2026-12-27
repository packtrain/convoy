// Answers Composio's API from memory for development and tests. See docs/specs/connectors.md#price-and-data-handling.

const teams = [
  { id: "team_eng", name: "Engineering", key: "ENG" },
  { id: "team_des", name: "Design", key: "DES" },
];
const projects = [
  { id: "101", name: "Web", slug: "web" },
  { id: "102", name: "API", slug: "api" },
];

const scopes: Record<string, string[]> = { linear: ["read"], sentry: ["org:read", "event:read"] };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refused = (status: number) => json({ error: { message: "Refused" } }, status);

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
  if (path === "/auth_configs") {
    if (init?.method === "POST") return json({ auth_config: { id: `ac_${project}_new_${body.toolkit.slug}` } }, 201);
    const slug = url.searchParams.get("toolkit_slug")!;
    const config = { name: "Convoy read-only", status: "ENABLED", is_composio_managed: true, credentials: { scopes: scopes[slug] } };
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
  // An authorization works only with its own service's tools.
  if (!mine(body.connected_account_id) || body.connected_account_id.split("_")[2] !== slug.split("_")[0].toLowerCase()) return refused(404);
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
