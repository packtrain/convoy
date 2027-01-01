# Project Agents on CLI Threads

Tracking task: OS-1138.

## Scope

This document defines how a Project agent's `prompt` (the "reusable working
prompt" from `agents.md`) becomes effective at runtime:

- Thread-level agent binding (`cliThreads.projectAgentId`) and its display.
- The agent selector in the new-thread composer.
- Per-runtime delivery of the agent prompt to the CLI agent process.
- Integration with assignment automation (OS-1094 / OS-1131).

Related specs: `agents.md` (Agent/Project-agent model, the `prompt` field),
`agent-automation.md` (assignment automation, `automation.prompt`),
`cli-runtime-architecture.md` (runtime registry and runners).

## Terms

- **Agent prompt**: the Project agent's `prompt` field — persona/working
  instructions for the agent, distinct from `automation.prompt` (composer
  content for the first message).
- **Agent binding**: the immutable association between a CLI thread and one
  Project agent, set at thread creation.
- **Prompt delivery**: the runtime-specific mechanism by which the agent
  prompt reaches the spawned CLI agent process.

## Thread Agent Binding

- `cliThreads` gets an optional `projectAgentId: v.id("projectAgents")`.
- The binding is set only at thread creation and is immutable afterwards.
  Rationale: system-prompt content must stay constant for the lifetime of a
  runtime session — changing it mid-thread would invalidate the provider
  prompt cache and change agent behavior mid-run.
- The thread also snapshots the agent prompt text at creation
  (`agentPromptSnapshot: v.optional(v.string())`). Editing the Project agent
  later never changes what an existing thread runs with; the snapshot is the
  single source the CLI receives.
- A thread with a bound agent whose Project agent was later deleted keeps
  running on its snapshot. Display fails soft with the existing deleted-agent
  placeholder pattern.
- An agent with no `prompt` can still be bound (attribution-only): the thread
  shows the agent, and no prompt is delivered.
- Binding a Project agent requires it to belong to the thread's project.

## Display

- Thread list rows and existing-thread composer metadata show an agent chip
  (agent avatar initials + color + name) for bound threads, resolved live from
  `projectAgentId` with the deleted-agent placeholder fallback. Dense/compact
  thread rows (compact list layout, task popover rows) show the
  avatar only, with the name in the tooltip. The deleted-agent placeholder
  renders dimmed. The detail header does not show the persona chip; immutable
  thread context lives next to the follow-up composer. The read-only chip in
  the follow-up composer's context bar has `px-2` horizontal padding.
- In compact thread-list rows, revealing the row actions may replace the
  relative timestamp, but it must not hide the CLI runtime icon or bound agent
  chip.
- The compact branch hover card includes the bound agent avatar and name.
  Repository, working-directory, branch, and pull-request rows are compact
  icon/value pairs without label headers.
- The agent prompt text is never rendered in the thread. It is not part of
  any stored message content; the thread chip plus the agent's settings page
  are the transparency surface.
- `agentThreadWork` entries gain the bound agent's identity
  (`projectAgentId` + display name snapshot) so task surfaces can show which
  agent a thread ran as, not only which CLI.

## Composer Agent Selector

- New-thread composers show a persona selector, rendered in the composer's
  context bar above the input after the workspace selectors (single shared
  layout, see `docs/specs/cli-thread-context-selectors.md`);
  existing-thread composers render the read-only bound-agent chip in the same
  position. Options:
  `No agent` (the default) plus the project's active Project agents (initials
  avatar in the agent color). The trigger shows a name only once an agent is
  picked; on `No agent` it is the bot icon, with the label in its title and
  accessible name. The selector is hidden entirely when the project
  has no active Project agents.
- The menu is built like the workflow selector's: a search input on top that
  matches agent names, and **New agent…** below the list, which opens the
  project's new agent page. The row is left out where no project page exists,
  as in onboarding, and needs no permission check: everyone who can start a
  thread can manage Project agents.
- The selection participates in composer draft persistence like the other
  pills; a persisted selection that no longer resolves to an active project
  agent falls back to `No agent`.
- Selecting an agent whose `automation` config is present and enabled
  defaults the other pills (`cliType`, `cliModel`, `cliEffort`, `mode`,
  `workspace`) from that config, and seeds `automation.prompt` into the
  composer (slash-command refs rebuilt into real nodes). Seeding happens only
  when the composer is empty **or still holds the previous agent's unedited
  seed** (switching agents swaps prompts; deselecting or switching to an
  agent without a prompt clears the leftover seed). Text the user typed or
  edited is never overwritten or cleared. Each pill and the seeded prompt
  stay user-editable. Agents without an enabled automation config only bind
  identity/prompt and leave the pills untouched.
- Leaving an agent (deselecting, or switching to one whose automation doesn't
  set a given field) also reverts that agent's **unedited** pill seeds: the
  drafted value is unset so the composer falls back to its pre-agent defaults
  (the remembered last-used CLI/model/effort from local storage, then registry
  defaults). Pills the user overrode after selecting the agent are kept.
- The selector exists only on new-thread composers. Follow-up message
  composers on an existing thread never show it (the binding is immutable).
- The assignment-automation dialog shows the selector in a locked state (see
  "Assignment Automation Integration").
- Threads created with no agent behave exactly as today.

## Prompt Delivery

The stored Convex user message is exactly what the user typed. The agent
prompt is injected CLI-side by the runtime runner when composing what the
runtime receives; it is never appended to stored message content and never
rendered by the web UI.

Each runtime declares its delivery mode in the runtime registry
(`agentPromptDelivery: "system-append" | "first-message" | "unsupported"`).
New runtimes must declare one explicitly.

### system-append runtimes

The runner supplies the agent block on **every** run of the thread. For a
thread with an Agent files snapshot the block is the one composed in
[agent-files.md](agent-files.md#composition): the prompt, memory, file list
and files instructions in tags named with the snapshotted agent name. A thread created
before agent files gets the raw prompt, as before. Both paths below say "agent
prompt" for this block.

- **Claude Code**: Agent SDK
  `systemPrompt: { type: "preset", preset: "claude_code", append: <text> }`.
  The append is per-invocation and does not survive `--resume`, hence the
  every-run rule.
- **Codex** (app-server transport): `developerInstructions` on `thread/start`
  and `thread/resume` carries the agent prompt and thread identity. The runner
  selects built-in plan/default instructions through
  `collaborationMode.settings.developer_instructions: null`; it does not copy
  the persona into that field or replace `baseInstructions`. Protocol probes
  on 0.142.0 and 0.153.4 confirmed that the thread instructions and selected
  mode instructions both reach the model. The thread's initial instructions
  persist with its continuation. Re-passing them on resume remains the runner
  contract. The exec transport uses first-message delivery instead.

Codex mode settings select the mode instructions; thread-level instructions
carry Convoy's persona. Compatibility evidence and plan approval behavior live
in [Codex runtime](cli-codex-runtime.md#proposed-plans-os-1481).

- **Antigravity**: `_meta.antigravity.systemPrompt.append` on `session/new` and
  `session/resume`, every run, with the agent prompt, the thread identity line,
  the [Convoy guide](#convoy-guide-os-3292) and any workspace notice. When
  `initialize` does not advertise the capability, the runner follows the
  first-message rules below instead.

### first-message runtimes

Runtimes with no per-invocation append mechanism deliver the prompt by
prepending it to the prompt text of the **first message of a fresh runtime
session only** (no `continuationId`); the runtime's own transcript carries
it across resumes. The identity line and Convoy guide also reach a resumed
session whose transcript lacks the current text
([below](#first-message-delivery-record)):

- **opencode**: the server API's per-message `system` field *replaces* the
  default agent prompt and is therefore not used; server-level config
  injection is not per-session. First-message delivery applies.
- **Cursor**: `cursor-agent` print mode has no system-prompt flag and rules
  files would mutate the user's checkout. First-message delivery applies.
- **Codex (`codex exec` transport)**: the non-app-server transport is a
  one-shot subprocess with no per-thread RPC channel, so it delivers the
  prompt first-message style even though the runtime's registry declaration
  is `system-append` (the declaration describes the app-server transport;
  delivery is transport-dependent).

The prepended block is delimited so the model reads it as role instructions,
not task content (the thread-identity line follows the block, see below):

```text
<agent-instructions agent="Reviewer">
...prompt text...
</agent-instructions>

Your Convoy thread ID is <threadId>. Reference it when calling Convoy MCP thread tools about the current thread.

The Convoy app calls a project a workspace. When someone says "workspace", ...

<convoy-guide>
...
</convoy-guide>

...user message text...
```

If a fresh session is later restarted from scratch (continuation lost), the
same rule re-injects the prompt naturally.

### Thread identity delivery (OS-1223)

Every run also carries the Convoy thread ID into the spawned runtime so
the agent can reference its own thread when calling MCP thread tools:

- **Prompt context**: a one-line identity instruction
  (`threadIdentityInstruction` in
  `apps/cli/src/agent/runtimes/agent-instructions.ts`) rides the same
  channel as the agent prompt — appended after it on system-append
  runtimes (every run), and prepended after the agent block on
  first-message runtimes (once per session, with the guide). Unlike the agent prompt, it is injected even when the thread has no
  bound agent.
- **Environment variable**: `CONVOY_THREAD_ID` is set on the spawned
  subprocess for Claude Code, Codex (both transports), Cursor, and Antigravity.
  **Exception — opencode**: the opencode server is a shared long-lived
  process serving multiple threads, so no per-thread env var is possible;
  opencode threads get identity via prompt context only.
- **Profile (OS-2265)**: the bridge sets `CONVOY_PROFILE` in its own
  environment to the profile it connected with, before any runtime starts. Every
  runtime subprocess inherits it, so `convoy` commands an agent runs (such as
  `convoy threads attach`) reach the bridge's backend. A host-exported
  `CONVOY_PROFILE` and path matching do not apply to them. This covers opencode
  too: one bridge process serves one profile.

### Workspace line (OS-3431)

The app calls a project a workspace, while code, MCP tools and the CLI's output
say "project". `WORKSPACE_INSTRUCTION` tells every run so, after the identity
line and on the same channel. It is outside the guide because runs without a
guide get user text too. It says "usually" because a workspace can also be a
folder or a package in the user's code.

### Convoy guide (OS-3292)

A user can say "have another thread review this and tell me when it's done"
without installing a skill or naming a tool. Every thread, with or without a
Project agent, gets a short guide in a `<convoy-guide>` block after the
identity and workspace lines: when to schedule, delegate, message, share work and watch a PR
with Convoy, and when to leave Convoy alone. `convoyInstructions`
(`apps/cli/src/agent/runtimes/agent-instructions.ts`) builds both, and the
guide's text lives only there. It is about 3,000 characters. It holds no
user content, credentials or tool output; the thread ID is the only value in it.

The text is cut to what the run can call:

| Run | Guide |
|---|---|
| The bridge supplies the MCP server (Claude Code, Codex app-server, Antigravity, Copilot) | names the MCP tools |
| Cursor, opencode, Codex exec | names the `convoy` commands. An MCP entry from `convoy init` may exist, but the bridge can't tell, and the commands work either way |
| No signed thread context | no `subscribe`, which would fail; asks for one direct reply and says failures may go unreported |
| Team Space | only artifacts and PRs ([what its agent may call](cli-team-environments.md#agent-access-to-convoy)), plus how to [open a PR](cli-team-environments.md#opening-a-pull-request-from-a-space), since `gh` has no login there |
| Team Space without a context, a project run, or a workflow step | none, only the identity and workspace lines: these runs can't act in Convoy, may only submit their Guide, or are refused most of what the guide offers |

- The guide says the runtime's own wakeup and cron tools don't outlive the turn.
  Without that sentence Claude Code took "check back in 30 minutes" to its
  built-in `ScheduleWakeup`, which is lost when the run ends (probed on
  2.1.354, Sonnet 5.5).
- The guide doesn't repeat how to edit agent files. The
  [files instructions](agent-files.md#files-instructions) say that, to the
  threads that can.
- The attach command and its IDs stay in the per-run line below. The guide adds
  only when to attach and a 10 MB limit per file, under the backend's 50 MB.
- The server refuses a workflow step's self-messages, subscriptions and PR
  watches. Only it knows a thread is a step, so `startRunResponse` returns
  `workflowStep: true`. An older backend omits it and the step gets the guide.
- "Supplies the MCP server" means the run really has it. When Codex refuses the
  entry and the runner opens the thread without it, or Antigravity's per-run
  config can't be written, the guide names the `convoy` commands. When
  opencode refuses the session metadata that carries the context, the guide
  is the one without a context.
- A subscription that includes `finished` delivers every later run's reply, so
  the guide asks an existing thread for one only without that subscription.
- `convoy threads send --source-thread` exists so the command variant can name
  its sender, as MCP's `sourceThreadId` does.
- A CLI upgrade that changes the text changes each live system-append thread's
  prefix once, as the files instructions do.
- No command prints the guide: it is prompt text, not an action.

#### First-message delivery record

A first-message session from before the guide, or from a CLI with other text,
gets the identity line and guide once more on its next ordinary run, without the
agent block its transcript already holds. Antigravity sends the agent block with
them, since its session can open and then refuse the model before any prompt
goes out. A raw runtime command never gets them.

- `~/.config/convoy/thread-guides/<threadId>` (mode 0600) holds the runtime
  session ID and a hash of the text. A match means the transcript has it. The
  hash covers the text and the thread ID, so there is no version to bump, and
  a changed variant, a new session and a fork each get their own copy.
- It is written once the runtime took the prompt: when opencode accepts it, at
  the turn's first output on Cursor, Codex exec and Copilot, and at the
  prompt's answer on Antigravity. A run that fails before that delivers again.
- A lost or unwritable file costs one repeated guide, never a failed run.
- Compaction can drop the guide from the transcript, so opencode's
  `session.compacted` event and a completed Antigravity `/compact` delete the
  file and the next run delivers again. Cursor, Codex exec and Copilot
  report no compaction, so theirs isn't detected.

### Reply attachment delivery (OS-2091)

Every normal run, fresh or resumed, ends its prompt with one line naming the
command that attaches files to the reply:

```text
To attach files (screenshots, logs, generated files) to your reply in this Convoy thread, run: convoy threads attach <threadId> <file...> --message-id <replyId> --session-id <sessionId>. Add --caption "<what to look at>" once per file, in file order, so the user knows where to look in a screenshot. For a chart or table page, attach an .html file with --inline and follow the Convoy skill's inline HTML guide. To show a file another agent already attached to its reply, pass --reuse <ref> instead of a path; its thread's finished message and `convoy threads messages` list the refs. To report a check, add --check <key> and one of --passed, --warning, --failed or --not-performed (the last three need --note <why>), plus --value <answer> or --artifact <artifactId> when the check asks for one; `convoy threads checks <threadId>` lists the checks.
```

The caption sentence (OS-2587) is there because a bare screenshot often leaves
the user guessing what it shows. The `--reuse` sentence (OS-3466) keeps a
coordinator from uploading a worker's file again. The last sentence (OS-2291) lets a user type "run the checks" with no other
context. Spec: [task-checks.md](task-checks.md#reporting-agent-side).

- `withRunAttachmentInstructions` (`apps/cli/src/agent/runtimes/agent-instructions.ts`)
  adds it after `startRunResponse`, because the reply ID exists only then. Claude's
  stream-json input replaces the text prompt, so the line is also appended to the
  last bootstrap frame.
- Script requests and runtime commands get no line.
- The IDs are selectors, not credentials. The command authenticates with the
  saved `convoy` credentials of the bridge's profile (see Profile above).
  No environment variable carries them: the opencode server is shared across threads.
- `convoy` on the agent's `PATH` is the bridge itself. Before any runtime
  starts, the bridge writes a temporary `convoy` shell shim that re-runs its own
  Node binary, Node flags, and entry script, then puts that folder first on
  `PATH`. An agent therefore reaches the same CLI build as the bridge, also
  when the bridge runs via `npx` or from source (`pnpm cli:dev`), where no
  `convoy` is installed. On Windows the shim is `convoy.cmd`, and it reads the
  command line from `CONVOY_SELF_COMMAND`
  ([cli-windows.md](cli-windows.md#agent-convoy)). Both Codex transports
  inherit it: the exec subprocess gets the bridge's environment like the
  app-server does. So does Claude Code, whose SDK env is the bridge's
  environment plus the thread variables; its keys travel in private files
  instead ([cli-windows.md](cli-windows.md#private-settings)).
- From source, tsx keeps `--tsconfig apps/cli/tsconfig.json` relative in
  `TSX_TSCONFIG_PATH`, which agents inherit. The bridge makes it absolute
  before writing the shim, so an agent's `convoy` starts from any folder.

### Delivery invariants

- Identical prompt content is supplied on every run of a thread (or carried
  by the runtime transcript); the effective system prefix of a session never
  changes mid-thread. The one exception is a CLI upgrade that changes the
  agent files instructions
  ([agent-files.md](agent-files.md#files-instructions)) or the Convoy guide.
- The CLI receives `agentPromptSnapshot`, the agent display name and the
  `agentFiles` snapshot with the claimed thread data; runners read them from run
  options. The tags of a snapshotted thread use the name in `agentFiles`, never
  the live one, so renaming the agent never changes a running thread's prefix.
- Threads without a bound agent (or with an empty snapshot) get no agent
  block; only the thread-identity line (OS-1223) and the Convoy guide are delivered.

## Assignment Automation Integration

- The automation composer dialog preselects and locks the assigned agent in
  the Agent selector; the created thread binds that agent. The locked pill
  renders the agent normally (no muted disabled styling) but never opens —
  the assignment decided the binding — and its option list contains only the
  assigned agent.
- Auto-submit (OS-1131) sets the binding on the created thread through the
  same draft-resolution + submit pipeline the dialog uses (no UI).
- Both automation paths seed the binding directly from the assignment; they
  never re-apply the agent's automation-config pill defaulting on top of the
  already-seeded composer config.
- The first message remains the automation `prompt` composer content
  (slash-command expansion unchanged); the agent prompt travels only via
  prompt delivery.
- Non-automation surfaces (threads workspace, task sidebar composer) get the same Agent selector; assignment automation is no longer
  the only way an agent participates in a thread.

## MCP Thread Creation

- MCP `create_thread` takes an optional `projectAgentId` (OS-1222), binding the
  agent through the same `createThreadCore` guards: same project, not deleted,
  prompt snapshotted at creation. See
  [mcp-server.md](mcp-server.md#create_thread).
- The binding is never inherited from `sourceThreadId`, and the agent's
  automation config is not applied — automation defaults are a web-composer
  concern, so an agent with `workspace: "worktree"` does not implicitly get one.

## Out of Scope

- Changing or removing a thread's agent after creation (including over MCP).
- Agent-authored thread messages. Threads still run as the connecting user;
  task work they do with `convoy` commands is credited to the agent for that
  user ([agent-attribution.md](agent-attribution.md)).
- `@agent` mentions in message content.
- Delivering `description`, `category` or `appearance` to the runtime. Besides
  `prompt`, only the Agent files are delivered, specified in
  [agent-files.md](agent-files.md#delivery-to-the-runtime).

## Environment guidance, OS-2262

Environment capabilities and tool setup belong to the user's project or environment
instructions. Runtime prompts must not assume browsers or skills are installed.
Convoy supplies thread identity, the Convoy guide and attachment routing for its own integration,
and forwards user-authored agent prompts.
