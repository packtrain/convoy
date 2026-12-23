import { startTransition } from "react";
import { createCodePlugin, type CodeHighlighterPlugin, type HighlightResult } from "@streamdown/code";
import type { HighlightRequest, HighlightResponse } from "./markdown-highlight.worker";

export type MarkdownCodeThemes = NonNullable<NonNullable<Parameters<typeof createCodePlugin>[0]>["themes"]>;
type OnResult = (result: HighlightResult) => void;
type Pending = { highlightHere: () => void; onResult: OnResult };

/** Tokens rendered per frame. A larger block renders alone, in React's time slices. */
const MAX_TOKENS_PER_FRAME = 1_500;
/** Blocks whose colors survive a remount. */
const MAX_CACHED_BLOCKS = 200;

let worker: Worker | null | undefined;
let nextId = 0;
const pending = new Map<number, Pending>();
/** In request order: a thread asks for the blocks nearest the viewport first. */
const ready: Array<{ id: number; tokens: number; deliver: () => void }> = [];
let frame: number | null = null;

function flushReady() {
  frame = null;
  let budget = MAX_TOKENS_PER_FRAME;
  do {
    const next = ready.shift()!;
    budget -= next.tokens;
    if (next.tokens > MAX_TOKENS_PER_FRAME) {
      startTransition(next.deliver);
    } else {
      // Not a transition: React would hold it until every queued markdown upgrade has rendered.
      next.deliver();
    }
  } while (ready.length > 0 && ready[0].tokens <= budget);
  if (ready.length > 0) {
    frame = requestAnimationFrame(flushReady);
  }
}

/** Null where workers don't exist (server, jsdom) or the script failed to load. */
function getWorker(): Worker | null {
  if (worker !== undefined) {
    return worker;
  }
  if (typeof Worker === "undefined") {
    return (worker = null);
  }
  worker = new Worker(new URL("./markdown-highlight.worker.ts", import.meta.url), { type: "module" });
  worker.addEventListener("message", ({ data }: MessageEvent<HighlightResponse>) => {
    const request = pending.get(data.id);
    pending.delete(data.id);
    const { result } = data;
    if (!request || !result) {
      return;
    }
    ready.push({
      id: data.id,
      tokens: result.tokens.reduce((sum, line) => sum + line.length, 0),
      deliver: () => request.onResult(result),
    });
    ready.sort((a, b) => a.id - b.id);
    frame ??= requestAnimationFrame(flushReady);
  });
  worker.addEventListener("error", () => {
    worker = null;
    const waiting = [...pending.values()];
    pending.clear();
    waiting.forEach((request) => request.highlightHere());
  });
  return worker;
}

/** Loads the worker, Shiki and the `ts` grammar before a thread's first code block needs them. */
export function preloadMarkdownHighlighter(themes: MarkdownCodeThemes) {
  getWorker()?.postMessage({ id: nextId++, code: "", language: "ts", themes } satisfies HighlightRequest);
}

/**
 * `@streamdown/code` with the highlighting in a worker (OS-3192). Falls back to
 * the main thread without one. Spec: docs/specs/code-highlighting.md
 */
export function createMarkdownCodePlugin(themes: MarkdownCodeThemes): CodeHighlighterPlugin {
  const plugin = createCodePlugin({ themes });
  const cache = new Map<string, HighlightResult>();

  return {
    ...plugin,
    highlight(options, callback) {
      const key = `${options.language}\n${options.code}`;
      const cached = cache.get(key);
      if (cached) {
        return cached;
      }
      const target = getWorker();
      if (!target) {
        return plugin.highlight(options, callback);
      }
      const id = nextId++;
      pending.set(id, {
        highlightHere: () => {
          const result = plugin.highlight(options, callback);
          if (result) {
            callback?.(result);
          }
        },
        onResult: (result) => {
          cache.set(key, result);
          if (cache.size > MAX_CACHED_BLOCKS) {
            cache.delete(cache.keys().next().value!);
          }
          callback?.(result);
        },
      });
      const { code, language } = options;
      target.postMessage({ id, code, language, themes } satisfies HighlightRequest);
      return null;
    },
  };
}
