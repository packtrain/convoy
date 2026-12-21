# CLI AskUserQuestion UI Specification

This document defines the UI behavior for inline `AskUserQuestion` tool prompts rendered in thread assistant messages.

## Scope

- Applies to `apps/web` thread message part rendering for `AskUserQuestion`.
- Covers questionnaire interactivity, submission locking, and multi-prompt behavior in a single thread.
- Antigravity reuses both surfaces (see `docs/specs/cli-antigravity-runtime.md#permissions-and-questions`). agy 1.5.13's `ask_question` tool renders as the append-only tool part, and the submitted answer goes to agy as the next prompt. An `interaction_` permission request renders as the interaction card with one question, `multiSelect: false` and `isOther: false`, because agy takes only one of its options.
- OpenCode `question.asked` requests reuse this flow: the CLI maps OpenCode's `QuestionInfo` shape to the same payload (`multiple` → `multiSelect`) and maps submitted answers back to OpenCode's ordered per-question label arrays (see `docs/specs/cli-opencode-runtime.md`).

## Rendering Contract

- `AskUserQuestion` tool prompts render inline as a questionnaire panel.
- Each question supports:
  - single-select options (`radio`)
  - multi-select options (`checkbox`)
  - optional freeform custom answer (`Other` input)
- Submitted prompts are locked and shown read-only.

## Option Layout (OS-1602)

Both renderers draw their options through
`components/blocks/thread/question-option-list.tsx`, so the two surfaces cannot
drift apart.

- Options render as a **vertical list of control rows**, not as chips: a radio
  group when `multiSelect` is false, checkboxes when it is true.
- Each row shows the option's `label` with its `description` on the line below,
  in muted text. The description is what makes a choice decidable, and a chip
  could only carry it in a `title` tooltip — invisible on touch and to anyone
  not hovering.
- The whole row is the hit target: the control and the label/description block
  live inside one `<label>`, and the row highlights (`bg-muted`) while selected.
- Single-select uses a screen-reader-only native `<input type="radio">` plus a
  painted indicator. The native input keeps arrow-key group navigation and
  "pick one" enforcement; the paint exists because a native radio cannot host
  the label + description block.
- Because it is a real radio group, a single-select answer is **switched**, not
  cleared, by clicking another option. Chips used to clear on re-click; rows do
  not.
- Multi-select rows carry no extra glyph beyond the checkbox — the checkbox is
  already the "pick any" signal that chips had to fake with a square icon.
- The `Other…` free-text answer is a row in the same list. Its input is revealed
  below the label, **inside** the row's selected surface but **outside** the
  `<label>`, indented to the label text. Both halves of that are load-bearing:
  inside the label, every click into the field re-toggles the row; outside the
  surface, the field hangs off the bottom of the highlighted box. So the
  selected/hover background belongs on the row wrapper, not on the label.
- The revealed input keeps the shared `Input` height. Do not re-declare `h-8` at
  the call site — a local height override here drifts from the primitive.
- DOM ids and the radio-group `name` come from `buildQuestionKey(promptId,
  questionIndex)` — see Multi-Prompt Isolation below.

## Option Previews (OS-3132)

Claude's `AskUserQuestion` options can carry a `preview`: a mockup, code
snippet or comparison. Both parsers keep it, and `QuestionOptionList` draws it,
so both surfaces show it.

- When any option in a question has a preview, one box renders **below** the
  list, after the `Other…` row on the interaction card and after the custom
  answer on the tool part. A question with no previews has no box.
- The box shows the hovered option, else the focused one, else the most
  recently picked one (selection order, not list order), else the first
  option. When the mouse leaves the list, the box goes back to the focused or
  selected option. Hovering or focusing the `Other…` row or custom answer
  falls through to the selected option.
- While keyboard focus is inside the box, the box keeps that preview whatever
  the pointer does, so focus never ends up inside a hidden preview. Focus
  leaving the question resets the focused option.
- The header names the option and why it is shown (`Hovered`, `Focused`,
  `Selected` or `Nothing picked yet`). An option without a preview shows
  "No preview for this option."
- The preview renders through `MessageResponse` in a monospace box, with
  `whitespace-pre` on paragraphs so unfenced ASCII mockups keep their spaces
  and line breaks. Markdown strips a line's leading spaces, so before
  rendering, leading spaces outside fences become no-break spaces. That also
  turns a 4-space-indented block into plain text. Fenced blocks are left as
  they are.
- Every preview is mounted in the same grid cell and only the shown one is
  visible, so the box keeps the tallest preview's height (each capped at
  `max-h-72`, then it scrolls) and the actions below don't move on hover.
  Hidden previews are `aria-hidden` and out of the tab order.
- The box sits outside the radio group, so arrow keys move only between
  options. The visible preview's scroller takes one Tab stop for keyboard
  scrolling.
- Wide previews scroll horizontally inside the box, so the card still shrinks
  inside the mini preview (`cli-thread-embeddable-view.md`).
- Format: Convoy leaves `toolConfig.askUserQuestion.previewFormat` unset, so
  Claude writes the SDK default, `markdown`. `html` would need sanitizing
  before rendering.
- No CLI command: this only displays what the agent sent (rule 19). The CLI
  already forwards `input.questions` unchanged.

## Tabbed Questions (OS-1456)

Applies to both renderers: the mid-run interaction card
(`components/blocks/thread/interaction-request-cards.tsx`) and the append-only
tool part (`message-parts/ask-user-question-part.tsx`).

- A request with more than one question shows **one question at a time** in a
  tab strip, never all questions stacked.
- Tab labels come from the question's `header`, falling back to
  `Question {n}` when the runtime supplies none. The full label is also the
  tab's `title` so a clipped label stays discoverable.
- Each tab shows a checkmark that is dimmed until that question is answered.
  The card header shows an `N of M answered` count.
- Interaction card only: hovering the card, or tabbing to the button,
  replaces the header's `N of M answered` count with a `Copy` button. A
  single-question card shows the button in the same spot. It copies every
  question as Markdown: `## {header}` when the question has one, the question
  text, then one `- **{label}**: {description}` bullet per option. Answers are
  not included. There is no CLI command for this: it copies text the agent
  already has.
- The primary action is `Next` on every tab except the last, and
  `Send answers` on the last tab. `Send answers` stays disabled until **every**
  question has an answer, not just the visible one.
- Because the last tab's primary action is `Send`, an unanswered earlier
  question would be a dead end: the last tab also offers a
  `Go to unanswered` action that jumps to the first unanswered question.
- A request with exactly one question renders **without** a tab strip and
  without `Next` — the strip would carry no information. The plain prompt plus
  `Send answers` is the whole card.
- Overflow: the tab strip scrolls horizontally and does not wrap. Headers keep
  their full text, and the trailing edge is faded to signal that more tabs
  exist. This is required because the card also renders inside narrow mini
  previews, where it must shrink rather than widen its host (see
  `cli-thread-embeddable-view.md`).
- Vertical overflow (OS-3071): put the active question after the last transcript
  item, like an end-of-run changeset, in both the workspace and mini preview.
  The card keeps its border, has no shadow and grows to fit its contents.
  The thread scrolls through earlier messages, the options and the actions
  together. The queue and composer stay outside the scroller. Switching to an
  approval or MCP form moves the deck back above the composer without losing
  drafts. Pending forms stay out of the printed transcript. This placement
  change adds no CLI action.
- Answer state is keyed by question **index**, not question text. One request
  may contain two questions with identical text, and text keys would make them
  share a single answer slot.
- The control type carries the arity: radio rows for single-select, checkbox
  rows for multi-select, including the `Other…` row (see Option Layout).

## Interaction Card Title

The interaction card reads "<runtime> has a question", with the thread runtime's label (`CLI_TYPE_MAP[chat.cliType]`), so Codex, OpenCode and Antigravity threads name their own agent. Without a label it reads "Claude has a question".

A question with `isOther: false` has no `Other…` row. Runtimes that cannot take free text set it.

## Interactivity Contract

- Single-select questions allow only one selected option unless a custom answer is entered.
- Entering a custom answer for single-select clears selected options.
- Selecting a single-select option clears a previously entered custom answer.
- Multi-select questions allow selected options and custom answer together.

## Multi-Prompt Isolation

- Multiple `AskUserQuestion` prompts in the same thread must remain independently interactive.
- DOM identifiers for question options and radio group names must be namespaced by prompt identity (`toolCallId` for the tool part, request id for the interaction card), not only by question index. Both go through `buildQuestionKey`.
- Clicking a later prompt option must never target controls in an earlier prompt. This is not cosmetic: same-named radios in two prompts form one browser radio group, so answering the second prompt would silently unset the first.

## Orphaned Questions

A question asked mid-run renders as the interaction card while its run can
still take the answer. If the run dies first (the CLI disconnects, restarts, or
the user presses Stop), the server cancels the request and the card goes away.
The tool part is left unsettled (`input-available`), which on its own renders
as a collapsed tool row with nothing of the question in it.

- The thread view treats the run as orphaned using the same check as an
  orphaned plan gate: no pending interaction request, and the thread is
  `waiting_input` or its profile is offline
  (`docs/specs/cli-interactive-approvals.md#losing-the-run-while-parked`).
- On an orphaned run, the **latest assistant message** hands its unsettled
  `AskUserQuestion` parts back as the inline questionnaire. It reuses the
  `output-error` shape the waiting-input path already uses, so grouping and
  rendering match. Submitting sends the answers as a new message, and the
  preserved continuation id resumes the session with the question in its
  transcript.
- Once answered, the question stays visible and locked on that message, even
  after newer messages arrive, because a submitted response exists for its
  `toolCallId`.
- An unsettled question that was never answered stays a collapsed row once a
  newer assistant message exists. The user moved on, and an interactive
  questionnaire deep in history would be stale.
- Read-only viewers see the questionnaire without a submit action.

## Validation and Submit

- Submit is enabled only when every question has at least one answer source:
  - one or more selected options, or
  - non-whitespace custom answer
- Whitespace-only custom answers do not count as answered.

## Related

- Streaming and tool event normalization: `docs/specs/cli-message-chunks-storage.md`
- CLI runtime integration: `docs/specs/cli-sdk-integration.md`
