# A thread carries the Automations behind it, and that bounds loops

Automations can set each other off. That is wanted: one Automation triages a
new task and moves it to Ready, a second develops what is Ready, a third
reviews it and may send it back. It also makes loops possible. "When a task
moves to In Progress, start a thread" loops when the thread itself moves the
task back and forth, and every round is a paid agent run.

A thread that an Automation starts stores its rounds: for each Automation
behind it, how many times that Automation ran on the way to this thread. The
list is written once, when the thread is created. When an event matches an
Automation, Convoy finds the thread that caused the event, reads its rounds,
and skips the run when this Automation is already at 3. Otherwise the new
thread copies the list with this Automation raised by one. A change made by
a person has no thread behind it, so the count starts again. The list holds
at most 20 Automations. An event that would add a 21st is skipped too, so
the list on a thread stays small.

Finding the thread costs one read. Task writes by an agent already carry the
thread in their attribution
([ADR 0016](0016-an-agents-write-keeps-its-user-and-adds-an-attribution.md)).
A pull request is matched to the thread working on its branch, as the thread
list's pull request badge does.

A second bound covers what rounds cannot. Rounds stop a loop from going
deep, not wide: a thread that changes five tasks starts five threads. Each
project has one number, Runs per hour, with a default of 100, applied to
each Automation on its own. An Automation that reaches it is paused and its
Acting user is notified.

We rejected four alternatives.

- A cap of 10 threads per Automation per hour, which ADR 0014 had. A busy
  repository opens more than 10 pull requests an hour, and the cap dropped
  them silently.
- An Automation never reacts to its own work. It is the same mechanism with
  a limit of 1. It breaks a review step that sends a task back to the
  develop step.
- A counter on the task. Some Automations have no task, such as "when a pull
  request opens, start a thread". A task is also changed by people and by
  several threads, so a counter there needs a rule for when to reset. The
  rounds on a thread need none.
- Counting past runs in the run history. That is a query per event over a
  list that grows, and it cannot tell a loop from ten people each moving a
  task.

The cost: when the thread behind an event cannot be found, such as an issue
an agent opened with `gh`, the rounds are lost and only the run limit
applies. The limit of 3 is a constant until someone needs a setting.

Behavior details live in the [automations spec](../specs/automations.md).
