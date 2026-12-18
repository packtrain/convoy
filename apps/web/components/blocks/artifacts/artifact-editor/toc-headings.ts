export type TocHeading = {
  id: string;
  depth: 1 | 2 | 3 | 4 | 5 | 6;
  title: string;
};

// The MDXEditor-era prefix, so `#mdx-heading-…` links people shared still land.
const ID_PREFIX = "mdx-heading";

/** Headings read from the doc, with stable slug ids. Empty titles are skipped, as in the DOM lookup. `*_~` drop out of the id, as MDXEditor's did. */
export function tocHeadingsFromTitles(entries: Array<{ depth: TocHeading["depth"]; title: string }>): TocHeading[] {
  const slugCounts = new Map<string, number>();
  const usedSlugs = new Set<string>();
  return entries
    .map(({ depth, title }) => ({ depth, title: title.replace(/\s+/g, " ").trim() }))
    .filter(({ title }) => title)
    .map(({ depth, title }) => ({ id: `${ID_PREFIX}-${uniqueSlug(slugify(title.replace(/[*_~]/g, "")), slugCounts, usedSlugs)}`, depth, title }));
}

function slugify(value: string) {
  const slug = value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  return slug || "heading";
}

/** The slug, or `-2`, `-3`… on repeats, skipping any id already given out (`Plan`, `Plan`, `Plan 2`). */
function uniqueSlug(slug: string, counts: Map<string, number>, used: Set<string>) {
  let count = counts.get(slug) ?? 0;
  let candidate: string;
  do {
    count += 1;
    candidate = count === 1 ? slug : `${slug}-${count}`;
  } while (used.has(candidate));
  counts.set(slug, count);
  used.add(candidate);
  return candidate;
}
