import type { ChainedCommands, Editor, Range } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import {
  ArrowDown, ArrowUp, ClipboardPaste, Bold, Braces, Calendar, ListChecks, Clock, Code, Copy, Heading1, Heading2, Heading3, Heading4, Heading5,
  Heading6, Highlighter, ImagePlus, Italic, Link, List, ListOrdered, Minus, Network, Type, Quote, RemoveFormatting, Replace,
  Smile, Strikethrough, Table2, Trash2, Underline, type LucideIcon,
} from "lucide-react";
import { pasteMarkdown } from "./markdown-paste";

export type SlashItem = {
  title: string;
  icon: LucideIcon;
  hint?: string;
  suggested?: boolean;
  group: string;
  aliases?: string;
  run?: (chain: ChainedCommands) => ChainedCommands;
  submenu?: SlashItem[];
  toolbar?: "image" | "link";
  pasteMarkdown?: boolean;
};

const headings = [Heading1, Heading2, Heading3, Heading4, Heading5, Heading6];
function headingItems(levels: (1 | 2 | 3 | 4 | 5 | 6)[]) {
  return levels.map((level): SlashItem => ({
    title: `Heading ${level}`, icon: headings[level - 1], hint: "#".repeat(level), group: level > 4 ? "More blocks" : "Basic blocks",
    aliases: `h${level} ${"#".repeat(level)}`, run: c => c.clearNodes().setHeading({ level }),
  }));
}

const basic: SlashItem[] = [
  { title: "Text", icon: Type, group: "Basic blocks", aliases: "plain paragraph", run: c => c.clearNodes() },
  ...headingItems([1, 2, 3, 4]),
  { title: "Bulleted list", hint: "-", icon: List, group: "Basic blocks", aliases: "bullet ul", run: c => c.clearNodes().toggleBulletList() },
  { title: "Numbered list", hint: "1.", icon: ListOrdered, group: "Basic blocks", aliases: "num ol", run: c => c.clearNodes().toggleOrderedList() },
  { title: "To-do list", hint: "[]", icon: ListChecks, group: "Basic blocks", aliases: "todo check checklist task", run: c => c.clearNodes().toggleTaskList() },
  { title: "Quote", hint: '"', icon: Quote, group: "Basic blocks", aliases: "blockquote", run: c => c.clearNodes().setBlockquote() },
];

const more: SlashItem[] = [
  ...headingItems([5, 6]),
  { title: "Code block", hint: "```", icon: Braces, group: "More blocks", aliases: "code", run: c => c.clearNodes().setCodeBlock() },
  { title: "Mermaid diagram", icon: Network, group: "More blocks", run: c => c.clearNodes().setCodeBlock({ language: "mermaid" }) },
];

const emojis = ["👍", "👎", "✅", "❌", "⚠️", "💡", "🎉", "🚀", "👀", "❤️", "🔥", "🙌", "😀", "😂", "🤔", "🙏", "📌", "🐛", "📝", "⭐"];
const inline: SlashItem[] = [
  { title: "Link", icon: Link, group: "Insert", toolbar: "link" },
  { title: "Emoji", icon: Smile, group: "Insert", submenu: emojis.map(title => ({
    title, icon: Smile, group: "Emoji", run: c => c.insertContent(title),
  })) },
  { title: "Date", icon: Calendar, group: "Insert", run: c => c.insertContent(new Date().toLocaleDateString()) },
  { title: "Time", icon: Clock, group: "Insert", run: c => c.insertContent(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })) },
  { title: "Bold", icon: Bold, group: "Formatting", run: c => c.toggleBold() },
  { title: "Italic", icon: Italic, group: "Formatting", run: c => c.toggleItalic() },
  { title: "Underline", icon: Underline, group: "Formatting", run: c => c.toggleUnderline() },
  { title: "Strikethrough", icon: Strikethrough, group: "Formatting", aliases: "strike", run: c => c.toggleStrike() },
  { title: "Highlight", icon: Highlighter, group: "Formatting", run: c => c.toggleHighlight() },
  { title: "Inline code", icon: Code, group: "Formatting", run: c => c.toggleCode() },
  { title: "Clear formatting", icon: RemoveFormatting, group: "Formatting", run: c => c.command(({ tr }) => {
    tr.setStoredMarks([]);
    return true;
  }) },
];

function moveBlock(direction: -1 | 1) {
  return (chain: ChainedCommands) => chain.command(({ tr }) => {
    const { $from } = tr.selection;
    const start = $from.before();
    const end = $from.after();
    const neighbor = direction < 0 ? tr.doc.resolve(start).nodeBefore : tr.doc.resolve(end).nodeAfter;
    if (!neighbor) return false;
    const target = start + direction * neighbor.nodeSize;
    tr.delete(start, end).insert(target, $from.parent);
    tr.setSelection(TextSelection.create(tr.doc, target + 1 + $from.parentOffset));
    return true;
  });
}

const actions: SlashItem[] = [
  { title: "Duplicate", icon: Copy, group: "Actions", run: c => c.command(({ tr }) => {
    const { $from } = tr.selection;
    const pos = $from.after();
    tr.insert(pos, $from.parent);
    tr.setSelection(TextSelection.create(tr.doc, pos + 1 + $from.parentOffset));
    return true;
  }) },
  { title: "Delete", icon: Trash2, group: "Actions", run: c => c.command(({ tr }) => {
    const { $from } = tr.selection;
    tr.delete($from.before(), $from.after());
    return true;
  }) },
];
const up: SlashItem = { title: "Move up", icon: ArrowUp, group: "Actions", run: moveBlock(-1) };
const down: SlashItem = { title: "Move down", icon: ArrowDown, group: "Actions", run: moveBlock(1) };
const blockMenu: SlashItem[] = [
  ...basic,
  { title: "Table", icon: Table2, group: "Basic blocks", run: c => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }) },
  { title: "Divider", hint: "---", icon: Minus, group: "Basic blocks", aliases: "div hr line", run: c => c.setHorizontalRule() },
  ...more,
  { title: "Image", icon: ImagePlus, group: "Insert", toolbar: "image" },
  { title: "Paste as Markdown", aliases: "paste markdown", icon: ClipboardPaste, group: "Insert", pasteMarkdown: true },
  ...inline,
  { title: "Turn into", icon: Replace, group: "Actions", submenu: [...basic, ...more] },
];

const suggested = ["Heading 1", "To-do list", "Table", "Code block"].flatMap(title => {
  const item = blockMenu.find(candidate => candidate.title === title);
  return item ? [{ ...item, suggested: true }] : [];
});

export function slashItems(editor: Editor, query: string) {
  const { $from } = editor.state.selection;
  const inTable = editor.isActive("table");
  const items = inTable ? [...inline] : [...blockMenu];
  if ($from.depth === 1) {
    items.push(...actions);
    if ($from.before() > 0) items.push(up);
    if ($from.after() < $from.doc.content.size) items.push(down);
  }
  if (!query) return inTable ? items : [...suggested, ...items];
  const term = query.toLowerCase();
  const matches = (item: SlashItem) => [item.title.toLowerCase().replaceAll(" ", ""), ...(item.aliases?.split(" ") ?? [])];
  return items.filter(item => matches(item).some(word => word.includes(term)))
    .sort((a, b) => Number(matches(b).includes(term)) - Number(matches(a).includes(term)));
}

export function applySlashItem(editor: Editor, range: Range, item: SlashItem) {
  if (!editor.isEditable || editor.isDestroyed) return;
  if (item.pasteMarkdown) return void pasteMarkdown(editor, range);
  const { $from } = editor.state.selection;
  const trim = (item.group === "Basic blocks" || item.group === "More blocks" || item.group === "Actions") && range.to === $from.end()
    && range.from > $from.start() && editor.state.doc.textBetween(range.from - 1, range.from) === " ";
  const chain = editor.chain().deleteRange({ from: trim ? range.from - 1 : range.from, to: range.to });
  (item.run?.(chain) ?? chain).run();
  if (item.toolbar) {
    editor.view.dom.closest(".tiptap-theme")?.querySelector<HTMLButtonElement>(`[data-editor-${item.toolbar}]`)?.click();
  }
}
