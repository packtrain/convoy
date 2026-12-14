import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { BundledLanguage, BundledTheme, HighlighterGeneric } from "shiki";
import { codeBlockLanguages } from "@/lib/editor/code-block-languages";
import { readDiffThemePreset, resolveMarkdownCodeThemes, subscribeToDiffThemePreset } from "@/lib/threads/diff-theme-prefs";

type Highlighter = HighlighterGeneric<BundledLanguage, BundledTheme>;
type Highlight = { themes: string; ranges: Array<[from: number, to: number, style: string]> };

// The picker's languages; every key is a Shiki language id or alias.
const HIGHLIGHTED = new Set<string>(Object.keys(codeBlockLanguages).filter((language) => language !== "txt" && language !== "mermaid"));
// `decorated`: the doc the highlight was built for; unchanged code blocks keep their mapped decorations.
// `dropped`: mapping lost a highlight since then (a deleted block that undo can bring back as the same node).
type HighlightState = { decorations: DecorationSet; decorated: ProseMirrorNode; dropped: boolean };
const key = new PluginKey<HighlightState>("artifactCodeHighlight");
// ponytail: Shiki takes ~5 ms per 1,000 characters on the main thread; past this a block stays plain. A worker would lift it.
const MAX_HIGHLIGHTED_CHARS = 20_000;
// Typing maps the current highlight; blocks re-tokenize once typing pauses this long.
const REHIGHLIGHT_DELAY_MS = 150;

let highlighter: Highlighter | undefined;
let created: Promise<Highlighter> | undefined;
// A theme that failed to load stays here, so it is never retried.
const requestedThemes = new Set<string>();
const onReady = new Set<() => void>();
// Nodes are immutable, so an unchanged block keeps its tokens across transactions.
const highlights = new WeakMap<ProseMirrorNode, Highlight>();

/** The highlighter once it has both themes; until then starts loading them (Shiki and the grammars load lazily). */
function readyHighlighter(themes: readonly string[]): Highlighter | undefined {
  const missing = themes.filter((theme) => !highlighter?.getLoadedThemes().includes(theme));
  if (missing.length === 0) return highlighter;
  for (const theme of missing) {
    if (requestedThemes.has(theme)) continue;
    requestedThemes.add(theme);
    created ??= import("shiki").then(({ createHighlighter }) => createHighlighter({ themes: [], langs: [...HIGHLIGHTED] as BundledLanguage[] }));
    void created
      .then(async (loaded) => {
        await loaded.loadTheme(theme as BundledTheme);
        highlighter = loaded;
        onReady.forEach((refresh) => refresh());
      })
      .catch((error: unknown) => console.warn("[artifacts] Code highlighting unavailable.", error));
  }
  return undefined;
}

function highlightBlock(node: ProseMirrorNode, themes: readonly [string, string]): Highlight | undefined {
  const themeKey = themes.join();
  const cached = highlights.get(node);
  if (cached?.themes === themeKey) return cached;
  const ready = readyHighlighter(themes);
  if (!ready) return undefined;
  const { tokens } = ready.codeToTokens(node.textContent, {
    lang: node.attrs.language as BundledLanguage,
    themes: { light: themes[0], dark: themes[1] },
  });
  const ranges = tokens.flat().flatMap((token): Highlight["ranges"] => {
    const style = Object.entries(token.htmlStyle ?? {}).map(([property, value]) => `${property}:${value}`).join(";");
    return style ? [[token.offset, token.offset + token.content.length, style]] : [];
  });
  const highlight = { themes: themeKey, ranges };
  highlights.set(node, highlight);
  return highlight;
}

/** Every code block in document order, the same walk `decorate` does. */
function codeBlocks(doc: ProseMirrorNode): ProseMirrorNode[] {
  const blocks: ProseMirrorNode[] = [];
  doc.descendants((node) => {
    if (node.type.name !== "codeBlock") return !node.isTextblock;
    blocks.push(node);
    return false;
  });
  return blocks;
}

function decorate(doc: ProseMirrorNode): DecorationSet {
  const themes = resolveMarkdownCodeThemes(readDiffThemePreset());
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== "codeBlock") return !node.isTextblock;
    if (!HIGHLIGHTED.has(node.attrs.language as string) || !node.textContent || node.textContent.length > MAX_HIGHLIGHTED_CHARS) return false;
    for (const [from, to, style] of highlightBlock(node, themes)?.ranges ?? []) {
      decorations.push(Decoration.inline(pos + 1 + from, pos + 1 + to, { style }));
    }
    return false;
  });
  return DecorationSet.create(doc, decorations);
}

/** Syntax highlighting for the picker's languages, in the user's code theme (docs/specs/task-artifacts.md#code-blocks). */
export function codeHighlightPlugin() {
  return new Plugin<HighlightState>({
    key,
    state: {
      init: (_, state) => ({ decorations: decorate(state.doc), decorated: state.doc, dropped: false }),
      apply: (tr, current) => {
        if (tr.getMeta(key)) return { decorations: decorate(tr.doc), decorated: tr.doc, dropped: false };
        if (!tr.docChanged) return current;
        let dropped = current.dropped;
        const decorations = current.decorations.map(tr.mapping, tr.doc, { onRemove: () => (dropped = true) });
        return { ...current, decorations, dropped };
      },
    },
    props: { decorations: (state) => key.getState(state)?.decorations },
    view(view) {
      const refresh = () => view.dispatch(view.state.tr.setMeta(key, true).setMeta("addToHistory", false));
      const refreshIfStale = () => {
        const state = key.getState(view.state);
        if (!state || state.dropped) return refresh();
        const before = codeBlocks(state.decorated);
        const after = codeBlocks(view.state.doc);
        if (before.length !== after.length || before.some((block, index) => block !== after[index])) refresh();
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      // A plugin registered later recreates this view, which cancels a pending check; a new view picks it up.
      if (key.getState(view.state)?.decorated !== view.state.doc) timer = setTimeout(refreshIfStale, REHIGHLIGHT_DELAY_MS);
      onReady.add(refresh);
      const unsubscribe = subscribeToDiffThemePreset(refresh);
      return {
        update(_, previous) {
          if (view.state.doc === previous.doc) return;
          clearTimeout(timer);
          timer = setTimeout(refreshIfStale, REHIGHLIGHT_DELAY_MS);
        },
        destroy() {
          clearTimeout(timer);
          onReady.delete(refresh);
          unsubscribe();
        },
      };
    },
  });
}
