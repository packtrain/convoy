# Thread Image Annotations (OS-2773)

You can draw on a thread image, an agent's screenshot or one of your own, and
send it back to the agent with the next message. Marks are numbered notes with
comments, arrows, straight lines, rectangles, filled rectangles, and freehand lines. The agent gets PNGs with the marks burned
in, and the comments as text next to each image.

Mockup: `apps/web/app/playground/image-annotations/page.tsx`. Attachment
storage, limits and CLI delivery are in
[cli-message-attachments.md](cli-message-attachments.md); this spec only adds
to them.

## Scope

- Images that can be annotated: PNG, JPEG and WebP attachments on user
  messages and agent replies, and image pills in the thread composer. GIFs, SVGs
  and task attachments can't.
- Composers: the thread detail composer, including Edit on the last message and
  editing a queued message. The new-thread composer has no thread images, but
  its own image pills can be annotated.
- No `convoy` CLI command and no MCP tool (rule 19): annotating is drawing in the
  browser, which agents don't do. An agent that wants to point at something
  already captions its attachments
  ([Captions](cli-message-attachments.md#captions-os-2587)).

## Viewer and edit mode

- A thread image that can be annotated opens straight in the annotator, ready
  to draw: there's no view mode and no pencil to click. Other files, videos,
  GIFs and SVGs, and every image in a view without a composer, open today's
  `AttachmentLightbox`.
- The annotator is an overlay with the lightbox's black look. With a mouse it
  has no swipe, because it fights drawing; touch gets it
  ([Touch screens](#touch-screens-os-3124)). The toolbar sits in a band at the top. The bottom band shows "N/M" (when the message has
  more than one such image) and the file name in a card, with the caption
  under them in the same card. The caption shows two lines; a longer one gets
  More, which grows the card upward over the image, and Less. An X in the
  top-right corner closes the annotator. A Download button to its left
  (OS-3167) saves the image the viewer shows under its file name, without the
  marks; a failed download shows a toast. Thread images open here instead of
  the lightbox, so this is the reader's only way to save one. Clicking or tapping the black backdrop
  around the image, toolbar, or file name does the same.
  Android Back and browser Back follow the same rules as the X, even after switching images.
- Leaving an image saves its marks: closing the annotator any way, or moving to
  another image. There's no save button, no discard prompt and no toast. Leaving without a
  change saves nothing. To drop new marks, undo them before leaving or remove
  the pill from the composer. A note without a comment is saved too, because
  a dot alone can point at something.
- Opening an image or switching images puts keyboard focus on the viewer.
  The toolbar highlights Note for a mouse and Select for touch. Pressing Tab
  moves focus to the first tool and shows its focus ring.
- Arrows at the sides (and ← →) move to the message's other images that can be
  annotated. Closing a comment box returns focus to the viewer, so ← and → work
  immediately.
- A composer image pill opens the annotator directly.
- Every image fits the overlay whole, a tall one too; you zoom in to read it.
  ⌘ or Ctrl with the mouse wheel, or a trackpad pinch, zooms around the
  cursor, up to 4× or the image's natural size, whichever is more. The plain
  wheel pans a zoomed image, and Shift + wheel pans it sideways; zooming back
  out to 1× resets it.
- A mouse without a trackpad gets zoom controls too (OS-3167). The toolbar has
  Zoom out, the zoom level (100% is the fitted image; clicking it fits the
  image again) and Zoom in, after Undo and Delete. Each click, and each
  `+`/`=` or `-` key, zooms 1.5× around the image's center; `0` fits it. A
  narrow screen leaves the buttons out: there, fingers pinch.
- Dragging pans a zoomed image with Select. With any other tool, hold Space and
  drag; the drag draws nothing. The cursor shows a grab hand while a drag
  would pan.
- Tools, each with a key: Select (V), Note (N), Arrow (A), Line (L), Rectangle (R),
  Filled rectangle (F), Draw (D). Undo (⌘Z), Delete (⌫).
  - Each tool is an icon button with its key in small type in the bottom-right
    corner; the name shows on hover. The toolbar, its buttons and the file-name
    box have rounded corners, not pill ends. The toolbar's padding is the same on every side.
  - Note: click to drop a numbered dot. Its comment box opens above the dot
    (below it near the top edge) on mouse up, and only if the press didn't drag.
    The box looks like the thread comment input, without attachments or
    mentions. Enter closes it, Shift+Enter adds a line. Backspace or ⌘/Ctrl+Backspace in
    an empty box removes the note, and undo brings it back. With text they only
    edit it, and holding Backspace stops at the empty box.
    Esc in an empty box removes the note only if it has the highest number, and
    undo brings it back. An earlier empty note stays, so the notes after it keep
    their numbers. To keep the last note without a comment, press Enter or click away.
  - Drag with Line to draw a straight segment. Hold Shift to snap it horizontally
    when the drag travels farther sideways or vertically when it travels farther
    up or down. Equal distances snap horizontally. The same rule applies when
    dragging a line endpoint. A stored pen stroke with two points reopens as a line.
  - Arrow: press, drag, release. Rectangle and Filled rectangle: press at one
    corner, drag to the opposite one. Draw: freehand. A click without a drag
    adds nothing.
  - A filled rectangle is opaque, so it also hides what's under it (a token,
    an email address) in the copy the agent gets. A rectangle's outline grabs
    it, so a note can go inside it; a filled one grabs anywhere.
  - Any tool drags an existing mark. A click without movement selects it. A
    selected arrow or line shows a handle at each end, and dragging a handle moves that
    end. A selected rectangle shows a handle on each corner. Handles are a
    white dot with an ink ring, radius 7.7 and ring 2.8 at 1200px wide. The arrowhead's tip sits exactly on its end point.
  - Marks can't leave the image: a drag stops at the edge, and a new note is
    pulled in so its whole dot shows.
  - Drawing tools show a crosshair cursor. Select shows the default one.
  - On touch, a drawing tool draws, and a mark always drags.

### Touch screens (OS-3124)

Every finger used to drop a note: the annotator opened with Note, so a pinch
or a swipe left a trail of dots and never zoomed or moved on.

- On a touch screen the annotator opens in Select, and you pick a tool to
  mark something.
- Two fingers pinch to zoom (as far as the wheel does) and pan, whatever the tool. A second
  finger cancels the mark the first one started, so a pinch never leaves a
  dot or a stroke behind. Pinching back to about 1× resets the view.
- One finger that doesn't draw or drag a mark (Select, or the black margin
  around the image) swipes sideways to the previous or next image. On a
  zoomed image it pans instead. The side arrows and the key letters
  on the tool buttons are hidden on touch.
- On a screen narrower than 640px the toolbar moves to the bottom, under the
  file name's card, with the tools, Undo and Delete spread across its full
  width at about 44px each. Close sits at the top right with Download
  immediately to its left. Tall images show Send whole image at the top left.
- An image that can't load says so, with Close, instead of a spinner.
- Esc closes an open comment box (removing an empty last note) or drops the
  selection first, then closes the viewer like the X does.
- Undo takes back one action at a time: adding, moving or deleting a mark,
  moving one arrow or line end, one comment edit (from opening its box to closing it),
  resizing a crop frame, and flipping Send whole image. Opening a comment box
  and closing it without a change adds no step. The history starts empty each
  time the annotator opens.
- There's no text-label tool. A numbered note says the same thing and reaches
  the agent as text.
- Marks use one fixed ink (`#e11d48`) so the result looks the same in light and
  dark threads. At 1200px wide: dot radius 11 with a 2px white ring and a 12px
  number, arrow stroke 4, freehand stroke 4, rectangle stroke 4, filled
  rectangle corner radius 6.
  Notes paint above every other mark, in the editor too, so a filled rectangle
  never hides a number. A wider image scales them up with
  its width. A narrower one keeps the 1200px sizes, because scaling down made
  marks on small screenshots too thin to see.
- An arrowhead is a quarter of the arrow's length, at least 10 and at most 20
  (at 1200px wide), so a short arrow gets a small head and a long one stops
  growing.

### Saving

- Marking a thread image and leaving it adds a pill to the composer. If the
  composer already has a pill for that image, the viewer starts from that pill's
  marks and leaving updates it.
- Changing a composer pill's marks and closing updates that pill.
- Removing every mark: a pill made from a thread image disappears. Your own
  image goes back to a plain attachment.
- The pill is today's `ThreadAttachmentPill`. Its name becomes
  `<name>-annotated.png`, and its tooltip adds the note count and, for a tall
  image, "sent as N crops".
- A pill made from a thread image, or restored from a sent message, has no
  upload behind it: it sits in the composer's pill row next to the file pills,
  and only the annotation state holds it.

## Crops for tall images

Agents sometimes send screenshots thousands of pixels tall. Only the parts
around the marks are sent.

- An image is **tall** when its height is more than twice its width. Other
  images go out whole with the marks on them.
- Each mark gets a full-width band: its painted vertical extent (the dot's
  ring, an arrowhead, a stroke's width) plus context above and
  below, `max(300px, width / 4)` each side, clamped to the image. A mark
  always stays whole inside one band.
- Bands less than 120px apart merge. Marks at the top and bottom give two
  crops; marks close together give one.
- In the viewer the crops show as dark dashed frames (`zinc-900`, 2px, square
  corners) labeled "Crop N · height". Everything outside them is dimmed, so an
  annotated image always shows what will be sent.
- Each frame has a handle on its top and bottom edges, centered on the border.
  Dragging one resizes the frame, to at least 120px. A frame can't shrink past
  a mark: the mark's own band merges back in. A resized frame that
  no longer covers any mark is dropped.
- **Send whole image**, a switch in the toolbar shown only for tall images,
  turns cropping off.
- Note numbers run across the crops of one image. For example, notes 1–2 are
  on the top crop and 3 is on the bottom one.
- The two thresholds (twice the width, 300px) are a first guess. Tune them on
  real agent screenshots.

## What is sent

- Each crop is an ordinary image attachment: a PNG with the marks burned in,
  named `<name>-annotated.png`, or `<name>-annotated-<n>.png` when there's more
  than one. Its `dimensions` are the crop's size.
- A `#shot.png` reference typed before annotating still resolves in the sent
  message, to the first crop of that image. In a restored composer it stays
  plain text.
- The comments are not in the message text, which is sent as you typed it. They
  travel in the attachment's `annotation` field, and the CLI writes them next to
  the image ([CLI delivery](#cli-delivery)).
- The original isn't sent. An agent's screenshot is already in the thread, and
  for your own image the crops are enough.
- Crops count toward the 10-attachment limit. When they'd go over it, Send is
  disabled and the composer says how many attachments to remove.

### Upload only at Send

- Saving in the viewer changes only composer state: the original's storage
  reference plus the marks. You can reopen and change a pill as often as you
  like, and nothing is uploaded or left behind.
- Send renders every annotated pill's crops on a canvas, uploads them through
  the usual message upload (`generateMessageAttachmentUploadUrl`, then
  `registerPendingUploadedAttachment`), then calls `send`. While it does that the
  annotated pills show a spinner and Send shows its pending state.
- Crops uploaded at Send become the pill's crops at once: a retry after a
  failed send reuses them, and removing the pill deletes them. A crop the
  server refuses (over the size cap) fails Send like a failed upload.
- If rendering or an upload fails, nothing is sent. The text, the pills and
  their marks stay, and an error toast says which image failed. Crops already
  uploaded are deleted with `deletePendingUploadedAttachment`.
- An image you attach yourself still uploads the moment you add it, as today.
  Only the crops wait for Send.
- The canvas loads the original with `crossOrigin="anonymous"` from its storage
  URL. A request to `/api/storage/…` on the dev deployment with an `Origin`
  header returned a matching `access-control-allow-origin`. Still unchecked on
  a self-hosted backend. If its storage URLs lack the header, `toBlob()` throws,
  Send shows the error toast and sends nothing. The fix then is to fetch
  originals through a Convex HTTP action.

## Stored data

A sent message keeps the original and the marks, not only the crops, so
editing the message edits marks rather than drawing on flattened crops.

- `cliMessageAttachmentInputValidator`, `cliMessageAttachmentValidator`,
  `cliMessageAttachmentSummaryValidator` and
  `cliMessageAttachmentMetadataValidator` get an optional `annotation`, defined
  once in `apps/web/convex/lib/contracts/validators.ts`:

  ```ts
  annotation: {
    group: string;          // client id shared by the crops of one image
    original: { storageId: Id<"_storage">; fileName: string; width: number; height: number };
    crop: { y0: number; y1: number };   // original pixels; 0..height when not cropped
    marks: Array<
      | { kind: "note"; n: number; x: number; y: number; comment: string }
      | { kind: "arrow"; from: { x: number; y: number }; to: { x: number; y: number } }
      | { kind: "rect"; from: { x: number; y: number }; to: { x: number; y: number }; filled: boolean }
      | { kind: "pen"; points: Array<{ x: number; y: number }> }
    >;
    frames?: Array<{ y0: number; y1: number }>;  // frames the user resized
    whole?: boolean;                             // Send whole image
  }
  ```

- Every crop of a group carries the group's full `marks`, `frames` and
  `whole`, so any one of them can restore the editor. Coordinates are in
  original-image pixels.
- `assertValidMessageAttachments` checks the limits: at most 50 marks and 1,000
  freehand points per group (the client drops points closer than 4px apart),
  and comments of at most 500 characters (`MAX_ATTACHMENT_CAPTION_LENGTH`).
  Crops of one group must agree on `group`, `original`, `marks`, `frames` and
  `whole`.
- **The original stays in storage.** `send`, `editLastResend` and `create` add
  one `cliMessageAttachmentRefs` row per group for `annotation.original.storageId`
  on the new message. Branching a thread copies that row too. The original must be either the sender's pending upload,
  which is claimed (`claimPendingAttachmentUpload`), or a blob already
  referenced by a message in the same thread, such as the agent's reply.
  Anything else is rejected. The cleanup that deletes blobs nothing references
  then keeps the original as long as the message exists.
- `getMessageAttachmentUrls` also resolves `annotation.original.storageId`, so
  the viewer can open the original from a sent message.
- **Composer drafts** ([cli-thread-drafts.md](cli-thread-drafts.md#file-attachments-os-2141))
  store each annotated pill's original reference and its `marks`, `frames`
  and `whole`, never crops. A pill made from a thread image stores the
  reply's storage id and URL and has no pending-upload row. A reload keeps the
  marks editable.

## Sent message

- The bubble shows the crops, the images the agent saw, like any image
  attachment. Under the images is one numbered comment list per annotated
  image: the ink-colored number, then the comment, or "No comment" in muted
  text. Numbers run across crops, so one list per image reads the same as one
  per crop.
- When the message has more than one image, each list is headed by its
  image's original file name, truncated to one line. Every image's notes start
  at 1, so without the heading the lists read as one jumbled list.
- Clicking a crop opens the annotator on the original with the stored marks,
  and changing them adds a new composer pill. The sent message
  doesn't change.

## Editing a queued message, and Stop then edit

Both flows restore attachments into the composer without uploading them again:
queued edit through `removeQueued({ preserveAttachments: true })`
([cli-steering.md](cli-steering.md)), Stop then edit through `EditLastMessage`
and `editLastResend`
([cli-thread-edit-last-message.md](cli-thread-edit-last-message.md)).

- Restored attachments that share an `annotation.group` become one pill again,
  holding the original and the marks. Opening it shows the original with every
  mark, so you edit marks, not crops.
- A `#name` of the original, typed before it was annotated, becomes a pill of
  that restored image. It previews the original, and grays out when the image
  is removed.
- Edit last reads the originals' URLs before the form opens. If the read
  fails, the pill can be removed but not opened. The 10-attachment check
  counts the files the edit keeps.
- If the marks, frames and switch are unchanged at Send, the same crops are
  sent again: no render, no upload.
- If they changed, new crops are rendered and uploaded at Send. The old crops
  lose their references. For a queued edit they're pending rows again, and Send
  deletes them with `deletePendingUploadedAttachment`. For `editLastResend`
  they're deleted only after the resend succeeds, so a failed resend loses
  nothing.
- The original survives both flows:
  - An agent's screenshot belongs to an earlier reply. Edit last discards only
    the edited message's own response, so that reply is never deleted.
  - Your own image is kept by its reference row. A queued edit turns that row
    back into a pending row like the other attachments, and the next Send
    claims it again.

## CLI delivery

- `listUnprocessedUserMessages` returns `annotation` with each attachment, and
  the CLI's `RuntimeResolvedAttachment` carries it.
- Claude (`claudeCode/runtime.ts`) and Antigravity already put a text block
  before each inline image: `attachment: "<fileName>" (<contentType>)`. For an
  annotated crop that block gets more lines:

  ```text
  attachment: "project-settings-full-page-annotated-1.png" (image/png)
  crop of "project-settings-full-page.png": y 0–522 of 2958px
  notes, numbered as on the image:
  1. This row should say Owner, not Admin
  2. (no comment)
  ```

  An image that wasn't cropped says `annotated copy of "<original>"` instead of
  the crop line. The notes are the group's `note` marks whose `y` falls inside
  this crop.
- Runtimes without inline images (Codex, Cursor, OpenCode) put the same lines,
  indented, under the file's entry in the `attachments:` list
  (`formatAttachmentLines`).
- Steered messages carry attachments the same way, so they get the notes too.
- This needs a CLI minor version bump. `ANNOTATED_IMAGE_MIN_CLI_VERSION` in
  `apps/web/lib/threads/cli-version.ts` is set to it. When the selected
  profile's CLI is older and the composer has an annotated pill, Send is
  disabled and the composer's warning icon popover says to update the CLI, the same way an attached
  issue is blocked today (`supportsAttachedIssue`). An older CLI would send the
  crops without their notes.

## Code layout

One feature folder, `apps/web/components/blocks/thread/image-annotations/`
(rule 15). The annotator overlay, the crop geometry and `renderAnnotatedCrops`
stay internal. Its `index.ts` exports more than three things, because each
wiring point below needs its own small piece:

- `useAnnotationPills`: the composer state (pills, Send-time render and upload,
  restore grouping), composed by `useThreadMessageAttachmentUpload`.
- `ImageAnnotationsProvider`: hands one composer's state to its pills and to
  the thread images above it.
- `useComposerAnnotations`: the composer's side, used by its pill row, its
  overflow menu and Send. It renders the marks-only pills and the annotator, labels your own images, and says why Send is blocked.
  Hosts only provide the state.
- `useThreadImageAnnotation`: opens a thread's images in the annotator, with
  arrows between them.
- `AnnotationNotes`: the numbered comment list under a sent message's images.

Thin wiring points outside it:

- `useThreadMessageAttachmentUpload`: annotated pills, rendering and uploading
  at Send in `prepareAttachmentsForSubmit`, grouping restored crops, and the
  draft fields.
- `response-attachments.tsx`: opening a thread image for annotation and adding
  the pill to the composer.
- The sent bubble's attachment list: the `AnnotationNotes` mount.
- `apps/web/convex/lib/contracts/validators.ts`, `cli/lib/messages/attachments.ts`
  and `getMessageAttachmentUrls`: the field, its checks, the original's
  reference and its URL.
- `apps/cli/src/agent/runtimes/`: the label lines.

## Keyboard

The viewer's keys (V, N, A, R, F, D, ⌘Z, ⌫, + − 0, Space, ← →, Esc) only work while no comment box has
focus. They're listed in
[keyboard-navigation.md](keyboard-navigation.md) and the shortcuts sheet.
