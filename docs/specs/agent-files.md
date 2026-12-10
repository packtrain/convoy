# Agent files: soul, memory and docs

Tracking task: OS-2833.

## Scope

An Agent or Project agent carries files besides its `prompt`:

- `SOUL.md`: who the agent is. Its name in prose, voice, and how it behaves.
- `MEMORY.md`: facts and preferences the agent picks up while working
  ("deploys go through #releases", "Ana owns billing").
- `docs/*.md`: reference docs such as runbooks and checklists the agent ships
  with or writes for itself.

People edit them in settings. The agent edits its own files from a thread, and
only its own. Every thread bound to the agent receives the soul and memory in
its prompt, plus a list of its docs.

Related specs: [agents.md](agents.md) (templates, install, refresh),
[cli-thread-agents.md](cli-thread-agents.md) (prompt delivery),
[agent-attribution.md](agent-attribution.md) (the signed CLI thread context),
[skills.md](skills.md) (the file and edit model this copies).

Out of scope: personal agents (one per member), per-person notes, a work log
(threads, comments and attribution already record what an agent did), version
history of a file, review of agent writes before they apply, linking an Agent
to Skills, and installing an organization Agent from the thread composer.

## Terms

- **Agent file**: one file of an Agent or Project agent, addressed by `path`.
- **Soul**: the `SOUL.md` Agent file.
- **Memory**: the `MEMORY.md` Agent file.
- **Agent doc**: an Agent file under `docs/`.

`prompt` stays. The soul says who the agent is; the prompt says how it works.
Both are delivered.

## Storage

One table, `agentFiles`, holds the files of both templates and copies:

- `agentId?: Id<"agents">` or `projectAgentId?: Id<"projectAgents">`, exactly
  one set
- `path`, `content`
- `updatedAt`, `updatedBy`, `updatedAttribution?` (the shared attribution
  validator, so settings can say "Claude for Ana")
- indexes `by_agentId_and_path`, `by_projectAgentId_and_path`

Files live in their own table, not on the agent row, so agent list queries
never load memory or docs.

A missing `SOUL.md` or `MEMORY.md` row reads as an empty file. Writing either
creates it. Neither can be moved or deleted; writing empty content clears it.

Deleting an agent is a soft delete with no cascade, as for `skillFiles`.

### Path rules

- `SOUL.md` and `MEMORY.md` at the root, nothing else at the root.
- Docs are `docs/<name>.md`, where `<name>` is lowercase letters, digits and
  hyphens, 1 to 64 characters. No nesting in v1.
- Path normalization and the traversal rejections follow
  [skills.md](skills.md#path-rules).

### Caps

Checked against the whole file set on every write, as Skills do:

- `SOUL.md`: 16 KB. `MEMORY.md`: 16 KB. Both go into every thread's prompt.
- Each doc: 256 KB. Docs are read on demand, not pushed.
- 50 files and 1 MB per agent.

A write over a cap fails with an error that names the cap. For `MEMORY.md` the
message tells the agent to consolidate entries and retry.

## Install and refresh

Installing an Agent template into a project (`copyFromAgent`) copies every file
the template has. After that the copy owns them.

Ownership on refresh (`replaceFromAgent`):

| File | Owner | Refresh |
|---|---|---|
| `SOUL.md` | template | overwritten |
| `docs/*` the template ships | template | overwritten |
| `docs/*` only the copy has | copy | kept |
| `MEMORY.md` | copy | never touched |

- A template's `MEMORY.md` is starting memory. The copy takes it at install
  and owns it from then on. What an agent learns in one project never reaches
  another.
- Editing a template-owned file on a copy sets `locallyEdited`, the same as
  editing `prompt`. That includes edits the agent makes. Editing `MEMORY.md`
  or a copy-only doc does not.
- Saving `SOUL.md` or a doc on a template bumps the template `version`.
  Saving its `MEMORY.md` does not: refresh never delivers it, so a bump would
  advertise an update that changes nothing.
- The refresh confirmation lists the docs it overwrites.
- Cross-project import (`copyFromProjectAgent`) copies `SOUL.md` and the docs,
  not `MEMORY.md`. Memory is about the project it was learned in.

## Who can read and write

People:

- Anyone who can view a Project agent can read its files.
- Editing a Project agent's files needs `ProjectPermission.AGENTS_MANAGE`.
- Template files follow template rules: organization owners and admins.

The agent, from a thread:

- The write takes the signed CLI thread context
  ([agent-attribution.md](agent-attribution.md#the-signed-cli-thread-context))
  and **no agent id**. The target is the context's `agent.projectAgentId`, so
  an agent cannot name another agent's files.
- A write is accepted when all of these hold:
  1. The context verifies, and its member is the API key's member.
  2. The context names an agent.
  3. That Project agent is not deleted.
  4. The member holds `ProjectPermission.CLI_THREAD` on the agent's project.
- Otherwise the write fails. Attribution falls back to crediting the member
  when a context is bad; agent files cannot, since there is no agent to
  write to.
- The member does not need `AGENTS_MANAGE`. The right belongs to the agent
  the thread runs as.
- The MCP endpoint's own `mcpClient` token names no agent, so an MCP call from
  outside a thread cannot write agent files.
- A backend without `THREAD_CONTEXT_SECRET` mints no contexts, so agent writes
  are off there. Settings edits still work.

A member can copy the context out of their environment and call the write by
hand. That gives them nothing new: they can start a thread with that agent and
ask it to write the same thing.

Every agent write stores the context's attribution in `updatedAttribution`.

## Delivery to the runtime

### Snapshot

When a thread is created with a bound agent, `createThreadCore` snapshots,
next to `agentPromptSnapshot`:

- `SOUL.md` and `MEMORY.md` content
- the doc list: each doc's path and its first `# ` heading, or the path when
  it has none

The snapshot goes in its own table keyed by thread, not on `cliThreads`, so
thread list queries never load it. The CLI receives it with the claimed thread
data, beside `agentPromptSnapshot`.

The snapshot never changes. Re-reading memory on each run would change the
system prompt between runs and invalidate the provider's prompt cache for the
whole conversation (see the delivery invariants in
[cli-thread-agents.md](cli-thread-agents.md#delivery-invariants)). A thread
sees memory as it was at thread start, plus what it wrote itself. A doc
another thread creates later is missing from the list but can still be read.

### Composition

The CLI composes the agent block and delivers it through the existing
`system-append` and `first-message` paths, in this order:

```text
<agent-soul agent="Reviewer">
...SOUL.md...
</agent-soul>

<agent-instructions agent="Reviewer">
...prompt...
</agent-instructions>

<agent-memory agent="Reviewer">
...MEMORY.md...
</agent-memory>

<agent-docs agent="Reviewer">
docs/release-runbook.md: Release runbook
docs/review-checklist.md: Review checklist
</agent-docs>

...files instructions...
```

Empty parts are left out. The files instructions are delivered whenever an
agent is bound, even when every file is empty, so a new agent learns it can
write memory.

The CLI composes the block, not the backend. An older CLI ignores the new
fields and delivers only the prompt, so it never tells the agent about
commands it lacks.

### Files instructions

```text
Your soul, memory and docs are stored in Convoy, not on this machine, and every thread you run in starts with them. Manage them with `convoy agent files` (see `convoy agent files --help`).
- When you learn something later threads will need (a convention, who owns what, a decision, a correction from a person), add it to MEMORY.md. Keep entries short. Replace or remove stale entries instead of only appending. MEMORY.md is capped at 16 KB.
- Never store secrets, credentials or personal data. Everyone who works with you in this project reads your memory and docs.
- Change SOUL.md only when a person asks you to change who you are or how you behave.
- Read a doc from <agent-docs> when your work needs it. Write a doc under docs/ for a procedure you will reuse.
```

## Editing

Edits follow the Skill edit model
([skills.md](skills.md#authoring)): one ordered batch applied to the stored
set in one transaction, which saves all of it or none of it. Edit kinds:

- `write`: create `path`, or overwrite it
- `replace`: swap `oldString` for `newString` in `path`, with `replaceAll`
  defaulting to false, which needs exactly one match
- `append`: add text to the end of `path`, separated by a newline, creating it
  when missing
- `move`: rename a doc; never `SOUL.md` or `MEMORY.md`
- `delete`: remove a doc; never `SOUL.md` or `MEMORY.md`

A `replace` that cannot be placed returns `ok: false` with `code`
(`old_string_not_found` or `multiple_matches`), `occurrences` and `index`
instead of throwing, as `update_skill` does. Everything else that is wrong
(bad path, cap, a missing doc for `replace` or `move`) throws.

`replace` and `append` matter here more than for Skills. Two threads of one
agent can write memory at the same moment. Convex serializes the two
mutations, and a `replace` whose `oldString` the other thread already changed
fails as `old_string_not_found`, so the agent re-reads instead of overwriting.
A whole-file `write` of `MEMORY.md` from a stale read would drop the other
thread's entry.

## CLI

For the agent, inside a thread (reads `CONVOY_THREAD_CONTEXT`, takes no agent
id):

```text
convoy agent files list
convoy agent files show <path>
convoy agent files write <path> [--file <file>]     # content from stdin without --file
convoy agent files replace <path> --old <text> --new <text> [--all]
convoy agent files append <path> <text>
convoy agent files move <path> <newPath>
convoy agent files delete <path>
```

Outside a thread (no `CONVOY_THREAD_CONTEXT`) these fail with a message saying
they work only in a thread bound to an agent.

For people, with `AGENTS_MANAGE`: the same subcommands under
`convoy project-agents files <projectAgentId>`.

## MCP

For the agent, inside a thread. The target comes from the thread context
header, and no tool takes an agent id:

- `list_agent_files`: paths, first headings and sizes
- `read_agent_file(path)`
- `edit_agent_files(edits)`: the batch above

Outside a thread they return the same error as the CLI.

## Settings UI

The Project agent edit page and the Agent template edit page gain:

- a **Soul** editor and a **Memory** editor, using the shared MDX editor like
  `prompt`, each with its byte count against the cap
- a **Docs** file list with create, rename and delete, using the Skill
  editor's file list
- under each file, who last changed it and when, with the attribution label
  ("Claude for Ana · 2h ago")

## Deferred

- Version history and undo for agent writes.
- Organization-wide memory shared by every copy of a template.
- Nested doc folders and non-markdown docs.
- Materializing agent files on disk.
