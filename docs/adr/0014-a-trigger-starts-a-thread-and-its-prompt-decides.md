# A Trigger starts a thread, and its prompt decides what the event means

Superseded by [ADR 0020](0020-an-automation-pairs-a-trigger-with-an-action.md).

A Trigger is a project rule: one event kind with its filter, a stored thread
composer, and an Acting user. When the event happens, Convoy starts a new
thread as the Acting user with the Trigger's prompt followed by the event's
details. The server creates no task and does not try to tell whether two
events are the same problem. The prompt tells the agent to look for a
related open task first, and the user owns that prompt.

The server keeps only the mechanical part. It reads the state from the
provider instead of trusting the webhook, starts at most one thread per
Trigger and subject (for GitHub checks, one commit on a branch), and stops
at 10 threads per Trigger per hour. For a pull request the Trigger's own
setting picks the subject: each head commit, or the PR as a whole, in which
case later commits go into the PR's thread as messages.

One action is not a prompt. A pull request Trigger can generate a Guide,
which starts the Guide run the Generate guide button starts, with the
project's Guide prompt. A Guide is a record with a checked format that only
a Guide run can submit, so a prompt in a plain thread cannot produce one.

We rejected five alternatives.

- The server creates a bug task per event and dedupes by a key. A failed
  Vercel deployment and a failed Actions run on one commit share no key, and
  a Sentry issue an hour later shares even less. Whether two events are one
  problem is a judgment, so it belongs to the agent. A key-based rule also
  needs code per provider, where a prompt needs none.
- One long-lived triage thread per project that receives every event and
  starts the fix threads. It queues events, so two can never both miss an
  existing task. But its context grows for months, one slow run delays every
  later event, and it adds an agent run between the event and the fix. A
  thread per event can triage and fix in one run.
- Reusing agent automation, which starts a thread when a task is delegated.
  Its trigger and its thread creation run in the browser, and its config
  stores no CLI profile or path, because each delegating user picks their
  own. A webhook arrives with no browser open.
- Pointing a Trigger at a Project agent and taking the prompt and runtime
  from its automation config. One agent could not serve two Triggers with
  different prompts, and editing the agent would silently change every
  Trigger. The Trigger stores its own composer and may name an agent.
- Subscribing the started thread to its branch, as a Pull request watch
  does to a PR, so a second failure after a fix lands in the same thread.
  The fix thread opens a PR and watches it with the watch we have. A failure
  after a direct push starts a new thread, whose prompt finds the open task.

The cost: two unrelated events that arrive at the same moment can each
create a task, since their threads run in parallel. We accept that in v1.
The thread also runs on the Acting user's machine, so a failure while it is
offline waits until it connects. The design it describes was never built. The current behavior is in the
[automations spec](../specs/automations.md).
