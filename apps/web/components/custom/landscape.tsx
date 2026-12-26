import { useEffect, useRef } from "react";

function drawLandscape(context: CanvasRenderingContext2D, night: boolean) {
  let seed = 541;
  function random() {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  }
  function rect(left: number, top: number, width: number, height: number, color: string) {
    context.fillStyle = color;
    context.fillRect(Math.round(left), Math.round(top), width, height);
  }
  const sky = context.createLinearGradient(0, 0, 0, 174);
  sky.addColorStop(0, night ? "#17233f" : "#87c9cd");
  sky.addColorStop(0.7, night ? "#58628e" : "#ffe6b8");
  sky.addColorStop(1, night ? "#ed9582" : "#ffae72");
  context.fillStyle = sky;
  context.fillRect(0, 0, 180, 300);
  for (let index = 0; index < 95; index++) {
    const left = random() * 180;
    const top = random() * 108;
    if (night) rect(left, top, 1, 1, "#fff4c6aa");
  }
  for (let row = -22; row <= 22; row++) {
    const radius = Math.round(Math.sqrt(484 - row * row));
    rect(124 - radius, 91 + row, radius * 2, 1, night ? "#fff0cc" : "#fffbd9");
  }
  for (const [left, top, width] of [
    [-9, 82, 68],
    [145, 57, 48],
    [65, 103, 53],
    [110, 108, 72],
    [-12, 118, 54],
  ]) {
    for (let index = 0; index < width; index++) {
      const height = Math.round((1 + Math.cos(index * 0.23)) * 2 + random() * 2);
      rect(left + index, top - height, 1, height, night ? "#c2abcd55" : "#fff8db99");
    }
    rect(left + 10, top + 2, width - 14, 1, "#fff9e566");
  }
  function pine(left: number, base: number, size: number, color: string) {
    rect(left, base - size, 1, size, color);
    for (let row = 2; row < size * 0.9; row++) {
      const span = Math.floor(row * (0.13 + random() * 0.13));
      rect(left - span, base - size + row, 2 * span + 1, 1, color);
    }
  }
  function ridge(points: number[], color: string, trees = 0, snow = false) {
    for (let column = 0; column < 180; column++) {
      const position = (column / 180) * (points.length - 1);
      const index = Math.floor(position);
      const top = points[index] + (points[index + 1] - points[index]) * (position - index) + Math.sin(column / 3) * 1.4 + random() * 2;
      rect(column, top, 1, 300, color);
      if (snow && top < 148) {
        const depth = Math.round((148 - top) * (points[index] < points[index + 1] ? 0.24 : 0.75) * random());
        rect(column, top, 1, depth + 1, night ? "#b3b4d3" : "#fff0cc");
      }
      if (trees && random() < 0.55) pine(column, Math.round(top) + 2, Math.ceil(random() * trees), color);
    }
  }
  ridge([146, 126, 140, 119, 143, 132, 154, 136, 122, 140, 126], night ? "#646488" : "#c1b699", 0, true);
  ridge([130, 154, 161, 174, 151, 159, 144, 131], night ? "#444c74" : "#89a6a0");
  ridge([154, 162, 179, 187, 166, 156], night ? "#313858" : "#568788", 7);
  ridge([169, 188, 203, 197, 181, 172], night ? "#222e49" : "#30686a", 13);
  const water = night ? "#596889" : "#9bc4b7";
  rect(0, 202, 180, 98, water);
  for (let index = 0; index < 280; index++) {
    const left = random() * 180;
    rect(left, 202 + random() * 88, Math.ceil(random() * 12), 1, Math.abs(left - 111) < 18 ? "#ffe4a799" : "#224d6233");
  }
  ridge([192, 221, 246, 263, 239, 222], night ? "#142339" : "#1a5053", 27);
  const ink = night ? "#0b1527" : "#0e343b";
  ridge([226, 251, 277, 282, 266, 246], ink, 32);
  for (const [left, base, height] of [
    [6, 257, 91],
    [24, 269, 64],
    [162, 282, 73],
    [177, 274, 94],
    [47, 297, 58],
  ]) {
    pine(left, base, height, ink);
  }
  for (let index = 0; index < 14000; index++) rect(random() * 180, random() * 300, 1, 1, "#ffffff09");
}

export function Landscape({ step, night }: { step: number; night: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (context) drawLandscape(context, night);
  }, [night]);
  return (
    <div aria-hidden className="absolute inset-0 overflow-hidden">
      <canvas ref={canvas} width={180} height={300} className="h-full w-full [image-rendering:pixelated]" />
      <svg viewBox="0 0 180 300" preserveAspectRatio="none" className="absolute inset-0 size-full">
        <path d="M-2 114 182 68" stroke="#172c36" strokeWidth="1.4" />
        <g
          style={{ transform: `translate(${41 + step * 29}px, ${103.25 - step * 7.25}px)` }}
          className="motion-safe:transition-transform motion-safe:duration-1000"
        >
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
      </svg>
    </div>
  );
}
