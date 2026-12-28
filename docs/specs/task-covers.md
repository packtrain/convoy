# Task covers (OS-3380)

A task can use one of its image attachments as its cover. The Board shows the
cover above the title on every card for that task.

## Data

`tasks.cover` is `{ attachmentId, storageId }`, or absent. The attachment ID
says which file is the cover. The storage ID lets a read build the image URL
without loading the attachment row.

- Task reads return `cover: { attachmentId, url }`, and leave `cover` out when
  there is none. `url` is built on every read (`tasks/lib/hydrate.ts`) and
  never stored. It is `null` when the file is gone from storage.
- A task with a cover costs one storage lookup per read. Other tasks cost
  nothing extra, and the Board opens no new subscription.
- The compact task selector and search popups leave the cover out, so typing in
  them looks up no URLs.
- The field is optional, so existing tasks need no migration.

## Thumbnails

`url` is the original file. Convex storage can't resize, so the card asks Next's
image optimizer (`/_next/image`) for a copy 640 pixels wide. Next resizes it on
the first request and caches it, and we store no second file. The card loads it
lazily.

- `next.config.ts` allows only `/api/storage/**` on the `NEXT_PUBLIC_CONVEX_URL`
  host.
- When the optimizer refuses, the card loads the original instead. That happens
  for an SVG, for a storage URL on another host, and on a self-hosted install
  whose storage is on a private address. If the original fails too, the card
  shows no cover.
- Next passes an animated image through at its full size.
- The cached copy can outlive a deleted attachment. Like the original's URL, its
  URL can't be guessed.
- On Vercel each new cover counts toward the image optimization quota.

## Rules

- The cover must be an attachment of the same task, and a PNG, JPEG, GIF, WebP,
  AVIF or SVG (`IMAGE_EXTENSIONS_BY_CONTENT_TYPE`), judged by the type Convex
  stored with the file, not the type the caller claims. A file that is gone from
  storage can't be chosen. After any rejection the current cover stays. A missing
  attachment and another task's attachment give the same error.
- Setting, replacing and clearing go through `tasks.core.update` with
  `coverAttachmentId` (an ID, or `null` to clear), under `task:update`. Neither
  replacing nor clearing deletes a file.
- `tasks.attachments.saveTaskAttachment` takes `setAsCover`, which saves the
  attachment and selects it in one transaction. If the save is rejected, the
  old cover stays.
- Deleting the cover's attachment, or moving it to another task, clears the
  cover. The destination task's cover does not change.
- The server does not decode the file, so a broken file uploaded as an image is
  accepted, and its card shows no cover.
- A duplicated task has no cover, because duplicating doesn't copy attachments.
- Cover changes are not written to the activity trail.

## Board card

- The image fills a 16:9 frame across the card's full width, cropped from the
  center (`object-fit: cover`), never stretched or letterboxed.
- Until the image loads, the frame is gray with an image icon in the center. It
  has its full height from the start, so loading never moves the board.
- Dragging or clicking the image does what the rest of the card does.
- If the image has no URL or fails to load, the card looks like one without a
  cover.
- Only the Board and its drag overlay pass `showCover` to `KanbanCard`. Table
  rows, mobile list cards and Subtasks cards don't show covers.

## Task sidebar

- Right-click an image in Resources, or open its ⋯ menu by touch or keyboard,
  and choose **Set as cover**. An image whose file is gone has no menu,
  unless it is the cover. The current cover's pill has a "cover" badge.
- **Remove cover** is in the task's ⋯ menu only while the task has a cover.
- Viewers see the badge but none of these actions
  ([read-only-viewer-ux.md](read-only-viewer-ux.md)).

## CLI and MCP

| Action | CLI | MCP |
|---|---|---|
| Upload and set | `convoy tasks attach <task> <file> --cover` | `attach_task_file` with `setAsCover: true` |
| Set or replace | `convoy tasks update <taskId> --cover <attachmentId>` | `update_task` with `coverAttachmentId` |
| Clear | `convoy tasks update <taskId> --clear-cover` | `update_task` with `coverAttachmentId: null` |
| Read | `convoy tasks get <task>` | `cover` on `get_task` and `get_tasks` |

- `attach --cover` takes exactly one file. It rejects more files, or a file that
  isn't an image, before uploading.
- MCP can't read a local path. [`attach_task_file`](mcp-server.md#attach_task_file)
  hands out an upload URL instead, for a client that can send HTTP requests but
  has no Convoy CLI. An agent with the CLI uses `convoy tasks attach`.
