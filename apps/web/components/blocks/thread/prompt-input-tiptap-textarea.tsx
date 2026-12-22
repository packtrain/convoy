"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEventHandler,
  type CSSProperties,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { RemoveScroll } from "react-remove-scroll";
import { EditorContent, useEditor, type JSONContent } from "@tiptap/react";
import { closeHistory } from "@tiptap/pm/history";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Placeholder } from "@tiptap/extension-placeholder";
import { StarterKit } from "@tiptap/starter-kit";
import { Spinner } from "@/components/custom/spinner";
import { File as FileIcon, Pencil, Sparkles, TerminalSquare } from "lucide-react";
import { POPOVER_SURFACE_CLASS } from "@/components/ui/popover";
import { usePromptInputAttachments, usePromptInputController } from "@/components/ai-elements/prompt-input";
import { cn } from "@/lib/utils";
import { AppLink, type RouteTarget } from "@/lib/navigation";
import { serializeAttachmentReference, splitAttachmentReferences } from "@/lib/threads/message-attachments";
import { getFileIcon } from "@/lib/tasks/files";
import type {
  ComposerSlashCommandItem,
  SkillCatalogItem,
  SlashCommandCatalogItem,
  SlashCommandNodeAttrs,
  ThreadComposerDocument,
  ThreadComposerCommandRef,
} from "@/lib/slash-commands/composer";
import {
  buildSlashCommandMarkdownLink,
  getSlashCommandMenuDescription,
  getSlashCommandMenuTitle,
  matchComposerSlashCommands,
  SLASH_COMMAND_MARKDOWN_LINK_PATTERN,
} from "@/lib/slash-commands/composer";
import { useFileMentionSearch, type FileMentionContext } from "@/lib/threads/hooks/use-file-mention-search";
import { isRecord } from "@/lib/type-guards";
import { matchModelMentions, serializeModelMention, splitModelMentions, toModelMention, type ModelMention } from "@/lib/threads/model-mentions";
import { renderCliIcon, CLI_TYPE_MAP } from "@/lib/cli-runtime-ui/registry";
import { splitPullRequestMentions, toPullRequestMention, type PullRequestMention } from "@/lib/threads/pull-request-mentions";
import { attachedPullRequestName } from "@/convex/lib/contracts/github";
import { ModelMentionNode } from "./model-mentions";
import { PullRequestMentionNode, PullRequestMentionRows, type PullRequestMentions } from "./pull-request-mentions";
import { PromptInputSlashCommand } from "./prompt-input-slash-command-extension";
import { AttachmentFileMention, AttachmentReferenceProvider, AttachmentReferencePreview } from "./attachment-references";
import { SlashCommandPreview, useSlashCommandPreview } from "./slash-command-preview";
import { QuoteBlockNode, quoteBlockMarkdown, splitQuotes } from "./thread-quotes";
import { ArtifactMentionRows, type ArtifactMentionItem, type ArtifactMentions } from "./artifact-mentions";

const NO_FILES: string[] = [];

interface SuggestionState {
  /** Which trigger is active: `/` commands, `@` attachments, artifacts, files and models (OS-1144, OS-2739, OS-2767, OS-2865), `#` pull requests (OS-2768). */
  kind: "slash" | "file" | "pullRequest";
  anchor: {
    left: number;
    /** Caret line top (used when the menu flips above the caret). */
    top: number;
    /** Caret line bottom (used when the menu opens below the caret). */
    bottom: number;
  };
  range: {
    from: number;
    to: number;
  };
  query: string;
}

/** Imperative editor access for callers outside the component (OS-1159). */
export interface PromptInputMentionApi {
  /** Append an `@path` mention pill to the end of the draft and focus. */
  insertFileMention: (path: string) => void;
  /** Insert a quote block at the cursor, with an empty line under it (OS-2874). */
  insertQuote: (markdown: string) => void;
  focus: () => void;
}

export interface PromptInputTiptapTextareaProps {
  pendingAttachments?: readonly { filePartId?: string; status: "uploading" | "uploaded" | "error"; error?: string }[];
  placeholder?: string;
  disabled?: boolean;
  /** Take focus on mount and each time the editor becomes enabled. */
  autoFocus?: boolean;
  className?: string;
  slashCommands?: ComposerSlashCommandItem[];
  /** Settings page of a Prompt the viewer can edit, or null (OS-2428). */
  getPromptEditHref?: (item: SlashCommandCatalogItem) => RouteTarget | null;
  /** Enables @-file-mention autocomplete against this profile/path (OS-1144). */
  fileMention?: FileMentionContext | null;
  /** Models the `@` menu lists after the files (OS-2739). */
  modelMentions?: readonly ModelMention[];
  /** The project's open PRs for the `#` menu, from usePullRequestMentions (OS-2768). */
  pullRequestMentions?: PullRequestMentions | null;
  /** Artifacts the `@` menu lists after the attachments, from useArtifactMentions (OS-2865). */
  artifactMentions?: ArtifactMentions | null;
  /** Receives the imperative mention API while mounted (OS-1159). */
  mentionApiRef?: RefObject<PromptInputMentionApi | null>;
  onChange?: (value: string) => void;
  onComposerDocumentChange?: (document: ThreadComposerDocument) => void;
  initialContent?: JSONContent | string;
  onEditorContentChange?: (content: JSONContent) => void;
  onAutoSubmit?: () => void;
}

/** Menu items carry `scope`, stored refs carry `type`; this is where the two meet. */
function attrsFromCommand(command: SlashCommandCatalogItem | SkillCatalogItem): SlashCommandNodeAttrs {
  const { key, canonicalKey, displayLabel } = command;

  if (command.scope === "skill") {
    return { type: "skill", id: command.id, scope: "skill", key, canonicalKey, displayLabel };
  }

  return { type: "slash-command", id: command.id, scope: command.scope, key, canonicalKey, displayLabel };
}

function isSlashCommandAttrs(attrs: unknown): attrs is SlashCommandNodeAttrs {
  if (!attrs || typeof attrs !== "object") {
    return false;
  }

  const record = attrs as Record<string, unknown>;
  const scope = record.scope;
  const isKnownKind =
    record.type === "skill"
      ? scope === "skill"
      : record.type === "slash-command" && (scope === "organization" || scope === "project" || scope === "personal");

  return (
    isKnownKind &&
    typeof record.id === "string" &&
    typeof record.key === "string" &&
    typeof record.canonicalKey === "string" &&
    typeof record.displayLabel === "string"
  );
}

function serializeNode(node: JSONContent, refs: ThreadComposerCommandRef[]): string {
  switch (node.type) {
    case "text":
      return node.text ?? "";
    case "hardBreak":
      return "\n";
    case "slashCommand": {
      if (isSlashCommandAttrs(node.attrs)) {
        refs.push(node.attrs);
        return buildSlashCommandMarkdownLink(node.attrs);
      }
      return "";
    }
    case "fileMention": {
      // Inline `@path` text — Claude Code / Codex resolve it natively.
      const path = isRecord(node.attrs) && typeof node.attrs.path === "string" ? node.attrs.path : "";
      return path ? node.attrs?.kind === "attachment" ? serializeAttachmentReference(path) : `@${path}` : "";
    }
    case "modelMention": {
      const mention = toModelMention(node.attrs);
      return mention ? serializeModelMention(mention) : "";
    }
    case "pullRequestMention": {
      const mention = toPullRequestMention(node.attrs);
      return mention ? attachedPullRequestName(mention) : "";
    }
    case "quoteBlock":
      return quoteBlockMarkdown(isRecord(node.attrs) && typeof node.attrs.text === "string" ? node.attrs.text : "");
    case "paragraph":
      return (node.content ?? []).map((child) => serializeNode(child, refs)).join("");
    case "doc": {
      // A quote gets a blank line on each side; empty lines next to it add nothing (docs/specs/thread-selection-quote.md#sending).
      const isQuote = (block?: JSONContent) => block?.type === "quoteBlock";
      const blocks = node.content ?? [];
      const kept = blocks.filter((block, index) => block.content?.length || isQuote(block) || !(isQuote(blocks[index - 1]) || isQuote(blocks[index + 1])));
      return kept.map((block, index) => (index === 0 ? "" : isQuote(block) || isQuote(kept[index - 1]) ? "\n\n" : "\n") + serializeNode(block, refs)).join("");
    }
    default:
      return (node.content ?? []).map((child) => serializeNode(child, refs)).join("");
  }
}

/**
 * Tiptap parses plain strings as HTML, which collapses "\n" into spaces —
 * build an explicit paragraph-per-line doc so multiline text (persisted
 * drafts, the artifact-comments handoff) keeps its line structure, and quotes
 * are blocks again. Inverse of serializeNode's doc-level join, so text round-trips.
 */
function plainTextToDoc(
  text: string,
  files: readonly { id: string; filename?: string }[] = [],
  repos: readonly { owner: string; name: string }[] = [],
  commands: readonly ComposerSlashCommandItem[] = []
): JSONContent {
  const commandAttrs = commands.flatMap(command => command.scope === "runtime" ? [] : [attrsFromCommand(command)]);
  const filenames = files.flatMap(file => file.filename ? [file.filename] : []);
  const attachmentContent = (value: string) => splitAttachmentReferences(value, filenames).map<JSONContent>(part => {
    if (part.type === "text") return { type: "text", text: part.value };
    const file = files.find(file => file.filename === part.filename)!;
    return { type: "fileMention", attrs: { kind: "attachment", attachmentId: file.id, path: part.filename } };
  });
  const mentionContent = (value: string) => value === "" ? [] : splitModelMentions(value).flatMap<JSONContent>(segment => segment.type === "model"
    ? [{ type: "modelMention", attrs: { ...segment.mention } }]
    : splitPullRequestMentions(segment.value, repos).flatMap(part => part.type === "pullRequest" ? [{ type: "pullRequestMention", attrs: { ...part.mention } }] : attachmentContent(part.value)));
  // Slash-command links become pills when the catalog knows them; unknown links stay text.
  const lineContent = (line: string) => {
    const content: JSONContent[] = [];
    let lastIndex = 0;
    for (const match of line.matchAll(SLASH_COMMAND_MARKDOWN_LINK_PATTERN)) {
      const attrs = commandAttrs.find(item => buildSlashCommandMarkdownLink(item) === match[0]);
      if (!attrs) continue;
      content.push(...mentionContent(line.slice(lastIndex, match.index)), { type: "slashCommand", attrs: { ...attrs } });
      lastIndex = match.index + match[0].length;
    }
    return [...content, ...mentionContent(line.slice(lastIndex))];
  };
  const paragraphs = (value: string) => value.split("\n").map<JSONContent>((line) => ({
    type: "paragraph",
    ...(line ? { content: lineContent(line) } : {}),
  }));
  // `>` lines and code citations come back as quote blocks (docs/specs/thread-selection-quote.md#editing-a-message).
  const blocks = splitQuotes(text, { citations: true }).flatMap((part) => part.type === "quote" ? [{ type: "quoteBlock", attrs: { text: part.text } }] : paragraphs(part.value));
  return { type: "doc", content: blocks.length ? blocks : paragraphs("") };
}

function serializeComposerDocument(json: JSONContent): {
  text: string;
  document: ThreadComposerDocument;
} {
  const refs: ThreadComposerCommandRef[] = [];
  const text = serializeNode(json, refs);

  return {
    text,
    document: {
      version: 1,
      refs,
    },
  };
}

/**
 * Leaf placeholder for the trigger/autosubmit text reads. Atom pills
 * (slash commands, file mentions) collapse to U+FFFC so they count as real
 * non-whitespace content, but a `Shift+Enter` hard break must read as
 * whitespace — it lives inside the paragraph, so mapping it to U+FFFC made
 * both triggers inert on every continuation line (OS-1601).
 */
function suggestionLeafText(leafNode: ProseMirrorNode): string {
  return leafNode.type.name === "hardBreak" ? "\n" : "\uFFFC";
}

function attachmentNames(doc: ProseMirrorNode): string[] {
  const names: string[] = [];
  doc.descendants(node => {
    if (node.type.name === "fileMention" && node.attrs.kind === "attachment") names.push(node.attrs.path);
  });
  return names;
}

function getCaretAnchor(editor: NonNullable<ReturnType<typeof useEditor>>): SuggestionState["anchor"] {
  try {
    const coords = editor.view.coordsAtPos(editor.state.selection.from);
    return { left: coords.left, top: coords.top, bottom: coords.bottom };
  } catch {
    const editorRect = editor.view.dom.getBoundingClientRect();
    return {
      left: editorRect.left,
      top: editorRect.top,
      bottom: editorRect.bottom,
    };
  }
}

function getSuggestionPosition(suggestion: SuggestionState | null, menuItemCount: number): CSSProperties | null {
  if (!suggestion || typeof window === "undefined") {
    return null;
  }

  const maxWidth = 520;
  const viewportPadding = 12;
  const maxHeight = 280;
  // h-8 rows + container padding; the empty state is a single short row.
  const estimatedHeight = Math.min(menuItemCount > 0 ? menuItemCount * 33 + 10 : 44, maxHeight);
  const width = Math.min(maxWidth, window.innerWidth - viewportPadding * 2);
  const spaceAbove = suggestion.anchor.top - viewportPadding;
  const spaceBelow = window.innerHeight - suggestion.anchor.bottom - viewportPadding;
  // Above whenever it fits, so a short menu never drops over the composer toolbar.
  const openUp = spaceAbove >= estimatedHeight || spaceAbove > spaceBelow;

  return {
    left: Math.max(viewportPadding, Math.min(suggestion.anchor.left - 12, window.innerWidth - width - viewportPadding)),
    ...(openUp ? { bottom: window.innerHeight - suggestion.anchor.top + 6 } : { top: suggestion.anchor.bottom + 6 }),
    width,
    maxHeight,
  };
}

/** Draft attachments whose name contains the `@` query, case-insensitive. */
function matchAttachments<T extends { filename?: string }>(files: readonly T[], query: string): T[] {
  return files.filter(file => (file.filename ?? "attachment").toLowerCase().includes(query.toLowerCase()));
}

function getSuggestionState(editor: NonNullable<ReturnType<typeof useEditor>>): SuggestionState | null {
  if (!editor.state.selection.empty) {
    return null;
  }

  const { $from } = editor.state.selection;
  if (!$from.parent.isTextblock) {
    return null;
  }

  const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, suggestionLeafText);

  const slashMatch = /(?:^|\s)(\/[a-z0-9:-]*)$/.exec(textBefore.toLowerCase());
  if (slashMatch) {
    const token = slashMatch[1];

    return {
      kind: "slash",
      anchor: getCaretAnchor(editor),
      query: token.slice(1),
      range: {
        from: editor.state.selection.from - token.length,
        to: editor.state.selection.from,
      },
    };
  }

  const pullRequestMatch = /(?:^|\s)(#[^\s#]*)$/.exec(textBefore);
  if (pullRequestMatch) {
    const token = pullRequestMatch[1];
    return { kind: "pullRequest", anchor: getCaretAnchor(editor), query: token.slice(1), range: { from: editor.state.selection.from - token.length, to: editor.state.selection.from } };
  }

  // Raw-case match: file paths are case-sensitive-ish; the CLI search
  // lowercases for matching, but the token keeps what the user typed.
  // Always detected; isMenuOpen decides whether anything shows.
  const match = /(?:^|\s)(@[^\s@]*)$/.exec(textBefore);
  if (match) {
    const token = match[1];
    return {
      kind: "file",
      anchor: getCaretAnchor(editor),
      query: token.slice(1),
      range: {
        from: editor.state.selection.from - token.length,
        to: editor.state.selection.from,
      },
    };
  }

  return null;
}

/** The `@` menu's rows, in order, by identity: a choice follows its row when rows arrive or reorder. */
function fileMenuRowKeys(
  attachments: readonly { id: string }[],
  artifacts: readonly ArtifactMentionItem[],
  files: readonly string[],
  models: readonly ModelMention[]
): string[] {
  return [
    ...attachments.map((file) => `attachment:${file.id}`),
    ...artifacts.map((artifact) => `artifact:${artifact.artifactId}`),
    ...files.map((path) => `file:${path}`),
    ...models.map((model) => `model:${model.runtime}/${model.model}`),
  ];
}

/** The row the user moved to with the arrow keys for this `@` query; the first row until they do. */
type FileMenuChoice = { query: string; key: string };

function fileMenuActiveIndex(keys: readonly string[], choice: FileMenuChoice | null, query: string): number {
  const index = choice?.query === query ? keys.indexOf(choice.key) : -1;
  return index === -1 ? 0 : index;
}

function hasOnlySuggestionText(editor: NonNullable<ReturnType<typeof useEditor>>, range: SuggestionState["range"]): boolean {
  const { doc } = editor.state;
  const before = doc.textBetween(0, range.from, "\n", suggestionLeafText);
  const after = doc.textBetween(range.to, doc.content.size, "\n", suggestionLeafText);
  return before.trim().length === 0 && after.trim().length === 0;
}

export function PromptInputTiptapTextarea({
  pendingAttachments = [],
  placeholder = "What would you like to know?",
  disabled = false,
  autoFocus = false,
  className,
  slashCommands = [],
  getPromptEditHref,
  fileMention = null,
  modelMentions = [],
  pullRequestMentions = null,
  artifactMentions = null,
  mentionApiRef,
  onChange,
  onComposerDocumentChange,
  initialContent,
  onEditorContentChange,
  onAutoSubmit,
}: PromptInputTiptapTextareaProps) {
  const controller = usePromptInputController();
  const attachments = usePromptInputAttachments();
  const attachmentsRef = useRef(attachments);
  useLayoutEffect(() => { attachmentsRef.current = attachments; }, [attachments]);
  // A failed upload can't be sent, so `@` doesn't offer it.
  const failedUploads = new Set(pendingAttachments.filter((item) => item.status === "error").map((item) => item.filePartId));
  const pickableAttachments = attachments.files.filter((file) => !failedUploads.has(file.id));
  const pickableAttachmentsRef = useRef(pickableAttachments);
  const isMenuOpenRef = useRef(false);
  useLayoutEffect(() => { pickableAttachmentsRef.current = pickableAttachments; });
  const [suggestion, setSuggestion] = useState<SuggestionState | null>(null);
  const editorClassName = useMemo(
    () =>
      cn(
        // Fade matches py-4 so unscrolled text is untouched; scrolled text fades out through the padding instead of hard-clipping at the pills/footer.
        // The !important paragraph overrides beat paragraph-node.scss's
        // `.tiptap.ProseMirror p:not(:first-child)` (1rem + 20px margin),
        // which would render seeded multiline drafts with mixed sizes/gaps.
        "min-h-16 max-h-48 w-full select-text overflow-y-auto px-4 py-4 [mask-image:linear-gradient(to_bottom,transparent,black_16px,black_calc(100%-16px),transparent)] text-sm leading-6 text-foreground outline-none [&_p]:!mt-0 [&_p]:!text-sm [&_p]:!leading-6 selection:bg-primary/30 selection:text-foreground disabled:cursor-not-allowed disabled:opacity-50 [&_*::selection]:bg-primary/30 [&_*::selection]:text-foreground [&>p.is-editor-empty:first-child::before]:pointer-events-none [&>p.is-editor-empty:first-child::before]:float-left [&>p.is-editor-empty:first-child::before]:h-0 [&>p.is-editor-empty:first-child::before]:!text-muted-foreground [&>p.is-editor-empty:first-child::before]:content-[attr(data-placeholder)]",
        className
      ),
    [className]
  );
  const editorId = useId();
  const [activeIndex, setActiveIndex] = useState(0);
  const [isComposing, setIsComposing] = useState(false);
  const [autoSubmitRequest, setAutoSubmitRequest] = useState(0);
  const consumedAutoSubmitRequestRef = useRef(0);
  const suggestionRef = useRef<SuggestionState | null>(null);
  const activeIndexRef = useRef(0);
  const [fileMenuChoice, setFileMenuChoice] = useState<FileMenuChoice | null>(null);
  const fileMenuChoiceRef = useRef<FileMenuChoice | null>(null);
  const editorRef = useRef<NonNullable<ReturnType<typeof useEditor>> | null>(null);
  const lastSyncedTextRef = useRef(controller.textInput.value);
  const slashCommandsRef = useRef(slashCommands);
  const skipInitialProviderSyncRef = useRef(initialContent !== undefined && typeof initialContent !== "string");
  const shouldHydrateInitialDocumentRef = useRef(initialContent !== undefined && typeof initialContent !== "string");

  // File suggestions load async from the connected CLI; results live outside
  // the (synchronous) suggestion state and are mirrored into a ref for the
  // keyboard handler.
  const fileMentionEnabled = fileMention?.isProfileOnline === true;
  const fileQuery = suggestion?.kind === "file" ? suggestion.query : null;
  const fileSearch = useFileMentionSearch(fileMention, fileQuery);
  const fileResults = fileMentionEnabled ? fileSearch.files : NO_FILES;
  const isFileSearchLoading = fileSearch.isLoading;
  const fileResultsRef = useRef(fileResults);
  const isFileSearchingRef = useRef(false);
  useLayoutEffect(() => { isFileSearchingRef.current = fileMentionEnabled && isFileSearchLoading; }, [fileMentionEnabled, isFileSearchLoading]);
  const modelMentionsRef = useRef(modelMentions);
  const pullRequestQuery = suggestion?.kind === "pullRequest" ? suggestion.query : null;
  const setPullRequestQuery = pullRequestMentions?.setQuery;
  // The owner subscribes to open PRs only while a `#` query is active.
  useEffect(() => setPullRequestQuery?.(pullRequestQuery), [pullRequestQuery, setPullRequestQuery]);
  const pullRequestsRef = useRef(pullRequestMentions);
  useLayoutEffect(() => { pullRequestsRef.current = pullRequestMentions; }, [pullRequestMentions]);
  const setArtifactQuery = artifactMentions?.setQuery;
  // Like `#`, the owner subscribes to artifacts only while an `@` query is active.
  useEffect(() => setArtifactQuery?.(fileQuery), [fileQuery, setArtifactQuery]);
  const artifactMentionsRef = useRef(artifactMentions);
  useLayoutEffect(() => { artifactMentionsRef.current = artifactMentions; }, [artifactMentions]);

  useEffect(() => {
    slashCommandsRef.current = slashCommands;
  }, [slashCommands]);

  useEffect(() => {
    modelMentionsRef.current = modelMentions;
  }, [modelMentions]);

  useEffect(() => {
    fileResultsRef.current = fileResults;
  }, [fileResults]);

  const selectCommand = useCallback(
    (command: ComposerSlashCommandItem) => {
      const currentSuggestion = suggestionRef.current;
      if (!currentSuggestion) {
        return;
      }
      const currentEditor = editorRef.current;
      if (!currentEditor) {
        return;
      }

      // Runtime commands opt in per name (`/compact` — no arguments to type),
      // stored prompts opt in via their autoSubmit setting (OS-1614).
      const shouldAutoSubmit =
        command.autoSubmit && onAutoSubmit !== undefined && hasOnlySuggestionText(currentEditor, currentSuggestion.range);

      // Runtime commands always insert their literal text (`/compact `);
      // there is no stored content to expand and no ref node to resolve.
      let didInsert = false;
      if (command.scope === "runtime" || command.autoExpand) {
        didInsert = currentEditor.chain().focus().deleteRange(currentSuggestion.range).insertContent(command.content).insertContent(" ").run();
      } else {
        didInsert = currentEditor
          .chain()
          .focus()
          .deleteRange(currentSuggestion.range)
          .insertSlashCommand(attrsFromCommand(command))
          .insertContent(" ")
          .run();
      }

      if (shouldAutoSubmit && didInsert) {
        setAutoSubmitRequest((request) => request + 1);
      }
    },
    [onAutoSubmit]
  );

  useEffect(() => {
    if (autoSubmitRequest === 0 || consumedAutoSubmitRequestRef.current === autoSubmitRequest) {
      return;
    }

    consumedAutoSubmitRequestRef.current = autoSubmitRequest;
    onAutoSubmit?.();
  }, [autoSubmitRequest, onAutoSubmit]);

  const selectFile = useCallback((path: string) => {
    const currentSuggestion = suggestionRef.current;
    if (!currentSuggestion) {
      return;
    }

    editorRef.current
      ?.chain()
      .focus()
      .deleteRange(currentSuggestion.range)
      .insertFileMention({ type: "file-mention", path })
      .insertContent(" ")
      .run();
  }, []);

  const selectModel = useCallback((mention: ModelMention) => {
    const currentSuggestion = suggestionRef.current;
    if (!currentSuggestion) return;
    editorRef.current?.chain().focus().deleteRange(currentSuggestion.range).insertContent([
      { type: "modelMention", attrs: { ...mention } },
      { type: "text", text: " " },
    ]).run();
  }, []);

  const selectPullRequest = useCallback(({ owner, name, number }: PullRequestMention) => {
    const currentSuggestion = suggestionRef.current;
    if (!currentSuggestion) return;
    editorRef.current?.chain().focus().deleteRange(currentSuggestion.range).insertContent([
      { type: "pullRequestMention", attrs: { owner, name, number } },
      { type: "text", text: " " },
    ]).run();
  }, []);

  const selectArtifact = useCallback((item: ArtifactMentionItem) => {
    const currentSuggestion = suggestionRef.current;
    if (!currentSuggestion) return;
    editorRef.current?.chain().focus().deleteRange(currentSuggestion.range).run();
    artifactMentionsRef.current?.select({ artifactId: item.artifactId, name: item.name });
  }, []);

  const selectAttachment = useCallback((id: string) => {
    const suggestion = suggestionRef.current;
    const file = attachmentsRef.current.files.find(file => file.id === id);
    if (!suggestion || !file) return;
    editorRef.current?.chain().focus().deleteRange(suggestion.range).insertContent([
      { type: "fileMention", attrs: { kind: "attachment", attachmentId: file.id, path: file.filename ?? "attachment" } },
      { type: "text", text: " " },
    ]).run();
  }, []);

  const editor = useEditor({
    immediatelyRender: false,
    editable: !disabled,
    extensions: [
      StarterKit.configure({
        blockquote: false,
        bold: false,
        bulletList: false,
        code: false,
        codeBlock: false,
        dropcursor: false,
        gapcursor: false,
        heading: false,
        horizontalRule: false,
        italic: false,
        listItem: false,
        orderedList: false,
        strike: false,
      }),
      // Keep global rich-text .is-empty styles out of the composer (OS-2045).
      Placeholder.configure({ placeholder, emptyNodeClass: "thread-composer-empty-node" }),
      PromptInputSlashCommand,
      AttachmentFileMention,
      ModelMentionNode,
      PullRequestMentionNode.configure({ projectId: pullRequestMentions?.projectId }),
      QuoteBlockNode,
    ],
    content: typeof initialContent === "object" ? initialContent : plainTextToDoc(initialContent ?? controller.textInput.value ?? "", attachments.files, pullRequestMentions?.repos, slashCommands),
    editorProps: {
      handleDOMEvents: { drop: (_view, event) => (event.dataTransfer?.files.length ?? 0) > 0 },
      attributes: {
        class: editorClassName,
        "aria-label": "Message",
        "aria-placeholder": placeholder,
        "aria-disabled": disabled ? "true" : "false",
        "data-thread-composer-editor": "true",
        "data-disabled": disabled ? "true" : "false",
        "data-slot": "input-group-control",
        id: editorId,
        placeholder,
        role: "textbox",
        spellcheck: "true",
        ...(disabled ? { disabled: "true" } : {}),
      },
      handleKeyDown: (_view, event) => {
        if (isComposing || event.isComposing) return false;
        const currentSuggestion = suggestionRef.current;
        const attachmentItems = currentSuggestion?.kind === "file" ? matchAttachments(pickableAttachmentsRef.current, currentSuggestion.query) : [];
        // Matches are derived, not stored, so a catalog that resolves while the
        // menu is open is already reflected here.
        const slashItems =
          currentSuggestion?.kind === "slash"
            ? matchComposerSlashCommands(slashCommandsRef.current, currentSuggestion.query)
            : [];
        const modelItems = currentSuggestion?.kind === "file" ? matchModelMentions(modelMentionsRef.current, currentSuggestion.query) : [];
        const artifactItems = currentSuggestion?.kind === "file" ? artifactMentionsRef.current?.items ?? [] : [];
        const pullRequestItems = currentSuggestion?.kind === "pullRequest" ? pullRequestsRef.current?.items ?? [] : [];
        const menuLength = currentSuggestion
          ? currentSuggestion.kind === "file"
            ? attachmentItems.length + artifactItems.length + fileResultsRef.current.length + modelItems.length
            : currentSuggestion.kind === "pullRequest" ? pullRequestItems.length : slashItems.length
          : 0;
        if (event.key === "Escape" && isMenuOpenRef.current) {
          event.preventDefault();
          fileMenuChoiceRef.current = null;
          setFileMenuChoice(null);
          suggestionRef.current = null;
          setSuggestion(null);
          return true;
        }
        const fileKeys =
          currentSuggestion?.kind === "file" ? fileMenuRowKeys(attachmentItems, artifactItems, fileResultsRef.current, modelItems) : [];
        if (currentSuggestion?.kind === "file" && fileKeys.length > 0 && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
          event.preventDefault();
          const index = fileMenuActiveIndex(fileKeys, fileMenuChoiceRef.current, currentSuggestion.query);
          const next = (index + (event.key === "ArrowDown" ? 1 : -1) + fileKeys.length) % fileKeys.length;
          fileMenuChoiceRef.current = { query: currentSuggestion.query, key: fileKeys[next] };
          setFileMenuChoice(fileMenuChoiceRef.current);
          return true;
        }
        // An open `@` menu with nothing to pick, or still searching a section above the highlighted row, holds Enter
        // and Tab rather than send the raw query or commit a lower row. A row the user moved to that still shows
        // wins, a line break still breaks, and Escape closes the menu.
        if (currentSuggestion?.kind === "file" && isMenuOpenRef.current && (event.key === "Enter" || event.key === "Tab")) {
          const choice = fileMenuChoiceRef.current;
          const index = fileMenuActiveIndex(fileKeys, choice, currentSuggestion.query);
          const moved = choice?.query === currentSuggestion.query && fileKeys.includes(choice.key);
          const searchingAbove =
            (artifactMentionsRef.current?.status === "searching" && artifactItems.length === 0 && index >= attachmentItems.length) ||
            (isFileSearchingRef.current && fileResultsRef.current.length === 0 && index >= attachmentItems.length + artifactItems.length);
          const lineBreak = event.key === "Enter" && (event.shiftKey || window.matchMedia?.("(pointer: coarse)").matches);
          if (menuLength === 0 ? !lineBreak : searchingAbove && !moved) {
            event.preventDefault();
            return true;
          }
        }
        if (currentSuggestion && menuLength > 0) {
          switch (event.key) {
            case "ArrowDown":
              event.preventDefault();
              setActiveIndex((index) => {
                const nextIndex = (index + 1) % menuLength;
                activeIndexRef.current = nextIndex;
                return nextIndex;
              });
              return true;
            case "ArrowUp":
              event.preventDefault();
              setActiveIndex((index) => {
                const nextIndex = (index - 1 + menuLength) % menuLength;
                activeIndexRef.current = nextIndex;
                return nextIndex;
              });
              return true;
            case "Enter":
            case "Tab": {
              event.preventDefault();
              if (currentSuggestion.kind === "file") {
                // Row order: attachments, artifacts, files, models.
                const files = fileResultsRef.current;
                const index = fileMenuActiveIndex(fileKeys, fileMenuChoiceRef.current, currentSuggestion.query);
                const artifactIndex = index - attachmentItems.length;
                const fileIndex = artifactIndex - artifactItems.length;
                if (artifactIndex < 0) selectAttachment(attachmentItems[index].id);
                else if (fileIndex < 0) selectArtifact(artifactItems[artifactIndex]);
                else if (fileIndex < files.length) selectFile(files[fileIndex]);
                else selectModel(modelItems[fileIndex - files.length]);
                return true;
              }
              if (currentSuggestion.kind === "pullRequest") {
                selectPullRequest(pullRequestItems[activeIndexRef.current] ?? pullRequestItems[0]);
                return true;
              }
              const item = slashItems[activeIndexRef.current] ?? slashItems[0];
              if (item) {
                selectCommand(item);
              }
              return true;
            }
          }
        }

        if (event.key === "Enter") {
          if (isComposing || event.isComposing) {
            return false;
          }
          // Touch keyboards have no Shift+Enter, so Enter adds a line and the send button submits (OS-2152).
          if (event.shiftKey || window.matchMedia?.("(pointer: coarse)").matches) {
            event.preventDefault();
            return editorRef.current?.chain().setHardBreak().scrollIntoView().run() ?? false;
          }

          event.preventDefault();
          const form = editorRef.current?.view.dom.closest("form");
          const submitButton = form?.querySelector('button[type="submit"]') as HTMLButtonElement | null;
          if (!submitButton?.disabled) {
            form?.requestSubmit();
          }
          return true;
        }

        if (event.key === "Backspace" && controller.textInput.value === "" && attachments.files.length > 0) {
          event.preventDefault();
          const lastAttachment = attachments.files.at(-1);
          if (lastAttachment) {
            attachments.remove(lastAttachment.id);
          }
          return true;
        }

        return false;
      },
    },
    onUpdate: ({ editor: updatedEditor }) => {
      attachmentsRef.current.reserveNames?.(attachmentNames(updatedEditor.state.doc));
      const serialized = serializeComposerDocument(updatedEditor.getJSON());
      lastSyncedTextRef.current = serialized.text;
      if (typeof controller.textInput.setInput === "function") {
        controller.textInput.setInput(serialized.text);
      }
      onChange?.(serialized.text);
      onComposerDocumentChange?.(serialized.document);
      onEditorContentChange?.(updatedEditor.getJSON());
    },
    onSelectionUpdate: ({ editor: updatedEditor }) => {
      const nextSuggestion = getSuggestionState(updatedEditor);
      suggestionRef.current = nextSuggestion;
      setSuggestion(nextSuggestion);
      if (!nextSuggestion) {
        activeIndexRef.current = 0;
        setActiveIndex(0);
        fileMenuChoiceRef.current = null;
        setFileMenuChoice(null);
      }
    },
  });
  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  // "Mention in reply" from the Changes card (OS-1159): append the pill to
  // the end of the current draft with a separating space, and focus.
  useEffect(() => {
    if (!mentionApiRef) {
      return;
    }
    mentionApiRef.current = {
      insertFileMention: (path: string) => {
        const currentEditor = editorRef.current;
        if (!currentEditor) {
          return;
        }
        const text = currentEditor.getText();
        const chain = currentEditor.chain().focus("end");
        if (text.length > 0 && !/\s$/.test(text)) {
          chain.insertContent(" ");
        }
        chain.insertFileMention({ type: "file-mention", path }).insertContent(" ").run();
      },
      insertQuote: (markdown: string) => {
        const currentEditor = editorRef.current;
        if (!currentEditor?.isEditable) return;
        currentEditor
          .chain()
          .focus()
          // A selected quote block would be replaced; insert after it instead.
          .command(({ tr }) => (tr.selection instanceof NodeSelection && tr.setSelection(TextSelection.near(tr.doc.resolve(tr.selection.to))), true))
          .insertContent([{ type: "quoteBlock", attrs: { text: markdown } }, { type: "paragraph" }])
          .scrollIntoView()
          .run();
      },
      focus: () => editorRef.current?.commands.focus("end"),
    };
    return () => {
      mentionApiRef.current = null;
    };
  }, [mentionApiRef]);

  useEffect(() => {
    if (!editor || !shouldHydrateInitialDocumentRef.current) {
      return;
    }

    attachmentsRef.current.reserveNames?.(attachmentNames(editor.state.doc));
    shouldHydrateInitialDocumentRef.current = false;
    const serialized = serializeComposerDocument(editor.getJSON());
    lastSyncedTextRef.current = serialized.text;
    if (typeof controller.textInput.setInput === "function") {
      controller.textInput.setInput(serialized.text);
    }
    onChange?.(serialized.text);
    onComposerDocumentChange?.(serialized.document);
  }, [controller.textInput, editor, onChange, onComposerDocumentChange]);

  // Restored text becomes pills once the connected repositories load, even after mount.
  const pullRequestRepos = pullRequestMentions?.repos;
  useEffect(() => {
    if (editor && pullRequestRepos) editor.commands.pillifyPullRequestMentions(pullRequestRepos);
  }, [editor, pullRequestRepos]);

  useEffect(() => {
    editor?.view.dom.setAttribute("class", `tiptap ProseMirror ${editorClassName}`);
  }, [editor, editorClassName]);

  useEffect(() => {
    if (!editor) {
      return;
    }
    // Suppress the update event: setEditable emits one by default, and the
    // post-submit re-enable would re-serialize the not-yet-cleared content
    // into the draft (stale draft restored on refresh).
    editor.setEditable(!disabled, false);
  }, [disabled, editor]);

  // commands.focus waits a frame, so React has finished placing the editor DOM;
  // a DOM .focus() during mount is lost when StrictMode re-attaches it.
  useEffect(() => {
    if (autoFocus && editor && !disabled) {
      editor.commands.focus("end");
    }
  }, [autoFocus, disabled, editor]);

  useEffect(() => {
    if (!editor) {
      return;
    }

    if (skipInitialProviderSyncRef.current) {
      skipInitialProviderSyncRef.current = false;
      return;
    }
    const providerText = controller.textInput.value;
    if (providerText === lastSyncedTextRef.current) {
      return;
    }

    lastSyncedTextRef.current = providerText;
    editor.commands.setContent(plainTextToDoc(providerText || "", attachmentsRef.current.files, pullRequestsRef.current?.repos, slashCommandsRef.current), {
      emitUpdate: false,
    });
    onComposerDocumentChange?.(serializeComposerDocument(editor.getJSON()).document);
  }, [controller.textInput.value, editor, onComposerDocumentChange]);

  useEffect(() => {
    if (!editor) {
      return;
    }

    const syncSuggestion = () => {
      const nextSuggestion = getSuggestionState(editor);
      suggestionRef.current = nextSuggestion;
      setSuggestion(nextSuggestion);
    };

    // The menu is portalled to document.body, so a focus-out that leaves this
    // composer mounted (the group "+", a panel tab overlaying the thread
    // column) would leave it floating over the incoming surface (OS-1679).
    // Item clicks preventDefault on mousedown, so selecting never blurs.
    const clearSuggestion = () => {
      suggestionRef.current = null;
      setSuggestion(null);
    };

    editor.on("update", syncSuggestion);
    editor.on("blur", clearSuggestion);
    return () => {
      editor.off("update", syncSuggestion);
      editor.off("blur", clearSuggestion);
    };
  }, [editor]);

  const handlePaste: ClipboardEventHandler<HTMLDivElement> = (event) => {
    if (disabled) return;
    const items = event.clipboardData?.items;
    if (!items) {
      return;
    }

    const files: File[] = [];
    for (const item of items) {
      if (item.kind === "file") {
        const file = item.getAsFile();
        if (file) {
          files.push(file);
        }
      }
    }

    if (files.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      const accepted = attachments.add(files);
      if (accepted?.length && editor) {
        editor.chain().command(({ tr }) => { closeHistory(tr); return true; }).insertContent(accepted.flatMap(file => [
          { type: "fileMention", attrs: { kind: "attachment", attachmentId: file.id, path: file.filename ?? "attachment" } },
          { type: "text", text: " " },
        ])).run();
        editor.view.dispatch(closeHistory(editor.state.tr));
      }
    }
  };

  // Derived, not stored: the two catalogs (Prompts, Skills) resolve independently,
  // and a list snapshotted at keystroke time would stay stale until the next one.
  const slashItems = useMemo(
    () => (suggestion?.kind === "slash" ? matchComposerSlashCommands(slashCommands, suggestion.query) : []),
    [slashCommands, suggestion]
  );
  const attachmentItems = suggestion?.kind === "file" ? matchAttachments(pickableAttachments, suggestion.query) : [];
  const modelItems = suggestion?.kind === "file" ? matchModelMentions(modelMentions, suggestion.query) : [];
  const artifactItems = suggestion?.kind === "file" ? artifactMentions?.items ?? [] : [];
  const artifactStatus = suggestion?.kind === "file" ? artifactMentions?.status ?? null : null;
  const pullRequestItems = suggestion?.kind === "pullRequest" ? pullRequestMentions?.items ?? [] : [];
  const fileRowOffset = attachmentItems.length + artifactItems.length;
  // Artifact and file rows arrive late and search reorders them, so the `@` menu tracks the chosen row, not its position.
  const activeRow =
    suggestion?.kind === "file"
      ? fileMenuActiveIndex(fileMenuRowKeys(attachmentItems, artifactItems, fileResults, modelItems), fileMenuChoice, suggestion.query)
      : activeIndex;
  const menuItemCount =
    suggestion?.kind === "file"
      ? attachmentItems.length + artifactItems.length + fileResults.length + modelItems.length
      : suggestion?.kind === "pullRequest" ? pullRequestItems.length : slashItems.length;

  // Attached to the active row so keyboard navigation keeps it visible
  // inside the scrollable menu. Stable, so only a moved highlight scrolls: a
  // new ref each render snapped the menu back mid-wheel on every hover.
  const activeItemRef = useCallback((node: HTMLButtonElement | null) => {
    // Guarded: jsdom has no scrollIntoView.
    if (typeof node?.scrollIntoView === "function") {
      node.scrollIntoView({ block: "nearest" });
    }
  }, []);

  // Each section heading, and the Files status row, takes about one row.
  const headingRows =
    suggestion?.kind === "file"
      ? Number(attachmentItems.length > 0) +
        (artifactItems.length > 0 ? 1 : artifactStatus !== null ? 2 : 0) +
        Number(modelItems.length > 0) +
        (fileMentionEnabled ? 1 + Number(fileResults.length === 0) : 0)
      : 0;
  const suggestionPosition = getSuggestionPosition(suggestion, menuItemCount + headingRows);

  // An empty catalog shows nothing rather than an empty menu: a composer with no
  // Prompts, Skills, or agent commands has nothing to suggest behind `/`.
  // With the agent offline, `@` lists only attachments, artifacts and models; Artifacts holds it open while it applies.
  // `#` opens only once the project has an open PR in a connected repository.
  const isMenuOpen =
    suggestion !== null &&
    (suggestion.kind === "file" ? fileMentionEnabled || menuItemCount > 0 || artifactStatus !== null : suggestion.kind === "pullRequest" ? pullRequestMentions?.isAvailable === true : slashCommands.length > 0);
  useLayoutEffect(() => { isMenuOpenRef.current = isMenuOpen; });
  const slashPreview = useSlashCommandPreview(isMenuOpen && suggestion?.kind === "slash" ? slashItems : null);
  const suggestionMenu =
    suggestion && suggestionPosition && isMenuOpen ? (
      // pointer-events-auto: the menu is portalled to document.body, which a
      // modal Radix Dialog sets to pointer-events:none (e.g. the project-agent
      // automation dialogs, OS-1094) — without it clicks fall through.
      // RemoveScroll lifts that dialog's (or a drawer's) scroll lock the same way (OS-2198).
      <RemoveScroll
        noIsolation
        removeScrollBar={false}
        allowPinchZoom
        className={cn(POPOVER_SURFACE_CLASS, "pointer-events-auto fixed z-[100] overflow-y-auto p-1")}
        style={suggestionPosition}
      >
        {suggestion.kind === "pullRequest" ? (
          <PullRequestMentionRows
            items={pullRequestItems}
            note={pullRequestMentions?.note ?? null}
            activeIndex={activeIndex}
            activeItemRef={activeItemRef}
            onSelect={selectPullRequest}
          />
        ) : suggestion.kind === "file" ? (
          <div className="flex flex-col gap-px">
            {attachmentItems.length > 0 ? (
              <div className="flex flex-col gap-px" data-attachment-suggestions>
                <div className="px-3 pb-0.5 pt-1 text-xs font-medium text-muted-foreground">Attachments</div>
                {attachmentItems.map((file, index) => {
                  const Icon = getFileIcon(file.mediaType);
                  return (
                    <AttachmentReferencePreview key={file.id} file={file}>
                      <button
                        type="button"
                        ref={index === activeRow ? activeItemRef : undefined}
                        className={cn("flex h-8 cursor-pointer items-center gap-2 rounded-lg px-3 text-left text-sm", index === activeRow ? "bg-muted/80 text-foreground" : "text-muted-foreground hover:bg-muted/60")}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => selectAttachment(file.id)}
                      >
                        <Icon className="size-4 shrink-0" />
                        <span className="truncate">{file.filename ?? "attachment"}</span>
                      </button>
                    </AttachmentReferencePreview>
                  );
                })}
              </div>
            ) : null}
            <ArtifactMentionRows
              items={artifactItems}
              status={artifactStatus}
              rowOffset={attachmentItems.length}
              activeIndex={activeRow}
              activeItemRef={activeItemRef}
              onSelect={selectArtifact}
            />
            {/* Shown from the first keystroke so arriving rows don't shift the menu. */}
            {fileMentionEnabled ? (
              <div className="flex flex-col gap-px" data-file-suggestions>
                <div className="px-3 pb-0.5 pt-1 text-xs font-medium text-muted-foreground">Files</div>
                {fileResults.length === 0 ? (
                  <div className="flex h-8 items-center px-3 text-sm text-muted-foreground">
                    {isFileSearchLoading ? <Spinner text="Searching files…" textPlacement="inline" /> : "No files found"}
                  </div>
                ) : null}
                {fileResults.map((path, fileIndex) => {
                  const index = fileRowOffset + fileIndex;
                  const lastSlash = path.lastIndexOf("/");
                  const dir = lastSlash === -1 ? "" : path.slice(0, lastSlash + 1);
                  const base = lastSlash === -1 ? path : path.slice(lastSlash + 1);
                  return (
                    <button
                      key={path}
                      ref={index === activeRow ? activeItemRef : undefined}
                      type="button"
                      className={cn(
                        "flex h-8 cursor-pointer items-center gap-2 rounded-lg px-3 text-left text-sm transition-colors",
                        index === activeRow
                          ? "bg-muted/80 text-foreground"
                          : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                      )}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => selectFile(path)}
                    >
                      <FileIcon className="size-4 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">
                        <span className="font-medium text-foreground">{base}</span>
                        {dir ? <span className="ml-2 text-muted-foreground">{dir}</span> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}
            {modelItems.length > 0 ? (
              <div className="flex flex-col gap-px" data-model-suggestions>
                <div className="px-3 pb-0.5 pt-1 text-xs font-medium text-muted-foreground">Models</div>
                {modelItems.map((mention, modelIndex) => {
                  const index = fileRowOffset + fileResults.length + modelIndex;
                  return (
                    <button
                      key={`${mention.runtime}/${mention.model}`}
                      ref={index === activeRow ? activeItemRef : undefined}
                      type="button"
                      className={cn(
                        "flex h-8 cursor-pointer items-center gap-2 rounded-lg px-3 text-left text-sm transition-colors",
                        index === activeRow ? "bg-muted/80" : "hover:bg-muted/60"
                      )}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => selectModel(mention)}
                    >
                      {renderCliIcon(mention.runtime, "size-4 shrink-0")}
                      <span className="min-w-0 flex-1 truncate">
                        <span className="font-medium text-foreground">{mention.label}</span>
                        <span className="ml-2 text-muted-foreground">{CLI_TYPE_MAP[mention.runtime]}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : slashItems.length > 0 ? (
          <div className="flex flex-col gap-px" data-slash-command-menu onPointerLeave={slashPreview.leave}>
            {slashItems.map((item, index) => {
              const editHref = item.scope === "runtime" || item.scope === "skill" ? null : getPromptEditHref?.(item) ?? null;
              return (
                <div key={item.canonicalKey} className="group relative">
                  <button
                    ref={index === activeIndex ? activeItemRef : undefined}
                    type="button"
                    // Prompts get the preview card instead; agent commands and Skills
                    // keep the native title (docs/specs/slash-commands.md#composer-behavior).
                    title={item.scope === "runtime" || item.scope === "skill" ? getSlashCommandMenuTitle(item) : undefined}
                    onPointerEnter={(event) => slashPreview.hover(item, event.currentTarget)}
                    className={cn(
                      "flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-3 text-left text-sm transition-colors",
                      index === activeIndex ? "bg-muted/80 text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                    )}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => selectCommand(item)}
                  >
                    {/* Skill rows carry the same accent as the sent mention (docs/specs/skills.md#trigger-and-appearance). */}
                    {item.scope === "skill" ? (
                      <Sparkles className="size-4 shrink-0 text-violet-600 dark:text-violet-400" />
                    ) : (
                      <TerminalSquare className="size-4 shrink-0" />
                    )}
                    <span className="min-w-0 flex-1 truncate">
                      <span className={cn("font-medium", item.scope === "skill" ? "text-violet-600 dark:text-violet-400" : "text-foreground")}>
                        {item.displayLabel}
                      </span>
                      {/* The runtime's own argument hint, dimmed after the name the
                          way the agent's own input renders it (OS-1806). */}
                      {item.scope === "runtime" && item.argumentHint ? (
                        <span className="ml-1.5 inline-block max-w-2/5 truncate align-bottom text-muted-foreground/70">{item.argumentHint}</span>
                      ) : null}
                      <span className="ml-2 text-muted-foreground">{getSlashCommandMenuDescription(item)}</span>
                    </span>
                    {item.scope === "skill" || item.scope === "project" || item.scope === "organization" ? (
                      <span
                        className={cn(
                          "shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-medium",
                          editHref && "group-hover:invisible",
                          item.scope === "skill" ? "border-violet-600/40 text-violet-600 dark:border-violet-400/40 dark:text-violet-400" : "border-border text-muted-foreground"
                        )}
                      >
                        {item.scope === "skill" ? "Skill" : item.scope === "project" ? "Project" : "Organization"}
                      </span>
                    ) : null}
                  </button>
                  {/* A sibling, not a child: a link can't nest in the row's button. */}
                  {editHref ? (
                    <AppLink
                      href={editHref}
                      aria-label={`Edit ${item.displayLabel}`}
                      title="Edit prompt"
                      className="absolute right-2 top-1/2 hidden size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground group-hover:flex"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        suggestionRef.current = null;
                        setSuggestion(null);
                      }}
                    >
                      <Pencil className="size-3.5" />
                    </AppLink>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : (
          // Prompts, agent commands and Skills all live behind `/`.
          <div className="rounded-md px-2.5 py-2 text-sm text-muted-foreground">No results found</div>
        )}
      </RemoveScroll>
    ) : null;

  return (
    <AttachmentReferenceProvider value={pendingAttachments}>
      <div
        className={cn(
          // Accents are keyed off mutually exclusive kinds, so neither rule has to
          // out-specify the other.
          "relative w-full [&_span[data-slash-command-kind=command]]:text-info [&_span[data-slash-command-kind=skill]]:text-violet-600 dark:[&_span[data-slash-command-kind=skill]]:text-violet-400 [&_span[data-slash-command]]:mx-0.5 [&_span[data-slash-command]]:inline-flex [&_span[data-slash-command]]:items-center [&_span[data-slash-command]]:align-baseline [&_span[data-slash-command]]:font-medium [&_span[data-file-mention]]:mx-0.5 [&_span[data-file-mention]]:inline-flex [&_span[data-file-mention]]:items-center [&_span[data-file-mention]]:align-baseline [&_span[data-file-mention]]:font-medium [&_span[data-file-mention]]:text-info",
          disabled && "pointer-events-none opacity-50"
        )}
        onCompositionEnd={() => setIsComposing(false)}
        onCompositionStart={() => setIsComposing(true)}
        onPasteCapture={handlePaste}
      >
        <EditorContent editor={editor} />
      </div>

      {suggestionMenu && typeof document !== "undefined" ? createPortal(suggestionMenu, document.body) : null}
      <SlashCommandPreview
        preview={slashPreview.preview}
        onPointerEnter={slashPreview.stay}
        onPointerLeave={slashPreview.leave}
        onClose={slashPreview.close}
      />
    </AttachmentReferenceProvider>
  );
}
