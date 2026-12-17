# Collaborative documents

Several people edit one rich-text document at the same time and see each
other's changes live. Agents edit the same document as Markdown, and their
edits merge in as steps instead of overwriting it (OS-2851, epic OS-2849).

Task descriptions are the first consumer. Markdown artifacts are the second
([Task artifacts → Live editing](task-artifacts.md#live-editing)).

## How it works

The `@convex-dev/prosemirror-sync` component (0.3.0) keeps one log of
ProseMirror steps per document, plus snapshots. Each editor sends its steps
right away. A client that falls behind rebases its pending steps over the new
ones and resends them (prosemirror-collab), so concurrent typing merges.

```mermaid
flowchart LR
  A[Editor A] -- steps --> S[(prosemirror-sync<br/>steps + snapshots)]
  B[Editor B] -- steps --> S
  S -- latestVersion --> A
  S -- latestVersion --> B
  A -- snapshot, 3 s after edits --> O[onSnapshot]
  O --> R[(row read copy<br/>tasks.description)]
  G[Agent: update_task / replace] --> M[Markdown edit path]
  M -- per-block steps --> S
  M --> R
```

## The module

Nothing in the module names a consumer.

- **Convex**: `convex/lib/collaboration/sync.ts` holds the one
  `ProsemirrorSync` instance and:
  - `defineSyncApi(handler)`, which returns one table's client functions
    (`getSnapshot`, `submitSnapshot`, `latestVersion`, `getSteps`,
    `submitSteps`) plus `open` and the presence functions (`heartbeat`,
    `disconnect`, `listPresence`).
  - `editSyncedDocMarkdown(ctx, id, codec, edit)`, the agent edit path. It
    returns the new doc, or null when the doc does not exist yet. Storing the
    doc is the caller's job.
  - `readSyncedDoc(ctx, id, schema)`, the doc at its latest version, for
    agent reads.
  - `deleteSyncedDoc(ctx, id)`, for a row deleted for good.
  - Every server read replays the newest snapshot plus all steps after it.
    The component's `getSteps` returns 100 deltas per call, so the module
    pages through them.
- **UI**: `components/blocks/collaboration/`. Its `index.ts` exports
  `CollaborativeDoc`, which takes the sync API, a doc ID and `readOnly`. It
  hands the sync extensions, the starting content and a facepile to a render
  prop, and the consumer builds its own editor with its own toolbar and
  schema extensions. Both consumers put the facepile at the toolbar's end.

## Consumers

The doc ID is the owning row's Convex ID. Each table calls `defineSyncApi`
once, in its own module, and the client picks that module's API. The
handler's `normalizeId` (the table's repo helper) turns an ID that isn't a row
of the table into "Document not found". A handler provides:

| Handler | Tasks (`convex/tasks/sync.ts`) | Artifacts (`convex/artifacts/artifactSync.ts`) |
|---|---|---|
| `normalizeId` | `normalizeTaskId` | `normalizeArtifactId` |
| `checkRead` / `checkWrite` | `TASK_VIEW` / `TASK_UPDATE` on the task's project | `TASK_VIEW` / `TASK_UPDATE` on the artifact's project; `checkWrite` also rejects HTML artifacts and a task artifact on an archived task |
| `codec` | `TASK_DESCRIPTION_SCHEMA_EXTENSIONS` and its Markdown form | `ARTIFACT_SCHEMA_EXTENSIONS` (the description list for now) and its Markdown form |
| `initialContent` | `tasks.description`, parsed; legacy plain text becomes a paragraph | the `artifactContents` row, parsed |
| `checkContent` (optional) | none | refuses a step or snapshot holding a `data:` image ([Task artifacts → Images](task-artifacts.md#images)) |
| `onSnapshot` | writes `tasks.description` and its search text, logs `description_edited` | writes `content` as Markdown, the derived `preview`, `updatedAt` and `updatedBy`, logs `artifact_updated` on a task artifact; a catch-up writes `content` and `preview` only |

The client APIs are `api.tasks.sync.*` and `api.artifacts.artifactSync.*`.

## Creating a doc

A doc is created lazily, the first time someone who can edit opens it.
`CollaborativeDoc` calls `open` on every editable mount. `open` creates a
missing doc from `initialContent` in the same transaction that reads the row,
so a concurrent agent write can't be lost. A read-only viewer never creates
one. Until someone does, the viewer sees the read copy, and their editor joins
the doc when it appears.

If `open` fails while the doc is missing, the editor shows "Couldn't start
live editing." (an alert, with Retry) above the read copy, read-only, instead
of a skeleton that never ends. `children` gets null whenever there is no doc
to join, and the consumer renders the read copy read-only then, since nothing
would save edits. A failed catch-up on an existing doc changes nothing the
user sees.

Sync errors show one toast ("Couldn't sync your edits", fixed id) with a
Reload action. The library reports a failure on every edit while the server
keeps rejecting them, so a fresh toast each time would stack. Raw server text
stays out of it (`getMutationErrorMessage`).

Agent writes to a row without a doc write the read copy directly, as before.
Rows nobody opened in the editor have no doc at all.

Permanently deleting a task deletes its doc: `deleteSyncedDoc` removes the
snapshots and the presence room, and schedules the step deletion. A soft delete keeps it, so restore
brings the live doc back. An artifact's doc goes with the artifact
(`deleteArtifact` in its repo), whether the artifact or its task is deleted.
Moving an artifact keeps its doc, since the ID doesn't change.

## The read copy

The row keeps a read copy (`tasks.description`) for search, emails and lists.

- **Editor edits.** The editing client sends a snapshot 3 s after its last
  synced change, the old autosave cadence, because each snapshot rewrites the
  row and reruns every list query that reads it. `onSnapshot` writes the read
  copy and logs the edit as the snapshot's sender. A snapshot can cover
  several people's steps, and agents' too, so the log doesn't split them.
- **Trailing paragraphs.** Only a local edit can make Tiptap append a
  paragraph after a final heading, list, table or other non-paragraph block.
  `CollaborativeDoc` sets `skipTrailingNodeMeta` on transactions that leave
  the doc unchanged and on remote changes. ProseMirror marks remote changes
  with `rebased` even when it rebased zero local steps. Otherwise a blur or
  a peer's edit can create an unsent local step and trigger “Leave site?”
  without a local edit. The warning stays on for unsent edits.
- **Closing the editor.** The library drops a pending snapshot when the
  editor closes. `CollaborativeDoc` sends one itself on close if this editor
  changed the doc and has no unconfirmed steps.
- **Stale snapshots.** `onSnapshot` ignores a snapshot older than the doc's
  latest version. Without that, a client's late snapshot would roll back an
  agent edit made in between.
- **Missed snapshots.** If the editor closed with steps still in flight, no
  snapshot covers them. The next `open` sees that the newest snapshot is
  behind the step log, rebuilds the doc, stores a snapshot and writes the
  read copy without logging an edit.
- Old snapshots are pruned (`pruneSnapshots: true`, and after each agent
  edit). Steps are kept: a client that is behind needs the steps from its
  version on, and the component's `deleteSteps` can't tell which clients
  are behind.
- **Who can see a stale copy.** Search, emails and lists read the row, so
  they trail the doc until the next snapshot. Agent Markdown reads
  (`get_task`, `convoy tasks get`) come from the live doc instead, so an
  agent never edits text older than what the user sees.

### Validation

The sync API checks what the library stores unchecked:

- `submitSteps` parses each step against the schema and rejects the batch if
  one fails, since one bad step would break every later load. It also
  rejects a version past the doc's latest: the component would store it as a
  gap that no load can replay.
- `submitSnapshot` rejects a snapshot ahead of the doc's latest version, or
  one that doesn't fit the schema.
- Neither check replays the doc, so a well-formed step with positions outside
  the doc, or a snapshot that disagrees with the step log, still gets through.
  Catching those would mean replaying the doc on every keystroke batch, and a
  member who can write can already wipe the doc.

## Agent edits

`editSyncedDocMarkdown` runs getDoc, serialize, edit, parse, diff and
`transform`, all inside the caller's mutation.

- **Per-block diff.** `diffTopLevelBlocks` keys each top-level block by its
  own Markdown and matches old and new blocks by longest common subsequence.
  Each run of changed blocks becomes one replace step, narrowed with
  `findDiffStart`/`findDiffEnd`. The function lives in
  `convex/lib/collaboration/blockDiff.ts`, a pure module, because the
  artifact source mode runs it in the browser too. A whole-document diff would replace
  everything from the first change to the last, and an edit to paragraphs 1
  and 5 would drop what a user is typing in paragraph 3.
- **Empty paragraphs stay.** An empty paragraph has no Markdown, so the
  edited doc never contains one. The diff leaves an empty paragraph at
  either end of a changed run in place, so a user who just pressed Enter
  keeps typing there. A whole-doc clear still removes them.
- **Large docs.** Matching uses an LCS table when the changed middle fits in
  2M cells (8 MB). Past that it matches each new block to the next unused old
  block with the same Markdown, which keeps unchanged blocks but can match
  fewer of them than the LCS would.
- **A no-op edit writes nothing.** When the edited Markdown equals the
  current Markdown (a replace that matched nothing, or a rewrite with the same
  text), the doc is left as is, since the round trip alone can reshape blocks.
- **Matched blocks keep their node.** A block whose Markdown did not change
  is never touched, even if it would not survive a Markdown round trip (see
  [Limits](task-description-editor.md#limits)).
- The mutation stores the read copy itself, because `transform` does not run
  `onSnapshot`.

## Busy documents

An agent edit reads the doc's whole step log, so every step batch a browser
commits while the edit runs causes an OCC conflict. Convex retries the mutation a
few times within milliseconds. Steady typing can outlast those retries, and the
edit then fails with `OptimisticConcurrencyControlFailure` (OS-2938).

- The mutation can't catch that error: Convex raises it at commit. The callers
  retry instead. `retryOnWriteConflict` runs the write again after 250, 500,
  1000 and 2000 ms, so a pause in typing lets it through.
- Each retry reads the doc fresh. A replace (`replace_in_task_artifact`,
  `replace_in_task_description`) matches against the newest text, so typing
  anywhere outside the replaced range is kept. A whole write (`update_task`
  description, `update_task_artifact` content) sends the same content again and
  keeps only typing in blocks it changes, as any whole write does (see
  [Known limits](#known-limits)).
- The MCP tools `update_task_artifact`, `replace_in_task_artifact`,
  `update_task` and `replace_in_task_description` use the copy in
  `convex/lib/collaboration/sync.ts`. The CLI commands `tasks artifacts update`,
  `tasks artifacts replace`, `tasks update` and `tasks replace-description` use
  the copy in `apps/cli/src/lib/convex-error.ts`; the CLI can't import the web
  package.
- The CLI sends these writes over the HTTP client, which rejects once per
  conflicted attempt. A conflict can close the WebSocket instead; the
  WebSocket client then reconnects and resends the mutation with no bound, and
  logs the raw error to the terminal.
- A failed OCC attempt commits nothing, so running it again can't apply the
  edit twice. A timeout is not retried: the write may have committed.
- After the last attempt the CLI fails with `Document busy: … Retry in a few
  seconds.`, and MCP returns a tool error `{ ok: false, code: "document_busy",
  message }` rather than invalid params, since the arguments were fine.
- A replace that no longer matches after a retry (the browser changed the
  text) fails with the usual not-found or multiple-matches message.
- The web app writes through `submitSteps`, which the sync client rebases and
  resends itself, so it needs no retry.

## Presence

Each open doc shows the other people in it as avatars at the toolbar's end,
and a named caret where each of them last typed (OS-2944). You don't see
yourself, so the facepile is empty when you are alone. Viewers count:
`CollaborativeDoc` joins on every task view, editable or not.

Opening a document, sending a heartbeat or disconnecting does not trigger
the browser's unsaved changes warning. Convex's default warning treats
every pending request as an edit, so the web client guards all other
mutations and actions until they settle. Tiptap also guards local steps
that have not synced yet.

### Avatars

The `@convex-dev/presence` component (0.4.1) stores sessions and times them
out. The room is the doc ID. The functions come from `defineSyncApi`, and the
client uses our own hook, `useDocPresence`, not the component's.

- **Heartbeat.** A visible tab sends `heartbeat` every 30 s, and a hidden one
  sends nothing, from mount on. It needs the table's `checkRead`
  (`TASK_VIEW`) and records the caller's user. The server sets the interval
  itself, so nobody can stay listed longer. A failed heartbeat is dropped and
  the next tick tries again.
- **Leaving.** Hiding the tab or unmounting the editor disconnects at once.
  Each visible stretch gets its own session, so a heartbeat that returns
  after a hide (even one sent before a quick hide and show) disconnects the
  session it got and leaves the new one alone. A closed tab disconnects
  through a `sendBeacon` to `disconnect` on `pagehide`, repeating any
  disconnect from a hide that hasn't landed yet. `disconnect` takes the
  session token and no auth, since a beacon carries none. A crashed tab drops off when its session times out, 2.5× the
  interval (75 s), through the component's one deployment-wide worker.
- **List.** `listPresence` takes the doc ID and runs `checkRead` each time,
  so losing access ends the feed. It returns the online users with their
  name and avatar. The component's own `list` takes a room token instead.
  That token never rotates, so a saved one would keep working after access
  is gone, and we don't use it.
- **Deletion.** `deleteSyncedDoc` removes the room too, with every presence
  row a viewer ever left there. An HTML artifact has no synced doc but can
  still get a room from a heartbeat, so `deleteArtifact` removes its room
  with `deleteDocPresence`. The removal runs in the deleting transaction: a
  room holds one row per person who ever viewed the doc, so it stays as
  small as the project's membership.
- **Size.** The component lists at most 104 online people per room. A doc
  with more open at once shows 104, and the rest get no avatar or caret.
- The facepile shows three avatars and a `+N` count, each ringed in the
  person's caret color, with the name in a tooltip. Each avatar and the count
  take focus, which opens the tooltip, and the toolbar's arrow keys reach
  them inside its one Tab stop (`data-toolbar-item`). The group's accessible
  name lists everyone. Touch shows no names: tooltips don't open on tap.

### Remote carets

Carets add no writes and no subscriptions: every editor already receives
every step.

- **Client IDs name the author.** Each editor's collab client ID is
  `<userId>:<tab>`, so every step it sends says who made it. `submitSteps`
  rejects a client ID of that form that names someone other than the caller.
  Agent edits keep `transform` and get no caret.
- **The patch.** The client hands received steps to prosemirror-collab
  without their client IDs. `patches/@convex-dev__prosemirror-sync@0.3.0.patch`
  sets them on the transaction (`convexSyncClientIds`) and lets us pass the
  client ID in.
- **Placement.** For each author, the caret goes where their last received
  step's change ends, mapped through the rest of the transaction. A received
  batch that was rebased over local typing sits after the inverted local
  steps (`rebased` meta). Every later transaction maps the caret along.
  Mapping keeps a caret before text inserted right at it, so typing there
  leaves it where its author stopped.
- **History.** Steps up to the version the server was at when the editor
  opened draw nothing, though the editor replays them from an older
  snapshot. `CollaborativeDoc` reads that version once from `latestVersion`,
  the same subscription the sync extension holds, then skips the query so
  later versions don't re-render the editor.
- **The label.** The name is CSS-generated from `data-name`, so it isn't
  text in the doc: printing, Download as PDF and the table of contents read
  the editor's text, and print hides carets altogether. The name fades 3 s
  after each edit by its author, so labels of people typing side by side
  don't stay stacked; the colored line stays. Someone else's typing only
  moves the caret and doesn't bring the name back.
- A caret shows only while its person is in the facepile, and only once they
  have typed since you opened the doc. Two tabs of one user share a caret.
- Colors come from the user ID, out of eight that keep white label text at
  4.5:1 or more, even at the read-only editor's 80% opacity. On a dark
  background the 2 px caret line is dimmer (about 2–3:1).
- Someone who only moves their cursor or selects text doesn't move their
  caret. Live selection carets would need throttled writes to their own table
  and positions mapped across versions; we build them only if last-edit
  carets fall short.

### No CLI command

Presence is visual only: an agent has nothing to act on (hard rule 19).

## Costs

- An open editor holds one subscription, `latestVersion`, which returns one
  number. The first snapshot comes from `getSnapshot`, a subscription that
  stops once it has loaded. Steps are fetched once per new version with a
  plain query. Lists and the task sidebar's other sections hold no sync
  subscription.
- Each step batch reads the doc's latest version once (one index read) for
  the gap check, on top of the component's own read.
- Each editable open runs `open`: two component index reads, plus a step
  replay when a snapshot was missed.
- Each agent description write reads the newest snapshot and its steps.
  With a doc it also writes one delta and one snapshot, and prunes the
  previous snapshot.
- An agent edit that conflicts with typing runs again, up to four more times
  ([Busy documents](#busy-documents)); each attempt costs the same reads as
  the first. A failed attempt writes nothing.
- Each visible tab with a doc on screen sends a heartbeat every 30 s: 120
  calls an hour. A heartbeat patches the tab's `sessions` row, which
  `listPresence` never reads, so it re-runs nobody's subscription. 50 users with a doc
  visible 4 hours a day for 22 days make about 530k calls a month, about $1
  at $2 per million. The disconnect worker adds about 4 calls a minute while
  anyone is online, whatever the user count.
- `listPresence` is one subscription per open editor. It checks access, so
  viewers don't share it. It re-runs when someone joins or leaves, a tab
  hiding or showing included, and when a row its access check reads
  changes: the task, or the artifact and its task, so every read-copy
  snapshot too. Each run reads the access check, the room's online presence
  rows and one user row each. With three people in a doc, one of them
  switching tabs re-runs three small queries.
- `heartbeat` and `submitSteps` take the caller from the access check they
  already run, so presence adds no user read.
- Each agent Markdown read (`get_task` with `descriptionFormat: "markdown"`)
  reads the newest snapshot and its steps. The web app never asks for
  Markdown, so it pays nothing.

## Known limits

- An edit that deletes or replaces a range wins over concurrent typing inside
  that range, and that typing is lost. The per-block diff keeps an agent's
  range to the blocks it changed.
- An `update_task` rewrite carries the whole description. A block that a user
  changed after the agent read it, and that the agent sent back unchanged,
  goes back to the agent's copy: the server sees only the current block and the
  agent's, never what the agent read. Only keystrokes still in flight at the
  write survive. `replace_in_task_description` doesn't have this problem,
  since it edits the current doc, so the `update_task` and CLI
  `--description` help point agents at it for part edits. A 3-way merge
  against the version the agent read is the follow-up ([OS-2870](https://app.convoy.build/o/opensana/OS?task=OS-2870)).
- Carets show where someone last typed, not their live cursor or selection
  ([Remote carets](#remote-carets)).
- prosemirror-sync and presence are pre-1.0, and documents are capped at
  1 MB. A step's author is known only from its client ID, so snapshots still
  log their sender as the editor.
- An empty paragraph between two blocks that one agent edit changes is
  replaced along with them.
- Two adjacent lists of the same kind come back from Markdown as one list, so
  any agent edit that changes the doc merges them, and typing in them at that
  moment can be lost.
- The read copy depends on clients sending snapshots, plus the catch-up in
  `open`. The next slice could drop both: `submitSteps` would schedule a
  debounced internal mutation that rebuilds the read copy from the step log
  and credits the last sender. To be specced before artifacts adopt this
  module.
