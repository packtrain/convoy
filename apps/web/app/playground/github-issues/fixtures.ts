import type { Id } from "@/convex/_generated/dataModel";
import type { TimelineThreadRow } from "@/lib/tasks/timeline/rows";

export type IssueState = "open" | "completed" | "not_planned";

export interface IssueLabel {
  name: string;
  /** GitHub's hex color, without `#`. */
  color: string;
}

export interface IssueComment {
  id: number;
  author: string;
  body: string;
  at: number;
}

export interface IssueEvent {
  id: string;
  kind: "labeled" | "assigned" | "referenced" | "closed" | "reopened" | "task";
  text: string;
  at: number;
}

export interface LinkedPullRequest {
  number: number;
  title: string;
  state: "open" | "draft" | "merged" | "closed";
}

export interface Issue {
  number: number;
  repository: string;
  title: string;
  state: IssueState;
  author: string;
  body: string;
  labels: IssueLabel[];
  assignees: string[];
  milestone?: string;
  commentCount: number;
  createdAt: number;
  updatedAt: number;
  pullRequests: LinkedPullRequest[];
  /** Convoy tasks whose ref the issue mentions, or the task created from it. */
  tasks: { refId: string; name: string; type: string }[];
  threads: TimelineThreadRow[];
  subIssues?: { done: number; total: number };
  comments: IssueComment[];
  events: IssueEvent[];
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const now = Date.now();

const BUG = { name: "bug", color: "d73a4a" };
const ENHANCEMENT = { name: "enhancement", color: "a2eeef" };
const CLI = { name: "cli", color: "5319e7" };
const WEB = { name: "web", color: "0e8a16" };
const GOOD_FIRST = { name: "good first issue", color: "7057ff" };
const NEEDS_REPRO = { name: "needs repro", color: "fbca04" };

function thread(id: string, title: string, extra: Partial<TimelineThreadRow> = {}): TimelineThreadRow {
  return {
    threadId: id as Id<"cliThreads">,
    title,
    status: "completed",
    cliType: "claude-code",
    createdAt: now - 3 * HOUR,
    lastActivityAt: now - 2 * HOUR,
    hasUnread: false,
    isDone: false,
    isOwn: true,
    isWorkflowRun: false,
    ...extra,
  };
}

const LEAD: Issue = {
  number: 412,
  repository: "opensana/convoy",
  title: "convoy login hangs when the browser callback port is taken",
  state: "open",
  author: "mkrause",
  body: [
    "`convoy login` waits forever when port 8976 is already in use. No error is printed.",
    "",
    "### Steps",
    "",
    "1. Run anything on 8976: `python -m http.server 8976`",
    "2. Run `convoy login`",
    "3. Approve in the browser",
    "",
    "### Expected",
    "",
    "The CLI picks another port, or fails with a message naming the port.",
    "",
    "CLI 0.48.2 on macOS 15.2. Related to #388.",
  ].join("\n"),
  labels: [BUG, CLI],
  assignees: ["gecko0"],
  milestone: "December",
  commentCount: 3,
  createdAt: now - 3 * DAY,
  updatedAt: now - 2 * HOUR,
  pullRequests: [{ number: 486, title: "fix(cli): fall back to a free port for the login callback", state: "open" }],
  tasks: [{ refId: "OS-2802", name: "convoy login hangs on a taken callback port", type: "bug" }],
  threads: [
    thread("t1", "OS-2802 — fix login callback port", { status: "streaming", createdAt: now - 40 * MINUTE, lastActivityAt: now - MINUTE }),
    thread("t2", "Reproduce #412 on macOS", { createdAt: now - 26 * HOUR, lastActivityAt: now - 25 * HOUR, isDone: true }),
  ],
  comments: [
    {
      id: 1,
      author: "gecko0",
      body: "Reproduced. The server binds with `listen(8976)` and swallows `EADDRINUSE`. I'll make it try the next free port.",
      at: now - 2 * DAY,
    },
    {
      id: 2,
      author: "mkrause",
      body: "Thanks! If it helps, Docker Desktop's extension host also grabs that port sometimes.",
      at: now - 2 * DAY + 3 * HOUR,
    },
    {
      id: 3,
      author: "gecko0",
      body: "Fix is up in #486. @mkrause can you try `npx convoy@0.48.3-next.1 login`?",
      at: now - 2 * HOUR,
    },
  ],
  events: [
    { id: "e1", kind: "labeled", text: "gecko0 added bug and cli", at: now - 3 * DAY + 20 * MINUTE },
    { id: "e2", kind: "assigned", text: "gecko0 self-assigned this", at: now - 2 * DAY - MINUTE },
    { id: "e3", kind: "task", text: "gecko0 created OS-2802 from this issue in Convoy", at: now - 26 * HOUR - MINUTE },
    { id: "e4", kind: "referenced", text: "gecko0 linked pull request #486 that will close this issue", at: now - 2 * HOUR - MINUTE },
  ],
};

export const ISSUES: Issue[] = [
  LEAD,
  {
    number: 409,
    repository: "opensana/convoy",
    title: "Board view: drag a card into an empty column",
    state: "open",
    author: "lena-v",
    body: "Dropping a card on a column with no cards does nothing. The drop target is the last card, and an empty column has none.",
    labels: [BUG, WEB, GOOD_FIRST],
    assignees: [],
    commentCount: 1,
    createdAt: now - 5 * DAY,
    updatedAt: now - 6 * HOUR,
    pullRequests: [],
    tasks: [],
    threads: [],
    comments: [{ id: 4, author: "pt", body: "Confirmed in Safari and Chrome.", at: now - 6 * HOUR }],
    events: [{ id: "e5", kind: "labeled", text: "pt added good first issue", at: now - 6 * HOUR }],
  },
  {
    number: 405,
    repository: "opensana/convoy",
    title: "Support GitLab merge requests in the PR page",
    state: "open",
    author: "sdrozd",
    body: "We host on GitLab. Would love the same PR reader for merge requests.",
    labels: [ENHANCEMENT],
    assignees: ["pt", "gecko0"],
    milestone: "Q1",
    commentCount: 7,
    createdAt: now - 12 * DAY,
    updatedAt: now - DAY,
    pullRequests: [],
    tasks: [{ refId: "OS-2025", name: "Other Git providers", type: "epic" }],
    threads: [],
    subIssues: { done: 1, total: 4 },
    comments: [],
    events: [],
  },
  {
    number: 401,
    repository: "opensana/convoy-docs",
    title: "Self-hosting guide skips the Convex admin key step",
    state: "open",
    author: "ana-k",
    body: "Step 4 assumes the admin key is already in `.env`.",
    labels: [NEEDS_REPRO],
    assignees: [],
    commentCount: 0,
    createdAt: now - 2 * DAY,
    updatedAt: now - 2 * DAY,
    pullRequests: [],
    tasks: [],
    threads: [thread("t3", "Check self-hosting guide step 4", { status: "waiting_input", lastActivityAt: now - 10 * MINUTE })],
    comments: [],
    events: [],
  },
  {
    number: 398,
    repository: "opensana/convoy",
    title: "Thread search ignores messages older than 30 days",
    state: "open",
    author: "pt",
    body: "Search covers recent messages only.",
    labels: [BUG, WEB],
    assignees: ["pt"],
    commentCount: 2,
    createdAt: now - 9 * DAY,
    updatedAt: now - 3 * DAY,
    pullRequests: [{ number: 471, title: "feat(threads): index old messages", state: "draft" }],
    tasks: [],
    threads: [],
    comments: [],
    events: [],
  },
  {
    number: 388,
    repository: "opensana/convoy",
    title: "convoy login: support headless machines",
    state: "completed",
    author: "mkrause",
    body: "Print a device code instead of opening a browser.",
    labels: [ENHANCEMENT, CLI],
    assignees: ["gecko0"],
    commentCount: 4,
    createdAt: now - 30 * DAY,
    updatedAt: now - 8 * DAY,
    pullRequests: [{ number: 440, title: "feat(cli): device-code login", state: "merged" }],
    tasks: [{ refId: "OS-2410", name: "Device-code login", type: "feature" }],
    threads: [],
    comments: [],
    events: [],
  },
  {
    number: 377,
    repository: "opensana/convoy",
    title: "Dark mode for emails",
    state: "not_planned",
    author: "lena-v",
    body: "Emails render light in dark-mode clients.",
    labels: [ENHANCEMENT],
    assignees: [],
    commentCount: 2,
    createdAt: now - 45 * DAY,
    updatedAt: now - 20 * DAY,
    pullRequests: [],
    tasks: [],
    threads: [],
    comments: [],
    events: [],
  },
];

export const OPEN_COUNT = 23;
export const CLOSED_COUNT = 141;
