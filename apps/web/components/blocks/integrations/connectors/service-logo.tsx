import { useSyncExternalStore, type CSSProperties } from "react";
import { cn } from "@/lib/utils";

// Icon and color of a catalog service, both taken from its logo (docs/specs/connectors.md#icons-and-headers).

export type LogoLook = {
  /** The logo's main color, as red, green and blue. Null when it is black, white or gray. */
  color: [number, number, number] | null;
  /**
   * What its outline would be lost on. A black or white logo is inverted there (`invertDark`, `invertLight`);
   * one with colors gets a tile of the opposite shade (`tileDark`, `tileLight`).
   */
  contrast: "invertDark" | "invertLight" | "tileDark" | "tileLight" | null;
  /** It fills its square, like an app icon. */
  full: boolean;
};

class Box {
  private left = Infinity;
  private right = -1;
  private top = Infinity;
  private bottom = -1;
  add(x: number, y: number) {
    [this.left, this.right] = [Math.min(this.left, x), Math.max(this.right, x)];
    [this.top, this.bottom] = [Math.min(this.top, y), Math.max(this.bottom, y)];
  }
  area() {
    return this.right < 0 ? 0 : (this.right - this.left + 1) * (this.bottom - this.top + 1);
  }
}

/** Reads the look from RGBA pixels of a square. Null when nothing is drawn. */
export function logoLook(pixels: ArrayLike<number>, size: number): LogoLook | null {
  const bins = Array.from({ length: 24 }, () => [0, 0, 0, 0]);
  const opaque = (x: number, y: number) => x >= 0 && y >= 0 && x < size && y < size && pixels[(y * size + x) * 4 + 3] >= 128;
  let [drawn, colored, dark, light, outline, outlineDark, outlineLight, edge] = [0, 0, 0, 0, 0, 0, 0, 0];
  // Around everything drawn, and around what still shows on white.
  const [whole, shown] = [new Box(), new Box()];
  for (let index = 0; index < size * size; index++) {
    const [x, y] = [index % size, Math.floor(index / size)];
    if (!opaque(x, y)) continue;
    const [red, green, blue] = [0, 1, 2].map((offset) => pixels[index * 4 + offset]);
    const [max, min] = [Math.max(red, green, blue), Math.min(red, green, blue)];
    const lightness = (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;
    const strength = (max - min) / 255;
    const [isDark, isLight] = [lightness < 0.25, lightness > 0.85];
    drawn++;
    dark += Number(isDark);
    light += Number(isLight);
    whole.add(x, y);
    if (!isLight) shown.add(x, y);
    if (![[1, 0], [-1, 0], [0, 1], [0, -1]].every(([right, down]) => opaque(x + right, y + down))) {
      outline++;
      outlineDark += Number(isDark);
      outlineLight += Number(isLight);
    }
    // The middle half of each side, since the corners may be round.
    const middle = (at: number) => at >= size / 4 && at < (size * 3) / 4;
    if (((x === 1 || x === size - 2) && middle(y)) || ((y === 1 || y === size - 2) && middle(x))) edge++;
    if (strength < 0.15) continue;
    colored++;
    const sector = max === red ? (green - blue) / (max - min) : max === green ? 2 + (blue - red) / (max - min) : 4 + (red - green) / (max - min);
    const bin = bins[Math.floor((((sector + 6) % 6) / 6) * 24) % 24];
    [red, green, blue, 1].forEach((value, channel) => (bin[channel] += value * strength));
  }
  if (drawn === 0) return null;
  // Just inside each corner: a rounded square still covers it, a circle or a drawing doesn't.
  const [near, far] = [Math.round(size * 0.09), size - 1 - Math.round(size * 0.09)];
  const full = edge >= size * 1.9 && [near, far].every((x) => [near, far].every((y) => opaque(x, y)));
  const [red, green, blue, weight] = bins.reduce((best, bin) => (bin[3] > best[3] ? bin : best));
  const color: LogoLook["color"] = colored / drawn < 0.03 ? null : [red / weight, green / weight, blue / weight];
  const contrast = () => {
    if (full) return null;
    if (!color && dark / drawn > 0.9) return "invertDark";
    if (!color && light / drawn > 0.9) return "invertLight";
    if (outlineDark / outline > 0.2) return "tileDark";
    // Most logos with a white rim still read on white. One that would leave only a small piece doesn't.
    return outlineLight / outline > 0.4 && shown.area() < 0.3 * whole.area() ? "tileLight" : null;
  };
  return { color, contrast: contrast(), full };
}

const PIXELS = 48;
// Kept while the app is open. Null: the logo is missing or can't be read.
const looks = new Map<string, LogoLook | null>();
const listeners = new Set<() => void>();

function learn(slug: string, look: LogoLook | null) {
  looks.set(slug, look);
  listeners.forEach((listener) => listener());
}

function read(image: HTMLImageElement): LogoLook | null {
  try {
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [PIXELS, PIXELS];
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    const scale = PIXELS / Math.max(image.naturalWidth || 1, image.naturalHeight || 1);
    const [width, height] = [(image.naturalWidth || 1) * scale, (image.naturalHeight || 1) * scale];
    context.drawImage(image, (PIXELS - width) / 2, (PIXELS - height) / 2, width, height);
    return logoLook(context.getImageData(0, 0, PIXELS, PIXELS).data, PIXELS);
  } catch {
    // The browser won't let us read it, but it can still show it.
    return { color: null, contrast: null, full: false };
  }
}

/** A cached logo can be there before React listens for it. */
function catchUp(slug: string, image: HTMLImageElement | null) {
  if (image?.complete && !looks.has(slug))
    image.decode().then(
      () => looks.has(slug) || learn(slug, read(image)),
      () => looks.has(slug) || learn(slug, null)
    );
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Undefined until the logo was drawn once. */
export function useLogoLook(slug: string | undefined) {
  const get = () => (slug === undefined ? undefined : looks.get(slug));
  return useSyncExternalStore(subscribe, get, () => undefined);
}

/** A color of its own for a service without a usable logo, always the same one. */
function letterColor(name: string): [number, number, number] {
  const hue = [...name].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 360, 7);
  const channel = (offset: number) => {
    const at = (offset + hue / 30) % 12;
    return 255 * (0.5 - 0.4 * Math.max(-1, Math.min(at - 3, 9 - at, 1)));
  };
  return [channel(0), channel(8), channel(4)];
}

/** The text color of a mark or a header: the logo's hue, at a lightness that reads in both modes. */
export function logoTint(name: string, look: LogoLook | null | undefined): { className: string; style?: CSSProperties } {
  const color = look === null ? letterColor(name) : look?.color;
  if (!color) return { className: "text-zinc-600 dark:text-zinc-400" };
  return {
    className:
      "text-[oklch(from_var(--logo)_clamp(0.5,l,0.72)_min(c,0.2)_h)] dark:text-[oklch(from_var(--logo)_0.75_min(c,0.16)_h)]",
    style: { "--logo": `rgb(${color.map(Math.round).join(" ")})` } as CSSProperties,
  };
}

/** Always an image, never markup: whatever is in the file stays in it. */
export function ServiceLogo({ slug, name, look, large, compact = false }: { slug: string; name: string; look: LogoLook | null | undefined; large: boolean; compact?: boolean }) {
  if (look === null)
    return (
      <span aria-hidden className={cn("font-semibold", large ? "text-2xl sm:text-4xl" : "text-base")}>
        {name.charAt(0).toUpperCase()}
      </span>
    );
  return (
    <span
      className={cn(
        "flex items-center justify-center",
        // White behind an app icon too: its symbol can be a hole.
        look?.full ? "size-full bg-white" : compact ? "size-full" : large ? "size-full p-2.5 sm:p-3.5" : "size-full p-1.5",
        look?.contrast === "tileDark" && "dark:bg-white",
        look?.contrast === "tileLight" && "bg-zinc-900 dark:bg-transparent"
      )}
    >
      {/* Not next/image: it would have to allow SVG for the whole app. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        ref={(image) => catchUp(slug, image)}
        src={`/api/connector-logo/${slug}`}
        alt=""
        loading="lazy"
        decoding="async"
        onLoad={(event) => looks.has(slug) || learn(slug, read(event.currentTarget))}
        onError={() => learn(slug, null)}
        className={cn(
          "size-full object-contain",
          // Shown once its colors are known, so a black logo never flashes on black.
          look === undefined && "opacity-0",
          look?.contrast === "invertDark" && "dark:invert",
          look?.contrast === "invertLight" && "invert dark:invert-0"
        )}
      />
    </span>
  );
}
