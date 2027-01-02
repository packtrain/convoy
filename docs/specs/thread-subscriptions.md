# Thread subscriptions

A thread that spawns another thread can subscribe to its status changes.
When the spawned thread finishes, fails, is stopped, or asks a question,
Convoy sends a message into the subscribed thread. A coordinator can then keep
going without a person relaying what happened. A thread can also
[answer another thread's question](#answering), subscribed or not.

Tracking: OS-3031. Status: slices 1 (finished, failed, stopped) and 2
(questions, OS-3179) are built. Slices 3 and 4 are planned.

## Words

- **Child**: the spawned thread. Its subscriptions are stored on it.
- **Subscriber**: the thread whose agent created the child and gets the
  messages.

## Subscribing

- Only the agent that creates the child can subscribe: when it creates it, or
  [later](#subscribing-later).
  - `convoy threads create --subscribe` subscribes to every event.
    `--subscribe finished,failed` subscribes to the named ones.
  - MCP `create_thread` takes `subscribe`, an array of event names.
  - Both create paths take it, with or without `--source` /
    `sourceThreadId`. Without the flag there is no subscription.
- **The subscriber is the caller's own thread, read from the run's signed
  CLI thread context** ([ADR 0017](../adr/0017-a-threads-writes-carry-a-signed-context.md),
  [agent attribution](agent-attribution.md#the-signed-cli-thread-context)),
  never from a thread id the model types. `convoy` commands send it from
  `CONVOY_THREAD_CONTEXT`; MCP calls from the `X-Convoy-Thread-Context`
  header, or `_convoyThreadContext` on opencode. `--source` keeps its own job,
  the target the child inherits: when it names a container or another
  thread, the subscriber is still the caller's thread. [Answering](#answering)
  uses the same identity.
- **Fail closed.** Attribution accepts a bad token and credits the write
  without it; a subscription does not. With no valid `kind: "thread"` context
  the create fails and no thread is created. The `mcpClient` token the MCP
  endpoint signs for itself names no thread, so it does not count.
  - No `THREAD_CONTEXT_SECRET` on the backend: no context is minted, so
    subscribing is off. "Subscribing needs signed thread contexts, which this
    Convoy deployment has off. Set THREAD_CONTEXT_SECRET on the backend."
  - No context: "Subscribe from an agent's run in a Convoy thread: Convoy names
    the subscriber from the run's signed thread context. Over MCP that needs
    Convoy CLI 0.201.0 or later, so upgrade an older CLI." CLIs below 0.201.0
    send no MCP header.
- The context's thread must be the key's member's, live, and in the child's
  project ("A thread can subscribe only to threads in its own workspace"):
  `createThreadCore` authorizes the child's project against the key's scope,
  so this keeps the messages inside it. A workflow's lane thread is refused,
  for the reason a lane can't watch a pull request
  ([Pull request watch](pull-request-watch.md#turning-a-watch-on-and-off)): a
  message would start a run between the workflow's steps.
- The context identifies the caller; it is not a security boundary. It is
  signed, not encrypted, and another agent of the same member could copy it.
  That is acceptable: the member's key can already do the same from the UI.
  Subscribing reads the thread row the context names and the child's
  `subscribers`, never the streaming message, so ADR 0017's reason to keep
  run state out of writes does not apply.
- Events: `finished`, `failed`, `stopped`, `question`. An unknown name is
  refused.
- `cliThreads.subscribers` holds the list: one entry per subscriber, with its
  `threadId`, `events`, `failures` (the failed runs in a row) and `endsAt`
  (the cutoff, below). Creation writes one entry. More subscribers later need
  no migration.

### Subscribing later

`convoy threads subscribe <threadId> [--events <list>]` subscribes the caller's
thread to a child it started without `--subscribe`, or that it unsubscribed
from. Without `--events` it picks every event.

- The checks are the ones above, plus: the caller's thread must have created the
  child. `cliThreads.createdByThreadId` records that at creation, from the signed
  context. It isn't `spawnedByThreadId`, which holds the thread or group the
  create named as its source. A child created by a person, or before this field
  existed, has none and can't be subscribed to.
- Only the creator may subscribe, so a child never subscribes to its parent. Two
  threads subscribed to each other would start each other's runs forever.
- It replaces the thread's entry: the new event list, no failures, no cutoff.
  Its `startsAt` is the time of the call. An event emitted before that is not
  sent, even when its delivery was already scheduled. One emitted in the same
  millisecond is sent: an extra message is better than a lost one.
- With `question` picked, Convoy sends a question that is already open right
  away. Without this, a coordinator that subscribes late never hears about it.
- No MCP tool: subscribing needs a Convoy thread's signed context, and such a
  thread has a shell with `convoy` in it.

## Which waits are questions

`cliInteractionRequests` holds every prompt a run waits on.
`parseAgentQuestions` (`cli/lib/waitingInput.ts`) decides which of them another
thread's agent may see and answer. The rest stay with a person:

- **Tool approvals** (`kind: "tool-approval"`).
- **Plan approvals** (`kind: "plan-approval"`), until slice 3.
- **MCP elicitations** (`elicitation: true`). Their `kind` is `question`, but
  Codex asks for MCP tool approval through them, and a URL one can be a
  sign-in.
- **A request with a secret field** (`isSecret`). The answer would pass through
  a transcript.
- **Questions that share a key.** A runtime reads each answer by the question's
  ID, else its text, so two questions with the same text and no IDs would both
  get the last answer.
- **A question that repeats an option label.** An answer names its option by
  label, and Antigravity cancels one that fits two options.
- **A question with no text**, or a payload Convoy can't read.

Two more waits send nothing:

- A question the run doesn't stop for (`isBlocking: false`, Codex's async ones)
  emits no `thread.waiting_input`. It can still be answered by its request ID, but
  `openQuestions` leaves it out.
- A run that ended awaiting input, like a Codex plan proposal or Antigravity's
  `ask_question`, has no request. Its answer is the next message
  (`convoy threads send`).

## What Convoy sends

| Event | Bus event | Message |
|---|---|---|
| `finished` | `thread.completed` | `Thread "<title>" (<id>) finished.` and its last reply |
| `failed` | `thread.failed`, not a stop | `Thread "<title>" (<id>) failed: <error>` and its last reply |
| `question` | `thread.waiting_input` with an `interactionRequestId` | `Thread "<title>" (<id>) asked a question and waits for the answer.`, the questions with their options, and the `convoy threads answer` command with the request ID |
| `stopped` | `thread.failed` from a stop | `Thread "<title>" (<id>) was stopped by the user.`, `… by thread "<title>" (<id>).`, or `… was stopped.` |

- A stop is "by the user" only when a person pressed Stop in the app: the
  stop came without an API key, and the event carries `stoppedByUser`. The
  notification actor is no proof of that, since an API-key stop sets it too.
- A stop names the stopping thread from `stoppedBy` (`--source-thread`,
  `sourceThreadId`), else from the caller's signed thread context, which
  `convoy threads stop` and MCP `stop_thread` send. The context only names
  the stopper on the event; it doesn't change the stopped message or the
  owner's notification. An API caller with neither reads "was stopped."

- The last reply is the run's text as `list_thread_messages` returns it
  (`composeAgentMessageText`): the tail of the run, at most 4,000
  characters. When it was cut, the message says so and points to the thread
  in Convoy, also when the tail held no text. `convoy threads messages` has
  the same cap, so it can't show more.
- When a [continuation](scheduled-thread-messages.md#usage-limit-continuation) is
  pending on the failed thread, the `failed` message adds after its first line:
  "It continues by itself at <ISO time>. Don't start a replacement." (OS-3486).
  Without it a coordinator starts a second thread, and both do the same work
  after the reset. `deliver` runs after `fail` commits, so it reads the row
  `fail` scheduled. With none pending (setting off, cap reached, deleted before
  the delivery), the message has no such line.
  - On the fifth failure in a row, which ends the subscription, the message
    also says how to hear of the continued run: "To hear how it ends, subscribe
    again with `convoy threads subscribe <id>`."
- After the last reply, a `finished` or `failed` message lists the reply's
  files: each name and the reference `convoy threads attach --reuse` takes, also
  when the reply has no text. See
  [Reusing a reply file](cli-message-attachments.md#reusing-a-reply-file-os-3466).
- A question message says to leave the question to the user, unless the user
  asked the subscriber to answer on their behalf. The rule is only there and in
  the MCP tool's description, not in the `convoy` skill.
- The question text is cut at 4,000 characters, and the message then points to
  `convoy threads get`. Option previews are left out.
- A failed run retried before its delivery ran is gone, with its error and
  reply: the message says the run was retried before Convoy read it. The
  retried run reports its own outcome.
- Every message ends with how to unsubscribe:
  `convoy threads unsubscribe <id>`.
- A stop reports facts only. It names who stopped the run when Convoy knows
  it and gives no restart advice. A stop is not a crash and does not count
  toward the failure limit. A stop the subscriber made itself is not sent:
  it already knows.
- The child's own manual report (`send_thread_message`) does not suppress
  the automatic `finished` message in v1.
- A finished run whose thread still has queued input emits no
  `thread.completed`, so nothing is sent until the queue drains. When
  `messages.fail` holds that input instead (OS-3288), it emits `thread.failed`
  at once.

## Delivery

- `threadSubscriptionsFanout` (`cli/threads/subscriptions.ts`) is registered
  on the event bus next to notifications, for `thread.completed`,
  `thread.failed` and `thread.waiting_input`. It reads the child, and for each entry that wants the event
  it schedules one `deliver` mutation. The fifth failure is scheduled even
  when failures weren't picked, since it carries the ending. An event emitted
  after an entry's cutoff (below) is never scheduled.
- Each `deliver` is one scheduled mutation for one event and one subscriber.
  Convex runs a scheduled mutation exactly once and retries it on its own
  transient errors, so the message is queued at most once and the queue and
  the entry update commit together. The task's plan named explicit retries
  after 5 s, 30 s and 2 min. They are not built: an app error would fail
  each retry the same way, and Convex already retries system errors. A failed
  `deliver` shows in the Convex logs.
- Before it queues, `deliver` checks that the child and the subscriber exist
  and are not deleted, and that the entry is still on the child. A deleted
  subscriber removes the entry.
- For a question it also checks that the exact request is still pending, its
  lease hasn't expired, its CLI is online, and an agent may answer it. The request's
  `sentToThreadIds` then records the subscriber in the same transaction, so
  subscribing again, or racing the event, never sends it twice.
- The message goes through the Pull request watch's path
  (`queueAsThreadOwner`): it runs as the subscriber's owner on the
  subscriber's last-used model. An idle subscriber becomes pending, and a busy
  one picks it up on its next run. When the owner lost the project or the
  subscriber's profile is gone, nothing is sent and the entry is removed.
- `cliMessages.sentBy` gets the kind
  `{ kind: "threadSubscription", threadId }`, with the child's id.
- A queued message counts as delivered even when the subscriber is busy or
  its CLI is offline.

## The message badge

The bubble uses the foreign background
([agent-sent messages](cli-thread-agent-sent-messages.md)). Its badge is a
`BellRing` icon with "Subscription", in the history and in the queued strip.

- In the owner's own transcript the history badge is a menu button with one
  item, **Unsubscribe**. It sends the host thread as `subscriberThreadId`, so
  it removes only that thread's entry. A fork copies the message, so its
  badge names the fork, which is not subscribed: the toast then reads "This
  thread isn't subscribed to that one." and nothing changes.
- The handler is one of the thread view's write handlers, so a shared viewer
  and the fork's prefix of the original thread get a static badge. The
  queued strip's badge is static too.
- Unsubscribing twice changes nothing, so older messages keep the item
  without a read per badge.

## Answering

`convoy threads answer <threadId> --request <requestId> --answer <text>` and MCP
`answer_thread_question` answer one open question, and the child's run goes on.
The user can ask a stronger model in another thread to look into a question and
answer it.

- **No subscription is needed.** The caller is a live thread of the child's
  owner, named by the signed thread context as in
  [Subscribing](#subscribing), and its key must reach the child's project.
  With no valid context the answer is refused. Unsubscribing doesn't take the
  ability away. A thread can't answer its own question.
- **The exact request.** The request must belong to that thread, be a
  [question an agent may answer](#which-waits-are-questions), and still be
  pending. Its CLI must be online, since nothing else reads the answer
  ([interactive approvals](cli-interactive-approvals.md#signaling-table-cliinteractionrequests)).
  A second answer is refused, not ignored: the agent must know its answer
  wasn't used.
- **Finding it.** The subscription message has the request ID. For everyone
  else, `convoy threads get` and MCP `get_thread` add `openQuestions` while the
  run waits on a question: `requestId`, `askedAt`, and the `questions`.
- **One answer per question, in order.** An answer is an option's label exactly
  as written, labels joined with ", " when the question takes several, or free
  text. Convoy stores it untrimmed, since two labels can differ by a space. When
  the runtime takes only its own options (`isOther: false`), any other text is
  refused, because the CLI would drop it. The stored `responseJson` has the
  question card's shape.
- **Who answered.** `cliInteractionRequests.answeredByThreadId` holds the
  answering thread; it is absent when a person answered. No screen shows it yet.

## When a subscription ends

- **Unsubscribe.** `convoy threads unsubscribe <threadId>`, MCP
  `unsubscribe_thread(threadId)`, or the badge's menu. `threadId` is the
  child. The CLI and MCP remove every entry on the child (v1 has at most
  one); the badge removes its own thread's. Each returns whether one was
  removed. Only the owner can unsubscribe. Unsubscribing stops later
  messages, including a `deliver` already scheduled, but does not stop either
  thread or take back a message already queued.
- **Either thread is deleted.** A deleted child sends nothing (its delete
  emits `thread.failed`, which `deliver` drops). A deleted subscriber's entry
  is removed on the next delivery.
- **5 failed runs in a row.** A finished run breaks the streak, and a stop
  neither breaks nor extends it.
  - The streak is counted as each run settles, in the mutation that emits its
    event (`recordSubscriptionOutcome` in `cli/threads/lib/lifecycle.ts`,
    called from `messages.complete`, `messages.fail` and
    `runControl.failStreamingChat`). Those mutations write the child's row, so
    they run in run order. The entry's `failures` holds the count. Event
    selection, Retry deleting a failed run, and stops don't change it.
  - The fifth failure freezes the cutoff: it stamps the entry's `endsAt` with
    that mutation's time, which is its event's `emittedAt` (Convex freezes
    `Date.now()` for a mutation). Later outcomes no longer count.
  - Separate ingests can dispatch out of order
    ([event bus](internal-event-bus.md#delivery-semantics)), so each
    delivery compares its event's `emittedAt` with `endsAt`: an earlier
    event is delivered as usual, the fifth failure's own adds that Convoy
    ended the subscription and removes the entry, and a later event is
    dropped. So a success after the fifth failure can't undo it, and an
    earlier failure delivered late can't claim it.
- Successful completion does not end it: when the subscriber asks the child
  for changes, the next run reports again.
- Marking the subscriber Done does not end it, whoever marked it. A new
  subscription message reopens it, as any queued message does
  ([read state](cli-thread-read-state.md#done-state-os-1382)).

## Cost

- One read of the child per `thread.completed` and `thread.failed` event,
  in the bus handler. A thread with no subscribers stops there.
- At creation: one read of the context's thread, shared with the
  Automation-rounds lookup.
- Per settled run of a subscribed child: one read of the child, and one write
  of it when the failure count changes. A thread with no subscribers costs
  the read only, in a mutation that already wrote it.
- Per delivery: reads of the child, the subscriber, its profile, the
  owner's project access, the run's message and up to 40 chunk rows; writes of the queued
  message, its chunk, and the subscriber's thread row (as any send). The
  child's row is written only when an entry is removed. A `failed` delivery
  also reads the child's pending scheduled messages (at most 20).
- A question: one read of the child per blocking prompt in any thread. For a
  subscribed child, each delivery adds a read and a write of the request and a
  read of its session.
- An answer: reads of the child, the caller's thread, the request, its session
  and the thread's pending requests; writes of the request and the child.
- `threads get` and `get_thread` run one more query, only while the thread waits
  on a prompt.
- No new subscriptions or queries on the client: the badge reads nothing.

## Slices

1. **Finished, failed, or stopped.** Built. The `--subscribe` flag and the
   MCP parameter, the subscriber from the thread context,
   `cliThreads.subscribers`, the bus handler, stop attribution on the event,
   the badge, the failure limit, and unsubscribe from the CLI, MCP, and the
   badge.
2. **Questions.** Built (OS-3179). The `question` event, `convoy threads
   subscribe`, `convoy threads answer` and MCP `answer_thread_question`, and
   `openQuestions` on `threads get`. Any thread of the owner may answer, which
   replaces the first plan's rule that only a subscriber could.
3. **Plan approvals.** `convoy threads answer --approve-plan`, and plan
   feedback through `convoy threads send`.
4. **Never started.** A child still pending 10 minutes after creation reports
   to its subscriber once.
