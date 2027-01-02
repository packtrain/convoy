# Agent Attribution Specification

How Convoy records and shows that an agent, not a member, wrote a comment,
changed a task, or created an artifact (OS-2671).

**Status: built (OS-2700 to OS-2704).** Task
work done from a thread is credited to the agent, through `convoy` commands and
through MCP tool calls from Claude Code, Codex app-server, opencode and
Antigravity:
comments, task creation and changes, artifacts, artifact comments,
attachments, and the actor in notifications. An MCP call from outside any
thread is credited to the MCP client. Decisions:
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
- A thread with no Project agent shows its model with the runtime's icon:
  "Opus 4.7 for Alice". A run with no recorded model shows the runtime:
  "Claude Code for Alice".
- A write through the MCP server from outside any thread shows "MCP client
  for Alice". The client is never named from its API key: a member can
  rename a key, and a key name says nothing reliable about the client.
- A `convoy` command a person types in their own terminal shows the person.

## Kinds

| Kind | When | Label |
|---|---|---|
| none (field absent) | A member wrote it in the app, or with a `convoy` command outside a thread | the member |
| `thread` | The write carried a valid CLI thread context | Project agent name, else the model's label, else the runtime's name |
| `mcpClient` | The write came through `/api/mcp` with no CLI thread context | "MCP client" (`clientName` is in the shape but nothing sets it yet) |
| `automation` | An Automation's Create a task made the task, as its Acting user. It holds the Automation's id and its name as of the run | "Alice, by the automation Triage bugs", with a lightning icon ([Automations → Create a task](automations.md#create-a-task)) |

There is no kind for a Recurrence. The thread a Recurrence or an Automation
starts is an ordinary thread of the Acting user, so its writes are credited
to that thread, for that user. Only a write an Automation makes itself, with
no thread, has the `automation` kind.

## What is attributed

The existing user field stays on every row and keeps meaning the member. The
attribution is a new optional field beside it.

| Table | User field (unchanged) | New optional field | Shown in the first pass |
|---|---|---|---|
| `taskComments` | `authorId` | `attribution` | yes, comment author line |
| `artifactComments` | `authorId` | `attribution` | yes, comment author line |
| `taskActivityLogs` | `userId` | `attribution` | yes, activity entry |
| `tasks` | `createdBy` | `createdAttribution` | yes, the "by …" line |
| `artifacts` | `createdBy`, `updatedBy` | `createdAttribution`, `updatedAttribution` | no, recorded only |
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

`artifacts.updatedAttribution` follows `updatedBy`: an edit the member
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
  model, then the runtime's name.
- Names and the agent's colour are a snapshot. Renaming or deleting a
  Project agent, an Environment, or a thread does not change a stored row.
- The ids are for links: the author line links to the thread at that
  message. `projectId` is the thread's project, which can differ from the
  row's when an agent writes to another project's task.
- `model` and `effort` are the selection recorded on the reply, the same
  values the thread view shows.
- No new indexes. Nothing queries by attribution.
- Old rows are not backfilled. `artifacts.source` is left as it is.

## The signed CLI thread context

`startRunResponse` (`apps/web/convex/cli/messages.ts`) mints one for each
Thread run and returns it to the Convoy CLI with the run.

- **Payload:** the thread shape above, plus the member's user id and the
  issue time.
- **Signature:** HMAC-SHA256 with a backend secret, done with Web Crypto
  inside the mutation, the way GitHub account linking signs its state
  (`apps/web/convex/integrations/github/accounts.ts`).
- **Lifetime:** none. The issue time is recorded, not enforced.
- **Not secret** in a personal thread: it is signed, not encrypted. The model
  can read it from its environment and gains nothing from it. A team Space's
  context is that Space's agent's credential for its turn
  ([team environments](cli-team-environments.md#agent-access-to-convoy)).

Verifying a write:

1. The signature must be valid.
2. The payload must match the current shape (`attributionTokenPayloadValidator`:
   a thread context, or the endpoint's own `mcpClient` token),
   so a token minted before a shape change cannot fail the insert.
3. The context's member must be the API key's member.
4. If any fails, or the context is empty or an unexpanded placeholder,
   the write is credited as if it carried none. A bad context never fails a
   write.
5. A team Space's context names its worker key (`workerKeyId`) and is that
   Space's agent's credential during its turn. Paired with any key, it fails
   ([team environments](cli-team-environments.md#agent-access-to-convoy)).
6. A team Space's context carries `git`, what its git token may do:
   `write` for a member's turn, `setup` for its worktree setup script's
   context, so that token never pushes
   ([pushing from a Space](cli-team-environments.md#pushing-from-a-space)).

The backend secret is the Convex environment variable
`THREAD_CONTEXT_SECRET`. When it is not set, no context is minted and every
write from a personal thread is credited to the member; a team Space's agent
can't call Convoy at all. `self-hosted/start.sh` generates one on the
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
`artifacts comments add|reply`, `labels delete`, which changes the label
on every task that had it and can archive them, and `tasks recurrence run`.
Run now stores the Occurrence's `createdAttribution` only when the caller
also creates it: the Recurrence's Acting user, or another member who runs this
one Occurrence on their own CLI profile. The field means that member's agent. An Occurrence the schedule creates has none
([recurring-tasks.md](recurring-tasks.md#run-now)). `tasks update --checklist`,
`artifacts comments resolve` and `tasks recurrence set|pause|resume|remove`
write nothing that is attributed.
Without the variable the command is credited to the member. The CLI sends
the argument only when the variable is set, which only a backend that mints
contexts causes, so a new CLI still works against an older backend. Claude
Code, Codex, Cursor, and Antigravity set the variable (slice 1); for opencode
the Convoy plugin sets it per session (slice 4). A worker drops an inherited `CONVOY_THREAD_CONTEXT` at start,
so a worker run inside a thread never passes that thread's context on.

**MCP tool calls.** The request carries the context in the header
`X-Convoy-Thread-Context`, or, from opencode, in the tool argument
`_convoyThreadContext`. The MCP endpoint (`apps/web/convex/http.ts`) takes
that argument out of every `tools/call` before the tool runs, whether or not
the header is set, and uses it when the header holds no valid context. It
checks the header, then the argument, once per request with `resolveMcpAttributionToken`: a context
valid for the key's member is passed on as is. Anything else (no header, an
empty value, an unexpanded placeholder, another member's context) gets an
`mcpClient` attribution the endpoint signs itself, so a mutation only ever
sees the one argument. When a context was sent and none verified, the
endpoint's token also has `unverified: true`. Nothing stores that. Connectors
read it, because such a call [could come from an automation's
thread](connectors.md#which-thread-calls). Only `tools/call` requests sign one. Every tool that
writes an attributed row (`apps/web/convex/mcp/handlers/tasks/`) passes it as
`attributionToken`, `run_recurring_task` among them. The `recurrence`
argument of `create_task` and `update_task` writes nothing attributed, like
`tasks recurrence set`. The signed `mcpClient` payload is
`{ kind, userId, issuedAt, unverified? }`, verified like a thread context.

A thread on a CLI older than 0.201.0 gets no supplied server, so its MCP
writes read "MCP client for Alice" while its `convoy` commands read the
agent. Upgrading the CLI fixes it.

**Reads.** `get_task`, `list_artifact_comments` and `get_artifact`
(MCP), and `convoy tasks get --comments`, print an agent's comment author as
"GPT-5.5 for Sam". One function builds the label: `getAuthorLabel` in
`convex/cli/lib/runtimes/registry.ts`, beside the runtime and model labels.
The web author line imports it, and backend domains reach it through
`cli/threads/lib/cliThreadsRepo.ts`. The CLI cannot import the backend and
keeps a copy that prints the model id, since it has no model labels.

**Rights do not change.** A write is checked against the member's
permissions exactly as today.

## The Convoy CLI supplies the MCP server on every run

Inside a thread the Convoy CLI gives the runtime the Convoy MCP server at
start: its address, the API key header, and the context header. The entry
`convoy init` writes is only for running a runtime by hand. Nothing depends
on a user running `convoy init` again.

The address is the one `convoy init` builds,
`<site>/api/mcp?project=<org>/<alias>`. The connect process resolves it once
per registration from `projects.core.listAccessible`, so a renamed project
alias takes effect on the next connect. The key is the connect key, the same
member the context names; a team Space's runs get the agent credential
`sk_agent_<context>` instead, never the worker key. If the lookup fails or misses the project, the URL
uses the project id (`?project=<id>`), which keeps the tools and loses only
the link-format hints in the server's instructions. The connect output prints
the URL it supplies, since it overrides a `convoy` entry the project's own
config may point elsewhere. The supplied entry follows the deployment the CLI
is connected to: a CLI on prod gives prod, a CLI on dev gives dev.

Each runtime takes it differently. All of this was probed on 2026-12-01
against a fake MCP server that logged request headers.

| Runtime | `convoy` commands | MCP calls | Probed on |
|---|---|---|---|
| Claude Code (built) | variable on the spawned process | a private per-run config file in the runner's settings directory, passed by path with `--mcp-config` | 2.1.325, SDK 0.3.295, live turns |
| Codex, app-server (built) | same | the full `mcp_servers.convoy` entry in the `config` of `thread/start`, `thread/resume`, and `thread/fork` | 0.169.0, live turns |
| Codex, exec | same | not supplied; calls are credited as `mcpClient` | 0.169.0 |
| Antigravity (built) | same | the `convoy` entry in the `mcp_config.json` of a per-run config directory, passed with `--gemini-dir` | 1.5.14, live turns |
| GitHub Copilot (built) | same | a private per-run config file passed with `--additional-mcp-config @<file>` ([cli-acp-runtime.md](cli-acp-runtime.md#project-mcp)) | 1.0.129, live turns, 2026-12-22 |
| opencode (built) | a Convoy plugin sets the variable per session (`shell.env` hook) | not supplied: the `convoy init` entry, and the plugin adds the context to each `convoy_*` tool call as the argument `_convoyThreadContext` (`tool.execute.before` hook) | 1.19.5, live turns, two threads at once |
| Cursor | same as Claude Code | the `convoy` entry `convoy init --cli cursor` writes to `.cursor/mcp.json`, plus a context header (see below) | 2026.11.13, no live turn |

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
  stdio `convoy` entry in the user's file would make the run fail, so when
  opening the thread fails with the entry, the CLI logs why and opens it
  again without, and MCP writes read "MCP client". The
  entry sets `default_tools_approval_mode = "approve"`, the same key
  `convoy init` writes: without it, approval policy `never` with the
  `workspace-write` sandbox rejects every Convoy tool call (OS-2697).
- **Antigravity (built).** A `convoy` entry in the user's
  `~/.gemini/config/mcp_config.json` takes the name before a server passed
  in `session/new`. And agy reports no output for a session-passed server's
  calls, so the thread view would show them without a result. So the CLI
  starts it with `agy acp --gemini-dir <dir>`, where `<dir>` links to
  everything in the user's directory, and its `mcp_config.json` is the
  user's with `convoy` replaced by the CLI's entry and headers. The file is
  private to the run and deleted when agy exits. The user's file is never
  edited. If building the directory fails, the CLI starts Antigravity
  without the flag and MCP calls are credited as `mcpClient`. This mirrors
  Antigravity's directory layout, so a test pins the tested version. Details:
  [cli-antigravity-runtime.md](cli-antigravity-runtime.md#mcp).
- **GitHub Copilot (built).** A server passed in the ACP session loses to
  a `convoy` entry in the user's `~/.copilot/mcp-config.json` or a trusted
  workspace's `.mcp.json`, so the CLI passes a launch file, which Copilot
  reads last. The key is on neither the command line nor in the agent's
  environment. Details in [cli-acp-runtime.md](cli-acp-runtime.md#project-mcp).
- **opencode (built).** One `opencode serve` process serves every thread,
  so nothing per run can go in its environment. The CLI lists the plugin
  (`apps/cli/src/agent/runtimes/opencode/plugin.ts`) in
  `OPENCODE_CONFIG_CONTENT`, appended to any inline config and plugins the
  user already set; an inline config that is not plain JSON is left as it is,
  without the plugin, and the CLI logs that. After creating or resuming the
  session, the runner merges the run's context into the session's metadata
  under `convoyThreadContext`, or `""` for a run without one so the last run's
  is not reused. Other keys in the metadata are kept. opencode 1.14.19 answers
  that write with success and drops the metadata; the runner checks the saved
  session and treats that as a failed write. 1.18.18 and 1.19.5 keep it. A
  failed write is logged and the run goes on. Its writes are then credited to
  the member or the MCP client, or, on a resumed session, to the previous
  run of the same thread. The plugin reads the metadata by session id on
  every hook call, following `parentID` for subagent sessions. It adds the
  argument only to tools of the MCP server named `convoy`, the name
  `convoy init` writes. Tool ids are `<server>_<tool>`, so the plugin reads
  the configured servers and skips a tool that a longer name such as
  `convoy_staging` could own. Other servers never see the context. The CLI
  does not supply the server to opencode: the shared process would put the
  API key in the agent's shell environment. Session metadata never reaches
  the model: on 1.19.5 a marker in it appeared in neither the system prompt
  nor the messages, and the added argument is not saved in the session's
  history. The hooks were probed on that build, so a test pins
  `TESTED_OPENCODE_PACKAGE`. It moved to 1.19.6 on 2026-12-30 without a new
  probe.
- **Cursor.** Its shell passes the parent environment through, so `convoy`
  commands are attributed. That rests on reading its bundle; the dev
  container has no Cursor login.
- **Cursor.** There is no flag to supply an MCP server for one run, so the
  context has to come from the project file. The slice that settles the
  variable's name adds `"X-Convoy-Thread-Context":
  "${CONVOY_THREAD_CONTEXT:-}"` to the entry `convoy init` writes; an unset
  variable then sends an empty header. The approval hash covers the
  expanded header, so it changes every run, but the CLI already passes
  `--approve-mcps` on every Cursor run (OS-2698). Entries written before
  that slice carry no header, and their calls are credited as `mcpClient`
  until `convoy init` runs again.

## Display

The agent leads the author line.

- **Avatar:** the Project agent's avatar (name initials on its colour), or
  the runtime's icon when there is no Project agent, or a generic icon for an
  MCP client.
- **Text:** "Reviewer for Alice", "Opus 4.7 for Alice", "MCP client for
  Alice".
- **Details card:** the author avatar and full label, then runtime, model,
  effort, Environment, and a link to the thread. The thread view has no way to
  open at one message yet, so the link opens the thread; the stored
  `messageId` is there for when it does. The link shows only to the member,
  since a thread is private to its owner unless shared, and only on the route
  of the thread's own project.
- **Member card:** a member's own name opens a card too, with their avatar,
  name, and email. In "Alice, by the automation Triage bugs", "Alice" opens
  the card and the Automation is a link. Nothing loads with the page:
  `organizations.members.getProfile` is read once, when the card first opens,
  and the answer is kept while the name stays on the page. A failed read is
  tried again the next time the card opens. The name shows at
  once and the email's line is kept free, so the card doesn't move. An
  underline shows only on hover and focus.
- **Who sees the email:** anyone in an organization with that member, the
  same people who see it in Settings → Members. A deleted organization
  doesn't count. For a member who left, the card has the name and no email.
- **Opening the card:** the name is a button. Hovering it with a mouse
  opens the card after 300 ms, and leaving closes it; such a card never takes
  or returns focus, so typing elsewhere is not interrupted. A click, tap,
  Enter or Space opens it pinned: it stays until Escape, a second click or a
  click outside, and Tab reaches "Open thread". The click does nothing else,
  such as showing a comment's place in the text. Clicking a hover-opened card
  pins it and moves focus into it.
- **Long labels:** on task comments and activity rows the name stays on one
  line and ends in "…"; the details card shows the full label. On the
  artifact comment rail the label wraps and the time moves below the name,
  and the inbox gives the actor up to two lines.
- The avatar is decorative (`aria-hidden`); the name carries the label once.

Where it shows:

- Task comments and artifact comments: the author line.
- Activity entries in the task timeline: the actor name, with the card.
- The task's "Created by …" line.
- "Last changed by" under an agent's memory and files, in Settings → Agents.

An Automation's name links to its page, except where the workspace's address
isn't known. The row already holds the Automation's id, so the link reads
nothing. When the Automation was deleted, its page says so.

The "Open thread" link shows only on task comments, where it's known that the
viewer is the member whose agent wrote it (`canOpenThread`).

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

- An agent's rights. On a team environment they are the member's, capped at
  project member (OS-2686,
  [team environments](cli-team-environments.md#agent-access-to-convoy)).
- Project setup rows (OS-2695).
- Supplying the MCP server on Codex's exec transport.
- Naming an MCP client. The API key's name is not used. A signed session id
  returned at `initialize` could carry the client's `clientInfo.name`; add it
  if generic labels turn out to be common.

## Slices

Each is one commit that can be verified by clicking in the app.

1. A comment made with a `convoy` command from a thread shows the agent
   (built, OS-2700).
2. The rest of the table above: task creation and changes, artifacts,
   artifact comments, attachments, and the actor in notifications (built,
   OS-2701).
3. MCP calls from Claude Code and Codex threads, and the `mcpClient` kind.
   The read side too: `convoy tasks get` and MCP `get_task` print
   "<agent> for <member>" for comments (built, OS-2702).
4. The opencode plugin (built, OS-2703).
5. Antigravity's per-run config directory (built, OS-2704).

## Specs that change when the slices land

These state today's behaviour and are updated in the slice that changes it.
Slice 2 updated [notifications.md](notifications.md),
[task-activity-log.md](task-activity-log.md), [agents.md](agents.md),
[cli-thread-agents.md](cli-thread-agents.md),
[artifact-comments.md](artifact-comments.md), and
[recurring-tasks.md](recurring-tasks.md). Slice 3 updated
[mcp-server.md](mcp-server.md), [cli-codex-runtime.md](cli-codex-runtime.md),
and [cli-init-command.md](cli-init-command.md). Slice 4 updated
[cli-opencode-runtime.md](cli-opencode-runtime.md) and mcp-server.md. Slice 5
updated [cli-antigravity-runtime.md](cli-antigravity-runtime.md) and
mcp-server.md and
[agent-execution-v2-discussion.md](agent-execution-v2-discussion.md), whose
open attribution topics it settles.

## Not yet verified

- Codex's shell under the `workspace-write` sandbox, which cannot start in
  the dev container. Codex's docs say the environment policy does not depend
  on the sandbox.
- A live Cursor turn.
- Slice 4 settled `_convoyThreadContext` and `convoyThreadContext`; slice 3
  settled `X-Convoy-Thread-Context`; slice 1 settled
  `CONVOY_THREAD_CONTEXT`, `attributionToken`, and `THREAD_CONTEXT_SECRET`. `CONVOY_THREAD_CONTEXT` must not be renamed to
  end in `TOKEN`, `KEY`, or `SECRET`: Codex has an opt-in filter that drops
  such variables.
