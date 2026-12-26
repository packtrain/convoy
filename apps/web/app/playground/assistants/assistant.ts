import type { Character, Tint } from "./assistant-avatar";

export const models = [
  { id: "gpt-5.5", label: "GPT-5.5", cli: "codex" },
  { id: "gpt-5.6-sol", label: "GPT-5.6 Sol", cli: "codex" },
  { id: "opus-5-5", label: "Opus 5.5", cli: "claude-code" },
  { id: "sonnet", label: "Sonnet", cli: "claude-code" },
] as const;
export type Model = (typeof models)[number];
export type Attachment = { kind: "file" | "task" | "pr"; name: string };
export interface RunMessage {
  effort?: string;
  attachments?: Attachment[];
  user?: boolean;
  release?: boolean;
  text: string;
  at: number;
  model: Model;
  profile: string;
}

export interface Chat {
  draft: string;
  nextModel?: Model;
  nextEffort?: string;
  attachments?: Attachment[];
  messages: RunMessage[];
}

export interface Assistant extends Chat {
  id: string;
  effort?: string;
  tint?: Tint;
  model: Model;
  profile: string;
  sides?: Record<string, Chat>;
  tasks?: { title: string; done: boolean }[];

  name: string;
  portrait: Character;
  job?: string;
  pinned?: boolean;
  unread?: boolean;
  memory: string;

  review?: {
    question: string;
    decision?: "sent" | "skipped";
    paused?: boolean;
  };
}

export interface Workspace {
  selected: number;
  assistants: Assistant[];
}

function example(name: string, portrait: Character, job: string, time: string, text: string): Assistant {
  const defaults = { model: models[0], profile: "MacBook Pro" };
  const at = Date.parse(time);
  return {
    id: name,
    name,
    portrait,
    job,
    ...defaults,
    draft: "",
    memory: "",
    messages: [{ at, text, ...defaults }],
  };
}

export const convoy: Workspace = {
  selected: 0,
  assistants: [
    {
      name: "Docs",
      id: "docs",
      model: models[0],
      profile: "MacBook Pro",
      tasks: [
        "Confirm the CLI release date",
        "Update the sign-in example",
        "Check CI token examples",
        "Draft release notes",
        "Review merged PRs",
      ].map((title, i) => ({ title, done: i >= 3 })),
      portrait: "Inky",
      pinned: true,
      job: "Draft release notes and keep public examples up to date.",
      draft: "",
      memory: "- Use pnpm in code examples.\n- Ask before contacting a teammate.",
      messages: [
        {
          user: true,
          text: "Draft release notes every morning. Ask before messaging anyone.",
          at: Date.parse("2026-12-24T16:32"),
          model: models[0],
          profile: "MacBook Pro",
        },
        {
          text: "I’ll check merged PRs at 9 AM each day and save a private draft.",
          at: Date.parse("2026-12-24T16:33"),
          model: models[0],
          profile: "MacBook Pro",
        },
        {
          release: true,
          text: "Six PRs merged overnight. The biggest change is browser sign-in for the CLI.",
          at: Date.parse("2026-12-25T10:24"),
          model: models[0],
          profile: "MacBook Pro",
        },
      ],
      review: { question: "Hey Maya, when does browser sign-in ship for everyone?" },
    },
    {
      ...example(
        "Triage",
        "Ember",
        "Find duplicate bug reports.",
        "2026-12-25T09:42",
        "I found two similar reports about missing notifications. Should I compare the steps to reproduce them?"
      ),
      pinned: true,
      unread: true,
    },
    {
      ...example(
        "Scout",
        "Moss",
        "Look for changes in developer tools.",
        "2026-12-25T09:16",
        "Three new SDK releases this week. I checked the migration guides and found one breaking change in the auth package."
      ),
      unread: true,
    },
    example(
      "Code review",
      "Shell",
      "Review incoming pull requests.",
      "2026-12-25T08:55",
      "All checks passed on #841. The only thing left is a second review."
    ),
    example(
      "Design",
      "Mochi",
      "Check designs against our UI guidelines.",
      "2026-12-24T16:40",
      "The mobile mockups are ready. I added a back button to the conversation header."
    ),
    example(
      "Standup",
      "Avery",
      "Prepare a morning summary.",
      "2026-12-24T16:40",
      "I wrote up the team update and linked the three open pull requests."
    ),
    example(
      "Ops",
      "Chip",
      "Check nightly builds.",
      "2026-12-21T14:00",
      "The nightly build finished in 8 minutes. All environments are healthy."
    ),
    example(
      "Research",
      "Grace",
      "Collect feedback on the onboarding flow.",
      "2026-12-18T12:30",
      "I grouped the interview notes by where people got stuck."
    ),
  ],
};

export function latest(assistant: Assistant) {
  const { messages, review } = assistant;
  const last = messages.at(-1);
  if (!last) return { text: "Start a conversation", time: "Now" };
  const date = new Date(last.at);
  const time =
    date.toDateString() === new Date().toDateString()
      ? date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
      : date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  if (!last.release) return { text: last.text, time };
  if (!review?.decision) return { text: "Can I check the date with Maya?", time };
  return {
    text: review.decision === "sent" ? "Waiting for Maya to reply." : "Nothing was shared.",
    time: "Just now",
  };
}
