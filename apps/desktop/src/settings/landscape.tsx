import { useEffect, useRef } from "react";
import styles from "./settings.module.css";

function paint(ctx: CanvasRenderingContext2D, night: boolean) {
  let seed = 807;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  function box(x: number, y: number, w: number, h: number, color: string) {
    ctx.fillStyle = color;
    ctx.fillRect(Math.floor(x), Math.floor(y), Math.ceil(w), Math.ceil(h));
  }
  const sky = ctx.createLinearGradient(0, 0, 0, 75);
  sky.addColorStop(0, night ? "#171e42" : "#72c3ce");
  sky.addColorStop(0.63, night ? "#706694" : "#ffe3b0");
  sky.addColorStop(1, night ? "#e59989" : "#ffae73");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 480, 100);
  for (let i = 0; i < 155; i++) box(random() * 480, random() * 46, 1, 1, night ? "#fff8e0bb" : "#ffffff30");
  for (let y = -15; y <= 15; y++) {
    const r = Math.round(Math.sqrt(225 - y * y));
    box(318 - r, 33 + y, r * 2, 1, night ? "#fff2cc" : "#fffde0");
  }
  for (const [x, y, w] of [
    [-15, 26, 125],
    [108, 17, 58],
    [151, 38, 84],
    [274, 41, 73],
    [378, 12, 85],
    [430, 32, 55],
  ]) {
    for (let i = 0; i < w; i++) {
      const h = Math.max(1, Math.sin((i / w) * Math.PI) * 5 + Math.cos(i / 6) * 2 + random());
      box(x + i, y - h, 1, h, night ? "#b6aed330" : "#fff5ce99");
    }
    box(x + 8, y + 2, w * 0.6, 1, "#fff5ce55");
  }
  function tree(x: number, y: number, h: number, color: string) {
    box(x, y - h, 1, h, color);
    for (let i = 2; i < h * 0.87; i++) {
      const r = Math.floor(i * (0.09 + random() * 0.14));
      box(x - r, y - h + i, r * 2 + 1, 1, color);
    }
  }
  function ridge(points: number[], color: string, trees = 0, snow = false) {
    for (let x = 0; x < 480; x++) {
      const f = (x / 480) * (points.length - 1),
        i = Math.floor(f);
      const y = points[i] + (points[i + 1] - points[i]) * (f - i) + Math.sin(x / 5) * 1.4 + random() * 2;
      box(x, y, 1, 100, color);
      if (snow && y < 53)
        box(x, y, 1, (53 - y) * random() * (points[i + 1] > points[i] ? 0.88 : 0.28), night ? "#c3c5e2" : "#fff4d7");
      if (trees && random() < 0.54) tree(x, y + 2, random() * trees, color);
    }
  }
  ridge([46, 52, 34, 51, 41, 55, 35, 59, 48, 64, 54, 34, 51, 43, 55, 39, 53], night ? "#78759b" : "#c2ae93", 0, true);
  ridge([40, 56, 50, 65, 56, 69, 55, 63, 70, 60, 47, 59, 35], night ? "#505578" : "#7ca4a0");
  ridge([44, 60, 57, 72, 64, 73, 80, 71, 61, 64, 44], night ? "#353e65" : "#478182", 6);
  box(0, 77, 480, 23, night ? "#7275a0" : "#a0cfc2");
  for (let i = 0; i < 280; i++) {
    const x = random() * 480;
    box(x, 77 + random() * 23, random() * 10, 1, Math.abs(x - 318) < 17 ? "#fff6c388" : "#132d4e30");
  }
  ridge([55, 65, 72, 71, 87, 90, 97, 86, 80, 64, 53], night ? "#242c50" : "#245e60", 10);
  const ink = night ? "#111a33" : "#103d44";
  ridge([70, 83, 80, 92, 98, 108, 118, 111, 94, 85, 67], ink, 18);
  for (const x of [3, 17, 26, 48, 92, 190, 408, 439, 457, 472]) tree(x, 100, 25 + random() * 42, ink);
  for (let i = 0; i < 8500; i++) box(random() * 480, random() * 100, 1, 1, "#ffffff0b");
}

export function Panorama({ night, moving }: { night: boolean; moving: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current?.getContext("2d");
    if (ctx) paint(ctx, night);
  }, [night]);
  return (
    <div aria-hidden className={styles.art}>
      <canvas ref={ref} width={480} height={100} />
      <svg viewBox="0 0 480 100" preserveAspectRatio="xMidYMid slice">
        <path d="M-5 64.5 485 15.5" stroke="#172c36" strokeWidth="1.2" />
        <g className={styles.car} style={{ animationPlayState: moving ? "running" : "paused" }}>
          <g transform="scale(.78)">
            <path d="M-7 2 7 -2 M0 0v5l-6 5v6h6" fill="none" stroke="#182c34" strokeWidth="2.5" />
            <g shapeRendering="crispEdges">
              <path fill="#192f39" d="M-12 14h24v2h4v4h2v19h-2v4h-4v2h-24v-2h-4v-4h-2V20h2v-4h4z" />
              <path fill="#ea4931" d="M-12 16h24v2h3v3h1v17h-2v3h-26v-2h-3V20h3z" />
              <path fill="#ff8b57" d="M-11 16h22v2h-22zM-15 33h31v2h-31z" />
              <path fill="#992f29" d="M-15 36h8v5h-5v-2h-3zM-12 41h24v2h-24z" />
              {[-15, -6, 5].map((left) => (
                <g key={left} transform={`translate(${left} 21)`}>
                  <rect width="8" height="10" fill="#193646" />
                  <path d="M1 1h6L1 7z" fill={night ? "#ffcc79" : "#83b6bc"} />
                </g>
              ))}
            </g>
          </g>
        </g>
      </svg>
    </div>
  );
}
