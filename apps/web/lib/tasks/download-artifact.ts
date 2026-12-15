import type { JSONContent } from "@tiptap/core";
import { strToU8, zipSync } from "fflate";
import { artifactContentCodec } from "@/convex/lib/contracts/taskDescription";
import { IMAGE_EXTENSIONS_BY_CONTENT_TYPE, MAX_ATTACHMENT_SIZE } from "@/convex/lib/constants";

export type ArtifactContentType = "markdown" | "html";

const ARTIFACT_MIME_TYPES: Record<ArtifactContentType, string> = {
  markdown: "text/markdown;charset=utf-8",
  html: "text/html;charset=utf-8",
};

function saveBlob(blob: Blob, fileName: string): boolean {
  let objectUrl: string | null = null;
  let link: HTMLAnchorElement | null = null;

  try {
    objectUrl = URL.createObjectURL(blob);
    link = document.createElement("a");
    link.href = objectUrl;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    return true;
  } catch (error) {
    console.error("Artifact download error:", error);
    return false;
  } finally {
    link?.remove();
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

/** Download artifact source using the browser's native file-save behavior. */
export function downloadArtifact(content: string, fileName: string, contentType: ArtifactContentType): boolean {
  return saveBlob(new Blob([content], { type: ARTIFACT_MIME_TYPES[contentType] }), fileName);
}

/**
 * Until the returned uninstall runs, every print pass of the app's window (Cmd/Ctrl+P, and each preview
 * re-render) gets a body-level copy of the doc under the artifact's name. Spec: docs/specs/task-artifacts.md#download-as-pdf
 */
export function copyArtifactDocOnPrint(getDoc: () => Element | null | undefined, title: string): () => void {
  const root = document.documentElement;
  let pageTitle: string | null = null;
  const remove = () => {
    document.querySelectorAll("[data-print-clone]").forEach((clone) => clone.remove());
    delete root.dataset.printing;
    if (pageTitle !== null) document.title = pageTitle;
    pageTitle = null;
  };
  const copy = () => {
    const doc = getDoc();
    if (!doc) return;
    // Also drops an open thread pane's copy: the artifact takes the print.
    remove();
    const host = document.createElement("div");
    host.dataset.printClone = "";
    host.append(doc.cloneNode(true));
    document.body.append(host);
    root.dataset.printing = "artifact";
    pageTitle = document.title;
    document.title = title;
  };
  window.addEventListener("beforeprint", copy);
  // Also fires when the dialog is cancelled.
  window.addEventListener("afterprint", remove);
  return () => {
    window.removeEventListener("beforeprint", copy);
    window.removeEventListener("afterprint", remove);
    if (root.dataset.printing === "artifact") remove();
  };
}

/**
 * Prints a copy of the doc from a hidden same-origin frame, so the app's window never enters print mode
 * and its System theme doesn't flip to light. Spec: docs/specs/task-artifacts.md#download-as-pdf
 */
export async function printArtifactDoc(doc: Element, title: string): Promise<void> {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  document.body.append(frame);
  const printDoc = frame.contentDocument!;
  const styles = [...document.head.querySelectorAll('link[rel="stylesheet"], style')].map((node) => printDoc.importNode(node, true));
  printDoc.head.append(...styles);
  printDoc.title = title;
  // The theme class and next/font variables; the print CSS turns `.dark` into light tokens.
  printDoc.documentElement.className = document.documentElement.className;
  printDoc.documentElement.style.cssText = document.documentElement.style.cssText;
  printDoc.documentElement.dataset.printing = "artifact";
  printDoc.body.className = document.body.className;
  const host = printDoc.createElement("div");
  host.dataset.printClone = "";
  host.append(printDoc.importNode(doc, true));
  printDoc.body.append(host);

  const links = styles.filter((node): node is HTMLLinkElement => node.nodeName === "LINK");
  await Promise.all(links.map((link) => new Promise((resolve) => ["load", "error"].forEach((type) => link.addEventListener(type, resolve)))));
  await printDoc.fonts?.ready;
  // Also fires when the dialog is cancelled.
  frame.contentWindow!.addEventListener("afterprint", () => frame.remove());
  frame.contentWindow!.print();
}

const FETCH_TIMEOUT_MS = 30_000;
const MAX_ZIP_BYTES = 200 * 1024 * 1024;

/** Calls `visit` on every image node of the doc. */
function forEachImage(node: JSONContent, visit: (image: JSONContent & { attrs: Record<string, unknown> }) => void) {
  if (node.type === "image" && node.attrs) visit(node as JSONContent & { attrs: Record<string, unknown> });
  node.content?.forEach((child) => forEachImage(child, visit));
}

/** The body's bytes, or null once they pass `max`: the read stops there, whatever the length header said. */
async function readCapped(response: Response, max: number): Promise<Uint8Array | null> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    size += read.value.length;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(read.value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

/** The image's bytes and extension; null unless it is a supported image type within `max` bytes. */
async function fetchImage(src: string, max: number): Promise<{ bytes: Uint8Array; ext: string } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(src, { signal: controller.signal, credentials: "omit" });
    const ext = IMAGE_EXTENSIONS_BY_CONTENT_TYPE.get((response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase());
    if (!response.ok || !ext || Number(response.headers.get("content-length")) > max) return null;
    const bytes = await readCapped(response, max);
    return bytes && { bytes, ext };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    // Also stops a body refused on its headers from downloading on.
    controller.abort();
  }
}

/** The URL's last path segment, without its extension, safe as a file name. */
function baseName(src: string): string {
  const segment = new URL(src, window.location.href).pathname.split("/").pop() ?? "";
  return segment.replace(/\.[^.]*$/, "").replace(/[^\w.-]/g, "_").slice(0, 80) || "image";
}

/**
 * A Markdown artifact as a file: with images, a zip of the `.md`, its image sources set to
 * `./images/<name>`, and the image files (docs/specs/task-artifacts.md#images). An image that
 * can't be fetched, or doesn't fit the budget, keeps its URL; with none fetched, the plain `.md`.
 */
export async function downloadMarkdownArtifact(markdown: string, fileName: string): Promise<boolean> {
  const codec = artifactContentCodec();
  const doc = codec.parse(markdown);
  const sources = new Set<string>();
  forEachImage(doc, (image) => typeof image.attrs.src === "string" && image.attrs.src && sources.add(image.attrs.src));

  const files: Record<string, Uint8Array> = {};
  const localPaths = new Map<string, string>();
  // Lowercased: names differing only by case collide when extracted on macOS and Windows.
  const taken = new Set<string>();
  let total = 0;
  // One at a time, each within what is left of the budget, so memory holds the zip's images and no more.
  for (const src of sources) {
    if (total >= MAX_ZIP_BYTES) break;
    const image = await fetchImage(src, Math.min(MAX_ATTACHMENT_SIZE, MAX_ZIP_BYTES - total));
    if (!image) continue;
    total += image.bytes.length;
    const base = baseName(src);
    let name = `${base}.${image.ext}`;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base}-${n}.${image.ext}`;
    taken.add(name.toLowerCase());
    files[`images/${name}`] = image.bytes;
    localPaths.set(src, `./images/${name}`);
  }
  if (localPaths.size === 0) return downloadArtifact(markdown, fileName, "markdown");

  // Only image sources change, so links, code and text that mention a URL keep it.
  forEachImage(doc, (image) => {
    const local = localPaths.get(String(image.attrs.src));
    if (local) image.attrs.src = local;
  });
  files[fileName] = strToU8(codec.serialize(doc));
  // Images are already compressed, so the zip only stores them.
  const zip = zipSync(files, { level: 0 });
  return saveBlob(new Blob([zip as Uint8Array<ArrayBuffer>], { type: "application/zip" }), `${fileName.replace(/\.md$/i, "")}.zip`);
}
