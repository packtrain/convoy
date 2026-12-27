import { expect, test } from "vitest";
import { logoLook } from "./service-logo";

type Color = [number, number, number];
const [black, white, red, blue]: Color[] = [[0, 0, 0], [255, 255, 255], [220, 30, 40], [30, 60, 220]];
const size = 48;
/** Paints a square picture: null leaves a pixel transparent. */
function picture(paint: (x: number, y: number) => Color | null) {
  const pixels = Array.from({ length: size * size }, (_, index) => {
    const color = paint(index % size, Math.floor(index / size));
    return color ? [...color, 255] : [0, 0, 0, 0];
  });
  return logoLook(pixels.flat(), size);
}
const inside = (x: number, y: number, radius: number) => Math.hypot(x - 23.5, y - 23.5) < radius;

// No image or color code in the app has a test yet; the marks' own component test needs a canvas, which jsdom lacks.
test("a logo keeps its main color and stays visible in both modes", () => {
  expect(picture(() => null)).toBeNull();
  // Black, white and gray have no color of their own, and are inverted where they would vanish.
  expect(picture((x, y) => (inside(x, y, 18) ? black : null))).toEqual({ color: null, contrast: "invertDark", full: false });
  expect(picture((x, y) => (inside(x, y, 18) ? white : null))).toEqual({ color: null, contrast: "invertLight", full: false });
  // Several colors: the largest one wins, never a mix of them.
  const several = picture((x, y) => (inside(x, y, 18) ? (x < 30 ? blue : red) : null));
  expect(several).toEqual({ color: [30, 60, 220].map((value) => expect.closeTo(value)), contrast: null, full: false });
  // Colors with a black rim can't be inverted, so they get a white tile in dark mode.
  expect(picture((x, y) => (inside(x, y, 14) ? red : inside(x, y, 20) ? black : null))).toMatchObject({ contrast: "tileDark" });
  // On white only the small red part would be left.
  expect(picture((x, y) => (inside(x, y, 6) ? red : inside(x, y, 20) ? white : null))).toMatchObject({ contrast: "tileLight" });
  expect(picture((x, y) => (inside(x, y, 16) ? red : inside(x, y, 20) ? white : null))).toMatchObject({ contrast: null });
  // An app icon fills its square, round corners included. A circle doesn't.
  const corner = (x: number, y: number) => Math.min(x, size - 1 - x) + Math.min(y, size - 1 - y) < 5;
  expect(picture((x, y) => (corner(x, y) ? null : inside(x, y, 10) ? white : black))).toEqual({ color: null, contrast: null, full: true });
  expect(picture((x, y) => (inside(x, y, 24) ? blue : null))).toMatchObject({ full: false });
});
