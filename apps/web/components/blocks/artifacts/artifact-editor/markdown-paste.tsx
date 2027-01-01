import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { Editor, Range } from "@tiptap/core";
import { Fragment, Slice } from "@tiptap/pm/model";
import { closeHistory } from "@tiptap/pm/history";
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import { autoUpdate, flip, offset, shift, useFloating } from "@floating-ui/react";
import { ClipboardPaste, X } from "lucide-react";
import { ChevronDownIcon } from "@/components/tiptap-icons/chevron-down-icon";
import { Button } from "@/components/tiptap-ui-primitive/button";
import { Button as ActionButton } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { artifactContentCodec } from "@/convex/lib/contracts/taskDescription";
import { ARTIFACT_PASTE_MARKDOWN_SHORTCUT, formatHotkeyForPlatformLabel } from "@/lib/browser/hotkeys";
import { toast } from "@/lib/toast";

function selectedText(editor: Editor, { from, to }: Range) {
  return editor.state.doc.textBetween(from, to, "\n", node => node.type.name === "hardBreak" ? "\n" : "");
}

function format(editor: Editor, range: Range, text: string) {
  if (editor.isDestroyed || !editor.isEditable || !text.trim()) return;
  const { schema, tr } = editor.state;
  const parsed = schema.nodeFromJSON(artifactContentCodec().parse(text));
  const inline = parsed.childCount === 1 && parsed.firstChild?.type === schema.nodes.paragraph;
  tr.setSelection(TextSelection.between(tr.doc.resolve(range.from), tr.doc.resolve(range.to)));
  closeHistory(tr).replaceSelection(inline ? parsed.slice(1, parsed.content.size - 1) : parsed.slice(0, parsed.content.size));
  editor.view.dispatch(tr.scrollIntoView());
  editor.view.focus();
}

export async function pasteMarkdown(editor: Editor, target?: Range | "plain") {
  const { doc, selection } = editor.state;
  try {
    const text = await navigator.clipboard.readText();
    if (editor.isDestroyed || !editor.isEditable) return;
    if (editor.state.doc !== doc || !editor.state.selection.eq(selection)) {
      toast.error("The document or selection changed. Paste again.");
      return;
    }
    if (!text.trim()) return void toast.error("The clipboard has no text.");
    if (target === "plain") {
      const { schema, tr } = editor.state;
      const lines = text.split(/\r\n?|\n/).map(line => schema.nodes.paragraph.create(null, line ? schema.text(line) : null));
      const slice = Slice.maxOpen(Fragment.fromArray(lines));
      editor.view.dispatch(closeHistory(tr).replaceSelection(slice).scrollIntoView());
      editor.view.focus();
    } else format(editor, target ?? selection, text);
  } catch {
    toast.error("Couldn't paste. Paste normally, then select the text and choose Format as Markdown.");
  }
}

type Prompt = Range & { text: string; barHost?: Element };

export function MarkdownPaste({ editor }: { editor: Editor }) {
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [open, setOpen] = useState(false);
  const { refs: { setPositionReference, setFloating, floating }, floatingStyles } = useFloating({
    strategy: "fixed", placement: "bottom-start", whileElementsMounted: autoUpdate,
    middleware: [offset(6), flip(), shift({ padding: 8 })],
  });
  useEffect(() => {
    const dom = editor.view.dom;
    let clipboard = "";
    const capture = (event: ClipboardEvent) => {
      clipboard = event.clipboardData?.getData("text/plain") ?? "";
      queueMicrotask(() => { clipboard = ""; });
    };
    const dismiss = () => setPrompt(null);
    const barHost = dom.closest(".tiptap-theme");
    const transaction = ({ transaction: tr, appendedTransactions }: { transaction: Transaction; appendedTransactions: Transaction[] }) => {
      if (tr.docChanged || tr.selectionSet) dismiss();
      if (!barHost || !tr.getMeta("paste") || !tr.docChanged || editor.isActive("codeBlock")) return;
      tr.mapping.maps[0]?.forEach((_a, _b, from, to) => {
        const text = clipboard || tr.doc.textBetween(from, to, "\n");
        for (const step of appendedTransactions) {
          from = step.mapping.map(from, -1);
          to = step.mapping.map(to, 1);
        }
        if (/^#{1,6} |\*\*.+?\*\*|\[.+?\]\(.+?\)|^```|^[-*+] .+\n[-*+] /m.test(text)) setPrompt({ from, to, text, barHost });
      });
    };
    const context = (event: MouseEvent) => {
      const selection = editor.state.selection;
      if (event.shiftKey || selection.empty || !(selection instanceof TextSelection)) return;
      const text = selectedText(editor, selection);
      if (!text.trim()) return;
      event.preventDefault();
      const point = new DOMRect(event.clientX, event.clientY);
      setPositionReference({ contextElement: dom, getBoundingClientRect: () => point });
      setPrompt({ from: selection.from, to: selection.to, text });
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" || !prompt?.barHost) dismiss();
      if ((event.metaKey || event.ctrlKey) && event.altKey && !event.shiftKey && event.code === "KeyV") {
        event.preventDefault();
        void pasteMarkdown(editor);
      }
    };
    const outside = (event: PointerEvent) => {
      if (prompt?.barHost) return;
      if (!floating.current?.contains(event.target as Node)) dismiss();
    };
    editor.on("transaction", transaction);
    dom.addEventListener("paste", capture, true);
    dom.addEventListener("contextmenu", context);
    dom.addEventListener("keydown", key, true);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      editor.off("transaction", transaction);
      dom.removeEventListener("paste", capture, true);
      dom.removeEventListener("contextmenu", context);
      dom.removeEventListener("keydown", key, true);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [editor, floating, setPositionReference, prompt]);

  return <>
    <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger asChild>
        <Button type="button" data-style="ghost" data-active-state={open ? "on" : "off"} aria-label="Paste options" tooltip="Paste options">
          <ClipboardPaste className="tiptap-button-icon" />
          <ChevronDownIcon className="tiptap-button-dropdown-small" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-64" align="start" onCloseAutoFocus={event => event.preventDefault()}>
        <DropdownMenuItem onSelect={() => void pasteMarkdown(editor, "plain")}>Paste as plain text</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void pasteMarkdown(editor)}>
          Paste as Markdown <DropdownMenuShortcut>{formatHotkeyForPlatformLabel(ARTIFACT_PASTE_MARKDOWN_SHORTCUT)}</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={editor.state.selection.empty} onSelect={() => format(editor, editor.state.selection, selectedText(editor, editor.state.selection))}>
          Format selection as Markdown
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    {prompt?.barHost ? createPortal(
      <div
        role="group"
        aria-label="Markdown detected"
        className="sticky bottom-6 z-10 mt-auto mb-6 flex max-w-full shrink-0 items-center gap-1 self-center rounded-full border border-border bg-background px-4 py-2 shadow-lg motion-safe:animate-in motion-safe:slide-in-from-bottom-2"
        onMouseDown={event => event.preventDefault()}
      >
        <span className="truncate pr-2 text-sm font-medium text-foreground">Markdown detected</span>
        <div className="mx-1 h-5 w-px bg-border" />
        <ActionButton type="button" aria-label="Format as Markdown" className="h-8 rounded-full" onClick={() => format(editor, prompt, prompt.text)}>
          Format
        </ActionButton>
        <ActionButton type="button" variant="ghost" size="sm" aria-label="Dismiss" className="size-8 rounded-full p-0 hover:bg-muted" onClick={() => setPrompt(null)}>
          <X className="size-4 text-muted-foreground" />
        </ActionButton>
      </div>, prompt.barHost
    ) : prompt && createPortal(
      <div ref={setFloating} style={floatingStyles} className="z-50 flex items-center rounded-md border bg-popover p-1 text-sm text-popover-foreground shadow-md" onMouseDown={event => event.preventDefault()}>
        <button type="button" className="rounded px-2 py-1 hover:bg-accent" onClick={() => format(editor, prompt, prompt.text)}>Format as Markdown</button>
      </div>, document.body)}
  </>;
}
