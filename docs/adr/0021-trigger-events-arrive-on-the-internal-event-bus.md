# Every Trigger event arrives on the internal event bus

Supersedes [ADR 0015](0015-triggers-are-their-own-domain.md).

When Convoy saves a change to a task, a pull request, or an issue, the
producer emits an event on the internal event bus. Automations is one
registered handler there, next to notifications. The handler finds the
Automations that match and schedules one mutation per match, so one
Automation cannot block another or delay notifications. A later integration,
such as HubSpot, emits its events on the same bus.

ADR 0015 rejected the bus for provider events. Its reasons were that a
provider event has no document, means nothing until the provider is read,
and that read needs retries. For pull requests and issues that no longer
holds. The GitHub sync already reads the provider and stores a row, and the
repos' `upsert` returns the row as it was before the write. So the sync
knows that a pull request just opened, merged, or closed at the moment it
writes, and it can emit an event whose payload is the id of that row. The
read and its retries have already happened inside the sync.

One part of ADR 0015 stands. Automations are their own domain,
`convex/automations/`, beside `integrations/` and not inside a provider
folder. A provider's part is to emit events. Matching, the rules, the runs,
and the settings page are the same for every event and live in the
automations domain.

Consequences:

- The bus gets pull request and issue subjects, and it writes a row for
  every such transition once Automations registers for those types.
- Delivery stays at most once with no retries. That is enough while every
  Action is a database write in a scheduled mutation, which Convex runs
  exactly once. Retries are added with the first Action that calls an
  outside service.
- An event may carry a key, and the bus drops an event whose key it still
  holds. That is how "opened" runs once, and how an integration with no
  stored rows handles a delivery that arrives twice.
- "Checks failed on a branch" has no stored row to watch. It keeps a
  provider read with retries, and emits on the bus after that read.

We rejected two alternatives.

- Two paths, as ADR 0015 had: providers report to the automations domain
  directly, and Convoy's own events come through the bus. Every rule would
  have two entries, and each new integration would add a third.
- A new bus for Automations. The existing bus already carries the task
  events, batches emits, and isolates a failing handler. What it lacks is
  retries, and `dispatchToHandlers` is the one place where they go in.

Behavior details live in the [automations spec](../specs/automations.md) and
the [internal event bus spec](../specs/internal-event-bus.md).
