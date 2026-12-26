const ink = "#1b3038",
  ivory = "#fff0cd",
  rust = "#ad4b2f",
  pine = "#31635f",
  sand = "#d7a467";

function Invitation() {
  return (
    <>
      <path d="M-10 43Q90 3 130 52T224 55" fill="none" stroke={ink} strokeWidth="2" strokeDasharray="6 5" />
      <path fill={rust} d="M170 36L263 9L226 69L207 54L193 64L194 45Z" />
      <path fill={ivory} d="M170 36L263 9L194 45ZM203 48L263 9L226 69Z" />
      <path fill="#6d3430" d="M193 64L203 48L212 54Z" />
      {(
        [
          [277, 38, 0.8, pine],
          [352, 36, 0.85, rust],
          [314, 26, 1, ink],
        ] as const
      ).map(([x, y, s, color]) => (
        <g key={x} transform={`translate(${x} ${y}) scale(${s})`} fill={color}>
          <circle r="12" />
          <path d="M-28 64L-25 31Q-23 17 -6 15H6Q23 17 25 31L28 64Z" />
        </g>
      ))}
      <path stroke={ink} strokeWidth="5" d="M382 13V37M370 25H394" />
    </>
  );
}

function Machine() {
  return (
    <>
      <path stroke={ink} strokeWidth="3" strokeDasharray="6 5" d="M180 45H302" />
      <path fill={rust} d="M237 45l-10-7v14zm22 0 10-7v14z" />
      <rect x="96" y="13" width="109" height="64" rx="5" fill={ink} />
      <path fill={pine} d="M102 19H199V68H102Z" />
      <path fill="none" stroke={ivory} strokeWidth="5" d="M116 32l13 10-13 10m21-1h23" />
      <path fill={ink} d="M80 75h141l-8 9H88Z" />
      {[11, 35, 59].map((y) => (
        <g key={y} transform={`translate(287 ${y})`}>
          <rect width="90" height="22" rx="3" fill={ink} />
          <circle cx="12" cy="11" r="4" fill={sand} />
          <path stroke={ivory} strokeWidth="2" d="M26 11h18m22-5v10m5-10v10m5-10v10" />
        </g>
      ))}
    </>
  );
}

function Branches() {
  return (
    <>
      <path d="M0 62H480" stroke={ink} strokeWidth="6" />
      <path d="M130 62C168 62 157 21 198 21H278C319 21 308 62 346 62" stroke={rust} strokeWidth="6" fill="none" />
      {[64, 130, 198, 278, 346, 412].map((x) => (
        <circle
          key={x}
          cx={x}
          cy={x === 198 || x === 278 ? 21 : 62}
          r="9"
          fill={ivory}
          stroke={x === 198 || x === 278 ? rust : ink}
          strokeWidth="5"
        />
      ))}
      <path stroke={ink} strokeWidth="5" d="M226 51l12 11-12 11m19-22 12 11-12 11" fill="none" />
    </>
  );
}

function Agent() {
  return (
    <>
      <path d="M103 90h86l-12-19h-62z" fill={ink} />
      <path d="M147 75L174 19L246 36" stroke={ink} strokeWidth="21" fill="none" />
      <path d="M147 75L174 19L246 36" stroke={sand} strokeWidth="12" fill="none" />
      {[
        [147, 69],
        [174, 19],
        [246, 36],
      ].map(([x, y]) => (
        <circle key={x} cx={x} cy={y} r="10" fill={rust} stroke={ink} strokeWidth="6" />
      ))}
      <path d="M246 44v7l-12 8 4 10m8-18 12 8-4 10" fill="none" stroke={ink} strokeWidth="5" />
      <rect x="280" y="19" width="91" height="64" rx="4" fill={ink} />
      <path d="M305 39l-10 10 10 10m40-20 10 10-10 10m-13-28-14 35" fill="none" stroke={ivory} strokeWidth="5" />
    </>
  );
}

function Automation() {
  return (
    <>
      <path stroke={ink} strokeWidth="4" d="M0 49H480" />
      {[116, 364].map((x) => (
        <g key={x} transform={`translate(${x} 49)`}>
          <rect x="-22" y="-22" width="44" height="44" rx="6" fill={ivory} stroke={ink} strokeWidth="5" />
          {x === 364 && <path d="M-12 0l9 9 16-19" fill="none" stroke={pine} strokeWidth="6" />}
        </g>
      ))}
      <path d="M159 40l12 9-12 9m150-18 12 9-12 9" stroke={ink} strokeWidth="5" fill="none" />
      <g transform="translate(240 49)" fill={ink}>
        {Array.from({ length: 12 }, (_, i) => (
          <rect key={i} transform={`rotate(${i * 30})`} x="-6" y="-43" width="12" height="14" />
        ))}
        <circle r="35" />
        <circle r="27" fill={sand} />
        <path d="M4-23L-14 3H-2L-6 23L15-6H2Z" />
      </g>
    </>
  );
}

function Schedule() {
  return (
    <>
      <rect x="192" y="14" width="96" height="72" rx="5" fill={ivory} />
      <path d="M192 14h96v21h-96Z" fill={rust} />
      <path d="M211 6v17m58-17v17" stroke={ink} strokeWidth="7" />
      {[207, 225, 243, 261].map((x) => (
        <path key={x} d={`M${x} 47h10m-10 17h10`} stroke={x === 225 ? rust : ink} strokeWidth="9" />
      ))}
      <path d="M178 21q-45 24 0 53m124 0q45-24 0-53" stroke={ivory} strokeWidth="5" fill="none" />
      <path d="M181 80l-22-4 17-15zm118-65 22 4-17 15z" fill={ivory} />
    </>
  );
}

function Sections() {
  return (
    <g transform="translate(132 -10)">
      <rect x="5" y="5" width="216" height="116" rx="5" fill={ink} />
      <rect width="216" height="116" rx="5" fill={ivory} />
      {[pine, rust].map((color, i) => (
        <g key={color} transform={`translate(0 ${i * 57})`}>
          <rect width="216" height="23" rx="3" fill={color} />
          <path d="M12 8l7 7 7-7" stroke={ivory} fill="none" strokeWidth="3" />
          <path d={i ? "M35 12h66" : "M35 12h88"} stroke={ivory} strokeWidth="6" />
          {[0, 1].map((row) => (
            <g key={row} transform={`translate(36 ${32 + row * 15})`}>
              <circle r="4.5" stroke={color} fill={row === 0 && i === 0 ? color : "none"} strokeWidth="2" />
              <path d={`M13 0h${[99, 67, 82, 110][2 * i + row]}`} stroke={ink} strokeWidth="4" />
              <circle cx="163" r="4" fill={row ? sand : color} />
            </g>
          ))}
        </g>
      ))}
    </g>
  );
}

function Board() {
  return (
    <>
      {[ink, rust, pine].map((color, i) => (
        <g key={color} transform={`translate(${102 + i * 94} -7)`}>
          <rect width="87" height="110" rx="5" fill={color} />
          <circle cx="12" cy="12" r="4" fill={sand} />
          <path d="M22 12h38" stroke={ivory} strokeWidth="4" />
          {Array.from({ length: [3, 1, 2][i] }, (_, row) => (
            <g key={row} transform={`translate(6 ${23 + row * 27})`}>
              <rect width="75" height="23" rx="3" fill={ivory} />
              <path stroke={color} strokeWidth="3" d={`M6 8h${row ? 35 : 45}M6 15h22`} />
              <circle cx="65" cy="13" r="5" fill={sand} />
            </g>
          ))}
        </g>
      ))}
    </>
  );
}

function Compass() {
  return (
    <>
      <path stroke={ink} strokeWidth="3" strokeDasharray="7 7" fill="none" d="M0 65Q83 17 153 51T311 68T480 30" />
      <circle cx="240" cy="57" r="48" fill={ivory} stroke={ink} strokeWidth="7" />
      <g transform="translate(240 57)">
        {Array.from({ length: 24 }, (_, i) => (
          <path key={i} transform={`rotate(${i * 15})`} d={i % 3 ? "M0-42v4" : "M0-42v9"} stroke={ink} strokeWidth="2" />
        ))}
        <path d="M-9-7L21-30 9 7Z" fill={rust} />
        <path d="M-9-7L-21 30 9 7Z" fill={ink} />
      </g>
    </>
  );
}

const dawn = ["#edd3a6", "#cc8460", "#8c5746", "#593f3d"];
const mist = ["#c1d5cb", "#7b9e95", "#496d6e", "#1b414b"];
const valley = ["#e7cca6", "#b2a17b", "#697c62", "#354c47"];
const night = ["#697696", "#465475", "#343951", "#212735"];
const subjects = {
  start: [Compass, valley],
  invite: [Invitation, dawn],
  machine: [Machine, mist],
  github: [Branches, valley],
  agent: [Agent, dawn],
  automation: [Automation, mist],
  repeat: [Schedule, night],
  sections: [Sections, valley],
  board: [Board, dawn],
} as const;

// All scenes on the page share these SVG filters.
export function PaperFilters() {
  return (
    <svg width="0" height="0" aria-hidden className="absolute">
      <defs>
        <filter id="ridge" colorInterpolationFilters="sRGB">
          <feTurbulence baseFrequency=".18" numOctaves="3" result="noise" />
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="6" xChannelSelector="R" yChannelSelector="G" />
        </filter>
        <filter id="paper">
          <feTurbulence type="fractalNoise" baseFrequency=".72" numOctaves="3" stitchTiles="stitch" />
          <feColorMatrix type="saturate" values="0" />
        </filter>
      </defs>
    </svg>
  );
}

export function Preview({ kind }: { kind: string }) {
  const [Subject, [sky, far, mid, near]] = subjects[kind as keyof typeof subjects];
  const index = Object.keys(subjects).indexOf(kind);

  return (
    <svg
      viewBox={kind === "start" ? "5 0 470 120" : "5 0 470 145"}
      preserveAspectRatio="xMidYMin slice"
      aria-hidden
      className={`h-full w-full opacity-90 saturate-65 dark:opacity-80 ${kind === "start" ? "[mask-image:linear-gradient(black_60%,transparent)]" : ""}`}
    >
      <rect width="480" height="160" fill={sky} />
      <g transform={index % 2 ? "translate(480) scale(-1 1)" : undefined}>
        <circle cx="68" cy="37" r="26" fill={ivory} opacity=".8" />
        <path fill={ivory} opacity=".7" d="M18 28l44-5 15 2 20-1 38 4zm294-10 64-4 10-3 22 4 50 3Z" />
        <g filter="url(#ridge)" transform={kind === "start" ? undefined : "translate(0 22)"}>
          <path fill={far} d={`M0 ${25 + index * 3}l45 9 29-14 54 38 41-6 78 22 87-7 59-36 20 7 41-24 26 7V160H0Z`} />
          <path fill={mid} d={`M0 ${48 - index * 3}Q88 69 154 65T309 78L416 52 480 ${34 + index * 3}V160H0Z`} />
          <path fill={near} d="M0 59l49 8 63 15 97 5 97-5 75-2 99-26v106H0Z" />
        </g>
      </g>
      <g transform={kind === "start" ? undefined : "translate(0 24)"}>
        <Subject />
      </g>
      <rect width="480" height="160" filter="url(#paper)" className="mix-blend-multiply" />
    </svg>
  );
}
