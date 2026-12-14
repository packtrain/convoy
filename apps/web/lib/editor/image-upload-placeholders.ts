import type { Transaction } from "@tiptap/pm/state"
import { Plugin, PluginKey } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import type { Editor } from "@tiptap/react"
import { ConvexError } from "convex/values"
import { getErrorMessage } from "@/lib/errors"
import { toast } from "@/lib/toast"
import { buttonVariants } from "@/components/ui/button"
import { IMAGE_EXTENSIONS_BY_CONTENT_TYPE, MAX_ATTACHMENT_SIZE_MB, MAX_ATTACHMENT_SIZE } from "@/convex/lib/constants"

type UploadPlaceholder = { id: number; pos: number; file: File; upload: (file: File) => Promise<string>; error?: string }
type PlaceholderMeta = { add?: UploadPlaceholder[]; set?: UploadPlaceholder; remove?: number; insertedFor?: number }

const placeholderKey = new PluginKey<UploadPlaceholder[]>("imageUploadPlaceholders")
let nextPlaceholderId = 0
const READ_ONLY = "You can't edit this document now."

const placeholdersOf = (editor: Editor) => placeholderKey.getState(editor.state) ?? []
const setPlaceholders = (editor: Editor, meta: PlaceholderMeta) => editor.view.dispatch(editor.state.tr.setMeta(placeholderKey, meta))

/** Where a transaction put the one image it inserted, without the paragraphs ProseMirror may have added around it. */
function insertedImageSpan(tr: Transaction): { from: number; to: number } {
  let from = Infinity
  let to = -Infinity
  tr.steps.forEach((step, k) =>
    step.getMap().forEach((_oldFrom, _oldTo, newFrom, newTo) => {
      const rest = tr.mapping.slice(k + 1)
      from = Math.min(from, rest.map(newFrom, -1))
      to = Math.max(to, rest.map(newTo, 1))
    })
  )
  let image: { from: number; to: number } | undefined
  tr.doc.nodesBetween(from, to, (node, pos) => {
    if (!image && node.type.name === "image" && pos >= from && pos + node.nodeSize <= to) image = { from: pos, to: pos + node.nodeSize }
    return !image
  })
  return image ?? { from, to }
}

/** Local-only placeholders (decorations, never in the synced doc) for uploading or failed images. */
function placeholderPlugin(editor: Editor) {
  return new Plugin<UploadPlaceholder[]>({
    key: placeholderKey,
    state: {
      init: () => [],
      apply(tr, list) {
        const meta = tr.getMeta(placeholderKey) as PlaceholderMeta | undefined
        let next = list
        if (tr.docChanged) {
          // Text typed at a placeholder goes after it. An image inserted at a shared point lands between
          // the placeholders there: earlier ones go before it, later ones after (Tiptap may fit it outside the paragraph).
          const inserted = list.findIndex((p) => p.id === meta?.insertedFor)
          const span = inserted >= 0 ? insertedImageSpan(tr) : undefined
          next = list.map((p, i) => {
            const sibling = span && i !== inserted && p.pos === list[inserted].pos
            return { ...p, pos: sibling ? (i < inserted ? span.from : span.to) : tr.mapping.map(p.pos, -1) }
          })
        }
        if (meta?.add) next = [...next, ...meta.add]
        if (meta?.set) next = next.map((p) => (p.id === meta.set!.id ? { ...meta.set!, pos: p.pos } : p))
        if (meta?.remove !== undefined) next = next.filter((p) => p.id !== meta.remove)
        return next
      },
    },
    props: {
      decorations: (state) =>
        DecorationSet.create(
          state.doc,
          (placeholderKey.getState(state) ?? []).map((p) =>
            Decoration.widget(p.pos, () => renderPlaceholder(editor, p), {
              key: `${p.id}:${p.error ?? ""}:${editor.isEditable}`,
              side: -1,
              ignoreSelection: true,
              stopEvent: () => true,
            })
          )
        ),
    },
  })
}

function renderPlaceholder(editor: Editor, p: UploadPlaceholder): HTMLElement {
  const el = document.createElement("span")
  el.dataset.imageUploadPlaceholder = p.file.name
  el.contentEditable = "false"
  el.setAttribute("role", "status")
  el.className = "my-2 flex w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-dashed border-border bg-muted/40 px-3 py-2.5 text-sm text-muted-foreground"
  if (p.error === undefined) {
    const spinner = document.createElement("span")
    spinner.className = "size-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent"
    spinner.setAttribute("aria-hidden", "true")
    const label = document.createElement("span")
    label.className = "min-w-0 flex-1 truncate"
    label.textContent = `Uploading ${p.file.name}…`
    el.append(spinner, label)
    return el
  }
  // Only the file name truncates; the reason wraps, and the actions drop below it when space is tight.
  const label = document.createElement("span")
  label.className = "flex min-w-0 flex-[1_1_12rem] flex-wrap"
  const name = document.createElement("span")
  name.className = "max-w-full truncate"
  name.textContent = `${p.file.name}:`
  label.append(name, ` ${p.error}`)
  const actions = document.createElement("span")
  actions.className = "flex shrink-0 gap-1"
  const action = (text: string, variant: "outline" | "ghost", run: () => void) => {
    const button = document.createElement("button")
    button.type = "button"
    button.textContent = text
    button.className = buttonVariants({ variant, size: "xs" })
    button.addEventListener("click", run)
    return button
  }
  if (editor.isEditable) {
    actions.append(
      action("Retry", "outline", () => {
        setPlaceholders(editor, { set: { ...p, error: undefined } })
        void uploadInto(editor, p)
      })
    )
  }
  actions.append(action("Remove", "ghost", () => setPlaceholders(editor, { remove: p.id })))
  el.append(label, actions)
  return el
}

/** Server messages (ConvexError) are written for users; a network failure and anything else get plain copy. */
function uploadFailureCopy(error: unknown): string {
  if (error instanceof ConvexError) {
    const reason = getErrorMessage(error, "Try again.").trim()
    return `Upload failed. ${reason}${/[.!?]$/.test(reason) ? "" : "."}`
  }
  return error instanceof TypeError ? "Upload failed. Check your connection." : "Upload failed. Try again."
}

async function uploadInto(editor: Editor, p: UploadPlaceholder): Promise<void> {
  if (!editor.isEditable) return setPlaceholders(editor, { set: { ...p, error: READ_ONLY } })
  let src: string | undefined
  let error: unknown
  try {
    src = await p.upload(p.file)
  } catch (caught) {
    error = caught
  }
  // Removed meanwhile, or the editor is gone: nothing to update.
  const current = editor.isDestroyed ? undefined : placeholdersOf(editor).find((x) => x.id === p.id)
  if (!current) return
  if (src === undefined) return setPlaceholders(editor, { set: { ...p, error: uploadFailureCopy(error) } })
  if (!editor.isEditable) return setPlaceholders(editor, { set: { ...p, error: READ_ONLY } })
  // Tiptap would replace an empty paragraph holding the caret and select the image, so the next keystroke deletes it.
  const $at = editor.state.doc.resolve(current.pos)
  const { selection } = editor.state
  const keepParagraph = $at.parent.isTextblock && $at.parent.content.size === 0 && selection.empty && selection.$from.parent === $at.parent
  editor
    .chain()
    .setMeta(placeholderKey, { insertedFor: p.id, remove: p.id } satisfies PlaceholderMeta)
    .insertContentAt(keepParagraph ? $at.before() : current.pos, { type: "image", attrs: { src } }, { updateSelection: false })
    .run()
}

/**
 * Replaces `range` at once, as any paste does, then shows a placeholder per image file there while it
 * uploads; each image replaces its placeholder, without moving the selection. A failed one keeps its
 * placeholder with Retry and Remove. Files of no supported image type, or over the cap, are skipped
 * before anything changes. Spec: docs/specs/task-artifacts.md#images.
 */
export async function insertUploadedImages(
  editor: Editor,
  range: { from: number; to: number },
  files: File[],
  upload: (file: File) => Promise<string>
): Promise<void> {
  const images = files.filter((file) => IMAGE_EXTENSIONS_BY_CONTENT_TYPE.has(file.type) && file.size <= MAX_ATTACHMENT_SIZE)
  if (images.length < files.length) {
    toast.error("Only images can be added here", {
      description: `PNG, JPEG, GIF, WebP, AVIF or SVG, up to ${MAX_ATTACHMENT_SIZE_MB} MB. Other files were skipped.`,
    })
  }
  // Read-only by now (a picker closing after the task is archived): touch nothing.
  if (images.length === 0 || editor.isDestroyed || !editor.isEditable) return
  if (!placeholderKey.getState(editor.state)) editor.registerPlugin(placeholderPlugin(editor))
  if (range.to > range.from) editor.commands.deleteRange(range)
  const added = images.map((file) => ({ id: nextPlaceholderId++, pos: range.from, file, upload }))
  setPlaceholders(editor, { add: added })
  await Promise.all(added.map((p) => uploadInto(editor, p)))
}
