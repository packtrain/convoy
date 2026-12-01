# An agent's write keeps its user and adds an Attribution beside it

When an agent in a CLI thread comments on a task or changes one, the row
keeps its user field (`authorId`, `createdBy`, `userId`), which holds the
member the agent acted for, and gains an optional `attribution` object that
says what wrote it. A row with no attribution was written by the member.
The object is a union by `kind`: a CLI thread or an MCP client. A thread's
attribution is a snapshot taken when the row is written: the thread and
message ids, the runtime, model and effort, the Project agent's name and
colour, and the Environment's name.

We chose this so that nothing stored has to change. Filters by creator,
notification recipients, and edit rights all read the user field and keep
working, so "created by Alice" includes what her agents made and Alice can
edit her agent's comment. A new kind is one more member of the union. Old
rows are not backfilled, because nothing records which of them an agent
wrote.

Attribution says what is shown and recorded. It never changes what a write
is allowed to do: the write is checked against the member's rights.

We rejected three alternatives.

- Replacing every user field with a union of user and agent, the first
  OS-691 plan. It needs a migration on every table and a rewrite of every
  reader. It also merges two questions, whose row this is and what wrote
  it, when permissions and filters only ever ask the first.
- Storing ids only and resolving names when reading. A comment list would
  load a thread and a Project agent per row, and renaming or deleting an
  agent would rewrite history. Notifications already snapshot the actor's
  name for the same reason.
- Crediting an Agent execution, as the glossary once said. An Agent
  execution needs a Project agent, so a thread without one could not be
  credited, and no execution record exists.

Tracked in OS-2671. Project setup rows (lists, labels, checklists, skills,
prompts, Project agents) get the same field in OS-2695.
