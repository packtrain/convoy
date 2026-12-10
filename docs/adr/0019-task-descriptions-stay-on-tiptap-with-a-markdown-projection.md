# Task descriptions stay on Tiptap, with a Markdown projection for agents

Supersedes [ADR 0002](0002-markdown-native-task-descriptions.md).

Task descriptions keep Tiptap and ProseMirror JSON storage. Agents read a Markdown projection of the doc and write Markdown, which the server parses with the editor's own extensions (OS-2849, OS-2850). ADR 0002 rejected this projection because it must be tested for every node and mark forever. We accept that cost now because live collaborative editing needs ProseMirror steps (`@convex-dev/prosemirror-sync`): an agent edit becomes a diff applied as steps, and a Markdown-native store has no steps to merge.

The round-trip cost is bounded by one rule: the schema holds only what Markdown can carry. A per-node, per-mark round-trip test enforces it.

## Consequences

- One extension list (`TASK_DESCRIPTION_SCHEMA_EXTENSIONS`) is shared by the editor and the server.
- Text alignment and multicolor highlight left the editor; tables and horizontal rules joined it.
- Artifacts stay on MDXEditor until the epic's artifact slice moves them to the same sync.
- `replace_in_task_description` stays deferred until edits apply as steps (OS-2851).

## Considered Options

- Markdown-native storage with MDXEditor (ADR 0002): no step log to merge concurrent edits into.
- Yjs with Hocuspocus or Tiptap Cloud: a websocket server per deployment, self-hosted included, plus a second path for agent edits.
