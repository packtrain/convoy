# Agent Attribution Specification

How Convoy records and shows that an agent, not a member, wrote a comment,
changed a task, or created an artifact (OS-2671).

**Status: slices 1 and 2 built (OS-2700, OS-2701).** Task work done with
`convoy` commands from a thread is credited to the agent: comments, task
creation and changes, artifacts, artifact comments, attachments, and the
actor in notifications. MCP calls and the `mcpClient` kind are planned. Each slice under OS-2671 updates this file in the same change. Decisions:
[ADR 0016](../adr/0016-an-agents-write-keeps-its-user-and-adds-an-attribution.md)
(storage) and
[ADR 0017](../adr/0017-a-threads-writes-carry-a-signed-context.md) (how a
write is tied to a thread). Vocabulary: **Attribution** and **CLI thread
context** in [CONTEXT.md](../../CONTEXT.md).

## Problem

An agent in a CLI thread writes to Convoy with its member's API key, so every
comment, task change, and artifact it makes is shown as the member's. A reader
cannot tell what a person wrote from what an agent wrote for them.

## Outcome

A write made from a thread shows the agent as its author and names the member
it worked for:

- A thread bound to a Project agent shows that agent: "Reviewer for Alice".
- A thread with no Project agent shows its CLI runtime: "Claude Code for
  Alice".
- A write through the MCP server from outside any thread shows the MCP
  client: "Claude Desktop for Alice", or "MCP client for Alice" when the
  client's name is unknown.
- A `convoy` command a person types in their own terminal shows the person.

## Kinds

| Kind | When | Label |
|---|---|---|
| none (field absent) | A member wrote it in the app, or with a `convoy` command outside a thread | the member |
| `thread` | The write carried a valid CLI thread context | Project agent name, else the runtime's name |
| `mcpClient` | The write came through `/api/mcp` with no CLI thread context | the client's name, else "MCP client" |

There is no kind for a Recurrence or a Trigger. The thread one of them
starts is an ordinary thread of the Acting user, so its writes are credited
to that thread, for that user. A kind for writes that no person or agent
made can be added later without touching stored rows.

## What is attributed

The existing user field stays on every row and keeps meaning the member. The
attribution is a new optional field beside it.

| Table | User field (unchanged) | New optional field | Shown in the first pass |
|---|---|---|---|
| `taskComments` | `authorId` | `attribution` | yes, comment author line |
| `artifactComments` | `authorId` | `attribution` | yes, comment author line |
| `taskActivityLogs` | `userId` | `attribution` | yes, activity entry |
| `tasks` | `createdBy` | `createdAttribution` | yes, the "by …" line |
| `taskArtifacts` | `createdBy`, `updatedBy` | `createdAttribution`, `updatedAttribution` | no, recorded only |
| `taskAttachments` | `uploadedBy` | `attribution` | no, recorded only |
| `notifications`, bus events | `actorUserId` | `attribution` | yes, the actor |

Not attributed:

- Fields that say whose something is: thread owner, API key owner, Assignee,
  notification recipient.
- Writes an agent cannot make: editing or deleting a comment, archiving,
  sections, bulk changes.
- Project setup rows an agent can write (lists, labels, checklists, skills,
  prompts, Project agents). Tracked in OS-2695.
- The thread's own messages and streamed chunks.

Check results already record their thread and message and are unchanged.

Deleting a task writes a `deleted` activity entry for the task the command
names, and that entry carries the attribution, so deletion needs no field of
its own. Subtasks removed with it get no entry, for members and agents alike.

`taskArtifacts.updatedAttribution` follows `updatedBy`: an edit the member
makes clears it.

"Recorded, not shown" means reads leave the field out: the artifact and
attachment queries, and so MCP tools and `--json` output, return no
attribution for them.

## Stored shape

One shared validator in `apps/web/convex/lib/contracts/attribution.ts`:

```ts
const threadAttributionValidator = v.object({
  kind: v.literal("thread"),
  projectId: v.id("projects"),           // the thread's, for its link
  threadId: v.id("cliThreads"),
  messageId: v.id("cliMessages"),        // the reply that wrote it
  cliType: cliTypeValidator,
  model: v.optional(cliModelValidator),
  effort: v.optional(cliEffortValidator),
  agent: v.optional(v.object({           // absent: no Project agent
    projectAgentId: v.id("projectAgents"),
    name: v.string(),
    color: v.string(),
  })),
  environment: v.optional(v.object({
    environmentId: v.id("environments"),
    name: v.string(),
  })),
});

const mcpClientAttributionValidator = v.object({
  kind: v.literal("mcpClient"),
  clientName: v.optional(v.string()),
});

export const attributionValidator = v.union(
  threadAttributionValidator,
  mcpClientAttributionValidator,
);
```

- A deleted Project agent is left out, so the label falls back to the
  runtime's name.
- Names and the agent's colour are a snapshot. Renaming or deleting a
  Project agent, an Environment, or a thread does not change a stored row.
- The ids are for links: the author line links to the thread at that
  message. `projectId` is the thread's project, which can differ from the
  row's when an agent writes to another project's task.
- `model` and `effort` are the selection recorded on the reply, the same
  values the thread view shows.
- No new indexes. Nothing queries by attribution.
- Old rows are not backfilled. `taskArtifacts.source` is left as it is.

## The signed CLI thread context

`startRunResponse` (`apps/web/convex/cli/messages.ts`) mints one for each
Thread run and returns it to the Convoy CLI with the run.

- **Payload:** the thread shape above, plus the member's user id and the
  issue time.
- **Signature:** HMAC-SHA256 with a backend secret, done with Web Crypto
  inside the mutation, the way GitHub account linking signs its state
  (`apps/web/convex/integrations/github/accounts.ts`).
- **Lifetime:** none. The issue time is recorded, not enforced.
- **Not secret:** it is signed, not encrypted. The model can read it from
  its environment and gains nothing from it.

Verifying a write:

1. The signature must be valid.
2. The payload must match the current shape (`threadContextPayloadValidator`),
   so a token minted before a shape change cannot fail the insert.
3. The context's member must be the API key's member.
4. If any fails, or the context is empty or an unexpanded placeholder,
   the write is credited as if it carried none. A bad context never fails a
   write.

The backend secret is the Convex environment variable
`THREAD_CONTEXT_SECRET`. When it is not set, no context is minted and every
write is credited to the member. `self-hosted/start.sh` generates one on the
first run and sets it on every deploy; the manual steps in
`self-hosted/README.md` set it by hand. Nothing shows it.

Code: `apps/web/convex/lib/access/threadContext.ts` signs and verifies;
`startRunResponse` returns the context as `threadContext`.

## How a write carries it

Tier 1 mutations take one optional `attributionToken` string. One helper
verifies it and returns the attribution to store, or nothing.

**`convoy` commands.** The CLI sets `CONVOY_THREAD_CONTEXT` on the agent
process. A `convoy` command reads it and passes it as `attributionToken`.
These commands pass it: `tasks create`, `update`, `delete`, `move`,
`move-to-list`, `links add|delete`, `comments add`, `attach`,
`attachments move|delete`, `artifacts create|update|replace|move|delete`,
`artifacts comments add|reply`, and `labels delete`, which changes the label
on every task that had it and can archive them. `tasks update --checklist`
and `artifacts comments resolve` write nothing that is attributed.
Without the variable the command is credited to the member. The CLI sends
the argument only when the variable is set, which only a backend that mints
contexts causes, so a new CLI still works against an older backend. Claude
Code, Codex, Cursor, and Antigravity set the variable (slice 1); opencode
waits for its plugin (slice 4). A worker drops an inherited `CONVOY_THREAD_CONTEXT` at start,
so a worker run inside a thread never passes that thread's context on.

**MCP tool calls.** The request carries the context in the header
`X-Convoy-Thread-Context`. The MCP endpoint (`apps/web/convex/http.ts`,
`apps/web/convex/mcp/`) passes it to the mutation. When a request has no
context, the endpoint signs an `mcpClient` attribution itself and passes
that, so a mutation only ever sees the one argument. The client's name comes
from the key when it was minted by MCP sign-in (`apiKeys.kind:
"mcp-oauth"`, named after the client); otherwise it is absent.

**Rights do not change.** A write is checked against the member's
permissions exactly as today.

## The Convoy CLI supplies the MCP server on every run

Inside a thread the Convoy CLI gives the runtime the Convoy MCP server at
start: its address, the API key header, and the context header. The entry
`convoy init` writes is only for running a runtime by hand. Nothing depends
on a user running `convoy init` again.

Each runtime takes it differently. All of this was probed on 2026-12-01
against a fake MCP server that logged request headers.

| Runtime | `convoy` commands | MCP calls | Probed on |
|---|---|---|---|
| Claude Code | variable on the spawned process | a private per-run config file in the runner's settings directory, passed by path with `--mcp-config` | 2.1.325, SDK 0.3.295, live turns |
| Codex, app-server | same | the full `mcp_servers.convoy` entry in the `config` of `thread/start` and `thread/resume` | 0.169.0, live turns |
| Codex, exec | same | not supplied; calls are credited as `mcpClient` | 0.169.0 |
| Antigravity | same | the server in `mcpServers` of `session/new` and `session/resume`, with Antigravity started on a per-run config directory | 1.5.14, live turns |
| opencode | a Convoy plugin sets the variable per session (`shell.env` hook) | the plugin adds the context to each tool call as a hidden argument (`tool.execute.before` hook) | 1.19.5, live turns, two threads at once |
| Cursor | same as Claude Code | none: `convoy init` has no Cursor target (OS-2698) | 2026.11.13, no live turn |

Notes per runtime:

- **Claude Code.** The per-run file wins over a `convoy` entry in the
  project's `.mcp.json`, keeps the `mcp__convoy__*` tool names, and works
  with no `.mcp.json` at all. The API key is on neither the command line nor
  in the agent's environment. Passing the server through the SDK's
  `mcpServers` option was rejected: the SDK puts the whole entry, API key
  included, on the command line.
- **Codex.** The per-run entry loads with no config file, in an untrusted
  project, and in plan mode, and overrides a file entry key by key. Neither
  the key nor the context reaches the command line or disk. A hand-written
  stdio `convoy` entry in the user's file would make the run fail. The
  entry sets `default_tools_approval_mode = "approve"`, the same key
  `convoy init` writes: without it, approval policy `never` with the
  `workspace-write` sandbox rejects every Convoy tool call (OS-2697).
- **Antigravity.** A `convoy` entry in the user's
  `~/.gemini/config/mcp_config.json` takes the name first, and Antigravity
  then ignores the server the CLI passes. So the CLI starts it with
  `agy acp --gemini-dir <dir>`, where `<dir>` links to everything in the
  user's directory except that its `mcp_config.json` leaves out `convoy`.
  The user's file is never edited. If building the directory fails, the CLI
  starts Antigravity without the flag and MCP calls are credited as
  `mcpClient`. This mirrors Antigravity's directory layout, so a test pins
  the tested version.
- **opencode.** One `opencode serve` process serves every thread, so
  nothing per run can go in its environment. The CLI loads the plugin
  through `OPENCODE_CONFIG_CONTENT` and writes the run's context to the
  session's metadata; the plugin reads it by session id, including for
  subagent sessions. The MCP endpoint strips the hidden argument before the
  tool runs.
- **Cursor.** Its shell passes the parent environment through, so `convoy`
  commands are attributed. That rests on reading its bundle; the dev
  container has no Cursor login.

## Display

The agent leads the author line.

- **Avatar:** the Project agent's avatar (name initials on its colour), or
  the runtime's icon when there is no Project agent, or a generic icon for an
  MCP client.
- **Text:** "Reviewer for Alice", "Claude Code for Alice", "Claude Desktop
  for Alice".
- **Hover:** runtime, model, effort, Environment, and a link to the thread.
  The model is not in the line itself. The thread view has no way to open
  at one message yet, so the link opens the thread; the stored `messageId`
  is there for when it does. The link shows only to the member, since a
thread is private to its owner unless shared, and only on the route of the
thread's own project.

Where it shows:

- Task comments and artifact comments: the author line.
- Activity entries in the task timeline: the actor name, with the hover.
- The task's "Created by …" line.

The "Open thread" link shows only on task comments. The other places have no
project route passed down yet, which the link needs; slice 3 can add it with
the read side.

Code: `apps/web/components/blocks/attribution/`.

A member can edit or delete their agent's comment, because the comment's
`authorId` is still the member. Filters by creator include what a member's
agents made.

Two activity entries are never merged when one is the member's and the other
their agent's, or when they come from different runs.

## Notifications

- A notification about an agent's write names the agent as the actor:
  "Reviewer for Alice commented". The fan-out writes that label into
  `snapshot.actorName` and copies the event's `attribution` onto the row.
  The inbox shows the same avatar as the comment author line (the Project
  agent's, the runtime's icon, or the MCP plug) instead of the member's photo.
- A member is not notified about their own agent's writes, as today. Whether
  that should change is tracked in OS-2696.

## Not in scope

- An agent's rights. On a team environment they come from the environment's
  key and belong to OS-2648.
- Project setup rows (OS-2695).
- A Convoy MCP server for Cursor threads (OS-2698).
- Supplying the MCP server on Codex's exec transport.
- Naming an MCP client that has no sign-in key. A signed session id returned
  at `initialize` could carry the client's name; add it if generic labels
  turn out to be common.

## Slices

Each is one commit that can be verified by clicking in the app.

1. A comment made with a `convoy` command from a thread shows the agent
   (built, OS-2700).
2. The rest of the table above: task creation and changes, artifacts,
   artifact comments, attachments, and the actor in notifications (built,
   OS-2701).
3. MCP calls from Claude Code and Codex threads, and the `mcpClient` kind.
   The read side too: `convoy tasks get` and MCP `get_task` print
   "<agent> for <member>" for comments. The label is built twice today (the
   notification fan-out and the client); a third copy is the time to move the
   runtime labels to root `convex/lib` and share one function.
4. The opencode plugin.
5. Antigravity's per-run config directory.

## Specs that change when the slices land

These state today's behaviour and are updated in the slice that changes it.
Slice 2 updated [notifications.md](notifications.md),
[task-activity-log.md](task-activity-log.md), [agents.md](agents.md),
[cli-thread-agents.md](cli-thread-agents.md),
[artifact-comments.md](artifact-comments.md), and
[recurring-tasks.md](recurring-tasks.md). Still to change:

- [mcp-server.md](mcp-server.md), [cli-codex-runtime.md](cli-codex-runtime.md),
  [cli-antigravity-runtime.md](cli-antigravity-runtime.md), and the init
  spec [cli-init-command.md](cli-init-command.md).
- [agent-execution-v2-discussion.md](agent-execution-v2-discussion.md):
  attribution leaves its open topics.

## Not yet verified

- Codex's shell under the `workspace-write` sandbox, which cannot start in
  the dev container. Codex's docs say the environment policy does not depend
  on the sandbox.
- Whether Antigravity ever saves its main config by replacing the file. That
  would write into the per-run directory and miss the user's real file.
- Whether opencode's session metadata can reach the model's prompt. A
  private file keyed by session id is the alternative store.
- A live Cursor turn.
- `X-Convoy-Thread-Context` is a proposal; slice 3 settles it. Slice 1
  settled `CONVOY_THREAD_CONTEXT`, `attributionToken`, and
  `THREAD_CONTEXT_SECRET`. `CONVOY_THREAD_CONTEXT` must not be renamed to
  end in `TOKEN`, `KEY`, or `SECRET`: Codex has an opt-in filter that drops
  such variables.
