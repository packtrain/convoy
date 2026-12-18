# An Automation pairs a Trigger with an Action

Supersedes [ADR 0014](0014-a-trigger-starts-a-thread-and-its-prompt-decides.md).

An Automation is a project rule with two independent halves. The Trigger is
the "when": one event kind and its conditions. The Action is the "do this":
start a thread, create a task in a List, or generate a PR Guide. Triggers and
Actions are two catalogs. Each Trigger says what its event is about (a pull
request, an issue, a task, a commit) and publishes a list of named fields.
Each Action says what it needs. Any pair is allowed when the Trigger gives
the Action what it needs, and the server refuses the rest on save.

ADR 0014 had one shape: a Trigger starts a thread, and the thread's prompt
decides everything else. Three things changed.

- **The server can create a task.** ADR 0014 rejected a server-made task
  because the server would have to decide whether two events are the same
  problem. Create a task does not decide that. It makes one task per event,
  in the List the user picked, and the user chose that rule. A prompt that
  looks for a related task first is still what Start a thread is for.
- **An Automation runs once per event, not once per subject.** A task that
  reaches Done twice runs the Automation twice. Only "opened" runs once per
  pull request or issue, because reopening is not opening.
- **The cap of 10 threads an hour is gone.** With more than 10 pull requests
  an hour it silently dropped real work. Loops are bounded another way
  ([ADR 0022](0022-a-thread-carries-the-automations-behind-it.md)).

What stays from ADR 0014: the Automation stores its own thread composer and
may name a Project agent, the thread runs as the Acting user, and Generate a
PR Guide is an Action of its own because only a Guide run can submit a Guide.

The stored shape is wider than v1's UI. Conditions are stored one by one as
field, operator, and value, and v1 requires all of them to pass. Actions are
stored as a list, and v1 accepts one, or Create a task followed by Start a
thread. Who the Automation runs as is stored as a choice between a member
and the project. A condition builder with "or", chains of Actions, templates
that read the Trigger's fields, and the project service account then need no
migration.

We rejected three alternatives.

- Keeping Triggers and adding a second feature for events inside Convoy and
  server-side actions. Both would need the stored composer, the Acting user,
  the runs, and a settings page. One engine with two catalogs carries them
  once.
- Letting any Trigger pair with any Action and failing at run time. A user
  could save "when a task is created, generate a PR Guide" and learn it does
  nothing only from the run history.
- Building chains and the condition builder now. No user has asked for a
  second step or an "or". The stored shape makes both additions, not
  rewrites.

Agent automation, which offers a thread when a task is delegated to a
Project agent, keeps its name and its place on the agent's page. It may
later run on this engine.

Behavior details live in the [automations spec](../specs/automations.md).
