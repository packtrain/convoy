import type { Node as PMNode } from "@tiptap/pm/model"
import type { Transaction } from "@tiptap/pm/state"
import {
  AllSelection,
  NodeSelection,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
} from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import { cellAround, CellSelection } from "@tiptap/pm/tables"
import {
  findParentNodeClosestToPos,
  type Editor,
  type NodeWithPos,
} from "@tiptap/react"
import { ConvexError } from "convex/values"
import { getErrorMessage } from "@/lib/errors"
import { toast } from "@/lib/toast"
import { buttonVariants } from "@/components/ui/button"
import { IMAGE_EXTENSIONS_BY_CONTENT_TYPE, MAX_ATTACHMENT_SIZE_MB, MAX_ATTACHMENT_SIZE } from "@/convex/lib/constants"

export const MAX_FILE_SIZE = 5 * 1024 * 1024 // 5MB

export const MAC_SYMBOLS: Record<string, string> = {
  mod: "⌘",
  command: "⌘",
  meta: "⌘",
  ctrl: "⌃",
  control: "⌃",
  alt: "⌥",
  option: "⌥",
  shift: "⇧",
  backspace: "Del",
  delete: "⌦",
  enter: "⏎",
  escape: "⎋",
  capslock: "⇪",
} as const

export const SR_ONLY = {
  position: "absolute",
  width: "1px",
  height: "1px",
  padding: 0,
  margin: "-1px",
  overflow: "hidden",
  clip: "rect(0, 0, 0, 0)",
  whiteSpace: "nowrap",
  borderWidth: 0,
} as const

export function cn(
  ...classes: (string | boolean | undefined | null)[]
): string {
  return classes.filter(Boolean).join(" ")
}

/**
 * Determines if the current platform is macOS
 * @returns boolean indicating if the current platform is Mac
 */
export function isMac(): boolean {
  return (
    typeof navigator !== "undefined" &&
    navigator.platform.toLowerCase().includes("mac")
  )
}

/**
 * Formats a shortcut key based on the platform (Mac or non-Mac)
 * @param key - The key to format (e.g., "ctrl", "alt", "shift")
 * @param isMac - Boolean indicating if the platform is Mac
 * @param capitalize - Whether to capitalize the key (default: true)
 * @returns Formatted shortcut key symbol
 */
export const formatShortcutKey = (
  key: string,
  isMac: boolean,
  capitalize: boolean = true
) => {
  if (isMac) {
    const lowerKey = key.toLowerCase()
    return MAC_SYMBOLS[lowerKey] || (capitalize ? key.toUpperCase() : key)
  }

  return capitalize ? key.charAt(0).toUpperCase() + key.slice(1) : key
}

/**
 * Parses a shortcut key string into an array of formatted key symbols
 * @param shortcutKeys - The string of shortcut keys (e.g., "ctrl-alt-shift")
 * @param delimiter - The delimiter used to split the keys (default: "-")
 * @param capitalize - Whether to capitalize the keys (default: true)
 * @returns Array of formatted shortcut key symbols
 */
export const parseShortcutKeys = (props: {
  shortcutKeys: string | undefined
  delimiter?: string
  capitalize?: boolean
}) => {
  const { shortcutKeys, delimiter = "+", capitalize = true } = props

  if (!shortcutKeys) return []

  return shortcutKeys
    .split(delimiter)
    .map((key) => key.trim())
    .map((key) => formatShortcutKey(key, isMac(), capitalize))
}

/**
 * Checks if a mark exists in the editor schema
 * @param markName - The name of the mark to check
 * @param editor - The editor instance
 * @returns boolean indicating if the mark exists in the schema
 */
export const isMarkInSchema = (
  markName: string,
  editor: Editor | null
): boolean => {
  if (!editor?.schema) return false
  return editor.schema.spec.marks.get(markName) !== undefined
}

/**
 * Checks if a node exists in the editor schema
 * @param nodeName - The name of the node to check
 * @param editor - The editor instance
 * @returns boolean indicating if the node exists in the schema
 */
export const isNodeInSchema = (
  nodeName: string,
  editor: Editor | null
): boolean => {
  if (!editor?.schema) return false
  return editor.schema.spec.nodes.get(nodeName) !== undefined
}

/**
 * Moves the focus to the next node in the editor
 * @param editor - The editor instance
 * @returns boolean indicating if the focus was moved
 */
export function focusNextNode(editor: Editor) {
  const { state, view } = editor
  const { doc, selection } = state

  const nextSel = Selection.findFrom(selection.$to, 1, true)
  if (nextSel) {
    view.dispatch(state.tr.setSelection(nextSel).scrollIntoView())
    return true
  }

  const paragraphType = state.schema.nodes.paragraph
  if (!paragraphType) {
    console.warn("No paragraph node type found in schema.")
    return false
  }

  const end = doc.content.size
  const para = paragraphType.create()
  let tr = state.tr.insert(end, para)

  // Place the selection inside the new paragraph
  const $inside = tr.doc.resolve(end + 1)
  tr = tr.setSelection(TextSelection.near($inside)).scrollIntoView()
  view.dispatch(tr)
  return true
}

/**
 * Checks if a value is a valid number (not null, undefined, or NaN)
 * @param value - The value to check
 * @returns boolean indicating if the value is a valid number
 */
export function isValidPosition(pos: number | null | undefined): pos is number {
  return typeof pos === "number" && pos >= 0
}

/**
 * Checks if one or more extensions are registered in the Tiptap editor.
 * @param editor - The Tiptap editor instance
 * @param extensionNames - A single extension name or an array of names to check
 * @returns True if at least one of the extensions is available, false otherwise
 */
export function isExtensionAvailable(
  editor: Editor | null,
  extensionNames: string | string[]
): boolean {
  if (!editor) return false

  const names = Array.isArray(extensionNames)
    ? extensionNames
    : [extensionNames]

  const found = names.some((name) =>
    editor.extensionManager.extensions.some((ext) => ext.name === name)
  )

  if (!found) {
    console.warn(
      `None of the extensions [${names.join(", ")}] were found in the editor schema. Ensure they are included in the editor configuration.`
    )
  }

  return found
}

/**
 * Finds a node at the specified position with error handling
 * @param editor The Tiptap editor instance
 * @param position The position in the document to find the node
 * @returns The node at the specified position, or null if not found
 */
export function findNodeAtPosition(editor: Editor, position: number) {
  try {
    const node = editor.state.doc.nodeAt(position)
    if (!node) {
      console.warn(`No node found at position ${position}`)
      return null
    }
    return node
  } catch (error) {
    console.error(`Error getting node at position ${position}:`, error)
    return null
  }
}

/**
 * Finds the position and instance of a node in the document
 * @param props Object containing editor, node (optional), and nodePos (optional)
 * @param props.editor The Tiptap editor instance
 * @param props.node The node to find (optional if nodePos is provided)
 * @param props.nodePos The position of the node to find (optional if node is provided)
 * @returns An object with the position and node, or null if not found
 */
export function findNodePosition(props: {
  editor: Editor | null
  node?: PMNode | null
  nodePos?: number | null
}): { pos: number; node: PMNode } | null {
  const { editor, node, nodePos } = props

  if (!editor || !editor.state?.doc) return null

  // Zero is valid position
  const hasValidNode = node !== undefined && node !== null
  const hasValidPos = isValidPosition(nodePos)

  if (!hasValidNode && !hasValidPos) {
    return null
  }

  // First search for the node in the document if we have a node
  if (hasValidNode) {
    let foundPos = -1
    let foundNode: PMNode | null = null

    editor.state.doc.descendants((currentNode, pos) => {
      // TODO: Needed?
      // if (currentNode.type && currentNode.type.name === node!.type.name) {
      if (currentNode === node) {
        foundPos = pos
        foundNode = currentNode
        return false
      }
      return true
    })

    if (foundPos !== -1 && foundNode !== null) {
      return { pos: foundPos, node: foundNode }
    }
  }

  // If we have a valid position, use findNodeAtPosition
  if (hasValidPos) {
    const nodeAtPos = findNodeAtPosition(editor, nodePos!)
    if (nodeAtPos) {
      return { pos: nodePos!, node: nodeAtPos }
    }
  }

  return null
}

/**
 * Determines whether the current selection contains a node whose type matches
 * any of the provided node type names.
 * @param editor Tiptap editor instance
 * @param nodeTypeNames List of node type names to match against
 * @param checkAncestorNodes Whether to check ancestor node types up the depth chain
 */
export function isNodeTypeSelected(
  editor: Editor | null,
  nodeTypeNames: string[] = [],
  checkAncestorNodes: boolean = false
): boolean {
  if (!editor || !editor.state.selection) return false

  const { selection } = editor.state
  if (selection.empty) return false

  // Direct node selection check
  if (selection instanceof NodeSelection) {
    const selectedNode = selection.node
    return selectedNode ? nodeTypeNames.includes(selectedNode.type.name) : false
  }

  // Depth-based ancestor node check
  if (checkAncestorNodes) {
    const { $from } = selection
    for (let depth = $from.depth; depth > 0; depth--) {
      const ancestorNode = $from.node(depth)
      if (nodeTypeNames.includes(ancestorNode.type.name)) {
        return true
      }
    }
  }

  return false
}

/**
 * Check whether the current selection is fully within nodes
 * whose type names are in the provided `types` list.
 *
 * - NodeSelection → checks the selected node.
 * - Text/AllSelection → ensures all textblocks within [from, to) are allowed.
 */
export function selectionWithinConvertibleTypes(
  editor: Editor,
  types: string[] = []
): boolean {
  if (!editor || types.length === 0) return false

  const { state } = editor
  const { selection } = state
  const allowed = new Set(types)

  if (selection instanceof NodeSelection) {
    const nodeType = selection.node?.type?.name
    return !!nodeType && allowed.has(nodeType)
  }

  if (selection instanceof TextSelection || selection instanceof AllSelection) {
    let valid = true
    state.doc.nodesBetween(selection.from, selection.to, (node) => {
      if (node.isTextblock && !allowed.has(node.type.name)) {
        valid = false
        return false // stop early
      }
      return valid
    })
    return valid
  }

  return false
}

/**
 * Handles image upload with progress tracking and abort capability
 * @param file The file to upload
 * @param onProgress Optional callback for tracking upload progress
 * @param abortSignal Optional AbortSignal for cancelling the upload
 * @returns Promise resolving to the URL of the uploaded image
 */
export const handleImageUpload = async (
  file: File,
  onProgress?: (event: { progress: number }) => void,
  abortSignal?: AbortSignal
): Promise<string> => {
  // Validate file
  if (!file) {
    throw new Error("No file provided")
  }

  if (file.size > MAX_FILE_SIZE) {
    throw new Error(
      `File size exceeds maximum allowed (${MAX_FILE_SIZE / (1024 * 1024)}MB)`
    )
  }

  // For demo/testing: Simulate upload progress. In production, replace the following code
  // with your own upload implementation.
  for (let progress = 0; progress <= 100; progress += 10) {
    if (abortSignal?.aborted) {
      throw new Error("Upload cancelled")
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
    onProgress?.({ progress })
  }

  return "/images/tiptap-ui-placeholder-image.jpg"
}

type ProtocolOptions = {
  /**
   * The protocol scheme to be registered.
   * @default '''
   * @example 'ftp'
   * @example 'git'
   */
  scheme: string

  /**
   * If enabled, it allows optional slashes after the protocol.
   * @default false
   * @example true
   */
  optionalSlashes?: boolean
}

type ProtocolConfig = Array<ProtocolOptions | string>

const ATTR_WHITESPACE =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0020\u00A0\u1680\u180E\u2000-\u2029\u205F\u3000]/g

export function isAllowedUri(
  uri: string | undefined,
  protocols?: ProtocolConfig
) {
  const allowedProtocols: string[] = [
    "http",
    "https",
    "ftp",
    "ftps",
    "mailto",
    "tel",
    "callto",
    "sms",
    "cid",
    "xmpp",
  ]

  if (protocols) {
    protocols.forEach((protocol) => {
      const nextProtocol =
        typeof protocol === "string" ? protocol : protocol.scheme

      if (nextProtocol) {
        allowedProtocols.push(nextProtocol)
      }
    })
  }

  return (
    !uri ||
    uri.replace(ATTR_WHITESPACE, "").match(
      new RegExp(
        // eslint-disable-next-line no-useless-escape
        `^(?:(?:${allowedProtocols.join("|")}):|[^a-z]|[a-z0-9+.\-]+(?:[^a-z+.\-:]|$))`,
        "i"
      )
    )
  )
}

export function sanitizeUrl(
  inputUrl: string,
  baseUrl: string,
  protocols?: ProtocolConfig
): string {
  try {
    const url = new URL(inputUrl, baseUrl)

    if (isAllowedUri(url.href, protocols)) {
      return url.href
    }
  } catch {
    // If URL creation fails, it's considered invalid
  }
  return "#"
}

/**
 * Update a single attribute on multiple nodes.
 *
 * @param tr - The transaction to mutate
 * @param targets - Array of { node, pos }
 * @param attrName - Attribute key to update
 * @param next - New value OR updater function receiving previous value
 *               Pass `undefined` to remove the attribute.
 * @returns true if at least one node was updated, false otherwise
 */
export function updateNodesAttr<A extends string = string, V = unknown>(
  tr: Transaction,
  targets: readonly NodeWithPos[],
  attrName: A,
  next: V | ((prev: V | undefined) => V | undefined)
): boolean {
  if (!targets.length) return false

  let changed = false

  for (const { pos } of targets) {
    // Always re-read from the transaction's current doc
    const currentNode = tr.doc.nodeAt(pos)
    if (!currentNode) continue

    const prevValue = (currentNode.attrs as Record<string, unknown>)[
      attrName
    ] as V | undefined
    const resolvedNext =
      typeof next === "function"
        ? (next as (p: V | undefined) => V | undefined)(prevValue)
        : next

    if (prevValue === resolvedNext) continue

    const nextAttrs: Record<string, unknown> = { ...currentNode.attrs }
    if (resolvedNext === undefined) {
      // Remove the key entirely instead of setting null
      delete nextAttrs[attrName]
    } else {
      nextAttrs[attrName] = resolvedNext
    }

    tr.setNodeMarkup(pos, undefined, nextAttrs)
    changed = true
  }

  return changed
}

/**
 * Selects the entire content of the current block node if the selection is empty.
 * If the selection is not empty, it does nothing.
 * @param editor The Tiptap editor instance
 */
export function selectCurrentBlockContent(editor: Editor) {
  const { selection, doc } = editor.state

  if (!selection.empty) return

  const $pos = selection.$from
  let blockNode = null
  let blockPos = -1

  for (let depth = $pos.depth; depth >= 0; depth--) {
    const node = $pos.node(depth)
    const pos = $pos.start(depth)

    if (node.isBlock && node.textContent.trim()) {
      blockNode = node
      blockPos = pos
      break
    }
  }

  if (blockNode && blockPos >= 0) {
    const from = blockPos
    const to = blockPos + blockNode.nodeSize - 2 // -2 to exclude the closing tag

    if (from < to) {
      const $from = doc.resolve(from)
      const $to = doc.resolve(to)
      const newSelection = TextSelection.between($from, $to, 1)

      if (newSelection && !selection.eq(newSelection)) {
        editor.view.dispatch(editor.state.tr.setSelection(newSelection))
      }
    }
  }
}

/**
 * Retrieves all nodes of specified types from the current selection.
 * @param selection The current editor selection
 * @param allowedNodeTypes An array of node type names to look for (e.g., ["image", "table"])
 * @returns An array of objects containing the node and its position
 */
export function getSelectedNodesOfType(
  selection: Selection,
  allowedNodeTypes: string[]
): NodeWithPos[] {
  const results: NodeWithPos[] = []
  const allowed = new Set(allowedNodeTypes)

  if (selection instanceof CellSelection) {
    selection.forEachCell((node: PMNode, pos: number) => {
      if (allowed.has(node.type.name)) {
        results.push({ node, pos })
      }
    })
    return results
  }

  if (selection instanceof NodeSelection) {
    const { node, from: pos } = selection
    if (node && allowed.has(node.type.name)) {
      results.push({ node, pos })
    }
    return results
  }

  const { $anchor } = selection
  const cell = cellAround($anchor)

  if (cell) {
    const cellNode = selection.$anchor.doc.nodeAt(cell.pos)
    if (cellNode && allowed.has(cellNode.type.name)) {
      results.push({ node: cellNode, pos: cell.pos })
      return results
    }
  }

  // Fallback: find parent nodes of allowed types
  const parentNode = findParentNodeClosestToPos($anchor, (node) =>
    allowed.has(node.type.name)
  )

  if (parentNode) {
    results.push({ node: parentNode.node, pos: parentNode.pos })
  }

  return results
}

export function getSelectedBlockNodes(editor: Editor): PMNode[] {
  const { doc } = editor.state
  const { from, to } = editor.state.selection

  const blocks: PMNode[] = []
  const seen = new Set<number>()

  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isBlock) return

    if (!seen.has(pos)) {
      seen.add(pos)
      blocks.push(node)
    }

    return false
  })

  return blocks
}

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
