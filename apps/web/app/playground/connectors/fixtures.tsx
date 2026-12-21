import { Github } from "lucide-react";

export const projects = [
  "Convoy",
  "Website",
  "Desktop",
  "Documentation",
  "Mobile",
  "Growth",
  "Customer success",
  "Platform",
  "Design system",
  "Operations",
  "Partnerships",
  "Developer experience",
  "Analytics",
  "Sales",
  "Support",
  "Enterprise",
];

export const services = {
  "Google Analytics": {
    category: "Analytics",
    resource: "Properties",
    tools: ["Run reports", "Read real-time metrics"],
    accounts: ["growth@opensana.com", "pavlo@opensana.com"],
    resources: ["convoy.build", "docs.convoy.build", "app.convoy.build"],
    icon: (
      <>
        <rect x="15" y="1" width="7" height="22" rx="3.5" fill="#E37400" />
        <rect x="7.5" y="8" width="7" height="15" rx="3.5" fill="#F9AB00" />
        <circle cx="3.5" cy="19.5" r="3.5" fill="#F9AB00" />
      </>
    ),
  },
  GitHub: {
    category: "Engineering",
    resource: "Repositories",
    tools: ["Read issues", "Read pull requests"],
    accounts: ["opensana", "convoy-labs"],
    resources: ["convoy", "cli", "desktop", "docs"],
    icon: <Github fill="currentColor" strokeWidth={1.5} />,
  },
  HubSpot: {
    category: "Sales",
    resource: "Pipelines",
    tools: [
      "Read deals",
      "Watch deal stage changes",
      "Search contacts",
      "Read companies",
      "List owners",
      "Read deal history",
      "Search deals",
      "Read notes",
      "List associations",
      "Read products",
      "Read line items",
      "Watch new deals",
    ],
    accounts: ["OpenSana", "Convoy Partners"],
    resources: [
      "New business",
      "Partnerships",
      "Renewals",
      "Enterprise sales",
      "Expansion",
      "Inbound leads",
      "Outbound sales",
      "Self-serve upgrades",
      "Customer onboarding",
      "Channel partners",
      "Mid-market",
      "Strategic accounts",
      "Europe",
      "North America",
      "Asia Pacific",
    ],
    icon: (
      <g stroke="#ff7a59" strokeWidth="2.4" fill="#ff7a59">
        <path d="M3 5l13 9V3m0 11-7 7" fill="none" />
        <circle cx="3" cy="5" r="1.7" />
        <circle cx="16" cy="3" r="1.5" />
        <circle cx="9" cy="21" r="1.3" />
        <circle cx="16" cy="14" r="4.5" fill="none" strokeWidth="3.6" />
      </g>
    ),
  },
  Slack: {
    category: "Communication",
    resource: "Channels",
    tools: ["Read messages", "Watch mentions"],
    accounts: ["OpenSana", "Convoy Community"],
    resources: ["#engineering", "#releases", "#support", "#growth"],
    icon: ["#36C5F0", "#2EB67D", "#ECB22E", "#E01E5A"].map((color, index) => (
      <g key={color} transform={`rotate(${index * 90} 12 12)`} fill={color}>
        <rect x="0" y="6.5" width="11.3" height="5" rx="2.5" />
        <path d="M11.3 5H8.8a2.5 2.5 0 1 1 2.5-2.5Z" />
      </g>
    )),
  },
  "Google Drive": {
    category: "Productivity",
    resource: "Folders",
    tools: ["List files", "Read documents"],
    accounts: ["team@opensana.com", "growth@opensana.com"],
    resources: ["Product specs", "Brand assets", "Customer research"],
    icon: (
      <>
        <path fill="#0F9D58" d="M0 16 8 2h8L4 23Z" />
        <path fill="#4285F4" d="M4 23l4-7h16l-4 7Z" />
        <path fill="#FBBC04" d="M8 2h8l8 14h-8Z" />
      </>
    ),
  },
  Linear: {
    category: "Engineering",
    resource: "Teams",
    tools: ["Read issues", "List cycles"],
    accounts: ["OpenSana", "Convoy"],
    resources: ["Product", "Engineering", "Design"],
    icon: (
      <g fill="#6568E8">
        <path d="M3 5.7A11 11 0 0 1 18.3 21Z M2 7l15 15-2.5.8L1.2 9.5Z M1 11.5 12.5 23A11 11 0 0 1 1 11.5" />
      </g>
    ),
  },
  Figma: {
    category: "Productivity",
    resource: "Projects",
    tools: ["Read files", "List comments"],
    accounts: ["OpenSana", "Convoy Design"],
    resources: ["Design system", "Web app", "Marketing"],
    icon: (
      <>
        <path fill="#F24E1E" d="M12 0H8a4 4 0 0 0 0 8h4Z" />
        <path fill="#FF7262" d="M12 0h4a4 4 0 0 1 0 8h-4Z" />
        <path fill="#A259FF" d="M12 8H8a4 4 0 0 0 0 8h4Z" />
        <circle fill="#1ABCFE" cx="16" cy="12" r="4" />
        <path fill="#0ACF83" d="M12 16H8a4 4 0 1 0 4 4Z" />
      </>
    ),
  },
  "Google Search Console": {
    category: "Analytics",
    resource: "Sites",
    tools: ["Read search performance", "Inspect URLs"],
    accounts: ["growth@opensana.com", "team@opensana.com"],
    resources: ["convoy.build", "docs.convoy.build"],
    icon: (
      <>
        <rect x="2" y="3" width="20" height="17" rx="2" fill="#4285F4" />
        <path fill="#D2E3FC" d="M4 7h16v11H4z" />
        <path stroke="#0F9D58" strokeWidth="2" fill="none" d="m5 15 4-4 4 2 5-5" />
        <circle cx="16" cy="15" r="4" stroke="#5F6368" strokeWidth="2" fill="#fff" />
        <path stroke="#5F6368" strokeWidth="3" d="m19 18 4 4" />
      </>
    ),
  },
};

export type Provider = keyof typeof services;
export const providers = Object.keys(services) as Provider[];
export type Connection = {
  id: string;
  provider: Provider;
  name: string;
  account: string;
  resources: string[];
  sharing: null | "all" | string[];
  expired?: boolean;
  disabledTools?: string[];
  projectDisabledTools?: string[];
};

export const initial: Connection[] = [
  {
    id: "docs",
    provider: "Google Analytics",
    name: "Documentation",
    account: "pavlo@opensana.com",
    resources: ["docs.convoy.build"],
    sharing: null,
    expired: true,
  },
  {
    id: "web",
    provider: "Google Analytics",
    name: "Marketing website",
    account: "growth@opensana.com",
    resources: ["convoy.build"],
    sharing: null,
  },
  {
    id: "repo",
    provider: "GitHub",
    name: "Convoy repositories",
    account: "opensana",
    resources: ["convoy", "cli", "desktop"],
    sharing: null,
  },
  { id: "figma", provider: "Figma", name: "Product design", account: "OpenSana", resources: ["Design system", "Web app"], sharing: null },
  {
    id: "chat",
    provider: "Slack",
    name: "Team workspace",
    account: "OpenSana",
    resources: ["#engineering", "#releases", "#support"],
    sharing: "all",
  },
  {
    id: "sales",
    provider: "HubSpot",
    name: "Sales pipeline",
    account: "OpenSana",
    resources: ["New business"],
    sharing: ["Convoy", "Website"],
  },
  {
    id: "drive",
    provider: "Google Drive",
    name: "Brand library",
    account: "team@opensana.com",
    resources: ["Brand assets"],
    sharing: ["Website"],
  },
];
