"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ArrowLeft, MessageSquareQuote, Terminal, X } from "lucide-react";
import { Extension, Node, mergeAttributes, type JSONContent } from "@tiptap/core";
import { Placeholder } from "@tiptap/extension-placeholder";
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, type ReactNodeViewProps } from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import { PromptInput, PromptInputFooter, PromptInputSubmit, PromptInputTools } from "@/components/ai-elements/prompt-input";
import { CollapsibleToolPart } from "@/components/blocks/thread/message-parts/components/collapsible-tool-part";
import { ToolSurface } from "@/components/blocks/thread/message-parts/components/tool-surface";
import { PlanPart } from "@/components/blocks/thread/message-parts/plan-part";
import { Kbd } from "@/components/ui/kbd";
import { AppLink, routeTarget } from "@/lib/navigation";

const ASSISTANT_TEXT = `I read the composer and the message list. Selection today is plain browser selection: nothing listens for it, so copying a plan line into the composer means **⌘C, ⌘V, and retyping the \`>\`**.

Two places need to change:

- the transcript, which offers *Add to chat* for a selection
- the composer, which holds the quote until the message is sent`;

const PLAN_TEXT = `## Quote selected thread text

1. Listen for \`selectionchange\` inside the message list and show a floating **Add to chat** button.
2. \`⌘L\` does the same while the selection is in the thread.
3. The quote lands in the composer as a block at the cursor.

| Step | Owner | Size |
|---|---|---|
| Selection popover | web | small |
| Composer quote block | web | medium |
| Spec | docs | small |

\`\`\`ts
const markdown = rangeToMarkdown(selection.getRangeAt(0));
\`\`\``;

const TOOL_OUTPUT = `$ pnpm web:test:once thread-composer
 ✓ thread-composer.test.tsx (42 tests) 1.8s
 ✗ prompt-input-tiptap-textarea.test.tsx > keeps the quote on Escape
   Expected 1 quote block, received 0`;

/** The selection inside the transcript, or null when it is empty or elsewhere. */
function readSelection(root: HTMLElement | null) {
  const selection = window.getSelection();
  if (!root || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  // ponytail: plain text; the real build converts the range's DOM back to Markdown (tables, code, lists).
  const text = selection.toString().trim();
  if (!text) return null;
  return { text, rect: range.getBoundingClientRect() };
}

function QuoteBlockView({ node, deleteNode, selected }: ReactNodeViewProps) {
  return (
    <NodeViewWrapper data-drag-handle="" className="my-1.5">
      <div
        contentEditable={false}
        className={`group/quote flex gap-2 border-l-2 border-border py-0.5 pr-1.5 pl-2.5 ${selected ? "ring-2 ring-ring" : ""}`}
      >
        <div className="line-clamp-3 min-w-0 flex-1 whitespace-pre-wrap text-xs leading-5 text-muted-foreground">{node.attrs.text}</div>
        <button
          type="button"
          aria-label="Remove quote"
          onClick={deleteNode}
          className="self-start rounded p-0.5 text-muted-foreground opacity-0 group-hover/quote:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100"
        >
          <X className="size-3.5" />
        </button>
      </div>
    </NodeViewWrapper>
  );
}

/** An atom block: the quote can be moved and deleted as a whole, never edited in place. */
const QuoteBlock = Node.create({
  name: "quoteBlock",
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes: () => ({ text: { default: "" } }),
  parseHTML: () => [{ tag: "div[data-quote-block]" }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-quote-block": "" })],
  addNodeView: () => ReactNodeViewRenderer(QuoteBlockView),
});

const blockquote = (text: string) => text.split("\n").map((line) => `> ${line}`).join("\n");

/** Paragraphs join with "\n" like the real composer; a quote gets blank lines so the next line isn't pulled into it. */
function serialize(doc: JSONContent) {
  const blocks = (doc.content ?? []).map((block) =>
    block.type === "quoteBlock"
      ? { quote: true, text: blockquote(String(block.attrs?.text ?? "")) }
      : { quote: false, text: (block.content ?? []).map((n) => (n.type === "hardBreak" ? "\n" : (n.text ?? ""))).join("") }
  );
  return blocks
    .map((b, i) => (i === 0 ? "" : b.quote || blocks[i - 1].quote ? "\n\n" : "\n") + b.text)
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function Transcript({ sent, rootRef }: { sent: string[]; rootRef: RefObject<HTMLDivElement | null> }) {
  return (
    <div ref={rootRef} className="space-y-4">
      <Message from="user">
        <MessageContent>Plan how a user quotes part of a plan into their next message.</MessageContent>
      </Message>
      <div>
        <MessageResponse>{ASSISTANT_TEXT}</MessageResponse>
      </div>
      <div>
        <PlanPart payload={{ id: "plan-fixture", text: PLAN_TEXT }} />
      </div>
      <div>
        <CollapsibleToolPart
          icon={Terminal}
          title="pnpm web:test:once thread-composer"
          defaultOpen
          renderChildren={() => (
            <ToolSurface>
              <pre className="overflow-x-auto font-mono text-xs text-foreground">
                <code>{TOOL_OUTPUT}</code>
              </pre>
            </ToolSurface>
          )}
        />
      </div>
      {sent.map((markdown, i) => (
        <Message key={i} from="user">
          <MessageContent>
            <MessageResponse className="[&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground">{markdown}</MessageResponse>
          </MessageContent>
        </Message>
      ))}
    </div>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="max-w-2xl text-sm leading-6 text-muted-foreground">{children}</p>;
}

export default function ThreadQuotePlaygroundPage() {
  const [markdown, setMarkdown] = useState("");
  const [sent, setSent] = useState<string[]>([]);
  const [popover, setPopover] = useState<{ top: number; left: number } | null>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const submitRef = useRef<() => void>(() => {});

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({ blockquote: false, bulletList: false, codeBlock: false, heading: false, horizontalRule: false, listItem: false, orderedList: false }),
      Placeholder.configure({ placeholder: "Select text above, then ⌘L" }),
      QuoteBlock,
      Extension.create({
        name: "submitOnEnter",
        addKeyboardShortcuts: () => ({ Enter: () => (submitRef.current(), true) }),
      }),
    ],
    editorProps: {
      attributes: {
        class:
          "min-h-16 max-h-72 w-full overflow-y-auto px-4 py-4 text-sm leading-6 text-foreground outline-none [&_p]:!mt-0 [&_p]:!text-sm [&_p]:!leading-6 [&>p.is-editor-empty:first-child::before]:pointer-events-none [&>p.is-editor-empty:first-child::before]:float-left [&>p.is-editor-empty:first-child::before]:h-0 [&>p.is-editor-empty:first-child::before]:!text-muted-foreground [&>p.is-editor-empty:first-child::before]:content-[attr(data-placeholder)]",
        "aria-label": "Message",
      },
    },
    onUpdate: ({ editor: e }) => setMarkdown(serialize(e.getJSON())),
  });

  useEffect(() => {
    submitRef.current = () => {
      const text = editor ? serialize(editor.getJSON()) : "";
      if (!editor || !text) return;
      setSent((s) => [...s, text]);
      editor.commands.clearContent(true);
    };
  }, [editor]);

  const addSelection = useCallback(() => {
    const picked = readSelection(transcriptRef.current);
    if (!picked || !editor) return false;
    window.getSelection()?.removeAllRanges();
    setPopover(null);
    // The editor keeps its last cursor while blurred, so the quote lands where the user left off.
    editor
      .chain()
      .focus()
      .insertContent([
        { type: "quoteBlock", attrs: { text: picked.text } },
        { type: "paragraph" },
      ])
      .run();
    return true;
  }, [editor]);

  useEffect(() => {
    const onSelectionChange = () => {
      const picked = readSelection(transcriptRef.current);
      setPopover(picked ? { top: picked.rect.top - 36, left: picked.rect.left + picked.rect.width / 2 } : null);
    };
    // ⌘L is taken only while the selection is in the thread; otherwise the browser keeps it.
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "l" && addSelection()) e.preventDefault();
    };
    const hide = () => setPopover(null);
    document.addEventListener("selectionchange", onSelectionChange);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", hide, true);
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", hide, true);
    };
  }, [addSelection]);

  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-4xl space-y-6 px-4 py-8 sm:px-8 sm:py-12">
        <header className="space-y-4">
          <AppLink href={routeTarget("/playground")} className="inline-flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground">
            <ArrowLeft aria-hidden="true" className="size-3.5" /> Playground
          </AppLink>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold">Quote thread text into the composer</h1>
            <span className="rounded-md border border-border px-2 py-1 text-xs text-muted-foreground">OS-2874</span>
          </div>
          <Note>
            Select any text in the transcript: assistant prose, the plan card, or tool output. Click <b>Add to chat</b> or press <Kbd>⌘L</Kbd>.
            The quote lands as a block at the composer&apos;s cursor, and you keep typing under it. Quote again and the next block goes wherever
            the cursor is now, so quotes and comments interleave in one message.
          </Note>
          <Note>
            A quote block can&apos;t be edited in place. Hover shows × to remove it, Backspace on the line below selects it, and it can be
            dragged. It&apos;s sent as a Markdown <code>&gt;</code> blockquote, so the CLI and agents read it without changes.
          </Note>
        </header>

        <section className="overflow-hidden rounded-xl border border-border bg-card/40">
          <div className="max-h-[60vh] overflow-y-auto p-4">
            <Transcript sent={sent} rootRef={transcriptRef} />
          </div>
          <div className="border-t border-border p-4">
            <PromptInput as="div" className="[&>[data-slot=input-group]]:bg-thread-composer-input [&>[data-slot=input-group]]:edge-quiet" onSubmit={() => submitRef.current()}>
              <div className="w-full">
                <EditorContent editor={editor} />
              </div>
              <PromptInputFooter>
                <PromptInputTools />
                <PromptInputSubmit type="button" disabled={!markdown} onClick={() => submitRef.current()} />
              </PromptInputFooter>
            </PromptInput>
          </div>
        </section>

        <section className="space-y-2">
          <h2 className="text-sm font-medium">Sent as</h2>
          <pre className="min-h-16 overflow-x-auto rounded-lg border border-border bg-muted/30 p-3 font-mono text-xs text-muted-foreground">
            <code>{markdown || "(empty)"}</code>
          </pre>
        </section>
      </div>

      {popover ? (
        <button
          type="button"
          // mousedown would collapse the selection before the click lands.
          onMouseDown={(e) => e.preventDefault()}
          onClick={addSelection}
          style={{ top: popover.top, left: popover.left }}
          className="fixed z-50 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md hover:bg-muted"
        >
          <MessageSquareQuote aria-hidden="true" className="size-3.5" />
          Add to chat
          <Kbd>⌘L</Kbd>
        </button>
      ) : null}
    </main>
  );
}
