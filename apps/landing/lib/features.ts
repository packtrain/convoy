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
    blocks: ["Markdown and HTML documents on the task", "Comments on a passage", "An agent revises the document and resolves the comments"],
  },
  {
    slug: "agent-threads",
    title: "Agent threads",
    tagline: "Run Claude Code, Codex and others from your browser",
    blocks: ["Pick a runtime and model for each thread", "Read tool calls and diffs", "Steer, queue and approve while it runs", "Fork a thread or hand it off to another runtime", "Thread groups and sharing"],
  },
  {
    slug: "environments",
    title: "Environments",
    tagline: "Run agents on a laptop, a dev box or in Docker",
    blocks: ["Enroll a machine once and use it in every project", "Shared or isolated mode", "Worktrees and sandboxing", "convoy tui and SSH remotes"],
  },
  {
    slug: "agents-and-skills",
    title: "Agents and skills",
    tagline: "Give agents your team's instructions and procedures",
    blocks: ["Project agents with standing instructions", "Skills and slash commands", "Organization templates copied into projects"],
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
