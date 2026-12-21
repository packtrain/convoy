# CLI Thread Assistant Message Footer Specification

This document defines the run-details footer rendered beneath assistant
messages in thread detail.

## Scope

- `apps/web/components/blocks/thread/assistant-cli-thread-message.tsx`
- `apps/web/components/blocks/thread/message-parts/components/run-stats.tsx`
- `apps/web/components/blocks/thread/thread-view/thread-message-list.tsx`

## Run timestamp

- A completed or failed assistant message displays the message's `updatedAt`
  value as its finish date.
- Pending, claimed, and streaming assistant messages display their `createdAt`
  value — the time the response started. A run parked on an interaction gate
  (plan approval, ask-user-question) is still `streaming`, so an unsettled
  message must show something rather than an empty footer.
- `updatedAt` is not used before the message settles: streaming writes advance
  it, so it would render as a moving activity time.
- User-message footers continue to display their own `createdAt`; assistant
  timestamp behavior does not change user-message timestamp semantics.
- The component prop carrying this value is named `timestamp`, not
  `finishedAt`, because its lifecycle meaning depends on message status.

`updatedAt` represents the server-visible completion boundary: the backend has
accepted the response as completed or failed. For successful CLI runs, this is
after buffered chunks and steering have drained and after post-run diff capture.
It can therefore be slightly later than the final agent token, but it is the
time at which the response becomes terminal in the product.

## Other run details

- The footer continues to show the runtime icon and any available duration.
- Duration reads `450ms` under a second, `4.2s` under a minute, then whole
  units with zero units dropped: `5m 16s`, `1h`, `1h 2m 5s`. The popover's
  Duration row uses the same format.
- The run-details popover continues to expose available runtime metadata such
  as cost, reasoning effort, result, session, usage, and system initialization.
- Omitting a run timestamp must not hide other available run details.


## Model and reasoning

- Every assistant run-details popover includes Model and Reasoning rows after CLI, for every runtime.
- The model comes from the assistant run's persisted `resolvedCliModel`, then normalized `metadata.model`, then `systemInit.model`, then the stored `cliModel` selection. Codex message queries project `resolvedCliModel` from `codexModelState.model`, including existing runs with saved evidence. After a reroute, this is the latest confirmed model; the usage breakdown retains attribution for earlier and ambiguous intervals. The current composer selection and current machine defaults never rewrite historical run details.
- Known stored model slots use the shared runtime catalog's label. Unknown model names remain readable as stored, including custom and retired models.
- Reasoning comes from the assistant message's stored `cliEffort`. Label lookup includes the selected model so Codex and Cursor model-specific efforts use the same labels as their pickers. Runtime-specific variants without a catalog label keep their stored value.
- An explicit `default` selection displays Default only when the run has no resolved or reported model. Missing model or effort data displays Not reported. Default is a recorded selection, not a claim about which model or effort the CLI ultimately used.

### Model switches (OS-3133)

For Codex, `global.openai.gpt-6.3-astra` on Bedrock and `openai.gpt-6.3-astra` on Mantle both identify the `gpt-6.3-astra` slot. Apply this mapping only to known AWS slots. Stopping a run before it reports its model must not show a switch when its saved selection names the same slot, even with a connection key.

Compare each visible assistant run with the preceding loaded assistant run, ignoring user messages. A run above the "Show more" cut still counts when its message record is loaded; without its content, it compares by its stored selection. Recompute when older runs appear or a runtime reports its model. Compare catalog values, not raw ids: a reported provider id such as `us.anthropic.claude-opus-5-5` counts as the slot that runs it (Opus 5.5) and takes that slot's label. The footer's Model row still shows the id as reported. Every switch uses the same format: runtime SVG and model → runtime SVG and model · local start time. Show both icons even when the runtime stays the same. Keep the icons and time visible and truncate long model labels on one line.

Within one runtime, skip effort or connection-key changes, missing models and unresolved defaults. While streaming, wait for a reported or resolved model before inferring a model switch. Always show runtime changes, using “Not reported” for missing model labels. Keep runtime names in the tooltip and screen reader label only. Omit attribution: the message sender doesn't establish who changed the model. This display needs no CLI command.
- Both values truncate within the popover and expose their full text on hover.
- These rows use existing message data and normalized metadata. They require no per-message requests, schema changes, or backfill.
