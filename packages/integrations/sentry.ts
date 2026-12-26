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

// Sentry's two reviewed reads. See docs/specs/connectors.md#the-reads.

export type SentryIssue = {
  id: string;
  title: string;
  /** Where Sentry thinks the error comes from. */
  culprit: string | null;
  message: string | null;
  file: string | null;
  function: string | null;
  level: string | null;
  status: string | null;
  priority: string | null;
  assignee: string | null;
  events: number | null;
  users: number | null;
  firstSeen: string | null;
  lastSeen: string | null;
  url: string | null;
};

/** Accepts a `data` or `response_data` wrapper at any depth. */
function unwrap(value: unknown): unknown {
  const outer = parsed(value);
  if (Array.isArray(outer)) return outer;
  const { data, response_data: wrapped = data } = fields(outer);
  return wrapped === undefined ? outer : unwrap(wrapped);
}

/** Null when Sentry answers with its text for a 404, whatever is missing. Any other refusal throws, so it can't pass for an absence. */
async function ask(call: GatewayTool, slug: string, input: Fields): Promise<unknown> {
  const result = await call(slug, input);
  if (!("error" in result)) return unwrap(result.data);
  if (typeof result.error === "string" && /^(the )?requested resource does not exist\b/i.test(result.error)) return null;
  throw new GatewayError("rejected", "Sentry refused the request");
}

const LISTED = 25;

/** Sentry sends some counts as text. */
function count(value: unknown): number | null {
  const number = typeof value === "string" && value ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number) ? number : null;
}

/** Null when the issue belongs to a project other than the granted one. */
function toIssue(row: Fields, projectId: string): SentryIssue | null {
  if (text(fields(row.project).id) !== projectId) return null;
  const metadata = fields(row.metadata ?? {});
  return {
    // Some issues have no short ID. `sentry.get_issue` takes either.
    id: optional(row.shortId) || text(row.id),
    title: text(row.title),
    culprit: optional(row.culprit),
    message: optional(metadata.value),
    file: optional(metadata.filename),
    function: optional(metadata.function),
    level: optional(row.level),
    status: optional(row.status),
    priority: optional(row.priority),
    assignee: optionalName(row.assignedTo),
    events: count(row.count),
    users: count(row.userCount),
    firstSeen: optional(row.firstSeen),
    lastSeen: optional(row.lastSeen),
    url: optional(row.permalink),
  };
}

export const sentry = {
  toolkit: "sentry",
  version: "20261116_00",
  scopes: ["org:read", "event:read"],
  missing: "No such issue in this project",

  // ponytail: the first page of projects, 100 at most; follow the cursor when an organization has more.
  async workspace(call) {
    // A token reaches only the organization picked at sign-in, so any other count means it isn't what Convoy reviewed.
    const [organization, ...others] = list(await ask(call, "SENTRY_LIST_ORGANIZATIONS", {}));
    if (!organization || others.length > 0) throw invalid();
    const identity = { id: text(organization.id), name: text(organization.name) };
    const projects = list(await ask(call, "SENTRY_RETRIEVE_ORGANIZATION_PROJECTS", { organization_id_or_slug: identity.id }));
    // The slug, because project names can repeat.
    return { identity, resources: projects.map((project) => ({ id: text(project.id), name: text(project.slug) })) };
  },

  operations: {
    "sentry.get_issue": {
      description: 'Read one Sentry issue in the granted project. Input: {"issue":"WEB-4V"}.',
      parse: issueInput(/^(\d{1,20}|[a-z0-9][a-z0-9_-]{0,99}-[a-z0-9]{1,20})$/i, "WEB-4V"),
      async read(call, { identityId, resourceId }, { issue }): Promise<{ issue: SentryIssue } | null> {
        const found = await ask(call, "SENTRY_GET_ORGANIZATION_ISSUE_DETAILS", { organization_id_or_slug: identityId, issue_id: issue });
        const row = found === null ? null : toIssue(fields(found), resourceId);
        return row ? { issue: row } : null;
      },
    },
    "sentry.list_issues": {
      description: `List the granted Sentry project's unresolved issues, the ${LISTED} seen last. No input.`,
      parse: noInput,
      async read(call, { identityId, resourceId }): Promise<{ issues: SentryIssue[] }> {
        const found = await ask(call, "SENTRY_LIST_AN_ORGANIZATIONS_ISSUES", {
          organization_id_or_slug: identityId,
          project: [Number(resourceId)],
          query: "is:unresolved",
          sort: "date",
          limit: LISTED,
        });
        const issues = list(found).map((row) => toIssue(row, resourceId));
        // Another project's issue means the filter didn't apply, so nothing in the answer can be trusted.
        if (issues.some((row) => row === null)) throw invalid();
        return { issues: issues.filter((row) => row !== null) };
      },
    },
  },
} as const satisfies GatewayService;
