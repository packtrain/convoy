// CI has no next-env.d.ts, and there vite/client types *.webp as a string.
/// <reference types="next/image-types/global" />
import professional from "./portraits.webp";
import { memo } from "react";
import { cn } from "@/lib/utils";

// Each silhouette fits a 16px grid, including the small version in the chat header.
const characters = {
  Inky: {
    colors: ["#ac89ff", "#7954d9", "#dbc6ff"],
    rows: [
      "     aaaaaa",
      "   aacccaaaaa",
      "  aaccaaaaaaaa",
      "  acaaaaaaaaab",
      " aaaaaaaaaaaaab",
      " aaaaXXaaaXXaab",
      " aaaaXXaaaXXaab",
      " aaaaXXaaaXXaab",
      " aaaaaaaaaaaaab",
      "  baaaaaaaaaab",
      " aaaaabaaaabaaab",
      "aaabaabbaabbaabb",
      "aabbbaa bb aab b",
      " bb  bb    bb",
    ],
  },
  Ember: {
    colors: ["#ff974b", "#e05a28", "#ffefd2"],
    rows: [
      " aa          aa",
      " aba        aba",
      " abba      abba",
      " abbaaaaaaaabba",
      " aaaaaaaaaaaaaa",
      " aaaaaaaaaaaaaa",
      "aaaaXXaaaaXXaaaa",
      "caaaXXaaaaXXaaac",
      "ccaaaaaaaaaaaacc",
      " ccccaaaaaacccc",
      "  cccccXXccccc",
      "    cccccccc",
      "      bbbb",
    ],
  },
  Moss: {
    colors: ["#60d99a", "#279970", "#bff591"],
    rows: [
      "  aaaa    aaaa",
      " acaaaa  acaaaa",
      " acXXaaaaaaXXaa",
      " aaXXaaaaaaXXaa",
      "aaaaaaaaaaaaaaaa",
      "aaabaaaaaaaaabaa",
      "aaaaaaaaaaaaaaaa",
      "baacccccccccaab",
      " baaccccccccaab",
      " bbaaccccccaabb",
      "aabbaaabbaabbaaa",
      "bbb bbb  bbb bbb",
    ],
  },
  Tide: {
    colors: ["#54bcff", "#367bde", "#bcefff"],
    rows: [
      "      aa aa",
      "        a",
      "    aaaaaaaa",
      "   accaaaaaaa",
      "  acaaaaaaaaaa",
      "  aaaaaaaaaaaa",
      "a aaaXXaaaXXaa",
      "aaaaaXXaaaXXaaa",
      " baaaaaaaaaaaaab",
      "  baccccccccccb",
      "   bbccccccccb",
      "     bbbbbbb",
    ],
  },
  Mochi: {
    colors: ["#ff90c5", "#df579f", "#ffd3dc"],
    rows: [
      "   aa      aa",
      "  acca    acca",
      "  acca    acca",
      "  acca    acca",
      "  aaaa    aaaa",
      "  aaaaaaaaaaaa",
      " aaaaaaaaaaaaaa",
      " aaaaaaaaaaaaaa",
      "aaaaXXaaaaXXaaaa",
      "aaaaXXaaaaXXaaaa",
      "aaccaaaXXaaaccaa",
      " baaaaaaaaaaaab",
      "  bbaaaaaaaabb",
      "    bbbbbbbb",
    ],
  },
  Pip: {
    colors: ["#ffda52", "#ef922e", "#fff4a0"],
    rows: [
      "       a aa",
      "      aaaa",
      "    aaaaaaaa",
      "   accaaaaaaa",
      "  acaaaaaaaaaa",
      "  aaaXXaaaXXaa",
      " aaaaXXaaaXXaaa",
      "aaaaaaabbbbaaaa",
      "baaaccccccccaab",
      " baaccccccccaab",
      "  baaccccccaab",
      "    aaaaaaaa",
      "    bb    bb",
    ],
  },
  Coral: {
    colors: ["#ff7367", "#dc3f51", "#ffc59a"],
    rows: [
      "a a          a a",
      "aaa aa    aa aaa",
      "aaa XX    XX aaa",
      " b  XX    XX  b",
      " baaaaaaaaaaaab",
      "  aaaaaaaaaaaa",
      "aaaaacccccaaaaaa",
      "a baaaaaaaaaab a",
      "  abbbbbbbbbba",
      " aa  aa  aa  aa",
      " b   b    b   b",
    ],
  },
  Nimbus: {
    colors: ["#8999ff", "#5966ce", "#c5d7ff"],
    rows: [
      "     aaaaaa",
      "   aacccaaaaa",
      "  aaccaaaaaaaa",
      "  acaaaaaaaaaa",
      " aaaaaaaaaaaaaa",
      " aaaXXaaaaXXaaa",
      " aaaXXaaaaXXaaa",
      " aaaXXaaaaXXaaa",
      " aaaaaaXXaaaaaa",
      " aaaaaaaaaaaaaa",
      " aaaaaaaaaaaaaa",
      "aabaabbaaabbaaba",
      "abb bb  bbb  bba",
    ],
  },
};

const developers = {
  Shell: {
    colors: ["#65e5a7", "#249574", "#183342"],
    rows: [
      " aaaaaaaaaaaaaa",
      "aaaaaaaaaaaaaaaa",
      "abbbbbbbbbbbbbba",
      "acccccccccccccca",
      "acacccccccccccca",
      "accaacccccccccca",
      "acccaaccccccccca",
      "accaacccccccccca",
      "acacccccaaaaacca",
      "acccccccccccccca",
      "baaaaaaaaaaaaaab",
      " bbbbbbbbbbbbbb",
    ],
  },
  Disk: {
    colors: ["#9685ff", "#6050ca", "#e6e5ff"],
    rows: [
      "aaaaaaaaaaaaa",
      "aabccccccccbaa",
      "aabccccXXccbaaa",
      "aabccccXXccbaaa",
      "aabccccccccbaaa",
      "aaabbbbbbbbaaaa",
      "aaaaaaaaaaaaaaa",
      "aacccccccccccaa",
      "aacccXcccXcccaa",
      "aacccXcccXcccaa",
      "aacccccccccccaa",
      "aacccccccccccaa",
      "bacccccccccccab",
      " bbbbbbbbbbbbb",
    ],
  },
  Bug: {
    colors: ["#ff7069", "#ad3950", "#fff3e1"],
    rows: [
      "   a       a",
      "    a     a",
      "     aaaaa",
      "    acXacXa",
      " a  acXacXa  a",
      "  aaaaaaaaaaa",
      "   aaabXbaaa",
      "aaaaaaaXaaaaaaa",
      "   aaaaXaaaa",
      "  abbaaXaabba",
      " a abaaXaaba a",
      " a  abbXbba  a",
      "     bbbbb",
    ],
  },
  Chip: {
    colors: ["#42cdcc", "#237598", "#154862"],
    rows: [
      "   a a a a a",
      "   a a a a a",
      "  aaaaaaaaaaa",
      "aaacccccccccaaa",
      "  acaacccaaca",
      "aaacaacccaacaaa",
      "  accccccccca",
      "aaacccaaacccaaa",
      "  accccccccca",
      "aaacccccccccaaa",
      "  bbbbbbbbbbb",
      "   b b b b b",
      "   b b b b b",
    ],
  },
  Kernel: {
    colors: ["#6caaff", "#405bd1", "#e0f6ff"],
    rows: [
      "    aaaaaaaa",
      "   aaccaaaaaa",
      "  aacaaaaaaaaa",
      "  aaaaaaaaaaaa",
      "  aaccccccccaa",
      " aaaXXccccXXaaa",
      " aaaXXccccXXaaa",
      " aaccccbbccccaa",
      "aabccccccccccbaa",
      "abbcccccccccc bba",
      "b babccccccbab b",
      "   bbbbbbbbbb",
      "  aaaa    aaaa",
    ],
  },
  Coffee: {
    colors: ["#ffb557", "#bc6044", "#ffefd7"],
    rows: [
      "    c    c",
      "   c    c",
      "    c    c",
      " aaaaaaaaaaa",
      " abbXXXXXXbb aa",
      " aaaaaaaaaaaaaaa",
      " aacXaaaXacaa  a",
      " aacXaaaXacaa  a",
      " aaaaaaaaaaaaaaa",
      " aaaaaaaaaaa",
      "  bbbbbbbbb",
      "cccccccccccccc",
      " bbbbbbbbbbbb",
    ],
  },
  Braces: {
    colors: ["#ff8bcf", "#b254c4", "#ffe3f3"],
    rows: [
      "    aaa  aaa",
      "   aaa    aaa",
      "   aa      aa",
      "   aa      aa",
      "   aa c  c aa",
      " aaa  c  c  aaa",
      "  aa        aa",
      "   aa  cc  aa",
      "   aa      aa",
      "   bb      bb",
      "   bbb    bbb",
      "    bbb  bbb",
    ],
  },
  Node: {
    colors: ["#b2de60", "#52a572", "#eeffaf"],
    rows: [
      "       aa",
      "     aaaaaa",
      "   aaaccaaaaa",
      " aaacccaaaaaaa",
      " aaacaaaaaaaaab",
      " aaaaXXaaaXXaab",
      " aaaaXXaaaXXaab",
      " baaaaaaaaaaaab",
      " baaacaaaaacaab",
      " bbaaacccccaabb",
      "   bbaaaaaabb",
      "     bbaabb",
      "       bb",
    ],
  },
};

export const palette = {
  Violet: ["#b295ff", "#8053dc", "#eadfff"],
  Blue: ["#6bb5ff", "#4466c9", "#cbebff"],
  Mint: ["#55dab0", "#218b82", "#bcffeb"],
  Lime: ["#aedf63", "#668e33", "#edffb3"],
  Gold: ["#ffca56", "#df8521", "#fff5be"],
  Coral: ["#ff876e", "#d44945", "#ffd4b6"],
  Pink: ["#ff92ca", "#ba4f9a", "#ffe1f5"],
  Silver: ["#bbc5d5", "#697793", "#edf2ff"],
};
export type Tint = keyof typeof palette;
const pixels = { ...characters, ...developers };
const people = ["Avery", "Eli", "Mei", "Ravi", "Grace", "Andre", "Clara", "Kai"] as const;
export type Character = keyof typeof pixels | (typeof people)[number];
export const collections = {
  Portraits: people,
  Critters: Object.keys(characters) as (keyof typeof characters)[],
  "Dev kit": Object.keys(developers) as (keyof typeof developers)[],
};

export function isPixel(value: Character): value is keyof typeof pixels {
  return value in pixels;
}

export const AssistantAvatar = memo(function AssistantAvatar({
  portrait,
  tint,
  className,
}: {
  portrait: Character;
  tint?: Tint;
  className?: string;
}) {
  if (!isPixel(portrait)) {
    const index = people.indexOf(portrait);
    return (
      <span
        aria-hidden
        className={cn("block size-10 shrink-0 rounded-full", className)}
        style={{
          backgroundImage: `url(${professional.src})`,
          backgroundSize: "400% 200%",
          backgroundPosition: `${((index % 4) * 100) / 3}% ${index < 4 ? 0 : 100}%`,
        }}
      />
    );
  }
  const { rows } = pixels[portrait];
  const colors = tint ? palette[tint] : pixels[portrait].colors;
  return (
    <svg
      aria-hidden
      viewBox={`0 ${(rows.length - 16) / 2} 16 16`}
      shapeRendering="crispEdges"
      className={cn("size-10 shrink-0", className)}
    >
      {["a", "b", "c", "X"].map((key, i) => (
        <path
          key={key}
          fill={colors[i] ?? "#1a1627"}
          d={rows
            .map((row, y) => Array.from(row, (cell, x) => (cell === key ? `M${x} ${y}h1v1h-1z` : "")).join(""))
            .join("")}
        />
      ))}
    </svg>
  );
});
