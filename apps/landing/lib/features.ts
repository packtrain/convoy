// Feature pages and the header's Features menu. Spec: docs/specs/landing-feature-pages.md.

// Build-time toggle: off, the header keeps its plain Features link and /features/* is 404.
export const featurePagesEnabled = process.env.LANDING_FEATURE_PAGES === "1";

// A finished page has a `description`, its hero sentence and meta description; a stub lists its `blocks`.
// `color` is the menu icon's hover color, one hue per page.
export type FeaturePage = { slug: string; title: string; tagline: string; color: string; description?: string; blocks?: string[] };

// Menu order: three rows of three, read across each row.
export const featurePages: FeaturePage[] = [
  {
    slug: "tasks-and-lists",
    title: "Tasks and lists",
    tagline: "Organize work in Lists, then hand tasks to agents that pick them up right away",
    color: "#09a7de",
    description: "Use Lists to organize the work, and set up agents that pick up a task the moment you hand it over. They run Claude Code or Codex on a machine you connect.",
  },
  {
    slug: "plans-and-artifacts",
    title: "Plans and artifacts",
    tagline: "Keep plans and reports on the task, comment on any passage and send it to an agent",
    color: "#f5a524",
    description: "Agents save their plans and reports to the task. You comment on any passage and send the comments back to an agent.",
  },
  {
    slug: "agent-threads",
    title: "Agent threads",
    tagline: "Run Claude Code or Codex on your machine and steer it from any browser",
    color: "#c084fc",
    description: "Your coding agent runs on your own machine, in your repo. You follow it and steer it from any browser, including your phone.",
  },
  {
    slug: "environments",
    title: "Environments",
    tagline: "Run agents on a laptop, a dev box, a VM or in Docker, next to your code",
    color: "#34d399",
    description: "Enroll a laptop, a dev box, a VM or a container once. Your agents run there, next to your code and logins, in every project you work on.",
  },
  {
    slug: "agents-and-skills",
    title: "Agents and skills",
    tagline: "Share your team's roles, procedures and prompts with every agent thread",
    color: "#facc15",
    description: "Save your team's roles, procedures and reusable prompts in Convoy, and every teammate's Claude Code or Codex thread can use them.",
  },
  {
    slug: "multi-agent-work",
    title: "Multi-agent work",
    tagline: "Agents start threads, message each other and save the routine as a workflow",
    color: "#f472b6",
    description: "Any thread can start threads on Claude Code, Codex or other runtimes, hand them work and read their replies. A workflow saves the routine to run again.",
  },
  {
    slug: "checks-and-evidence",
    title: "Checks and evidence",
    tagline: "Agents answer your checklist on the task and attach proof for each check",
    color: "#a3e635",
    description: "Write the questions you'd ask about any change. The agent answers each one on the task with a note and the screenshot, log or test output behind it.",
  },
  {
    slug: "watch-tower",
    title: "Watch Tower",
    tagline: "See where every agent on your team stands, sorted by what it needs next",
    color: "#f87171",
    description: "Watch Tower sorts every teammate's Claude Code or Codex thread in a project by what it needs next: an answer, a fix or a review.",
  },
  {
    slug: "pull-requests",
    title: "Pull requests",
    tagline: "Read, review and merge GitHub pull requests with their checks and threads",
    color: "#818cf8",
    blocks: ["Connect repositories", "Pull requests with their checks, commits and threads", "Guides that walk a pull request chapter by chapter", "Pull request watch, where the agent fixes failing CI", "Stacks and merging"],
  },
];
