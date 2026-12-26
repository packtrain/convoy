import { threads } from "../fixtures";

export const sections = [
  { id: "running", title: "Running", description: "Agents currently working.", label: "Running" },
  { id: "waiting_input", title: "Waiting for your input", description: "Agents asked a question and are blocked until you answer.", label: "Waiting for input" },
  { id: "failed", title: "Failed", description: "Runs that stopped with an error and can be retried.", label: "Failed" },
  { id: "needs_review", title: "Needs your review", description: "Finished threads you haven't marked as done yet.", label: "Needs review" },
  { id: "done", title: "Done", description: "Threads you marked as done, newest first.", label: "Done" },
] as const;

export const watchThreads = [
  { ...threads[0], status: "needs_review", project: "Northstar", cli: "codex", branch: "fix/delivery-retries", added: 86, removed: 12 },
  { ...threads[1], status: "waiting_input", project: "Northstar", cli: "claude-code", branch: "plan/webhook-delivery", added: 24, removed: 3, result: "Should retries share the original event's idempotency key? I need your decision before updating the delivery plan.", checks: [] },
  { ...threads[2], status: "needs_review", project: "Northstar", cli: "codex", branch: "feat/delivery-filters", added: 42, removed: 8 },
  { id: "NS-135", type: "feature", title: "Add event payload previews", age: "Now", status: "running", project: "Northstar", cli: "codex", branch: "feat/payload-preview", added: 31, removed: 4, prompt: "Add a JSON preview to the event details.", intro: "I'll check the existing event detail view.", tools: [{label: "Read event details", detail: "src/events/detail.tsx"}], result: "I'm updating the payload renderer and checking large event bodies.", checks: [] },
  { id: "DOC-28", type: "task", title: "Document webhook authentication", age: "4m", status: "waiting_input", project: "Documentation", cli: "claude-code", branch: "docs/webhook-auth", added: 48, removed: 2, prompt: "Document authentication for incoming webhooks.", intro: "I've compared the endpoint examples with the authentication code.", tools: [{ label: "Read authentication guide", detail: "docs/webhooks/authentication.md" }], result: "Should the guide recommend a separate signing secret for each environment? I'm waiting for your decision before finishing the examples.", checks: [] },
  { id: "WEB-41", type: "bug", title: "Fix the signup form validation", age: "8m", status: "failed", project: "Website", cli: "codex", branch: "fix/signup-validation", added: 18, removed: 6, prompt: "Fix validation on the signup form and run its tests.", intro: "I'll check the validation rules and the form tests.", tools: [{ label: "Run form tests", detail: "pnpm test signup" }], result: "The run stopped because the test browser could not start. The validation change is saved, but verification is incomplete.", checks: [] },
  { id: "NS-119", type: "bug", title: "Fix duplicate event timestamps", age: "1h", status: "done", project: "Northstar", cli: "claude-code", branch: "fix/event-timestamps", added: 12, removed: 5, prompt: "Fix duplicate timestamps in the event log.", intro: "I traced the duplicate entries to the event serializer.", tools: [{label: "Update event serializer", detail: "src/events/serialize.ts"}], result: "Duplicate timestamps are fixed and the regression tests pass. This thread has been marked as done.", checks: ["Event ordering tests pass"] },
] as const;

/** Northstar's own Watch Tower, which the hero's sidebar opens. */
export const projectThreads = [
  ...watchThreads.filter((thread) => thread.project === "Northstar"),
  { id: "NS-124", type: "task", title: "Review the event schema", age: "2d", status: "failed", project: "Northstar", cli: "claude-code", branch: "review/event-schema", added: 18, removed: 6, prompt: "Review the event schema and check it against the stored events.", intro: "I'll compare the schema with a sample of stored events.", tools: [{ label: "Run schema tests", detail: "pnpm test events" }], result: "The run stopped because the test database could not start. The schema notes are saved, but verification is incomplete.", checks: [] },
] as const;

// The Watch Tower feature page: Northstar seen by Alex Morgan, and Alex's own threads. Team titles: watch-tower-view.ts.
export type Bucket = "running" | "waiting_input" | "failed" | "needs_review" | "done";
export type Row = { title: string; unread?: boolean; /** A thread group: its live child count. */ group?: number; cli: "codex" | "claude-code"; age: string; project?: string; owner?: string; branch?: string; task?: { id: string; type: "bug" | "feature" | "task" | "epic"; /** Shown when it differs from the title. */ name?: string }; added?: number; removed?: number };
type Board = Partial<Record<Bucket, Row[]>>;

export const teamSections = { running: ["Running", "Agents working, and PR checks running."], waiting_input: ["Waiting for input", "Waiting for the thread owner's input."], failed: ["Failed", "Runs that stopped with an error."], needs_review: ["Needs review", "Finished threads awaiting their owner's review."], done: ["Done", "Threads marked done by their owner."] } as const;
export const mineSections = { running: ["Running", "Agents working, and PR checks running."], waiting_input: ["Waiting for your input", "Agents asked a question and are blocked until you answer."], failed: ["Failed", "Runs that stopped with an error and can be retried."], needs_review: ["Needs your review", "Finished threads you haven't marked as done yet."], done: ["Done", "Threads you marked as done, newest first."] } as const;

const retries: Row = { title: "Add retry handling for failed deliveries", cli: "codex", age: "Just now", branch: "fix/delivery-retries", task: { id: "NS-142", type: "bug" }, added: 86, removed: 12 };
const attempts: Row = { title: "Show attempts in the delivery history", unread: true, cli: "codex", age: "2h ago", branch: "feat/attempt-history", task: { id: "NS-148", type: "feature" }, added: 54, removed: 9 };
const pick: Row = { title: "Pick a retry limit", cli: "claude-code", age: "1m ago", branch: "plan/retry-limit" };
const payload: Row = { title: "Add event payload previews", cli: "claude-code", age: "2m ago", owner: "Priya Shah" };
const filters: Row = { title: "Keep delivery filters in the URL", cli: "codex", age: "6m ago", owner: "Maya Chen" };
const plan: Row = { title: "Review the webhook delivery plan", cli: "claude-code", age: "1h ago", owner: "Sam Rivera" };

// Northstar's Watch Tower on All threads: Alex's rows carry branch, task and diff; a teammate's carry the owner.
export const team: Board = {
  waiting_input: [pick, filters],
  failed: [{ title: "Run the delivery load test", cli: "codex", age: "31m ago", owner: "Priya Shah" }],
  needs_review: [plan, attempts],
};
export const hero: Board = { running: [payload], waiting_input: [filters], needs_review: [plan] };

// Alex's own Watch Tower: every project in the organization.
const docs: Row = { title: "Document webhook authentication", cli: "claude-code", age: "4m ago", project: "Documentation", branch: "docs/webhook-auth", task: { id: "DOC-28", type: "task" }, added: 48, removed: 2 };
const signup: Row = { title: "Fix the signup form validation", cli: "codex", age: "8m ago", project: "Website", branch: "fix/signup-validation", task: { id: "WEB-41", type: "bug" }, added: 18, removed: 6 };
export const mine: Board = {
  running: [retries],
  waiting_input: [pick, docs],
  failed: [{ title: "Fix the worker test", cli: "codex", age: "3m ago", branch: "fix/worker-test", added: 7, removed: 3 }, signup, { title: "Review the retry changes", cli: "codex", age: "52m ago", group: 3, branch: "fix/delivery-retries", task: { id: "NS-142", type: "bug", name: "Add retry handling for failed deliveries" } }],
  needs_review: [attempts, { title: "Add a replay button to deliveries", cli: "codex", age: "3h ago", branch: "feat/replay-delivery", task: { id: "NS-150", type: "feature" }, added: 112, removed: 17 }, { title: "Explain retry limits in the guide", cli: "claude-code", age: "5h ago", project: "Documentation", branch: "docs/retry-limits", task: { id: "DOC-31", type: "task" }, added: 36, removed: 4 }],
  done: [{ title: "Fix duplicate event timestamps", cli: "claude-code", age: "Yesterday", branch: "fix/event-timestamps", task: { id: "NS-119", type: "bug" }, added: 12, removed: 5 }, { title: "Add event type filters", cli: "codex", age: "Yesterday", branch: "feat/event-filters", task: { id: "NS-131", type: "feature" }, added: 64, removed: 11 }],
};
export const question = "Should a delivery stop retrying after five attempts or after ten? I need your decision before I change the worker.";

// Usage → project-usage-dashboard.tsx, last 30 days.
export const members = [["Alex Morgan", 412.8], ["Maya Chen", 286.15], ["Priya Shah", 174.4], ["Sam Rivera", 91.25]] as const;
export const models = [["claude-opus-5-5", "38.2m", 61, 598.3, "var(--chart-1)"], ["gpt-6.2", "19.6m", 31, 301.75, "var(--chart-2)"], ["claude-sonnet-5-5", "5.1m", 8, 64.55, "var(--chart-3)"]] as const;
export const tasks = [["NS-142", "Add retry handling for failed deliveries", "9.4m", 14, 162.4], ["NS-139", "Review the webhook delivery plan", "6.8m", 9, 118.9], ["NS-150", "Add a replay button to deliveries", "4.1m", 6, 71.2], ["NS-136", "Keep delivery filters in the URL", "2.9m", 5, 48.35]] as const;
