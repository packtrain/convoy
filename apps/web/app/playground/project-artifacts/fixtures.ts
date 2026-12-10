export type ArtifactSource = "agent" | "user";
/** v1: private (owner and the owner's agents) or shared with the project team. */
export type ArtifactVisibility = "private" | "team";

export const CURRENT_USER = "Pavlo";

export interface TaskSummary {
  ref: string;
  name: string;
  type: "feature" | "bug" | "epic" | "task";
}

export interface ArtifactVersion {
  id: string;
  author: string;
  source: ArtifactSource;
  at: number;
  note: string;
  content: string;
}

export interface Artifact {
  id: string;
  name: string;
  contentType: "markdown" | "html";
  source: ArtifactSource;
  /** Who wrote it: a person or an agent. */
  author: string;
  /** The person it belongs to; an agent's artifact belongs to the person running it. */
  owner: string;
  visibility: ArtifactVisibility;
  /** Plain-text card preview. Derived from Markdown on save; supplied by the agent for HTML. */
  preview?: string;
  updatedAt: number;
  commentCount: number;
  /** Set for task-level artifacts; absent means the artifact lives on the project. */
  ownerTask?: TaskSummary;
  linkedTasks: TaskSummary[];
  versions: ArtifactVersion[];
}

const NOW = Date.now();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const TASKS: Record<string, TaskSummary> = {
  "OS-2850": { ref: "OS-2850", name: "Agents read and write task descriptions as Markdown", type: "feature" },
  "OS-2851": { ref: "OS-2851", name: "Live collaborative task description editing", type: "feature" },
  "OS-2849": { ref: "OS-2849", name: "Collaborative editing with agent support", type: "epic" },
  "OS-2836": { ref: "OS-2836", name: "Show messages queued for an offline CLI", type: "bug" },
};

const ARCHITECTURE_V3 = `# Architecture

Convoy is a Next.js app on Convex. The CLI bridges local agents to threads.

## Modules

- **web**: product UI and Convex backend
- **cli**: agent bridge, one process per machine
- **desktop**: Tauri menubar

## Rules

1. Specs in \`docs/specs\` are authoritative.
2. Every feature gets a CLI command first.
`;

const ARCHITECTURE_V2 = `# Architecture

Convoy is a Next.js app on Convex.

## Modules

- **web**: product UI and Convex backend
- **cli**: agent bridge

## Rules

1. Specs in \`docs/specs\` are authoritative.
`;

const ARCHITECTURE_V1 = `# Architecture

Draft. Next.js + Convex.
`;

const ONBOARDING = `# Onboarding

1. Install pnpm 10.
2. Run \`pnpm install\`.
3. Ask an admin for a Convex dev deploy key.
`;

const PLAN = `# Plan: Markdown descriptions

- Return descriptions as Markdown from \`get_task\`.
- Parse with \`@tiptap/markdown\` on the server.
- Round-trip test per node and mark.
`;

const RELEASE = `# Release checklist

- [ ] Bump CLI version
- [ ] Tag upgrade stop when the schema narrows
- [ ] Changelog entry
`;

function single(content: string, author: string, source: ArtifactSource, at: number): ArtifactVersion[] {
  return [{ id: `${author}-${at}`, author, source, at, note: "Created", content }];
}

export const INITIAL_ARTIFACTS: Artifact[] = [
  {
    id: "architecture",
    name: "Architecture",
    contentType: "markdown",
    source: "user",
    author: "Pavlo",
    owner: "Pavlo",
    visibility: "team",
    updatedAt: NOW - 2 * HOUR,
    commentCount: 3,
    linkedTasks: [TASKS["OS-2849"], TASKS["OS-2850"], TASKS["OS-2851"]],
    versions: [
      {
        id: "a3",
        author: "Claude",
        source: "agent",
        at: NOW - 2 * HOUR,
        note: "Added desktop module and CLI-first rule",
        content: ARCHITECTURE_V3,
      },
      { id: "a2", author: "Pavlo", source: "user", at: NOW - 3 * DAY, note: "Edited", content: ARCHITECTURE_V2 },
      { id: "a1", author: "Pavlo", source: "user", at: NOW - 9 * DAY, note: "Created", content: ARCHITECTURE_V1 },
    ],
  },
  {
    id: "onboarding",
    name: "Onboarding",
    contentType: "markdown",
    source: "user",
    author: "Anna",
    owner: "Anna",
    visibility: "team",
    updatedAt: NOW - 1 * DAY,
    commentCount: 0,
    linkedTasks: [],
    versions: single(ONBOARDING, "Anna", "user", NOW - DAY),
  },
  {
    id: "release",
    name: "Release checklist",
    contentType: "markdown",
    source: "agent",
    author: "Codex",
    owner: "Anna",
    visibility: "team",
    updatedAt: NOW - 4 * DAY,
    commentCount: 1,
    linkedTasks: [TASKS["OS-2836"]],
    versions: single(RELEASE, "Codex", "agent", NOW - 4 * DAY),
  },
  {
    id: "usage-report",
    name: "Usage report, November",
    contentType: "html",
    source: "agent",
    author: "Claude",
    owner: "Pavlo",
    visibility: "team",
    preview: "Spend up 18% on October. Claude Code is 64% of it, Codex 31%. Convoy is the top project; three threads ran past 2M tokens.",
    updatedAt: NOW - 6 * DAY,
    commentCount: 0,
    linkedTasks: [],
    versions: single("<h1>Usage report</h1>", "Claude", "agent", NOW - 6 * DAY),
  },
  {
    id: "plan",
    name: "Plan: Markdown descriptions",
    contentType: "markdown",
    source: "agent",
    author: "Claude",
    owner: "Pavlo",
    visibility: "team",
    updatedAt: NOW - 40 * MIN,
    commentCount: 2,
    ownerTask: TASKS["OS-2850"],
    linkedTasks: [],
    versions: single(PLAN, "Claude", "agent", NOW - 40 * MIN),
  },
];

const Q1 = `# Q1 planning

## Bets

- Project artifacts with version history
- Command palette over every entity

## Not now

- Public sharing links
`;

const RESEARCH = `# Competitor research

Linear Docs: cards with a content preview, projects own docs.

Notion: nested pages, per-page sharing.
`;

INITIAL_ARTIFACTS.push(
  {
    id: "q1",
    name: "Q1 planning",
    contentType: "markdown",
    source: "user",
    author: "Pavlo",
    owner: "Pavlo",
    visibility: "private",
    updatedAt: NOW - 5 * HOUR,
    commentCount: 0,
    linkedTasks: [],
    versions: single(Q1, "Pavlo", "user", NOW - 5 * HOUR),
  },
  {
    id: "research",
    name: "Competitor research",
    contentType: "markdown",
    source: "agent",
    author: "Claude",
    owner: "Pavlo",
    visibility: "private",
    updatedAt: NOW - 2 * DAY,
    commentCount: 0,
    linkedTasks: [],
    versions: single(RESEARCH, "Claude", "agent", NOW - 2 * DAY),
  }
);

INITIAL_ARTIFACTS.push({
  id: "anna-notes",
  name: "Anna's interview notes",
  contentType: "markdown",
  source: "user",
  author: "Anna",
  owner: "Anna",
  visibility: "private",
  updatedAt: NOW - 3 * HOUR,
  commentCount: 0,
  linkedTasks: [TASKS["OS-2850"]],
  versions: single("# Interview notes", "Anna", "user", NOW - 3 * HOUR),
});

export const INITIAL_PINS = ["architecture"];

export const COMMENTS = [
  {
    id: "c1",
    author: "Anna",
    at: NOW - 3 * HOUR,
    quote: "one process per machine",
    body: "Is this still true with project isolation containers?",
  },
  {
    id: "c2",
    author: "Claude",
    at: NOW - 2 * HOUR,
    quote: "Every feature gets a CLI command first.",
    body: "Added from AGENTS.md rule 19.",
  },
];

export const THREAD_MESSAGES = [
  { id: "m1", role: "user" as const, text: "Update the onboarding doc with the sandbox devcontainer steps.", mentions: ["onboarding"] },
  {
    id: "m2",
    role: "agent" as const,
    text: "Updated Onboarding: added steps 4–6 for the sandbox devcontainer. Version 2 is in its history.",
    mentions: [],
  },
];
