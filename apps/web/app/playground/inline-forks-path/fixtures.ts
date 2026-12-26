export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  at: number;
  durationMs?: number;
  streaming?: boolean;
  /** An inline fork that already exists under this reply. */
  fork?: ChatMessage[];
}

const start = new Date(2026, 11, 22, 9, 0).getTime();
const minutes = (count: number) => start + count * 60_000;

const user = (id: string, at: number, text: string): ChatMessage => ({ id, role: "user", at: minutes(at), text });
const reply = (id: string, at: number, seconds: number, text: string, fork?: ChatMessage[]): ChatMessage => ({
  id, role: "assistant", at: minutes(at), durationMs: seconds * 1000, text, fork,
});

const EXISTING_FORK: ChatMessage[] = [
  user("f1", 4, "What about webhooks that were already queued before this ships?"),
  reply("f2", 5, 9, "They keep their old shape: no `attempt` field. The worker reads a missing `attempt` as `0`, so they get the full five tries."),
  user("f3", 6, "And if someone rolls back?"),
  reply("f4", 7, 12, "The old worker ignores `attempt` and retries forever, as it does today. Nothing is lost, but a dead endpoint gets hit again until you roll forward."),
  user("f5", 9, "Is five tries enough? Stripe does more."),
  reply("f6", 10, 14, "Stripe retries for three days. Five tries with this backoff covers about 30 minutes. For a deploy or a restart that's plenty, for a weekend outage it isn't."),
  user("f7", 12, "How long would eight tries cover?"),
  reply("f8", 13, 8, "About four hours. Each try waits twice as long as the last:\n\n| Tries | Covers |\n|---|---|\n| 5 | 30 min |\n| 8 | 4 h |\n| 12 | 2.8 days |"),
];

export const THREAD: ChatMessage[] = [
  user("m1", 0, "Failed webhooks retry forever. Add a limit and back off between tries."),
  reply(
    "m2", 2, 48,
    "Each delivery now stores an `attempt` count. The worker doubles the wait after every failure and stops after five tries.\n\nA delivery that runs out of tries moves to `failed` and shows up in the webhook log.",
    EXISTING_FORK,
  ),
  user("m3", 15, "Good. Let people resend a failed one from the log."),
  reply(
    "m4", 18, 71,
    "The webhook log has a **Resend** button on failed rows. It creates a new delivery with the same payload and leaves the failed row in place, so the history stays accurate.\n\nOnly project admins see the button.",
  ),
  user("m5", 21, "Add tests for both, then commit."),
  reply("m6", 24, 96, "Committed as `4be19c2`. Seven new tests cover the backoff, the five-try limit, resending, and the admin check. All of them pass."),
];

export const FORK_ANSWERS = [
  "Yes. The change is small, since the code for it is already there. I'd add one optional field and leave every existing row alone.\n\nI haven't edited anything. Say so if you want me to.",
  "It only affects new deliveries. Anything already in the log keeps its current status, and the main conversation doesn't see what we discuss here.",
];

export const THREAD_ANSWERS = ["Done. This reply is in the main conversation, so it knows nothing about the inline forks above it."];
