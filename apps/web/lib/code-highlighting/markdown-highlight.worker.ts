import { createHighlighter, type BundledLanguage, type BundledTheme, type Highlighter, type TokensResult } from "shiki";

export type HighlightRequest = {
  id: number;
  code: string;
  language: BundledLanguage;
  themes: [BundledTheme, BundledTheme];
};
export type HighlightResponse = { id: number; result?: TokensResult };

/** One highlighter per language and theme pair, as in `@streamdown/code`, so the tokens are the same. */
const highlighters = new Map<string, Promise<Highlighter>>();

function getHighlighter({ language, themes }: HighlightRequest) {
  const key = [language, ...themes].join(" ");
  let highlighter = highlighters.get(key);
  if (!highlighter) {
    highlighter = createHighlighter({ themes, langs: [language] });
    highlighters.set(key, highlighter);
  }
  return highlighter;
}

async function highlight(request: HighlightRequest): Promise<HighlightResponse> {
  const { id, code, language, themes } = request;
  try {
    const highlighter = await getHighlighter(request);
    const { tokens, fg, bg, themeName, rootStyle } = highlighter.codeToTokens(code, {
      lang: highlighter.getLoadedLanguages().includes(language) ? language : "text",
      themes: { light: themes[0], dark: themes[1] },
    });
    // `grammarState` is a class instance, which postMessage cannot copy.
    return { id, result: { tokens, fg, bg, themeName, rootStyle } };
  } catch (error) {
    console.error("[markdown-highlight] Failed to highlight code:", error);
    return { id };
  }
}

self.addEventListener("message", async (event: MessageEvent<HighlightRequest>) => {
  self.postMessage(await highlight(event.data));
});
