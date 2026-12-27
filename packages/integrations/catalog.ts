import { fields, list, optional, text, type Fields } from "./gateway.ts";

// Composio's own catalog: which services Convoy offers, and which of their tools may run. See docs/specs/connectors.md#the-catalog.

export type CatalogService = {
  slug: string;
  name: string;
  description: string;
  category: string;
  /** Composio's own categories, for search. */
  keywords: string;
  /** False when the service needs no account. */
  signIn: boolean;
};

export type CatalogTool = {
  slug: string;
  name: string;
  description: string;
  tags: string[];
  version: string;
  deprecated: boolean;
  /** Charged per use on Composio's own account. */
  metered: boolean;
  /** The scopes it needs, as Composio nests them. Null when Composio doesn't say. */
  needs: unknown;
  input: Fields;
};

/** What a sign-in asks for. `scopes` is null when it leaves the choice to Composio. */
export type SignInPlan = { version: string; scopes: string[] | null; readOnly: boolean };

// GitHub has Convoy's own App. Google Maps is billed from the first call, whatever the plan. Composio's own tools reach every
// connection of the gateway account, so those of other projects too. The last one is its test.
const excluded = new Set(["github", "google_maps", "composio", "test_app"]);

const categories: [string, RegExp][] = [
  ["Communication", /^(email$|team chat|phone|communication|notifications|transactional|video conf|call track|ai meeting)/],
  ["Development", /developer|server|it operations|database|app build|website|ai models|security|url short/],
  ["Files & documents", /document|notes|spreadsheet|file|signature|forms|transcription|bookmark/],
  ["Planning", /project|task|product m|time track|productivity|collaboration|scheduling|calendar|event|webinar/],
  ["Sales & support", /crm|sales|contact|customer support|proposal/],
  ["Marketing", /marketing|\bads\b|social|newsletter|review/],
  ["Finance & commerce", /payment|accounting|commerce|tax|fundrais/],
  ["Analytics", /analytics|intelligence$|dashboard/],
  ["Design & media", /design|video|content gen|gaming/],
  ["AI", /^ai |artificial/],
];

function categoryOf(names: string[]) {
  for (const name of names) {
    const found = categories.find(([, pattern]) => pattern.test(name));
    if (found) return found[0];
  }
  return "Other";
}

/** Null for a service Convoy can't connect yet, or already connects another way. */
export function toCatalogService(row: Fields): CatalogService | null {
  const slug = text(row.slug);
  const signIn = Array.isArray(row.composio_managed_auth_schemes) && row.composio_managed_auth_schemes.length > 0;
  if (excluded.has(slug) || !/^[a-z0-9_-]+$/.test(slug) || !(signIn || row.no_auth === true)) return null;
  const meta = fields(row.meta ?? {});
  const names = list(meta.categories ?? []).map((item) => (optional(item.name) ?? "").toLowerCase());
  return {
    slug,
    // How Composio reaches the service says nothing to an admin.
    name: text(row.name).replace(/ MCP$/, "").slice(0, 60),
    description: (optional(meta.description) ?? "").slice(0, 300),
    category: categoryOf(names),
    keywords: names.join(" "),
    signIn,
  };
}

export const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item) => typeof item === "string") : []);

export function toCatalogTool(row: Fields): CatalogTool {
  const scopes = strings(row.scopes);
  return {
    slug: text(row.slug),
    name: optional(row.name) || text(row.slug),
    description: optional(row.description) ?? "",
    tags: strings(row.tags),
    version: text(row.version),
    deprecated: row.is_deprecated === true,
    metered: !!row.instant && fields(row.instant).supported === true,
    needs: row.scope_requirements ?? (scopes.length > 0 ? { any_of: scopes } : null),
    input: fields(row.input_parameters ?? {}),
  };
}

/** Why a tool can't run, whoever turned it on. Null when it can. */
export function toolRefusal({ tags, metered }: Pick<CatalogTool, "tags" | "metered">): "unmarked" | "paid" | null {
  if (!tags.includes("readOnlyHint") || tags.includes("destructiveHint")) return "unmarked";
  return metered || tags.some((tag) => /^(paid|premium)/i.test(tag)) ? "paid" : null;
}

/** A need is a scope, `{ any_of }` or `{ all_of }`. One with a `when` depends on the input, so the service decides. */
function covered(need: unknown, scopes: readonly string[]): boolean {
  if (typeof need === "string") return scopes.includes(need);
  if (typeof need !== "object" || need === null || "when" in need) return true;
  if ("any_of" in need && Array.isArray(need.any_of) && need.any_of.length > 0) return need.any_of.some((item) => covered(item, scopes));
  return "all_of" in need && Array.isArray(need.all_of) ? need.all_of.every((item) => covered(item, scopes)) : true;
}

/** The tools an admin can turn on. No scopes means that the sign-in didn't report any. */
export function offeredTools(tools: CatalogTool[], scopes: readonly string[]) {
  return tools.filter((tool) => !toolRefusal(tool) && !tool.deprecated && (scopes.length === 0 || covered(tool.needs, scopes)));
}

const identityScope = /^(openid|email|profile|offline_access|offline|identify)$|userinfo\.(email|profile)$/;

/** By name, since no API says what a scope allows. Anything unclear counts as write access. */
export function isReadScope(scope: string) {
  if (identityScope.test(scope)) return true;
  return /(^|[^a-z])(read|readonly|view|history|search)([^a-z]|$)/i.test(scope) && !/write|manage|admin|edit|modify|delete|create/i.test(scope);
}

/** Read-only scopes when they cover at least half of the tools that the full sign-in does (docs/specs/connectors.md#scopes). */
export function planSignIn(toolkit: Fields, tools: CatalogTool[], signIn: boolean): SignInPlan {
  const version = text(fields(toolkit.meta).version);
  const apps = list(toolkit.composio_managed_auth ?? []);
  // Without an account there is nothing to change. A sign-in that Composio doesn't describe could do anything.
  if (!signIn || apps.length === 0) return { version, scopes: null, readOnly: !signIn };
  const app = apps.find((item) => item.is_default === true) ?? apps[0];
  const available = [...new Set(strings(fields(app.scopes ?? {}).available))];
  const read = available.filter(isReadScope);
  const known = tools.filter((tool) => !toolRefusal(tool) && tool.needs !== null);
  const count = (scopes: string[]) => known.filter((tool) => covered(tool.needs, scopes)).length;
  const reached = count(read);
  // When tools name scopes that none of these match, nothing shows that reading alone is enough.
  const useful = read.some((scope) => !identityScope.test(scope)) && (reached > 0 || known.length === 0) && reached * 2 >= count(available);
  if (!useful) return { version, scopes: null, readOnly: false };
  // Composio adds these to every sign-in, and a request can't leave them out.
  const extra = list(toolkit.auth_config_details ?? [])
    .flatMap((method) => Object.values(fields(method.fields ?? {})).flatMap((step) => list(fields(step).optional ?? [])))
    .filter((field) => field.name === "optional_scopes")
    .flatMap((field) => (optional(field.default) ?? "").split(/[\s,]+/).filter(Boolean));
  return { version, scopes: read, readOnly: extra.every(isReadScope) };
}
