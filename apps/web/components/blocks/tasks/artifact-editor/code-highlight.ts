import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { BundledLanguage, BundledTheme, HighlighterGeneric } from "shiki";
import { codeBlockLanguages } from "@/components/mdx-editor/lib/code-block-languages";
import { readDiffThemePreset, resolveMarkdownCodeThemes, subscribeToDiffThemePreset } from "@/lib/threads/diff-theme-prefs";

type Highlighter = HighlighterGeneric<BundledLanguage, BundledTheme>;
type Highlight = { themes: string; ranges: Array<[from: number, to: number, style: string]> };

// The picker's languages; every key is a Shiki language id or alias.
const HIGHLIGHTED = new Set<string>(Object.keys(codeBlockLanguages).filter((language) => language !== "txt" && language !== "mermaid"));
const key = new PluginKey<DecorationSet>("artifactCodeHighlight");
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
  return new Plugin<DecorationSet>({
    key,
    state: {
      init: (_, state) => decorate(state.doc),
      apply: (tr, decorations) => (tr.getMeta(key) ? decorate(tr.doc) : tr.docChanged ? decorations.map(tr.mapping, tr.doc) : decorations),
    },
    props: { decorations: (state) => key.getState(state) },
    view(view) {
      const refresh = () => view.dispatch(view.state.tr.setMeta(key, true).setMeta("addToHistory", false));
      let timer: ReturnType<typeof setTimeout> | undefined;
      onReady.add(refresh);
      const unsubscribe = subscribeToDiffThemePreset(refresh);
      return {
        update(_, previous) {
          if (view.state.doc === previous.doc) return;
          clearTimeout(timer);
          timer = setTimeout(refresh, REHIGHLIGHT_DELAY_MS);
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
