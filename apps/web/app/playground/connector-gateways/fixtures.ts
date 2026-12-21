export type Method = "Native" | "Composio" | "Treg";
export type Service = { id: string; name: string; category: string; methods: Method[]; description: string };
export const projects = ["Convoy", "Website", "Desktop", "Documentation"];
export type Grant = { enabled: boolean; limit: number; spend: number };
export type Gateway = {
  grants: Record<string, Grant>;
  revoked?: boolean;
  accountFull?: boolean;
  id: string;
  provider: Exclude<Method, "Native">;
  name: string;
  identity: string;
  expired: boolean;
  spend: number;
  limit: number;
};
export type Connection = {
  project: string;
  id: string;
  service: string;
  name: string;
  identity: string;
  method: Method;
  gateway?: string;
  read: boolean;
  native: boolean;
  events: boolean;
  blocked?: boolean;
  resource?: string;
  formerGateway?: string;
  automations: string[];
  threads: number;
};
export const services: Service[] = [
  {
    id: "linear",
    name: "Linear",
    category: "Engineering",
    methods: ["Native", "Composio", "Treg"],
    description: "Issues, projects and team updates",
  },
  { id: "github", name: "GitHub", category: "Engineering", methods: ["Native"], description: "Repositories and pull requests" },
  { id: "slack", name: "Slack", category: "Communication", methods: ["Composio", "Treg"], description: "Find messages and read channels" },
  { id: "notion", name: "Notion", category: "Knowledge", methods: ["Composio"], description: "Search pages and team knowledge" },
  { id: "hubspot", name: "HubSpot", category: "Sales", methods: ["Native", "Composio"], description: "Contacts, companies and deals" },
  {
    id: "calendar",
    name: "Google Calendar",
    category: "Communication",
    methods: ["Treg"],
    description: "Read team calendars and availability",
  },
  { id: "drive", name: "Google Drive", category: "Knowledge", methods: ["Composio", "Treg"], description: "Find files and read documents" },
  { id: "figma", name: "Figma", category: "Design", methods: ["Composio"], description: "Inspect design files and comments" },
  {
    id: "analytics",
    name: "Google Analytics",
    category: "Analytics",
    methods: ["Native", "Composio"],
    description: "Run reports and compare traffic",
  },
  {
    id: "search",
    name: "Google Search Console",
    category: "Analytics",
    methods: ["Native"],
    description: "Review queries and search traffic",
  },
  { id: "mail", name: "Gmail", category: "Communication", methods: ["Composio"], description: "Search project mail" },
  { id: "stripe", name: "Stripe", category: "Sales", methods: ["Treg", "Composio"], description: "Review customers and payments" },
  ...[
    "Acorn",
    "Atlas",
    "Basin",
    "Beam",
    "Birch",
    "Bloom",
    "Cedar",
    "Cobalt",
    "Coral",
    "Delta",
    "Ember",
    "Fern",
    "Field",
    "Flint",
    "Grove",
    "Halo",
    "Haven",
    "Juniper",
    "Kite",
    "Lake",
    "Lime",
    "Lumen",
    "Maple",
    "Mint",
    "Nova",
    "Orbit",
    "Pearl",
    "Pine",
    "Quartz",
    "Reef",
    "River",
    "Sage",
    "Slate",
    "Spruce",
    "Summit",
    "Terra",
    "Vale",
    "Willow",
  ].flatMap((brand, i) =>
    ["Insights", "Desk", "Docs", "Inbox", "Tasks", "CRM"].map(
      (product, j): Service => ({
        id: `sample-${i}-${j}`,
        name: `${brand} ${product}`,
        category: ["Analytics", "Support", "Knowledge", "Communication", "Engineering", "Sales"][j],
        description: [
          "Compare site traffic",
          "Search support tickets",
          "Find shared documents",
          "Read team messages",
          "List open issues",
          "Look up companies",
        ][j],
        methods: (i + j) % 3 === 0 ? ["Composio", "Treg"] : (i + j) % 2 === 0 ? ["Composio"] : ["Treg"],
      })
    )
  ),
];
export const gateways: Gateway[] = [
  {
    id: "comp-prod",
    grants: { Convoy: { enabled: true, limit: 25, spend: 12.4 }, Website: { enabled: true, limit: 10, spend: 6 } },
    provider: "Composio",
    name: "Production",
    identity: "workspace_prod_42",
    expired: false,
    spend: 18.4,
    limit: 50,
  },
  {
    id: "comp-lab",
    grants: { Convoy: { enabled: true, limit: 10, spend: 3.2 } },
    provider: "Composio",
    name: "Experiments",
    identity: "workspace_lab_08",
    expired: false,
    spend: 3.2,
    limit: 10,
  },
  {
    id: "treg",
    grants: { Convoy: { enabled: true, limit: 15, spend: 6.8 } },
    provider: "Treg",
    name: "Research",
    identity: "account_research_17",
    expired: true,
    spend: 6.8,
    limit: 20,
  },
];
export const connections: Connection[] = [
  {
    project: "Convoy",
    id: "linear-native",
    service: "linear",
    name: "Product backlog",
    identity: "OpenSana · ws_1042",
    resource: "Engineering",
    method: "Native",
    native: true,
    read: false,
    events: false,
    automations: [],
    threads: 0,
  },
  {
    project: "Convoy",
    id: "linear-comp",
    service: "linear",
    name: "Engineering reads",
    identity: "OpenSana · ws_1042",
    resource: "Engineering",
    method: "Composio",
    gateway: "comp-prod",
    native: false,
    read: true,
    events: true,
    automations: ["Daily issue digest", "Weekly triage · paused"],
    threads: 12,
  },
  {
    project: "Convoy",
    id: "slack-comp",
    service: "slack",
    name: "Team channels",
    identity: "OpenSana · T0248",
    resource: "#releases",
    method: "Composio",
    gateway: "comp-prod",
    native: false,
    read: true,
    events: false,
    automations: ["Morning briefing"],
    threads: 8,
  },
  {
    project: "Convoy",
    id: "notion-lab",
    service: "notion",
    name: "Research notes",
    identity: "Lab · ws_4092",
    resource: "Research",
    method: "Composio",
    gateway: "comp-lab",
    native: false,
    read: true,
    events: false,
    automations: [],
    threads: 3,
  },
  {
    project: "Convoy",
    id: "calendar-treg",
    service: "calendar",
    name: "Team calendar",
    identity: "team@example.test",
    method: "Treg",
    gateway: "treg",
    native: false,
    read: true,
    events: false,
    automations: ["Meeting prep"],
    threads: 4,
  },
  {
    project: "Website",
    id: "web-drive",
    service: "drive",
    name: "Launch documents",
    identity: "website@example.test",
    resource: "Shared resources",
    method: "Composio",
    gateway: "comp-prod",
    read: true,
    native: false,
    events: false,
    automations: ["Weekly launch report"],
    threads: 5,
  },
];
export function forProject(a: Gateway, project: string): Gateway {
  const grant = a.grants[project];
  return { ...a, revoked: !grant?.enabled, accountFull: a.spend >= a.limit, spend: grant?.spend ?? 0, limit: grant?.limit ?? 0 };
}
export function cost(method: Method) {
  return method === "Native" ? "No gateway fee" : method === "Composio" ? "$0.002 per read" : "Price unknown · paid calls blocked";
}
export function identity(service: Service, distinct: boolean) {
  if (distinct) return "Sandbox · ws_2099";
  return connections.find((c) => c.service === service.id)?.identity ?? "OpenSana · ws_1043";
}
export function scopes(service: string) {
  switch (service) {
    case "linear":
      return ["Engineering", "Product", "Design"];
    case "slack":
      return ["#releases", "#engineering", "#support"];
    case "github":
      return ["opensana/convoy", "opensana/cli"];
    case "notion":
      return ["Research", "Roadmap"];
    case "hubspot":
      return ["New business", "Renewals"];
    default:
      return ["Project workspace", "Shared resources"];
  }
}
export function serviceFor(c: Connection) {
  return services.find((s) => s.id === c.service)!;
}
export function route(c: Connection, accounts: Gateway[]) {
  return c.method === "Native"
    ? "Native"
    : c.method + " / " + (accounts.find((a) => a.id === c.gateway)?.name ?? c.formerGateway ?? "Disconnected");
}
export function health(a?: Gateway) {
  return a?.revoked
    ? "Revoked"
    : a?.expired
      ? "Expired"
      : a?.accountFull
        ? "Account limit"
        : a && a.spend >= a.limit
          ? "At limit"
          : a?.provider === "Treg"
            ? "Unpriced"
            : "Connected";
}
