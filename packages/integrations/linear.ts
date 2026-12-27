import {
  fields,
  GatewayError,
  invalid,
  issueInput,
  list,
  noInput,
  optional,
  optionalName,
  parsed,
  text,
  type Fields,
  type GatewayService,
  type GatewayTool,
} from "./gateway.ts";

// Linear's two reviewed reads. See docs/specs/connectors.md#the-reads.

export type LinearIssueSummary = {
  id: string;
  title: string;
  state: string | null;
  assignee: string | null;
  priority: string | null;
  url: string | null;
  updatedAt: string | null;
};
export type LinearIssue = LinearIssueSummary & { description: string | null };

/** Composio flattens Linear's error to "Message: … | Code: … | Path: issue | …". Two in one text stay unread. */
function flattened(error: string): Fields {
  const [message, ...details] = error.split("Message: ").length > 2 ? [] : error.replace(/^Message: /, "").split(" | ");
  return { message, path: details.find((detail) => detail.startsWith("Path: "))?.slice("Path: ".length) };
}

/** Whether the error is Linear's answer for an issue that doesn't exist, as text or as a GraphQL error on `issue` itself. "Issue Label" is something else. */
function missingIssue(error: unknown): boolean {
  const { message, path } = typeof error === "string" ? flattened(error) : fields(error ?? {});
  return typeof message === "string" && /^entity not found: issue\b(?!\s+\w)/i.test(message) && (path === undefined || String(path) === "issue");
}

/** Null when the issue doesn't exist. Any other refusal throws, so it can't pass for an absence. */
function refuse(errors: unknown[]): null {
  if (errors.every(missingIssue)) return null;
  throw new GatewayError("rejected", "Linear refused the request");
}

/** Accepts the GraphQL `data` wrapper at any depth. */
function unwrap(value: unknown): Fields | null {
  const outer = fields(parsed(value));
  if (Array.isArray(outer.errors) && outer.errors.length > 0) return refuse(outer.errors);
  return "data" in outer ? unwrap(outer.data) : outer;
}

async function graphql(call: GatewayTool, query: string, variables: Fields = {}): Promise<Fields | null> {
  const result = await call("LINEAR_RUN_QUERY_OR_MUTATION", { query_or_mutation: query, variables });
  return "error" in result ? refuse([result.error]) : unwrap(result.data);
}

const summaryFields = "identifier title url updatedAt priorityLabel state { name } assignee { name } team { id }";
const LISTED = 50;

function toSummary(row: Fields): LinearIssueSummary {
  return {
    id: text(row.identifier),
    title: text(row.title),
    state: optionalName(row.state),
    assignee: optionalName(row.assignee),
    priority: optional(row.priorityLabel),
    url: optional(row.url),
    updatedAt: optional(row.updatedAt),
  };
}

export const linear = {
  toolkit: "linear",
  version: "20261211_01",
  scopes: ["read"],
  missing: "No such issue in this team",

  // ponytail: first 100 teams; page when a workspace has more.
  async workspace(call) {
    const data = fields(await graphql(call, "query { organization { id name } teams(first: 100) { nodes { id name } } }"));
    const organization = fields(data.organization);
    return {
      identity: { id: text(organization.id), name: text(organization.name) },
      resources: list(fields(data.teams).nodes).map((team) => ({ id: text(team.id), name: text(team.name) })),
    };
  },

  operations: {
    "linear.get_issue": {
      description: 'Read one Linear issue in the granted team. Input: {"issue":"ENG-123"}.',
      parse: issueInput(/^([a-z][a-z0-9]{0,9}-\d{1,9}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i, "ENG-123"),
      async read(call, { resourceId }, { issue }): Promise<{ issue: LinearIssue } | null> {
        const query = `query ($id: String!) { issue(id: $id) { ${summaryFields} description } }`;
        const data = await graphql(call, query, { id: issue });
        if (!data || data.issue === null) return null;
        const row = fields(data.issue);
        if (text(fields(row.team).id) !== resourceId) return null;
        return { issue: { ...toSummary(row), description: optional(row.description) } };
      },
    },
    "linear.list_issues": {
      description: `List the granted Linear team's open issues, the ${LISTED} updated last. No input.`,
      parse: noInput,
      async read(call, { resourceId }): Promise<{ issues: LinearIssueSummary[] }> {
        const open = 'filter: { state: { type: { nin: ["completed", "canceled", "duplicate"] } } }';
        const query = `query ($id: String!) { team(id: $id) { id issues(first: ${LISTED}, orderBy: updatedAt, ${open}) { nodes { ${summaryFields} } } } }`;
        const team = fields(fields(await graphql(call, query, { id: resourceId })).team);
        const rows = list(fields(team.issues).nodes);
        if ([team, ...rows.map((row) => fields(row.team))].some(({ id }) => id !== resourceId)) throw invalid();
        return { issues: rows.map(toSummary) };
      },
    },
  },
} as const satisfies GatewayService;
