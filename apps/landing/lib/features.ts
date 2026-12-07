// Feature pages and the header's Features menu. Spec: docs/specs/landing-feature-pages.md.

// Build-time toggle: off, the header keeps its plain Features link and /features/* is 404.
export const featurePagesEnabled = process.env.LANDING_FEATURE_PAGES === "1";

// A finished page has a `description`, its hero sentence and meta description; a stub lists its `blocks`.
export type FeaturePage = { slug: string; title: string; tagline: string; description?: string; blocks?: string[] };

// Menu order: five columns of two, read down each column (plan, run, scale up, verify, ship).
export const featurePages: FeaturePage[] = [
  {
    slug: "tasks-and-lists",
    title: "Tasks and lists",
    tagline: "Organize work in Lists and hand tasks to agents",
    description: "Use Lists to organize the work, and set up agents that pick up a task the moment you hand it over. They run Claude Code or Codex on a machine you connect.",
  },
  {
    slug: "plans-and-artifacts",
    title: "Plans and artifacts",
    tagline: "Keep plans on the task and comment on any passage",
    description: "Agents save their plans and reports to the task. You comment on any passage and send the comments back to an agent.",
  },
  {
    slug: "agent-threads",
    title: "Agent threads",
    tagline: "Run Claude Code, Codex and others from your browser",
    description: "Your coding agent runs on your own machine, in your repo. You follow it and steer it from any browser, including your phone.",
  },
  {
    slug: "environments",
    title: "Environments",
    tagline: "Run agents on a laptop, a dev box or in Docker",
    description: "Enroll a laptop, a dev box, a VM or a container once. Your agents run there, next to your code and logins, in every project you work on.",
  },
  {
    slug: "agents-and-skills",
    title: "Agents and skills",
    tagline: "Give agents your team's instructions and procedures",
    description: "Save your team's roles, procedures and reusable prompts in Convoy, and every teammate's Claude Code or Codex thread can use them.",
  },
  {
    slug: "multi-agent-work",
    title: "Multi-agent work",
    tagline: "Agents start threads, message each other and run workflows",
    blocks: ["An agent starts other threads, messages them and reads their replies", "Implementer and reviewer pairs", "Workflows with Bash checks, human approvals and parallel lanes"],
  },
  {
    slug: "checks-and-evidence",
    title: "Checks and evidence",
    tagline: "Agents answer your checklist with proof",
    blocks: ["Checks as named questions", "Checklists per task type", "Four results, each with evidence", "Run failed checks again", "Pull request checks published to GitHub"],
  },
  {
    slug: "watch-tower",
    title: "Watch Tower",
    tagline: "See which agents across projects are waiting on you",
    blocks: ["Threads from every project, grouped by what needs you", "Batch actions", "Notifications", "Usage and costs"],
  },
  {
    slug: "pull-requests",
    title: "Pull requests",
    tagline: "Read, review and merge GitHub PRs in Convoy",
    blocks: ["Connect repositories", "Pull requests with their checks, commits and threads", "Guides that walk a pull request chapter by chapter", "Pull request watch, where the agent fixes failing CI", "Stacks and merging"],
  },
  {
    slug: "self-hosting",
    title: "Self-hosting",
    tagline: "Run the open-source app and backend on your own servers",
    blocks: ["Docker setup on your own infrastructure", "The MCP server and CLI", "Apache 2.0 source on GitHub"],
  },
];
