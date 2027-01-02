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
import { Fragment, Slice, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Placeholder } from "@tiptap/extension-placeholder";
import { StarterKit } from "@tiptap/starter-kit";
import { Pencil, Sparkles, TerminalSquare } from "lucide-react";
import { POPOVER_SURFACE_CLASS } from "@/components/ui/popover";
import { usePromptInputAttachments, usePromptInputController } from "@/components/ai-elements/prompt-input";
import { cn } from "@/lib/utils";
import { AppLink, type RouteTarget } from "@/lib/navigation";
import { serializeAttachmentReference, fileReferenceNodes } from "@/lib/threads/message-attachments";
import type {
  ComposerSlashCommandItem,
  SlashCommandCatalogItem,
  SlashCommandNodeAttrs,
  ThreadComposerDocument,
  ThreadComposerCommandRef,
} from "@/lib/slash-commands/composer";
import {
  attrsFromCommand,
  buildSlashCommandMarkdownLink,
  getSlashCommandMenuDescription,
  getSlashCommandMenuTitle,
  matchComposerSlashCommands,
  splitSlashCommandLinks,
} from "@/lib/slash-commands/composer";
import { useFileMentionSearch, type FileMentionContext } from "@/lib/threads/hooks/use-file-mention-search";
import { isRecord } from "@/lib/type-guards";
import { mentionLinkNode, serializeModelMention, serializeResourceMention, splitMentionLinks, toModelMention, toResourceMention, type ModelMention } from "@/lib/threads/mention-links";
import { splitPullRequestMentions, toPullRequestMention, type PullRequestMention } from "@/lib/threads/pull-request-mentions";
import { matchVariables, variableText, type EventVariable } from "@/convex/lib/contracts/eventVariables";
import { attachedPullRequestName } from "@/convex/lib/contracts/github";
import { EventVariableNode, EventVariableRows, useEventVariables } from "./event-variables";
import { keepUnreadableMentionsAsText, MentionLinkPaste } from "./mention-link-node";
import { MentionMenu, mentionSearch, parseMentionQuery, useMentionMenu, type SkillMentions, type ThreadSettingControls } from "./mention-menu";
import { ModelMentionNode } from "./model-mentions";
import { PullRequestMentionNode, PullRequestMentionRows, type PullRequestMentions } from "./pull-request-mentions";
import { PromptInputSlashCommand } from "./prompt-input-slash-command-extension";
import { AttachmentFileMention, AttachmentReferenceProvider, useReferenceFiles } from "./attachment-references";
import { SlashCommandPreview, useSlashCommandPreview } from "./slash-command-preview";
import { QuoteBlockNode, quoteBlockMarkdown, splitQuotes } from "./thread-quotes";
import type { ArtifactMentions } from "./artifact-mentions";
import { ResourceMentionNode, type ResourceMentions } from "./resource-mentions";

interface SuggestionState {
  /** Which trigger is active: `/` commands, `@` mentions (OS-3439) and `@@` thread settings (OS-3446), `#` pull requests (OS-2768), `{{` an event's fields (OS-3474). */
  kind: "slash" | "mention" | "pullRequest" | "variable";
  anchor: {
    left: number;
    /** Caret line top (used when the menu flips above the caret). */
    top: number;
    /** Caret line bottom (used when the menu opens below the caret). */
    bottom: number;
    /** The composer's edges, which the mention menu stays within. */
    composer?: { left: number; right: number };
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
  /** Type `{{` at the cursor, which opens the menu of the event's fields (OS-3474). */
  insertVariable: () => void;
  focus: () => void;
}

export interface PromptInputTiptapTextareaProps {
  pendingAttachments?: readonly { filePartId?: string; status: "uploading" | "uploaded" | "error"; error?: string }[];
  placeholder?: string;
  /** What a screen reader calls the field. */
  label?: string;
  /** Enter submits the form, as Shift+Enter does not. A field of a form takes lines instead, or nothing. */
  enterKey?: "submit" | "line" | "none";
  disabled?: boolean;
  /** Take focus on mount and each time the editor becomes enabled. */
  autoFocus?: boolean;
  className?: string;
  slashCommands?: ComposerSlashCommandItem[];
  /** Settings page of a Prompt the viewer can edit, or null (OS-2428). */
  getPromptEditHref?: (item: SlashCommandCatalogItem) => RouteTarget | null;
  /** Enables @-file-mention autocomplete against this profile/path (OS-1144). */
  fileMention?: FileMentionContext | null;
  /** Models the `@` menu lists (OS-2739). */
  modelMentions?: readonly ModelMention[];
  /** The project's open PRs for the `#` menu, from usePullRequestMentions (OS-2768). */
  pullRequestMentions?: PullRequestMentions | null;
  /** Whether the message can take files; without it, `@` has no empty Attachments filter. */
  acceptsFiles?: boolean;
  /** Artifacts the `@` menu lists, from useArtifactMentions (OS-2865). */
  artifactMentions?: ArtifactMentions | null;
  /** The project's agents, people, workflows, automations and Lists for the `@` menu, from useResourceMentions (OS-3439). */
  resourceMentions?: ResourceMentions | null;
  /** The project's Skills for the `@` menu; `/` lists the same ones from `slashCommands` (OS-3441). */
  skillMentions?: SkillMentions | null;
  /** The controls the `@@` menu changes (OS-3446); null keeps `@@` plain text. */
  threadSettings?: ThreadSettingControls | null;
  /** Receives the imperative mention API while mounted (OS-1159). */
  mentionApiRef?: RefObject<PromptInputMentionApi | null>;
  onChange?: (value: string) => void;
  onComposerDocumentChange?: (document: ThreadComposerDocument) => void;
  initialContent?: JSONContent | string;
  /** The mounted editor takes `initialContent` again when this changes (OS-1716). */
  seedKey?: string | number;
  onEditorContentChange?: (content: JSONContent) => void;
  onAutoSubmit?: () => void;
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
    case "resourceMention": {
      const mention = toResourceMention(node.attrs);
      return mention ? serializeResourceMention(mention) : "";
    }
    case "pullRequestMention": {
      const mention = toPullRequestMention(node.attrs);
      return mention ? attachedPullRequestName(mention) : "";
    }
    case "eventVariable":
      return variableText(node.attrs?.name ?? "");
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

const commandRefs = (commands: readonly ComposerSlashCommandItem[]) => commands.flatMap(command => command.scope === "runtime" ? [] : [attrsFromCommand(command)]);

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
  commands: readonly ComposerSlashCommandItem[] = [],
  hasQuotes = true
): JSONContent {
  const mentionContent = (value: string) => value === "" ? [] : splitMentionLinks(value).flatMap<JSONContent>(segment => segment.type !== "text"
    ? [mentionLinkNode(segment)]
    : splitPullRequestMentions(segment.value, repos).flatMap<JSONContent>(part => part.type === "pullRequest" ? [{ type: "pullRequestMention", attrs: { ...part.mention } }] : fileReferenceNodes(part.value, files)));
  // Slash-command links become pills when the catalog knows them; unknown links stay text.
  const lineContent = (line: string) => splitSlashCommandLinks(line, commandRefs(commands)).flatMap<JSONContent>(part =>
    part.type === "command" ? [{ type: "slashCommand", attrs: { ...part.ref } }] : mentionContent(part.value));
  const paragraphs = (value: string) => value.split("\n").map<JSONContent>((line) => ({
    type: "paragraph",
    ...(line ? { content: lineContent(line) } : {}),
  }));
  // `>` lines and code citations come back as quote blocks (docs/specs/thread-selection-quote.md#editing-a-message).
  const parts = hasQuotes ? splitQuotes(text, { citations: true }) : [{ type: "text" as const, value: text }];
  const blocks = parts.flatMap((part) => part.type === "quote" ? [{ type: "quoteBlock", attrs: { text: part.text } }] : paragraphs(part.value));
  return { type: "doc", content: blocks.length ? blocks : paragraphs("") };
}

/** A copied quote as the lines it stands for, where a field has no quotes. */
function quotesAsText({ content, openStart, openEnd }: Slice): Slice {
  const nodes = content.content.flatMap((node) => node.type.name !== "quoteBlock" ? [node] : quoteBlockMarkdown(node.attrs.text).split("\n").map((line) => node.type.schema.node("paragraph", null, line ? [node.type.schema.text(line)] : [])));
  return new Slice(Fragment.from(nodes), openStart, openEnd);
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

function getAnchor(editor: NonNullable<ReturnType<typeof useEditor>>, pos = editor.state.selection.from): SuggestionState["anchor"] {
  try {
    const coords = editor.view.coordsAtPos(pos);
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

  const isMention = suggestion.kind === "mention";
  const viewportPadding = 12;
  const { composer } = suggestion.anchor;
  const leftEdge = Math.max(viewportPadding, composer?.left ?? 0);
  const rightEdge = Math.min(window.innerWidth - viewportPadding, composer?.right ?? Infinity);
  const maxHeight = isMention ? 400 : 280;
  // h-8 rows + container padding; the empty state is a single short row.
  const estimatedHeight = Math.min(menuItemCount > 0 ? menuItemCount * 33 + 10 : 44, maxHeight);
  // The mention filters need the wider menu to fit in one row; a narrow composer scrolls them.
  const width = Math.min(isMention ? 600 : suggestion.kind === "variable" ? 280 : 520, rightEdge - leftEdge);
  const spaceAbove = suggestion.anchor.top - viewportPadding;
  const spaceBelow = window.innerHeight - suggestion.anchor.bottom - viewportPadding;
  // Above whenever it fits, so a short menu never drops over the composer toolbar. The mention menu takes the
  // space there is instead: on the side its rows fit, it would jump as a search or a filter changes them.
  const openUp = spaceAbove >= (isMention ? 280 : estimatedHeight) || spaceAbove > spaceBelow;

  return {
    left: Math.max(leftEdge, Math.min(suggestion.anchor.left - 12, rightEdge - width)),
    ...(openUp ? { bottom: window.innerHeight - suggestion.anchor.top + 6 } : { top: suggestion.anchor.bottom + 6 }),
    width,
    maxHeight: isMention ? Math.min(maxHeight, Math.max(openUp ? spaceAbove : spaceBelow, 160)) : maxHeight,
  };
}

/**
 * A filtered `@` token whose query has spaces, for names like "Maria Santos". At most four words, so a token left
 * in the draft stops searching. Paths rarely have spaces, and a file search would run on through the message.
 */
function matchSpacedMention(textBefore: string): RegExpExecArray | null {
  const match = /(?:^|\s)(@@?[^\s@\uFFFC]+(?: [^\s@\uFFFC]+){0,2} [^\s@\uFFFC]*)$/.exec(textBefore);
  const parsed = match && parseMentionQuery(match[1].slice(1));
  return parsed?.category && parsed.category.key !== "file" && !parsed.query.startsWith(" ") ? match : null;
}

function getSuggestionState(editor: NonNullable<ReturnType<typeof useEditor>>, variables: readonly EventVariable[]): SuggestionState | null {
  if (!editor.state.selection.empty) {
    return null;
  }

  const { $from } = editor.state.selection;
  if (!$from.parent.isTextblock) {
    return null;
  }

  const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, suggestionLeafText);

  // `${{` is GitHub's. Other text in braces matches nothing, so it opens no menu.
  const variableToken = variables.length > 0 ? /(?:^|[^${])(\{\{[^{}\n\uFFFC]{0,60})$/.exec(textBefore)?.[1] : undefined;
  if (variableToken && matchVariables(variables, variableToken.slice(2)).length > 0) {
    const { from } = editor.state.selection;
    return { kind: "variable", anchor: getAnchor(editor), query: variableToken.slice(2), range: { from: from - variableToken.length, to: from } };
  }

  const slashMatch = /(?:^|\s)(\/[a-z0-9:-]*)$/.exec(textBefore.toLowerCase());
  if (slashMatch) {
    const token = slashMatch[1];

    return {
      kind: "slash",
      anchor: getAnchor(editor),
      query: token.slice(1),
      range: {
        from: editor.state.selection.from - token.length,
        to: editor.state.selection.from,
      },
    };
  }

  const pullRequestMatch = /(?:^|\s)(#[^\s#\uFFFC]*)$/.exec(textBefore);
  if (pullRequestMatch) {
    const token = pullRequestMatch[1];
    return { kind: "pullRequest", anchor: getAnchor(editor), query: token.slice(1), range: { from: editor.state.selection.from - token.length, to: editor.state.selection.from } };
  }

  // Raw-case match: file paths are case-sensitive-ish; the CLI search
  // lowercases for matching, but the token keeps what the user typed.
  // Always detected; the mention menu decides whether anything shows. A second `@` configures the thread.
  const match = /(?:^|\s)(@@?[^\s@\uFFFC]*)$/.exec(textBefore) ?? matchSpacedMention(textBefore);
  if (match) {
    const token = match[1];
    const composer = editor.view.dom.closest('[data-slot="input-group"]')?.getBoundingClientRect();
    return {
      kind: "mention",
      // From the left of the `@`, so the filters stay under the pointer when one rewrites the token, and clear of the caret's line.
      anchor: { ...getAnchor(editor), left: getAnchor(editor, editor.state.selection.from - token.length).left, composer },
      query: token.slice(1),
      range: {
        from: editor.state.selection.from - token.length,
        to: editor.state.selection.from,
      },
    };
  }

  return null;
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
  label = "Message",
  enterKey = "submit",
  disabled = false,
  autoFocus = false,
  className,
  slashCommands = [],
  getPromptEditHref,
  fileMention = null,
  modelMentions = [],
  pullRequestMentions = null,
  artifactMentions = null,
  acceptsFiles = true,
  resourceMentions = null,
  skillMentions = null,
  threadSettings = null,
  mentionApiRef,
  onChange,
  onComposerDocumentChange,
  initialContent,
  seedKey,
  onEditorContentChange,
  onAutoSubmit,
}: PromptInputTiptapTextareaProps) {
  const controller = usePromptInputController();
  // A form field's text is not a message, and a `>` in it can be code.
  const hasQuotes = enterKey === "submit";
  const eventVariables = useEventVariables();
  const variablesRef = useRef<readonly EventVariable[]>([]);
  useLayoutEffect(() => { variablesRef.current = eventVariables?.variables ?? []; }, [eventVariables]);
  const attachments = usePromptInputAttachments();
  const attachmentsRef = useRef(attachments);
  useLayoutEffect(() => { attachmentsRef.current = attachments; }, [attachments]);
  const referenceFiles = useReferenceFiles();
  const referenceFilesRef = useRef(referenceFiles);
  useLayoutEffect(() => { referenceFilesRef.current = referenceFiles; }, [referenceFiles]);
  // A failed upload can't be sent, so `@` doesn't offer it.
  const failedUploads = new Set(pendingAttachments.filter((item) => item.status === "error").map((item) => item.filePartId));
  const pickableAttachments = attachments.files.filter((file) => !failedUploads.has(file.id));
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
  const mentionListId = `${editorId}-mentions`;
  const [activeIndex, setActiveIndex] = useState(0);
  const [isComposing, setIsComposing] = useState(false);
  const [autoSubmitRequest, setAutoSubmitRequest] = useState(0);
  const consumedAutoSubmitRequestRef = useRef(0);
  const suggestionRef = useRef<SuggestionState | null>(null);
  /** The `@` token whose menu stays closed while it grows. */
  const dismissedRef = useRef<SuggestionState | null>(null);
  const activeIndexRef = useRef(0);
  const editorRef = useRef<NonNullable<ReturnType<typeof useEditor>> | null>(null);
  const lastSyncedTextRef = useRef(controller.textInput.value);
  const slashCommandsRef = useRef(slashCommands);
  /** The provider's text the editor last answered to: only a change there is news. */
  const seenProviderTextRef = useRef(controller.textInput.value);
  const appliedSeedKeyRef = useRef(seedKey);
  /** What the editor mounted with, until its owner has heard about it. */
  const unreportedMountRef = useRef<"document" | "text" | null>(initialContent !== undefined && typeof initialContent !== "string" ? "document" : "text");

  // Each source searches only while the `@` token asks for its category, so `@m:` never waits for files.
  const mentionText = suggestion?.kind === "mention" ? suggestion.query : null;
  const { scope: resourceScope, queryFor } = mentionSearch(mentionText, threadSettings);
  const fileSearch = useFileMentionSearch(fileMention, queryFor("file"));
  const pullRequestQuery = suggestion?.kind === "pullRequest" ? suggestion.query : null;
  const setPullRequestQuery = pullRequestMentions?.setQuery;
  // The owner subscribes to open PRs only while a `#` query is active.
  useEffect(() => setPullRequestQuery?.(pullRequestQuery), [pullRequestQuery, setPullRequestQuery]);
  const pullRequestsRef = useRef(pullRequestMentions);
  useLayoutEffect(() => { pullRequestsRef.current = pullRequestMentions; }, [pullRequestMentions]);
  // Like `#`, the owners subscribe only while an `@` token searches their category. Before paint, so a scoped menu never flashes "none found".
  const setArtifactQuery = artifactMentions?.setQuery;
  const artifactQuery = queryFor("artifact");
  useLayoutEffect(() => setArtifactQuery?.(artifactQuery), [artifactQuery, setArtifactQuery]);
  const setResourceScope = resourceMentions?.setScope;
  useLayoutEffect(() => setResourceScope?.(resourceScope), [resourceScope, setResourceScope]);
  const mentionMenu = useMentionMenu({
    text: mentionText,
    listId: mentionListId,
    sources: {
      attachments: pickableAttachments,
      acceptsFiles,
      artifacts: artifactMentions,
      files: fileMention ? { isOnline: fileMention.isProfileOnline, isLoading: fileSearch.isLoading, paths: fileSearch.files } : null,
      models: modelMentions,
      resources: resourceMentions,
      skills: skillMentions,
      settings: threadSettings,
    },
    onInsert: (node) => {
      const range = suggestionRef.current?.range;
      if (range) editorRef.current?.chain().focus().deleteRange(range).insertContent([node, { type: "text", text: " " }]).run();
    },
    onReplaceToken: (token) => {
      const range = suggestionRef.current?.range;
      if (range) editorRef.current?.chain().focus().command(({ tr }) => { tr.insertText(token, range.from, range.to); return true; }).run();
    },
    onRemoveToken: () => {
      const range = suggestionRef.current?.range;
      if (range) editorRef.current?.chain().focus().deleteRange(range).run();
    },
  });
  // The editor's key handler and event listeners outlive a render.
  const mentionMenuRef = useRef(mentionMenu);
  useLayoutEffect(() => { mentionMenuRef.current = mentionMenu; });

  useEffect(() => {
    slashCommandsRef.current = slashCommands;
  }, [slashCommands]);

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

  const selectPullRequest = useCallback(({ owner, name, number }: PullRequestMention) => {
    const currentSuggestion = suggestionRef.current;
    if (!currentSuggestion) return;
    editorRef.current?.chain().focus().deleteRange(currentSuggestion.range).insertContent([
      { type: "pullRequestMention", attrs: { owner, name, number } },
      { type: "text", text: " " },
    ]).run();
  }, []);

  const selectVariable = useCallback(({ name }: EventVariable) => {
    const currentSuggestion = suggestionRef.current;
    if (!currentSuggestion) return;
    editorRef.current?.chain().focus().deleteRange(currentSuggestion.range).insertContent({ type: "eventVariable", attrs: { name } }).run();
  }, []);

  /** The token at the caret, none while a dismissed one grows: any deletion, or leaving it, ends that. */
  const readSuggestion = useCallback((currentEditor: NonNullable<ReturnType<typeof useEditor>>) => {
    const next = getSuggestionState(currentEditor, variablesRef.current);
    const { closedOn } = mentionMenuRef.current;
    // Escape dismisses a token, and so does a second word that found nothing: more words can't find more.
    const dismissed = dismissedRef.current ?? (closedOn?.includes(" ") && closedOn === suggestionRef.current?.query && closedOn !== next?.query ? suggestionRef.current : null);
    if (dismissed && next?.kind === "mention" && next.range.from === dismissed.range.from && next.query.startsWith(dismissed.query)) {
      dismissedRef.current = next;
      return null;
    }
    dismissedRef.current = null;
    return next;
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
      ResourceMentionNode,
      MentionLinkPaste,
      PullRequestMentionNode.configure({ projectId: pullRequestMentions?.projectId }),
      QuoteBlockNode,
      ...(eventVariables ? [EventVariableNode] : []),
    ],
    content: typeof initialContent === "object" ? keepUnreadableMentionsAsText(initialContent) : plainTextToDoc(initialContent ?? controller.textInput.value ?? "", referenceFiles, pullRequestMentions?.repos, slashCommands, hasQuotes),
    editorProps: {
      ...(hasQuotes ? {} : { transformPasted: quotesAsText }),
      handleDOMEvents: { drop: (_view, event) => (event.dataTransfer?.files.length ?? 0) > 0 },
      attributes: {
        class: editorClassName,
        "aria-label": label,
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
        // Matches are derived, not stored, so a catalog that resolves while the
        // menu is open is already reflected here.
        const slashItems =
          currentSuggestion?.kind === "slash"
            ? matchComposerSlashCommands(slashCommandsRef.current, currentSuggestion.query)
            : [];
        const pullRequestItems = currentSuggestion?.kind === "pullRequest" ? pullRequestsRef.current?.items ?? [] : [];
        const variableItems = currentSuggestion?.kind === "variable" ? matchVariables(variablesRef.current, currentSuggestion.query) : [];
        const menuLength = (currentSuggestion?.kind === "pullRequest" ? pullRequestItems : currentSuggestion?.kind === "variable" ? variableItems : slashItems).length;
        if (currentSuggestion?.kind === "mention" && mentionMenuRef.current.handleKeyDown(event, currentSuggestion.query)) return true;
        // Shift+Tab is the composer's mode shortcut (docs/specs/cli-thread-modes.md).
        if (currentSuggestion && menuLength > 0 && !(event.key === "Tab" && event.shiftKey)) {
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
              if (currentSuggestion.kind === "pullRequest") {
                selectPullRequest(pullRequestItems[activeIndexRef.current] ?? pullRequestItems[0]);
                return true;
              }
              if (currentSuggestion.kind === "variable") {
                selectVariable(variableItems[activeIndexRef.current] ?? variableItems[0]);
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
          if (enterKey === "none") {
            event.preventDefault();
            return true;
          }
          // Touch keyboards have no Shift+Enter, so Enter adds a line and the send button submits (OS-2152).
          if (enterKey === "line" || event.shiftKey || window.matchMedia?.("(pointer: coarse)").matches) {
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
      const nextSuggestion = readSuggestion(updatedEditor);
      const previous = suggestionRef.current;
      if (nextSuggestion?.query !== previous?.query || nextSuggestion?.range.from !== previous?.range.from) mentionMenuRef.current.reset();
      suggestionRef.current = nextSuggestion;
      setSuggestion(nextSuggestion);
      if (!nextSuggestion) {
        activeIndexRef.current = 0;
        setActiveIndex(0);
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
      insertVariable: () => {
        const currentEditor = editorRef.current;
        if (!currentEditor?.isEditable || suggestionRef.current?.kind === "variable") return;
        // An editor nobody has clicked in has its cursor at the start.
        const isUntouched = !currentEditor.isFocused && currentEditor.state.selection.from <= 1;
        currentEditor.chain().focus(isUntouched ? "end" : null).insertContent({ type: "text", text: "{{" }).run();
      },
      focus: () => editorRef.current?.commands.focus("end"),
    };
    return () => {
      mentionApiRef.current = null;
    };
  }, [mentionApiRef]);

  useEffect(() => {
    if (!editor) {
      return;
    }
    const reseeded = seedKey !== undefined && appliedSeedKeyRef.current !== seedKey;
    const mounted = unreportedMountRef.current;
    unreportedMountRef.current = null;
    if (reseeded) {
      appliedSeedKeyRef.current = seedKey;
      editor.commands.setContent(
        typeof initialContent === "object" ? keepUnreadableMentionsAsText(initialContent) : plainTextToDoc(initialContent ?? "", referenceFilesRef.current, pullRequestsRef.current?.repos, slashCommandsRef.current, hasQuotes),
        { emitUpdate: false }
      );
      // Not `focus` for both: it waits a frame, and could take the focus back.
      if (editor.view.hasFocus()) editor.commands.setTextSelection(editor.state.doc.content.size);
      else if (autoFocus && !disabled) editor.commands.focus("end");
      // An open menu points at the text that was replaced.
      mentionMenuRef.current.reset();
      dismissedRef.current = null;
      suggestionRef.current = null;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Replacing the editor's text, just above, can open a menu.
      setSuggestion(null);
    } else if (!mounted) {
      return;
    }

    const serialized = serializeComposerDocument(editor.getJSON());
    if (!reseeded && mounted === "text") {
      // Its links are pills already, so no edit will report them before a send.
      if (serialized.document.refs.length > 0) onComposerDocumentChange?.(serialized.document);
      return;
    }
    attachmentsRef.current.reserveNames?.(attachmentNames(editor.state.doc));
    lastSyncedTextRef.current = serialized.text;
    if (typeof controller.textInput.setInput === "function") {
      controller.textInput.setInput(serialized.text);
    }
    onChange?.(serialized.text);
    onComposerDocumentChange?.(serialized.document);
  }, [autoFocus, controller.textInput, disabled, editor, hasQuotes, initialContent, onChange, onComposerDocumentChange, seedKey]);

  // Same for command links: the catalog loads only once a composer needs it.
  useEffect(() => {
    editor?.commands.pillifySlashCommandLinks(commandRefs(slashCommands));
  }, [editor, slashCommands]);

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

    const providerText = controller.textInput.value;
    const isNews = providerText !== seenProviderTextRef.current;
    seenProviderTextRef.current = providerText;
    if (!isNews || providerText === lastSyncedTextRef.current) {
      return;
    }

    lastSyncedTextRef.current = providerText;
    editor.commands.setContent(plainTextToDoc(providerText || "", referenceFilesRef.current, pullRequestsRef.current?.repos, slashCommandsRef.current, hasQuotes), {
      emitUpdate: false,
    });
    onComposerDocumentChange?.(serializeComposerDocument(editor.getJSON()).document);
  }, [controller.textInput.value, editor, hasQuotes, onComposerDocumentChange]);

  useEffect(() => {
    if (!editor) {
      return;
    }

    const syncSuggestion = () => {
      const nextSuggestion = readSuggestion(editor);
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
  }, [editor, readSuggestion]);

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
  const pullRequestItems = suggestion?.kind === "pullRequest" ? pullRequestMentions?.items ?? [] : [];
  const variableItems = suggestion?.kind === "variable" ? matchVariables(eventVariables?.variables ?? [], suggestion.query) : [];
  const menuItemCount = suggestion?.kind === "pullRequest" ? pullRequestItems.length : suggestion?.kind === "variable" ? variableItems.length + 1 : slashItems.length;

  // Attached to the active row so keyboard navigation keeps it visible
  // inside the scrollable menu. Stable, so only a moved highlight scrolls: a
  // new ref each render snapped the menu back mid-wheel on every hover.
  const activeItemRef = useCallback((node: HTMLButtonElement | null) => {
    // Guarded: jsdom has no scrollIntoView.
    if (typeof node?.scrollIntoView === "function") {
      node.scrollIntoView({ block: "nearest" });
    }
  }, []);

  const suggestionPosition = getSuggestionPosition(suggestion, menuItemCount);

  // An empty catalog shows nothing rather than an empty menu: a composer with no
  // Prompts, Skills, or agent commands has nothing to suggest behind `/`.
  // `#` opens only once the project has an open PR in a connected repository.
  const isMenuOpen =
    suggestion !== null &&
    (suggestion.kind === "mention" ? mentionMenu.menu !== null : suggestion.kind === "pullRequest" ? pullRequestMentions?.isAvailable === true : suggestion.kind === "variable" ? variableItems.length > 0 : slashCommands.length > 0);
  // A dialog or popover around the composer closes on Escape from the document's capture phase, before the editor
  // sees the key. The window comes first, so an open menu takes it there.
  useEffect(() => {
    if (!isMenuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || !editorRef.current?.view.dom.contains(event.target as globalThis.Node)) return;
      event.preventDefault();
      event.stopPropagation();
      mentionMenuRef.current.reset();
      dismissedRef.current = suggestionRef.current?.kind === "mention" ? suggestionRef.current : null;
      suggestionRef.current = null;
      setSuggestion(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isMenuOpen]);
  // The focus stays in the editor, so it names the open list and the highlighted row, as the comment box does.
  const isMentionMenuOpen = mentionMenu.menu !== null;
  const activeMentionId = mentionMenu.activeId;
  useEffect(() => {
    if (!editor || !isMentionMenuOpen) return;
    const { dom } = editor.view;
    dom.setAttribute("aria-autocomplete", "list");
    dom.setAttribute("aria-controls", mentionListId);
    if (activeMentionId) dom.setAttribute("aria-activedescendant", activeMentionId);
    return () => {
      for (const name of ["aria-autocomplete", "aria-controls", "aria-activedescendant"]) dom.removeAttribute(name);
    };
  }, [activeMentionId, editor, isMentionMenuOpen, mentionListId]);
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
        className={cn(
          POPOVER_SURFACE_CLASS,
          "pointer-events-auto fixed z-[100]",
          // The mention menu scrolls its sections under its filters.
          suggestion.kind === "mention" ? "flex flex-col overflow-hidden" : "overflow-y-auto p-1"
        )}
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
        ) : suggestion.kind === "variable" ? (
          <EventVariableRows items={variableItems} activeIndex={activeIndex} activeItemRef={activeItemRef} onSelect={selectVariable} />
        ) : suggestion.kind === "mention" ? (
          mentionMenu.menu ? <MentionMenu {...mentionMenu} menu={mentionMenu.menu} id={mentionListId} /> : null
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
                      index === activeIndex ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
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
                        {item.scope === "skill" ? "Skill" : item.scope === "project" ? "Workspace" : "Organization"}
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
          "relative w-full [&_span[data-slash-command-kind=command]]:text-info [&_span[data-slash-command-kind=skill]]:text-violet-600 dark:[&_span[data-slash-command-kind=skill]]:text-violet-400 [&_span[data-slash-command]]:mx-0.5 [&_span[data-slash-command]]:inline-flex [&_span[data-slash-command]]:items-center [&_span[data-slash-command]]:align-baseline [&_span[data-slash-command]]:font-medium [&_span[data-file-mention]]:mx-0.5 [&_span[data-file-mention]]:inline-flex [&_span[data-file-mention]]:items-center [&_span[data-file-mention]]:align-baseline [&_span[data-file-mention]]:font-medium [&_span[data-file-mention]]:text-foreground",
          disabled && "pointer-events-none opacity-50"
        )}
        onCompositionEnd={() => setIsComposing(false)}
        onCompositionStart={() => setIsComposing(true)}
        onPasteCapture={handlePaste}
      >
        <EditorContent editor={editor} />
        {/* Always here: a screen reader reads changes to a region it already knows. */}
        <div role="status" className="sr-only">
          {mentionMenu.status}
        </div>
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
