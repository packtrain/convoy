import { is } from "@/lib/type-guards";

/** A `src` that isn't a string, or that a browser reads as `data:`: URL parsing drops tabs and newlines, and leading controls and spaces. */
export const isForbiddenImageSrc = (src: unknown) => src != null && (typeof src !== "string" || /^data:/i.test(src.replace(/[\t\n\r]/g, "").replace(/^[\u0000-\u0020]+/, "")));
const srcText = (src: unknown) => (typeof src === "string" ? src : JSON.stringify(src));

/**
 * Every refused image source in a doc's or a step's JSON: a `data:` or non-string `src` on an image
 * node, or a step setting one. Artifacts refuse them (docs/specs/task-artifacts.md#images).
 */
export function dataImageSources(json: unknown, found: string[] = []): string[] {
  if (Array.isArray(json)) json.forEach((item) => dataImageSources(item, found));
  else if (is.record(json)) {
    const attrs = is.record(json.attrs) ? json.attrs : undefined;
    if (json.type === "image" && isForbiddenImageSrc(attrs?.src)) found.push(srcText(attrs!.src));
    if (json.stepType === "attr" && json.attr === "src" && isForbiddenImageSrc(json.value)) found.push(srcText(json.value));
    Object.values(json).forEach((value) => typeof value === "object" && dataImageSources(value, found));
  }
  return found;
}
