/**
 * @vitest-environment jsdom
 */
// Closest test: components/ai-elements/message.test.tsx. It runs without a Worker, so it only covers the fallback.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { HighlightResult } from "@streamdown/code";
import type { HighlightRequest, HighlightResponse } from "./markdown-highlight.worker";

const THEMES: ["github-light", "github-dark"] = ["github-light", "github-dark"];
let workers: FakeWorker[] = [];
let frames: FrameRequestCallback[] = [];

class FakeWorker extends EventTarget {
  requests: HighlightRequest[] = [];
  constructor() {
    super();
    workers.push(this);
  }
  postMessage(request: HighlightRequest) {
    this.requests.push(request);
  }
  reply(index: number, tokenCount = 1) {
    const { id, code } = this.requests[index];
    const result = { tokens: [Array.from({ length: tokenCount }, () => ({ content: code, offset: 0 }))] };
    this.dispatchEvent(new MessageEvent<HighlightResponse>("message", { data: { id, result } }));
  }
}

function runFrame() {
  const due = frames;
  frames = [];
  due.forEach((callback) => callback(0));
}

const content = (result: HighlightResult) => result.tokens[0][0].content;
const request = (code: string) => ({ code, language: "ts" as const, themes: THEMES });

async function createPlugin() {
  const { createMarkdownCodePlugin } = await import("./markdown-code-plugin");
  return createMarkdownCodePlugin(THEMES);
}

beforeEach(() => {
  vi.resetModules();
  workers = [];
  frames = [];
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createMarkdownCodePlugin (OS-3192)", () => {
  test("highlights in the worker, then answers the same code from cache", async () => {
    const plugin = await createPlugin();
    const onResult = vi.fn();

    expect(plugin.highlight(request("a"), onResult)).toBeNull();
    workers[0].reply(0);
    expect(onResult).not.toHaveBeenCalled();
    runFrame();

    expect(content(onResult.mock.calls[0][0])).toBe("a");
    expect(plugin.highlight(request("a"))).toBe(onResult.mock.calls[0][0]);
    expect(workers[0].requests).toHaveLength(1);
  });

  test("renders the first requested blocks first and spreads large ones over frames", async () => {
    const plugin = await createPlugin();
    const rendered: string[] = [];
    for (const code of ["a", "b", "c", "d"]) {
      plugin.highlight(request(code), (result) => rendered.push(content(result)));
    }

    workers[0].reply(2, 10);
    workers[0].reply(3, 10);
    workers[0].reply(1, 5_000);
    workers[0].reply(0, 10);

    runFrame();
    expect(rendered).toEqual(["a"]);
    runFrame();
    expect(rendered).toEqual(["a", "b"]);
    runFrame();
    expect(rendered).toEqual(["a", "b", "c", "d"]);
    expect(frames).toHaveLength(0);
  });

  test("highlights on the main thread when the worker fails to load", async () => {
    const plugin = await createPlugin();
    const waiting = new Promise<HighlightResult>((resolve) => {
      plugin.highlight(request("const a = 1;"), resolve);
    });
    workers[0].dispatchEvent(new Event("error"));

    expect((await waiting).tokens[0].map((token) => token.content).join("")).toBe("const a = 1;");
    const later = new Promise<HighlightResult>((resolve) => {
      plugin.highlight(request("const b = 2;"), resolve);
    });
    expect((await later).tokens[0].map((token) => token.content).join("")).toBe("const b = 2;");
    expect(workers).toHaveLength(1);
  });
});
