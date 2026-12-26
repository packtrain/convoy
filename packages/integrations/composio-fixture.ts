// Answers Composio's API from memory for development and tests. See docs/specs/connectors.md#price-and-data-handling.

const teams = [
  { id: "team_eng", name: "Engineering", key: "ENG" },
  { id: "team_des", name: "Design", key: "DES" },
];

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

  if (path === "/auth/session/info") return json({ project: { id: `pr_${project}`, name: project } });
  if (path === "/auth_configs")
    return init?.method === "POST" ? json({ auth_config: { id: `ac_${project}` } }, 201) : json({ items: [] });
  if (path === "/connected_accounts/link") {
    const id = `ca_${project}_${crypto.randomUUID()}`;
    return json({ connected_account_id: id, redirect_url: body.callback_url }, 201);
  }
  if (path.startsWith("/connected_accounts/")) {
    const id = path.slice("/connected_accounts/".length);
    if (!mine(id)) return refused(404);
    return json({ id, status: "ACTIVE", toolkit: { slug: "linear" }, requested_scopes: ["read"] });
  }
  if (path !== "/tools/execute/LINEAR_RUN_QUERY_OR_MUTATION" || !mine(body.connected_account_id)) return refused(404);
  const id = body.arguments.variables.id;
  if (!id) {
    const organization = { id: `org_${project}`, name: `${project} workspace` };
    return json({ successful: true, data: { data: { organization, teams: { nodes: teams } } } });
  }
  const team = teams.find((item) => String(id).toUpperCase().startsWith(`${item.key}-`));
  if (!team) return json({ successful: false, error: "Entity not found: Issue", data: {} });
  const identifier = String(id).toUpperCase();
  const issue = {
    identifier,
    team: { id: team.id },
    title: `${team.name} fixture issue`,
    description: "A fixture issue. No request left Convoy.",
    url: `https://linear.app/${project}/issue/${identifier}`,
    updatedAt: "2026-12-26T00:00:00.000Z",
    priorityLabel: "Medium",
    state: { name: "In Progress" },
    assignee: null,
  };
  return json({ successful: true, data: { data: { issue } } });
};
