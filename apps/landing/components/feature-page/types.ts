import type { ReactNode } from "react";

// Shape of a finished feature page. Layouts and budgets: docs/specs/landing-feature-pages.md.
export type Caption = { title: string; body: string };
export type Cell = Caption & { mock: ReactNode };

export type Layout =
  | { kind: "stage"; mock: ReactNode; caption?: Caption; cells?: Cell[] }
  | { kind: "cells"; cells: Cell[]; /** Three cells in equal columns from 1280px, each mock beside its caption from 768px; not numbered steps. */ plain?: boolean }
  | { kind: "tabs"; tabs: Cell[] }
  /** A drawn diagram, not product UI, so it stays readable to screen readers; under it a caption beside one mock, or caption cells. */
  | ({ kind: "diagram"; diagram: ReactNode } & ({ mock: ReactNode; caption: Caption } | { /** Caption cells under the diagram, in place of the caption beside one mock. */ cells: Cell[] } | { /** Two captions side by side under the diagram, for practices the diagram itself shows. */ captions: [Caption, Caption] }))
  | { kind: "split"; mock: ReactNode; side: "left" | "right"; /** Under the body, in the copy column. */ aside?: ReactNode; /** Copy left, beside the mock only from 1280px. */ wide?: boolean; /** Under the link, at the foot of the copy column from 1280px; two captions stack. */ caption?: Caption | Caption[] };

/** `soon` adds a "Coming soon" tag to the label. */
export type Section = { label: string; soon?: boolean; title: string; body: string; link?: { href: string; label: string } } & Layout;

export type FeaturePageContent = {
  h1: string;
  /** A small crop beside the hero copy. */
  hero?: ReactNode;
  sections: Section[];
  details: { label: string; items: string[] }[];
  docs: { href: string; label: string };
  /** Where a reader goes to try it, under the docs link. */
  start?: { href: string; label: string };
  /** Slugs of the two feature pages linked at the close. */
  neighbours: [string, string];
};
