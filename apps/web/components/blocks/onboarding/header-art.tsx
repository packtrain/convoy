
import { memo } from "react";

function Alpine() {
  return (
    <>
      <rect width="480" height="170" fill="#f8d59c" />
      <circle cx="316" cy="53" r="42" fill="#ee672d" />
      <path
        fill="#fff1cd"
        d="M206 33l31-2 8-3 15 2 47 3zm104 12 44-3 12-3 24 4 21 2zM30 14l54-3 13 2 26 1z"
      />
      <g filter="url(#ridge)">
        <path
          fill="#d28c61"
          d="M0 42l66-18 51 40 25-12 55 35 46-28 11 2 21-13 50 38 58-54 13 4 26-23 58 36v121H0Z"
        />
        <path
          fill="#9e6150"
          d="M0 27l51 8 54 44 41-8 56 34 56-28 21 5 26 12 76-43 23 6 76-45v158H0Z"
        />
        <path
          fill="#614653"
          d="M0 21q45 9 91 60l52 10 53 35 89-17 60-36 18 2 39-27 26-4 52-28v154H0Z"
        />
        <path fill="#283743" d="M0 41l51 17 48 36 90 45 60-2 87-31 60-31 84-23v118H0Z" />
      </g>
      <g fill="#24343b">
        {Array.from({ length: 122 }, (_, index) => {
          const left = index * 4;
          const base = 45 + Math.min(left, 480 - left) * 0.51;
          const height = 6 + ((index * 71) % 23) * 0.85;
          return (
            <path
              key={index}
              transform={`translate(${left} ${base}) scale(1 ${height})`}
              d="M0-1-2-.52h1l-3 .35h2L-5 .3H5L2-.17h2L1-.52h1Z"
            />
          );
        })}
      </g>
      <g fill="none" stroke="#282932" strokeWidth="1.6">
        <path d="M0 21Q181 54 480-48M0 25Q181 58 480-44" />
        <path strokeWidth="3" d="M162 31l18-3m-9 2-6 9v8" />
      </g>
      <path fill="#252b34" d="M143 48l8-4h27l9 4 4 22-6 11h-39l-7-11z" />
      <path fill="#d94b26" d="M142 66h46l-5 12h-36zm4-17h38l-6-3h-26z" />
      <path
        fill="#ffe2a0"
        d="M146 52h8v12h-10zm11 0h15v12h-15zm18 0h9l2 12h-11zM144 69h42v2h-42z"
      />
    </>
  );
}

function Coast() {
  return (
    <>
      <rect width="480" height="170" fill="#f9e9c4" />
      <circle cx="151" cy="51" r="45" fill="#f6ac36" />
      <path fill="#fff6d7" d="M90 32h55l-17-2zm43 9h94l-39-3-8-2-15 3zM90 49h49l-33-2z" />
      <g fill="none" stroke="#234249" strokeWidth="1.6">
        <path d="M222 24q6 0 9 5 3-6 10-7m9-8q4 0 6 3 3-4 7-4m-58 23q4 0 6 3 2-4 6-4" />
      </g>
      <g filter="url(#ridge)">
        <path fill="#98b6a6" d="M0 20l43 8 42 30 49 12 96 4 48-16 27-4 49-24 42 11 84-18v62H0Z" />
        <path fill="#447a77" d="M0 29l43 15 22 15 48 15 164 3 37-14 33-4 61-28 72-18v72H0Z" />
        <path fill="#1c494e" d="M0 37l35 12 13 16 35 11 246 4 43-18 28-5 27-20 53-12v62H0Z" />
      </g>
      <path fill="#2c7379" d="M0 75h480v95H0z" />
      {Array.from({ length: 135 }, (_, index) => (
        <rect
          key={index}
          x={(index * 137) % 480}
          y={76 + ((index * 31) % 57)}
          width={4 + ((index * 17) % 31)}
          height="1.2"
          fill={index % 3 ? "#bcd6bd" : "#103947"}
          opacity=".65"
        />
      ))}
      <defs>
        <g id="sailboat">
          <path fill="#fff7d9" d="M-2-71Q-9-34-32-7l30 2z" />
          <path fill="#d4502c" d="M1-63 22-9 1-5z" />
          <path fill="#173744" d="M-1-77h2V0h-2zM-36-3l65-1-9 8h-47z" />
          <path fill="#df542d" d="M0-77l-16 4 16 1z" />
        </g>
      </defs>
      <use href="#sailboat" transform="translate(185 86) scale(.39)" />
      <use href="#sailboat" transform="translate(105 96) scale(.62)" />
      <use href="#sailboat" transform="translate(302 97)" />
      <g filter="url(#ridge)">
        <path fill="#a5d4bc" d="M0 84C58 66 91 122 159 95S231 111 299 108S396 53 480 91V170H0Z" />
        <path fill="#237074" d="M0 85C58 73 91 128 159 99S231 119 299 111S396 62 480 92V170H0Z" />
        <path
          fill="#f4e4b7"
          d="M0 114C58 134 95 86 153 104S227 144 301 119S368 94 411 107Q447 119 480 98V170H0Z"
        />
        <path
          fill="#113f4a"
          d="M0 117C58 137 95 93 153 108S227 148 301 121S368 101 411 110Q447 123 480 101V170H0Z"
        />
      </g>
    </>
  );
}

function Valley() {
  return (
    <>
      <rect width="480" height="170" fill="#f3d6aa" />
      <circle cx="127" cy="56" r="38" fill="#f59b54" />
      <path fill="#fff0cf" d="M0 31h139l-33-4-18 1-28-7-33 5zm316 12h164V28l-49 6-18-2-22 6z" />
      <g filter="url(#ridge)">
        <path fill="#bd8969" d="M0 36Q55 38 120 75T266 79T480 33V170H0Z" />
        <path fill="#7b9275" d="M0 50Q61 78 153 64T346 85L480 54V170H0Z" />
        <path fill="#3d6762" d="M0 66Q106 118 251 90T480 58V170H0Z" />
        <path fill="#234649" d="M0 61Q72 57 194 109T480 85V170H0Z" />
      </g>
      <defs>
        <g id="balloon">
          <path fill="#b83826" d="M-5 28C-10 17-29 6-29-13A29 28 0 0 1 29-13C29 6 10 17 5 28Z" />
          <path fill="#ffe4a0" d="M-4 28C-8 12-39-33 0-41 39-33 8 12 4 28Z" />
          <path fill="#e65f29" d="M-2 28Q-13-34 0-41 13-34 2 28Z" />
          <path fill="#493842" d="M-6 26H6L4 30H-4ZM-5 34H5L4 41H-4Z" />
          <path stroke="#493842" d="M-4 29v6m8-6v6" />
        </g>
      </defs>
      <use href="#balloon" transform="translate(290 51)" />
      <use href="#balloon" transform="translate(202 36) scale(.52)" />
      <use href="#balloon" transform="translate(362 54) scale(.33)" />
    </>
  );
}

function Night() {
  return (
    <>
      <defs>
        <linearGradient id="twilight" x2="0" y2="1">
          <stop stopColor="#172c51" />
          <stop offset=".45" stopColor="#796f9c" />
          <stop offset=".7" stopColor="#f4a475" />
        </linearGradient>
      </defs>
      <rect width="480" height="170" fill="url(#twilight)" />
      {Array.from({ length: 76 }, (_, index) => (
        <circle
          key={index}
          cx={(index * 113) % 480}
          cy={(index * index * 17) % 79}
          r={index % 5 ? 0.65 : 1.35}
          fill="#fff3bf"
        />
      ))}
      <path
        fill="#ffe7a9"
        d="M155 12a29 29 0 1 0 32 42 32 32 0 0 1-32-42M203 48l71-34-67 35-1 5-2-4-5-1z"
      />
      <g filter="url(#ridge)">
        <path fill="#484666" d="M0 37l51 24 42-11 75 42 61-19 36 10 100 7 67-41 48 17v104H0Z" />
        <path fill="#182c45" d="M0 59l84 15 55 41 87-21 68-24 53-1 69 24 64-24v101H0Z" />
      </g>
      <path fill="#eee0ba" d="M287 72V49a28 28 0 0 1 56 0v23Z" />
      <path fill="#8493ac" d="M315 21a28 28 0 0 1 28 28v23h-21V49q0-19-7-28" />
      <path
        fill="#1a2b44"
        d="M284 48h62v5h-62zm9 10h6v8h-6zm12 0h6v8h-6zm12 0h6v8h-6zM310 21q-14 10-14 27h10q0-18 11-27z"
      />
      <path stroke="#1a2b44" strokeWidth="8" d="M303 38l-28-18" />
      <path stroke="#f6cc88" strokeWidth="3" d="M278 15l-7 11" />
    </>
  );
}

function Canyon() {
  return (
    <>
      <rect width="480" height="170" fill="#ffd79a" />
      <circle cx="241" cy="51" r="46" fill="#ed6a32" />
      <g filter="url(#ridge)">
        <path
          fill="#d38151"
          d="M0 70l113-30 8-19h38l6 24 42 15 44 8 36-17 7-24h18l10 26 50-11 108-11v139H0Z"
        />
        <path
          fill="#a64b34"
          d="M0 0h45l9 30 10 4 12 28 80 35 42 24 118-26 52-41 10-41h39l5-13h58v170H0Z"
        />
        <path fill="#61373a" d="M0 22l24 26 70 28 58 45 145 24 91-61 37-29 10-47 45-8v170H0Z" />
      </g>
      <defs>
        <pattern id="trestle" width="32" height="50" patternUnits="userSpaceOnUse" y="79">
          <path
            stroke="#352932"
            strokeWidth="3"
            fill="none"
            d="M0 0h32v50H0zM0 0l32 50M32 0 0 50"
          />
        </pattern>
      </defs>
      <path fill="url(#trestle)" d="M0 78h480v92H0z" />
      <path fill="#282632" d="M0 74h480v6H0zM262 73V51h21v7h15v-8h7v8h6v15z" />
      <path fill="#ffdc8f" d="M266 55h10v8h-10z" />
      <path fill="#fff0cd" d="M305 49Q289 24 238 31T137 10q27 32 94 29t70 11Z" />
      {[96, 151, 206].map((left) => (
        <g key={left} transform={`translate(${left} 54)`}>
          <rect width="53" height="19" fill="#3c2830" />
          <path fill="#b33422" d="M1 3h51v13H1Z" />
          <path stroke="#ffda82" strokeWidth="6" strokeDasharray="5 3" d="M4 9h45" />
        </g>
      ))}
    </>
  );
}

function Forest() {
  return (
    <>
      <rect width="480" height="170" fill="#f6d5a3" />
      <circle cx="194" cy="46" r="39" fill="#e36c35" />
      <path fill="#fff0c9" d="M65 30l42-4 13-5 27 6 51 3zm146 8 45-4 22-5 50 9z" />
      <g filter="url(#ridge)">
        <path fill="#a8a16e" d="M0 26Q76 5 162 61T329 48T480 18V170H0Z" />
        <path fill="#67836b" d="M0 24Q57 74 163 71T328 59T480 31V170H0Z" />
      </g>
      <g stroke="#342e27" strokeWidth="3" fill="none">
        <path d="M273 48l-9 55m39-55 8 55m-37-54 32 27-42 26m38-53-32 27 42 26M261 47h54" />
        <path strokeWidth="1.5" d="M263 47V37h50v10m-26-24V7" />
      </g>
      <path fill="#9d3927" d="M262 30l26-13 26 13zm8 0h36v16h-36z" />
      <path stroke="#ffe5a4" strokeWidth="8" strokeDasharray="6 2" d="M273 35h31" />
      <defs>
        <path
          id="fir"
          d="M0 0-5 20-2 19-9 34-5 33-13 49-8 47-16 64H16L8 47l5 2-8-16 4 1-7-15 3 1Z"
        />
      </defs>
      {["#365c4c", "#163e38"].map((color, row) => (
        <g key={color} fill={color}>
          {Array.from({ length: 73 }, (_, index) => {
            const left = index * 7;
            const top =
              44 +
              row * 21 +
              Math.round(23 * Math.sin(left / 46 - 2 + row)) +
              ((index * 37 + index * index * 7) % 29);
            return (
              <use
                key={index}
                href="#fir"
                transform={`translate(${left} ${top}) scale(${0.8 + row * 0.65} ${(158 - top) / 64})`}
              />
            );
          })}
        </g>
      ))}
    </>
  );
}

const artwork = {
  Alpine: { Illustration: Alpine, sky: "#f8d59c", ink: "#614653", edge: "#977480" },
  Coast: { Illustration: Coast, sky: "#f9e9c4", ink: "#2c7379", edge: "#59b3b0" },
  Valley: { Illustration: Valley, sky: "#f3d6aa", ink: "#3d6762", edge: "#8cae83" },
  Night: { Illustration: Night, sky: "#796f9c", ink: "#172c51", edge: "#7484b1" },
  Canyon: { Illustration: Canyon, sky: "#ffd79a", ink: "#a64b34", edge: "#d67b4b" },
  Forest: { Illustration: Forest, sky: "#f6d5a3", ink: "#365c4c", edge: "#68a38b" },
};

export type Landscape = keyof typeof artwork;
const scenes = Object.keys(artwork) as Landscape[];

export function randomScene() {
  return scenes[Math.floor(Math.random() * scenes.length)];
}

const foreground = {
  Alpine: [
    "M0 66L48 83 83 104 112 109 174 136 225 126 252 128 313 105 353 101 425 67 480 53",
    "M0 82L56 109 91 113 149 135 209 148 279 129 320 127 378 100 399 98 480 67",
    "M0 103L68 122 93 121 167 149 244 159 295 141 339 137 407 105 435 102 480 84",
  ],
  Coast: [
    "M0 121C58 141 95 96 153 112S227 151 301 125S368 105 411 114Q447 127 480 105",
    "M0 130C58 148 93 103 155 121S229 160 303 133S370 114 414 123Q449 135 480 116",
    "M0 141C59 158 92 114 157 132S232 169 306 143S374 125 417 134Q451 146 480 128",
  ],
  Valley: [
    "M0 78Q65 73 179 118T480 88",
    "M0 98Q92 91 194 133T480 107",
    "M0 120Q81 105 192 145T480 126",
  ],
  Night: [
    "M0 77L73 93 130 131 221 108 292 87 352 82 421 110 480 88",
    "M0 96L81 115 142 144 230 120 317 99 359 103 404 122 480 103",
    "M0 120L63 126 153 158 247 135 319 116 362 121 397 135 480 119",
  ],
  Canyon: [
    "M0 83L71 90 79 103 134 110 156 129 227 136 313 119 328 108 401 102 420 87 480 82",
    "M0 97L59 102 78 117 121 119 151 141 249 146 314 132 350 117 425 110 439 98 480 94",
    "M0 112L50 118 69 129 117 133 164 155 265 158 334 142 368 131 441 121 454 111 480 109",
  ],
  Forest: [
    "M0 91Q51 99 104 123T221 117T337 103T480 114",
    "M0 104Q54 111 115 137T229 129T337 118T480 124",
    "M0 121Q62 126 121 150T238 141T350 133T480 139",
  ],
};

function LightEdge({ scene, compact }: { scene: Landscape; compact: boolean }) {
  const motif = scene === "Coast" ? "M0 25q18-14 36 0t36 0" : "M0 14l17 14 7-5 13 10L60 22l12-8";
  const layers = compact ? [motif, motif, motif] : foreground[scene];
  const edge = layers.map((path, index) => (
    <path
      key={index}
      d={`${path}V180H0Z`}
      transform={compact ? `translate(0 ${index * 6})` : undefined}
      opacity={[0.35, 0.67, 1][index]}
    />
  ));
  if (!compact) return <g fill="black">{edge}</g>;
  return (
    <>
      <defs>
        <pattern id="edge" patternUnits="userSpaceOnUse" width="72" height="48">
          {edge}
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#edge)" />
    </>
  );
}

function Pattern({ scene }: { scene: Landscape }) {
  const { sky, ink } = artwork[scene];
  const water = scene === "Coast";
  return (
    <>
      <defs>
        <pattern id="horizon" patternUnits="userSpaceOnUse" width="72" height="48">
          <rect width="72" height="48" fill={sky} />
          <path
            fill={ink}
            d={water ? "M0 20q18-14 36 0t36 0v28H0Z" : "M0 9l17 14 7-5 13 10L60 17l12-8v39H0Z"}
          />
          <path
            className="hidden dark:block"
            fill="none"
            stroke={sky}
            strokeWidth="2"
            d={water ? "M0 28q18-14 36 0t36 0" : "M0 17l17 14 7-5 13 10L60 25l12-8"}
          />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#horizon)" />
    </>
  );
}

export const HeaderArt = memo(function HeaderArt({ scene, compact }: { scene: Landscape; compact: boolean }) {
  const { Illustration } = artwork[scene];
  const contours: Partial<Record<Landscape, string>> = {
    Coast: "M-30-30H510V105C430 162 415 83 318 122S212 150 149 113S61 150-30 114Z",
    Forest: "M-30-30H510V136L430 85 355 115 290 92 199 153 118 121 39 82-30 110Z",
  };
  const contour = compact ? undefined : contours[scene];
  return (
    <div
      aria-hidden="true"
      data-scene={scene}
      className={`pointer-events-none w-full ${compact ? "h-12 opacity-65 dark:opacity-50" : "aspect-[472/170] opacity-90 dark:absolute dark:inset-x-0 dark:top-0 dark:h-full dark:max-h-[36vw] dark:opacity-75 lg:dark:max-h-[174px]"}`}
    >
      <svg
        viewBox={compact ? undefined : "4 0 472 170"}
        preserveAspectRatio="xMidYMin slice"
        className={`h-full w-full ${
          !compact && scene === "Canyon"
            ? "dark:[mask-image:radial-gradient(ellipse_68%_100%_at_50%_0%,black_24%,#000d_45%,transparent_100%)]"
            : contour
              ? "dark:[mask-image:linear-gradient(black,#000d_40%,transparent_99%)]"
              : "dark:[mask-image:linear-gradient(black,#000d_32%,transparent)]"
        }`}
      >
        <defs>
          {contour && (
            <filter id="mist">
              <feGaussianBlur stdDeviation="8" />
            </filter>
          )}
          <mask id="contour">
            <rect
              width="100%"
              height="100%"
              fill="white"
              className={contour ? "dark:hidden" : undefined}
            />
            <g className="dark:hidden">
              <LightEdge scene={scene} compact={compact} />
            </g>
            {contour && (
              <path className="hidden dark:block" d={contour} fill="white" filter="url(#mist)" />
            )}
          </mask>
          <filter id="ridge" colorInterpolationFilters="sRGB">
            <feTurbulence baseFrequency=".18" numOctaves="3" result="noise" />
            <feDisplacementMap
              in="SourceGraphic"
              in2="noise"
              scale="6"
              xChannelSelector="R"
              yChannelSelector="G"
            />
          </filter>
          <filter id="paper">
            <feTurbulence
              type="fractalNoise"
              baseFrequency=".72"
              numOctaves="3"
              stitchTiles="stitch"
            />
            <feColorMatrix type="saturate" values="0" />
          </filter>
        </defs>
        <g mask="url(#contour)">
          {compact ? <Pattern scene={scene} /> : <Illustration />}
          {!compact && (
            <path
              className="dark:hidden"
              fill={artwork[scene].edge}
              d={`${foreground[scene][0]}V180H0Z`}
            />
          )}
          <rect width="100%" height="100%" filter="url(#paper)" className="mix-blend-multiply" />
        </g>
      </svg>
    </div>
  );
});
