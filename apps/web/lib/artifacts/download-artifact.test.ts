/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { downloadArtifact, downloadMarkdownArtifact, copyArtifactDocOnPrint, printArtifactDoc, type ArtifactContentType } from "./download-artifact";

const createObjectUrlMock = vi.fn((blob: Blob) => {
  void blob;
  return "blob:artifact";
});
const revokeObjectUrlMock = vi.fn();

describe("downloadArtifact", () => {
  beforeEach(() => {
    createObjectUrlMock.mockClear();
    revokeObjectUrlMock.mockClear();
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: createObjectUrlMock,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: revokeObjectUrlMock,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test.each<{
    contentType: ArtifactContentType;
    fileName: string;
    mimeType: string;
  }>([
    {
      contentType: "markdown",
      fileName: "plan.md",
      mimeType: "text/markdown;charset=utf-8",
    },
    {
      contentType: "html",
      fileName: "report.html",
      mimeType: "text/html;charset=utf-8",
    },
  ])("downloads $contentType source as $fileName", ({ contentType, fileName, mimeType }) => {
    const content = "Artifact source";
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        expect(this.download).toBe(fileName);
        expect(this.href).toBe("blob:artifact");
      });

    expect(downloadArtifact(content, fileName, contentType)).toBe(true);

    expect(clickSpy).toHaveBeenCalledOnce();
    expect(createObjectUrlMock).toHaveBeenCalledOnce();
    const blob = createObjectUrlMock.mock.calls[0]?.[0];
    expect(blob).toBeInstanceOf(Blob);
    expect(blob?.type).toBe(mimeType);
    expect(blob?.size).toBe(new TextEncoder().encode(content).byteLength);
    expect(revokeObjectUrlMock).toHaveBeenCalledWith("blob:artifact");
    expect(document.querySelector("a[download]")).toBeNull();
  });

  test("fails soft when the browser cannot create a download URL", () => {
    createObjectUrlMock.mockImplementationOnce(() => {
      throw new Error("Unavailable");
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(downloadArtifact("content", "plan.md", "markdown")).toBe(false);
    expect(revokeObjectUrlMock).not.toHaveBeenCalled();
  });

  describe("downloadMarkdownArtifact", () => {
    // jsdom's Blob has no arrayBuffer().
    const savedBytes = () =>
      new Promise<Uint8Array>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
        reader.readAsArrayBuffer(createObjectUrlMock.mock.calls[0]![0]);
      });
    const savedName = () => vi.mocked(HTMLAnchorElement.prototype.click).mock.contexts[0] as HTMLAnchorElement;
    beforeEach(() => vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined));
    afterEach(() => vi.unstubAllGlobals());

    test("without images, saves the plain .md", async () => {
      vi.stubGlobal("fetch", vi.fn());
      expect(await downloadMarkdownArtifact("# Plan", "plan.md")).toBe(true);
      expect(savedName().download).toBe("plan.md");
      expect(fetch).not.toHaveBeenCalled();
    });

    test("with images, zips the .md with references rewritten to ./images/ and the files under unique names", async () => {
      const responses: Record<string, Response | null> = {
        "/files/abc": new Response("png", { headers: { "content-type": "image/png" } }),
        "/files/abcd": new Response("jpg", { headers: { "content-type": "image/jpeg" } }),
        "https://other.example/x/abc": new Response("png2", { headers: { "content-type": "image/png" } }),
        "https://gone.example/y.png": new Response("", { status: 404 }),
      };
      vi.stubGlobal("fetch", vi.fn(async (src: string) => responses[src]!));
      const markdown = "![a](/files/abc)\n\n![b](/files/abcd)\n\n![c](https://other.example/x/abc)\n\n![gone](https://gone.example/y.png)\n\n![again](/files/abc)";

      expect(await downloadMarkdownArtifact(markdown, "plan.md")).toBe(true);

      expect(savedName().download).toBe("plan.zip");
      const files = unzipSync(await savedBytes());
      expect(Object.keys(files).sort()).toEqual(["images/abc-2.png", "images/abc.png", "images/abcd.jpg", "plan.md"]);
      expect(strFromU8(files["images/abcd.jpg"])).toBe("jpg");
      expect(strFromU8(files["plan.md"])).toBe(
        "![a](./images/abc.png)\n\n![b](./images/abcd.jpg)\n\n![c](./images/abc-2.png)\n\n![gone](https://gone.example/y.png)\n\n![again](./images/abc.png)"
      );
    });

    test("only image references change: links, code and other text keep the URL, and a failed URL with a fetched prefix stays whole", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (src: string) =>
          src === "/files/abc" || src === "https://x.example/a)b.png" ? new Response("png", { headers: { "content-type": "image/png" } }) : new Response("", { status: 404 })
        )
      );
      const markdown = [
        "![a](/files/abc)",
        "See [the raw file](/files/abc) and `/files/abc`.",
        "![gone](https://old.example/files/abcdef)",
        "![paren](<https://x.example/a)b.png>)",
      ].join("\n\n");

      await downloadMarkdownArtifact(markdown, "plan.md");

      const files = unzipSync(await savedBytes());
      expect(strFromU8(files["plan.md"])).toBe(
        [
          "![a](./images/abc.png)",
          "See [the raw file](/files/abc) and `/files/abc`.",
          "![gone](https://old.example/files/abcdef)",
          "![paren](./images/a_b.png)",
        ].join("\n\n")
      );
    });

    test("a response that isn't a supported image type is left out, and a name keeps one extension", async () => {
      const responses: Record<string, () => Response> = {
        "https://e.example/diagram.png": () => new Response("MZ", { headers: { "content-type": "image/exe" } }),
        "https://e.example/login": () => new Response("<html>", { headers: { "content-type": "text/html" } }),
        "https://e.example/shot.png": () => new Response("png", { headers: { "content-type": "image/png" } }),
      };
      vi.stubGlobal("fetch", vi.fn(async (src: string) => responses[src]()));

      await downloadMarkdownArtifact("![a](https://e.example/diagram.png)\n\n![b](https://e.example/login)\n\n![c](https://e.example/shot.png)", "plan.md");

      const files = unzipSync(await savedBytes());
      expect(Object.keys(files).sort()).toEqual(["images/shot.png", "plan.md"]);
      expect(strFromU8(files["plan.md"])).toBe("![a](https://e.example/diagram.png)\n\n![b](https://e.example/login)\n\n![c](./images/shot.png)");
    });

    test("a body past the per-image cap is cancelled while streaming, with no length header to trust", async () => {
      let pulled = 0;
      let cancelled = false;
      const chunk = new Uint8Array(1024 * 1024);
      const huge = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled++;
          controller.enqueue(chunk);
        },
        cancel() {
          cancelled = true;
        },
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async (src: string) =>
          src === "/files/huge" ? new Response(huge, { headers: { "content-type": "image/png" } }) : new Response("png", { headers: { "content-type": "image/png" } })
        )
      );

      await downloadMarkdownArtifact("![h](/files/huge)\n\n![s](/files/small)", "plan.md");

      expect(cancelled).toBe(true);
      expect(pulled).toBeLessThan(60);
      expect(Object.keys(unzipSync(await savedBytes())).sort()).toEqual(["images/small.png", "plan.md"]);
    });

    test("a response refused on its headers is aborted, not left downloading", async () => {
      const signals: AbortSignal[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (src: string, init?: RequestInit) => {
          signals.push(init!.signal!);
          return src === "/files/big"
            ? new Response(new ReadableStream(), { headers: { "content-type": "image/png", "content-length": "90000000" } })
            : new Response(new ReadableStream(), { headers: { "content-type": "text/html" } });
        })
      );
      await downloadMarkdownArtifact("![b](/files/big)\n\n![h](/files/page)", "plan.md");
      expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
    });

    test("names that differ only by case get a suffix, since the files would collide when extracted", async () => {
      vi.stubGlobal("fetch", vi.fn(async () => new Response("png", { headers: { "content-type": "image/png" } })));
      await downloadMarkdownArtifact("![a](https://a.example/Foo.png)\n\n![b](https://b.example/foo.png)", "plan.md");
      expect(Object.keys(unzipSync(await savedBytes())).sort()).toEqual(["images/Foo.png", "images/foo-2.png", "plan.md"]);
    });

    test("a stalled image is given up after the timeout, and the rest still download", async () => {
      vi.useFakeTimers();
      vi.stubGlobal(
        "fetch",
        vi.fn((src: string, init?: RequestInit) =>
          src === "/files/slow"
            ? new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))))
            : Promise.resolve(new Response("png", { headers: { "content-type": "image/png" } }))
        )
      );
      const done = downloadMarkdownArtifact("![s](/files/slow)\n\n![f](/files/fast)", "plan.md");
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await done).toBe(true);
      vi.useRealTimers();
      expect(Object.keys(unzipSync(await savedBytes())).sort()).toEqual(["images/fast.png", "plan.md"]);
    });
  });
});

// Download as PDF (docs/specs/task-artifacts.md#download-as-pdf).
describe("copyArtifactDocOnPrint", () => {
  const printClone = () => document.body.querySelector("[data-print-clone]");
  let uninstall: (() => void) | null = null;

  const installFor = (text: string) => {
    const doc = document.createElement("div");
    doc.innerHTML = text;
    document.body.append(doc);
    uninstall = copyArtifactDocOnPrint(() => doc, "Implementation Plan");
  };

  afterEach(() => {
    uninstall?.();
    uninstall = null;
    document.body.replaceChildren();
  });

  test("prints a body-level copy of the doc under the artifact's name, then removes it", () => {
    document.title = "Convoy";
    installFor("<h1>Plan</h1><p>Ship it</p>");

    window.dispatchEvent(new Event("beforeprint"));
    expect(printClone()?.textContent).toBe("PlanShip it");
    expect(document.documentElement.dataset.printing).toBe("artifact");
    expect(document.title).toBe("Implementation Plan");

    window.dispatchEvent(new Event("afterprint"));
    expect(printClone()).toBeNull();
    expect(document.documentElement.dataset.printing).toBeUndefined();
    expect(document.title).toBe("Convoy");
  });

  // Chrome renders the preview again (e.g. on picking Save as PDF), firing beforeprint/afterprint each time.
  test("a re-rendered preview still gets the doc", () => {
    installFor("Ship it");

    window.dispatchEvent(new Event("beforeprint"));
    window.dispatchEvent(new Event("afterprint"));
    window.dispatchEvent(new Event("beforeprint"));

    expect(printClone()?.textContent).toBe("Ship it");
    expect(document.documentElement.dataset.printing).toBe("artifact");
  });

  test("takes the print from a thread pane's copy", () => {
    const threadCopy = document.createElement("div");
    threadCopy.dataset.printClone = "";
    threadCopy.textContent = "transcript";
    document.body.append(threadCopy);
    installFor("Ship it");

    window.dispatchEvent(new Event("beforeprint"));

    expect([...document.body.querySelectorAll("[data-print-clone]")].map((clone) => clone.textContent)).toEqual(["Ship it"]);
  });

  test("does nothing once uninstalled", () => {
    installFor("Ship it");
    uninstall?.();

    window.dispatchEvent(new Event("beforeprint"));

    expect(printClone()).toBeNull();
  });
});

describe("printArtifactDoc", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.head.querySelectorAll("[data-test-style]").forEach((node) => node.remove());
    document.documentElement.className = "";
    document.body.replaceChildren();
  });

  // The app's window never enters print mode, so next-themes never sees the print's light color scheme.
  test("prints a styled copy of the doc from a hidden frame, never the app's window, and removes the frame after", async () => {
    const link = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/app.css" });
    link.dataset.testStyle = "";
    document.head.append(link);
    document.documentElement.className = "dark font-sans";
    const doc = document.createElement("div");
    doc.innerHTML = "<h1>Plan</h1>";
    document.body.append(doc);
    const windowPrint = vi.spyOn(window, "print").mockImplementation(() => {});
    const framePrint = vi.fn();
    const append = document.body.append.bind(document.body);
    vi.spyOn(document.body, "append").mockImplementation((...nodes) => {
      append(...nodes);
      nodes.forEach((node) => node instanceof HTMLIFrameElement && Object.defineProperty(node.contentWindow!, "print", { value: framePrint }));
    });

    const printed = printArtifactDoc(doc, "Implementation Plan");
    const frame = document.querySelector("iframe")!;
    const frameDoc = frame.contentDocument!;
    expect(frameDoc.title).toBe("Implementation Plan");
    expect(frameDoc.documentElement.className).toBe("dark font-sans");
    expect(frameDoc.querySelector("[data-print-clone]")?.innerHTML).toBe("<div><h1>Plan</h1></div>");

    // Prints only once the copied stylesheet has loaded.
    await Promise.resolve();
    expect(framePrint).not.toHaveBeenCalled();
    frameDoc.head.querySelector('link[href="/app.css"]')!.dispatchEvent(new Event("load"));
    await printed;
    expect(framePrint).toHaveBeenCalledOnce();
    expect(windowPrint).not.toHaveBeenCalled();

    frame.contentWindow!.dispatchEvent(new Event("afterprint"));
    expect(document.querySelector("iframe")).toBeNull();
  });
});
