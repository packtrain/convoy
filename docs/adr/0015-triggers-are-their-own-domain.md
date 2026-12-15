# Triggers are their own domain, and providers report events to it

Superseded by [ADR 0021](0021-trigger-events-arrive-on-the-internal-event-bus.md).

Triggers live in `convex/triggers/`, beside `integrations/`, not inside a
provider folder. A provider turns a webhook into a Trigger event: it routes
the webhook, reads the state from its platform, and reports a subject, the
keys of what it found, and the text for the message. The triggers domain
owns everything that is the same for every event kind: the Trigger and its
stored composer, the Acting user, matching, scheduling evaluations, one
thread per subject, the hourly cap, the runs, and the settings UI. It starts threads through the threads domain's internal entry and never
writes a thread itself.

The two sides meet in two places. A provider calls the triggers domain to
find matching Triggers and to report an event. The triggers domain schedules
a provider's evaluation through one exhaustive record keyed by the event
kind. There is no provider interface beyond that record.

We rejected three alternatives.

- Putting Triggers in `integrations/github/`, as the Pull request watch is.
  The watch is about one GitHub entity. A Trigger is not: the second
  provider would copy the cap, the runs, the composer, and the settings
  page, and the inbound webhook kind has no provider folder to live in.
- Sending provider events through the internal event bus and registering
  Triggers as a handler. The bus carries events that start inside Convoy.
  Its payloads are ids of documents a handler loads, it delivers at most
  once with no retries, and it drops events that have no handler. A provider
  event has no document, means nothing until the provider is read, and that
  read needs retries. A Trigger on a Convoy event, such
  as a task created in a List, can later be a bus handler that reports to
  the same triggers domain.
- A plugin framework with a registered provider interface. Two event kinds
  are planned, both from GitHub. The record is enough until a kind from
  another provider shows what the kinds share.

This follows [ADR 0013](0013-one-folder-per-integration-provider.md): what
is specific to a platform stays in its provider folder, and nothing is
shared before a second consumer exists. The design it describes was never
built. The current behavior is in the
[automations spec](../specs/automations.md).
