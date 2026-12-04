import type { ReactNode } from "react";

// Shape of a finished feature page. Layouts and budgets: docs/specs/landing-feature-pages.md.
export type Caption = { title: string; body: string };
export type Cell = Caption & { mock: ReactNode };

export type Layout =
  | { kind: "stage"; mock: ReactNode; caption: Caption; cells?: Cell[] }
  | { kind: "tabs"; tabs: Cell[] }
  | { kind: "split"; mock: ReactNode; side: "left" | "right" };

export type Section = { label: string; title: string; body: string; link?: { href: string; label: string } } & Layout;

export type FeaturePageContent = {
  h1: string;
  sections: Section[];
  details: { label: string; items: string[] }[];
  docs: { href: string; label: string };
  /** Slugs of the two feature pages linked at the close. */
  neighbours: [string, string];
};
