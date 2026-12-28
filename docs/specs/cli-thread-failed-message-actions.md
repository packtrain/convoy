# CLI Thread Failed Message Actions Specification

This document defines the inline actions shown for failed assistant messages in thread detail.

## Scope

- `apps/web/components/blocks/thread/workspace/thread-workspace.tsx`
- Failed assistant messages rendered in thread detail

## Failure Card

The failure and its actions share one framed row, not a loose line of text. It
is the shared `DangerCallout` (`components/custom/danger-callout.tsx`), the same
surface as the app-refresh banner — no thread-local red styling.

- The error text splits on the first newline: line one is the callout title, the
  remainder is the description (line breaks preserved). Empty error text falls
  back to `Message failed`.
- Git's error for a missing base branch is replaced (OS-3372). A failed fetch
  reads "Base branch `<name>` wasn't found on the remote" and says to start a
  new thread from another base, because Retry uses the same one. A missing
  local ref reads "… wasn't found on this machine" and also suggests Start from
  origin. See [A deleted base branch](cli-worktrees.md#a-deleted-base-branch).
- Other failed fetches of a base branch arrive from the CLI already split into a
  title, advice and git's line. See
  [Why the fetch failed](cli-worktrees.md#why-the-fetch-failed).
- A run another thread's agent stopped (`stoppedBy` set, OS-2875) keeps the
  user-stop error text, so the card replaces it: the title reads `Response
  stopped by another thread's agent` and the description links `Open that
  thread` (padded to a 24px hit target). The link is optimistic like the sent-by badge
  ([cli-thread-agent-sent-messages.md](cli-thread-agent-sent-messages.md)). An
  agent that stopped its own thread gets `Response stopped by this thread's
  agent` and no link. Spec: [cli-thread-cancel-processing.md](cli-thread-cancel-processing.md#stopping-from-the-cli-and-mcp-os-2875).
- `Retry` is the primary action (`DANGER_CALLOUT_ACTION_CLASS`); `Continue` sits
  beside it as a plain outline button.
- The text uses the card's full width. The buttons sit below it at the left, in
  line with the text, at every width, and wrap if needed. The blocked setup
  script card does the same
  ([cli-worktrees.md](cli-worktrees.md#approve-from-the-blocked-thread-os-2584)).

## Continue Behavior

- Failed `claude-code` assistant messages render a `Continue` button.
- Clicking `Continue` sends a normal new user message with content:
  - `continue`
- It is sent with `queueFirst`, so it runs alone before the messages the failure
  held, which follow once it finishes
  ([cli-thread-cancel-processing.md](cli-thread-cancel-processing.md#resuming-the-failed-work)).
  Continue on and Retry work the same way.
- The follow-up message uses the active thread mode and active CLI model selection.
- Failed-message actions are only shown on the latest thread message.
- Once `Continue` is clicked, failed-message actions hide immediately and stay
  hidden after the follow-up message appears.
- Resume routing remains backend-owned:
  - the new user message is processed normally
  - CLI continuation lookup must prefer the newest assistant continuation, including failed turns

## Continue now on another key (OS-2837)

When a run stops at a usage limit or an API error
([scheduled-thread-messages.md](scheduled-thread-messages.md#usage-limit-continuation)),
the user can carry on right away on another key of the connection
([cli-provider-keys.md](cli-provider-keys.md#choosing-the-key-per-message-os-2802))
instead of waiting for the reset. Nothing switches keys on its own (decided
2026-12-09).

- The failed assistant message stores `failureReason` (`usageLimit` or
  `apiError`) from `fail`'s `failure`; the envelope carries it. Other
  failures store none and get no Continue on menu.
- One **Continue on** button with a chevron sits in the action row between
  Continue and Retry. It opens a dropdown menu of the other keys the
  thread's connection advertises: Default (the connection's own key) when the
  run was keyed, and every key but the failed one. Each item shows the key's
  type icon and name, as in the picker's Key section, and its accessible name
  is the key's name. No other key, no button. Replaced one button per key on
  2026-12-10: the stack pushed the title aside on a narrow pane.
- A key with a known usage limit for the failed run's model shows it as a
  second line on its item, which also becomes the item's accessible
  description
  ([cli-provider-keys.md](cli-provider-keys.md#known-usage-limits-os-2974)).
  The item stays enabled.
- The menu opens on its label, **Failed on <name>** or
  **Failed on Default · <type>** (the Default row's type from the picker, e.g.
  `This machine's Codex sign-in`), naming the key the run failed on. The card
  itself names no key. The menu is the shared Radix dropdown: Enter, Space and
  the arrow keys open it, arrows move between items.
- Continue, Continue on and Retry share the row below the text ([failure
  card](#failure-card)).
- Picking a key sends `Continue where you stopped.` with the failed run's model
  slot on that key (`opus-5-5@work-bedrock`, or the bare slot for Default),
  the failed run's effort, and the active mode. The composer's draft takes the
  same model and effort, and so does the thread's last-used selection, so the
  next message stays on that key. The send drops the thread's pending
  automatic continuations
  ([scheduled-thread-messages.md](scheduled-thread-messages.md#usage-limit-continuation)).
- Any model value gets the menu, retired slots included: the targets are
  the connection's key names, not the picker's model list. A failed message
  with no stored model uses the picker's first model. Codex keys are AWS, so a
  slot they lack continues on GPT-6 Sol, the AWS default
  ([cli-provider-keys.md](cli-provider-keys.md#choosing-the-codex-key-per-message-os-2845)).
- Offered on usage limits and API errors both (decided 2026-12-10, epic
  OS-2802).
- The menu hides with the other actions once a key is picked, as for
  Continue. Read-only viewers see none.
- No CLI command or MCP tool: an agent picks the key with `--model` /
  `cliModel` on any message.

## Diagnostics (OS-2840)

The card's message is plain text. Troubleshooting detail is stored apart from
it, so it stays available on service connections, which keep no worker stderr
([cli-service.md](cli-service.md)).

- `fail` takes an optional `diagnostics` string, which the message stores as
  `errorDiagnostics`. The server caps it at 2,048 characters. The Claude Code
  runner sends one field per line: `reason=`, then `detail=` and `errors=`
  when present, then `stderr:` and up to the last three stderr lines, with the
  run's key redacted. Other runtimes send none.
- The card shows it under a collapsed **Diagnostics** disclosure in a
  full-width row between the text and the buttons, in monospace on a neutral tool
  surface, as **Permission details** does. Without diagnostics there is no
  disclosure. Read-only viewers see it too, like the error text.
- A fork copies it with the failure.
- A CLI on an older backend resends `fail` without each field the server
  rejects, so the run still fails: an unknown `diagnostics` or `failure`, or a
  `failure` whose reason the server does not know (`apiError` before 0.216.0).
- No CLI command or MCP tool reads it. Agents get the plain `errorMessage`,
  and the raw stderr helps only a person debugging the machine.

## Retry Behavior

- Failed assistant messages render a `Retry` button.
- Clicking `Retry` must not immediately call `cliMessages.retry`.
- A destructive confirmation dialog must open first.
- The confirmation copy must make clear that retry:
  - removes the failed assistant output from the thread
  - reruns the original messages from scratch
- Confirming the dialog calls `cliMessages.retry`.
- Cancelling the dialog performs no mutation.
- If retry fails, show the error toast and keep the dialog open so the user can
  retry again or cancel.

## Read-only viewers

Both handlers are optional on `ThreadMessageList`. A read-only viewer of a
shared thread (`cli-thread-sharing.md`) is passed neither, so no `Continue` and
no `Retry` render — but the failed message's **error text still shows**. A
viewer must be able to see that the run failed; they just can't act on it.

## Non-Goals

- No new backend resume mutation.
- No failed-message branching workflow. (Partially superseded by OS-1374:
  editing the last user message rewinds the failed turn and forks from the
  previous continuation — see `docs/specs/cli-thread-edit-last-message.md`.)
- No change to assistant overflow actions such as `Continue locally from here`.
