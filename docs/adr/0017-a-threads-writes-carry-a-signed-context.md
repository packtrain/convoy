# A thread's writes carry a signed context that the Convoy CLI hands the agent on every run

To credit a write to a CLI thread, Convoy has to know which Thread run made
it. An agent writes to Convoy in two ways, `convoy` commands and MCP tool
calls, and both arrive with only the member's API key.

When a run starts, Convoy returns a signed CLI thread context to the Convoy
CLI: the thread, the message being answered, the member, the runtime, model
and effort, the Project agent, and the Environment. The CLI gives it to the
agent each time it starts one: as an environment variable, which `convoy`
commands read, and as a header on the Convoy MCP server, which the CLI
supplies to the runtime itself. A write stores what the context says. The
context has no lifetime. A write with a missing or invalid context still
succeeds and is credited without it.

Why a signed context and not a thread id:

- A write must not read run state. While a reply streams, its message is
  rewritten about twice a second, so a comment mutation that read it to learn
  the model would collide with the stream and be retried. The model is stored
  per message, so a thread id alone cannot name it.
- The agent never reports anything about itself. It cannot invent or mistype
  the thread, and the server checks only the signature and that the context's
  member is the key's member.
- The stored snapshot comes straight from the context, with no lookups.

It is signed, not encrypted: nothing in it is secret, and the model can read
it from its environment. The machine already holds the member's API key, so
forging a context gains nothing. The signature keeps the label correct.

Why the CLI supplies the MCP server on every run: a header written into the
config files that `convoy init` creates would depend on every user running
`convoy init` again, and would go stale. Supplying the server at start also
works in a worktree or a project where `convoy init` never ran.

We rejected four alternatives.

- A thread id passed as a tool argument, as `send_thread_message` does. The
  model has to pass it on every call, and it is self-reported.
- A thread id carried by the CLI and looked up on each write. It has the
  contention above and still cannot name the model.
- A placeholder header in the files `convoy init` writes. It works in Claude
  Code, Codex and Cursor, but it relies on users acting.
- A local MCP proxy inside the Convoy CLI. With several threads running, the
  proxy would still need a per-run address, which is the same handover, and
  every MCP call would then depend on the CLI process.

Consequences: the backend needs one new signing secret, and without it
attribution is off. Each runtime takes the MCP server differently at start,
so the CLI carries per-runtime code: a per-run config file for Claude Code,
a start parameter for Codex, the session request for Antigravity, and a
plugin for opencode's shared server. The details are in the
[agent attribution spec](../specs/agent-attribution.md). Storage is
[ADR 0016](0016-an-agents-write-keeps-its-user-and-adds-an-attribution.md).
