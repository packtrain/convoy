/** Mirrors the SDK's `AskUserQuestion` input: options may carry a Markdown `preview`. */
export type PreviewOption = { label: string; description?: string; preview?: string };
export type PreviewQuestion = {
  header: string;
  question: string;
  multiSelect?: boolean;
  options: PreviewOption[];
};

export const QUESTIONS: PreviewQuestion[] = [
  {
    header: "Layout",
    question: "Which layout should the task page use?",
    options: [
      {
        label: "Two columns",
        description: "Description on the left, properties on the right.",
        preview: `┌──────────────────────────────┬──────────────┐
│ Fix the login redirect       │ Status       │
│                              │ In Progress  │
│ Description…                 │              │
│                              │ Assignee     │
│ Activity                     │ Pavlo        │
│ ─ commented 2h ago           │              │
└──────────────────────────────┴──────────────┘`,
      },
      {
        label: "Single column",
        description: "Properties become a strip under the title.",
        preview: `┌──────────────────────────────────────────────┐
│ Fix the login redirect                       │
│ [In Progress] [Pavlo] [High] [Due Dec 21]    │
│──────────────────────────────────────────────│
│ Description…                                 │
│                                              │
│ Activity                                     │
│ ─ commented 2h ago                           │
└──────────────────────────────────────────────┘`,
      },
      {
        label: "Drawer",
        description: "Properties open from a header button.",
        preview: `┌──────────────────────────────────────┬───────┐
│ Fix the login redirect     [Details] │ ░░░░░ │
│──────────────────────────────────────│ ░░░░░ │
│ Description…                         │ ░░░░░ │
│                                      │ ░░░░░ │
└──────────────────────────────────────┴───────┘`,
      },
    ],
  },
  {
    header: "Retry API",
    question: "How should callers retry a failed upload?",
    options: [
      {
        label: "Wrapper function",
        description: "One helper every caller goes through.",
        preview: "```ts\nexport async function withRetry<T>(run: () => Promise<T>, attempts = 3): Promise<T> {\n  for (let i = 1; ; i++) {\n    try {\n      return await run();\n    } catch (error) {\n      if (i === attempts) throw error;\n      await sleep(2 ** i * 100);\n    }\n  }\n}\n```",
      },
      {
        label: "Option on upload()",
        description: "Retries live inside the upload call.",
        preview: "```ts\nawait upload(file, { retries: 3, backoffMs: 200 });\n```",
      },
      { label: "No retries", description: "Fail fast and show the error. No preview on this one." },
    ],
  },
  {
    header: "Checks",
    question: "Which checks should run before merge?",
    multiSelect: true,
    options: [
      {
        label: "Lint",
        preview: "**Runs** `pnpm web:lint`\n\n| Step | Time |\n|---|---|\n| ESLint | ~40s |\n| Prettier | ~8s |",
      },
      {
        label: "Type check",
        preview: "**Runs** `npx tsc --noEmit` in `apps/web`.\n\n- Catches broken imports\n- Slowest step, about 90s",
      },
      { label: "Unit tests", preview: "**Runs** `pnpm web:test:once`.\n\n> Required when `convex/` changed." },
    ],
  },
];
