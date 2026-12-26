import { useTheme } from "next-themes";
import { useEffect, useRef } from "react";

function paint(ctx: CanvasRenderingContext2D, night: boolean) {
  let seed = 783;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  function block(x: number, y: number, w: number, h: number, color: string) {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), w, h);
  }
  const glow = night ? "#ffcb86" : "#fff6c5";
  const ink = night ? "#0c2030" : "#193e47";
  const sky = ctx.createLinearGradient(0, 0, 0, 54);
  sky.addColorStop(0, night ? "#101d39" : "#6fbcc9");
  sky.addColorStop(0.7, night ? "#665d91" : "#ffd5a1");
  sky.addColorStop(1, night ? "#fb947b" : "#ffa071");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 240, 54);
  for (let i = 0; i < 83; i++) block(random() * 240, random() * 38, 1, 1, night ? "#ffeabc99" : "#ffffff24");
  for (let y = -10; y <= 10; y++) {
    const w = Math.round(Math.sqrt(100 - y * y));
    block(135 - w, 30 + y, w * 2 + 1, 1, "#fff3c5");
  }
  for (const [x, y, w] of [
    [12, 22, 65],
    [60, 10, 34],
    [76, 33, 50],
    [153, 18, 45],
    [188, 32, 60],
  ]) {
    for (let i = 0; i < w; i += 3)
      block(x + i, y, 3, 1 + Math.floor(Math.sin((i / w) * Math.PI) * random() * 4), night ? "#fcafa738" : "#fff6d097");
  }
  for (let layer = 0; layer < 3; layer++) {
    const color = (night ? ["#584c76", "#34375c", "#182d47"] : ["#cb9381", "#888998", "#446574"])[layer];
    for (let x = 0; x < 240; x++) {
      const edge = Math.abs(112 - x) / 115;
      const top = Math.round(
        50 + layer * 4 - edge * (26 - 3 * layer) + Math.sin(x / 10 + layer * 4) * 4 + Math.cos(x / 3 + layer) * 1.6 + random() * 2
      );
      if (top < 54) block(x, top, 1, 54 - top, color);
    }
  }
  const water = ctx.createLinearGradient(0, 54, 0, 80);
  water.addColorStop(0, night ? "#72668b" : "#89bdba");
  water.addColorStop(1, night ? "#193b58" : "#347981");
  ctx.fillStyle = water;
  ctx.fillRect(0, 54, 240, 26);
  for (let i = 0; i < 310; i++) {
    const x = random() * 240,
      y = random() * 26;
    block(x, 54 + y, 1 + Math.floor(random() * 8), 1, Math.abs(x - 133) < 14 - y * 0.3 ? glow : i % 2 ? "#132c433b" : "#fff8db38");
  }
  for (let x = 0; x < 240; x++) {
    const cliff = Math.max(0, Math.round(Math.max(0, 46 - x) * 0.38 + Math.max(0, x - 153) * 0.24 + Math.sin(x / 6) * 2));
    if (x > 163 || x < 47) block(x, 59 - cliff, 1, cliff + Math.floor(random() * 3), ink);
    if ((x < 29 || x > 211) && x % 4 === 0) {
      const h = 7 + Math.floor(random() * 15);
      for (let y = 0; y < h; y++) {
        const w = Math.floor(y / 5);
        block(x - w, 60 - cliff - h + y, 2 * w + 1, 1, ink);
      }
    }
  }
  for (const [x, y] of [
    [12, 42],
    [29, 48],
    [201, 41],
    [220, 38],
  ]) {
    block(x, y, 14, 9, night ? "#24354a" : "#ecd1a0");
    for (let i = 0; i < 6; i++) block(x - 1 + i, y - i, 16 - 2 * i, 1, night ? "#17273a" : "#b94931");
    block(x + 2, y + 3, 3, 3, night ? glow : ink);
    block(x + 9, y + 3, 2, 5, ink);
  }
  if (night) {
    for (let x = 0; x < 183; x++) block(x, 21 - x * 0.038, 1, Math.ceil((183 - x) * 0.045), "#ffdb9126");
  }
  for (let y = 0; y < 31; y++) {
    const w = 4 + Math.floor(y / 10);
    const stripe = (y > 7 && y < 14) || y > 22;
    block(189 - w, 21 + y, w * 2, 1, stripe ? "#c54c39" : night ? "#d6c0a7" : "#fff4d6");
    block(189 + Math.floor(w / 2), 21 + y, Math.ceil(w / 2), 1, "#20244760");
  }
  block(188, 7, 1, 6, ink);
  for (let i = 0; i < 6; i++) block(188 - i, 10 + i, 2 * i + 2, 1, "#a43b37");
  block(183, 15, 12, 7, ink);
  block(185, 16, 8, 5, glow);
  block(188, 16, 1, 5, ink);
  block(181, 21, 16, 2, ink);
  block(187, 38, 3, 4, ink);
  for (let i = 0; i < 10; i++) block(170 + i * 4, 55, 2, 1, glow);
}

/** Pixel art harbor: day in light, night in dark. The boat sails right as `group` grows. */
export function Harbor({ group = 0 }: { group?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { resolvedTheme } = useTheme();
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (ctx) paint(ctx, resolvedTheme === "dark");
  }, [resolvedTheme]);
  return (
    <div aria-hidden className="relative aspect-[3] overflow-hidden">
      <canvas width={240} height={80} ref={canvas} className="size-full [image-rendering:pixelated]" />
      <svg viewBox="0 0 240 80" className="absolute inset-0 size-full" shapeRendering="crispEdges">
        <g
          className="motion-safe:transition-transform motion-safe:duration-700"
          style={{ transform: `translate(${67 + group * 42}px, 64px)` }}
        >
          <path fill="#ffe3a0" d="M-20 1h31v1h-31zm-11 2h15v1h-15zm20 1H3v1h-14z" />
          <path fill="#102638" d="M-14-4h28l-4 5h-20zM0-25h1v22H0z" />
          <path fill="#fff3d8" d="M-1-23v18h-11v-3h2v-3h2v-3h2v-3h2v-3h2v-3Z" />
          <path fill="#f25737" d="M2-20h2v4h2v3h2v3h2v3h2v2H2zM0-26h-7l7-3zM-12-3h24v1h-24z" />
        </g>
      </svg>
    </div>
  );
}
