# Landing feature pages

The landing site gets one page per feature area at `/features/<slug>`, reached
from a menu under the header's Features link. The model is Linear's product
menu: a title and a short line per area, each opening a page that sells that
area. Planning record: OS-2735.

Status: the menu and ten stub pages are built behind a toggle. The page copy
and previews are not written.

## Toggle

`LANDING_FEATURE_PAGES=1` at build time turns the feature on
(`featurePagesEnabled` in `apps/landing/lib/features.ts`). Any other value
leaves the site as it was: the header keeps its plain Features link to
`/#features`, `/features/*` returns 404, and the sitemap lists no feature page.
It is a build-time variable like `LANDING_REPO_URL`, because every landing page
is prerendered. Remove the toggle once the pages are written.

## Pages

`featurePages` in `lib/features.ts` is the one list behind the menu, the
routes and the sitemap. Each page has a `slug`, a `title`, a `tagline` (the
menu's second line, with no full stop) and `blocks`, the headlines of the
sections the finished page will have.

The ten pages, in menu order: Tasks and lists, Plans and artifacts, Agent
threads, Environments, Agents and skills, Multi-agent work, Checks and
evidence, Watch Tower, Pull requests, Self-hosting. Recurring tasks and
triggers get no page until they ship.

A stub shows the title as its `h1`, the tagline, and one section per block
with placeholder text. It uses the changelog's page shell and metadata helper
(`app/changelog/entries.tsx`), so it has its own title, description, canonical
and Open Graph URL.

A finished page keeps the same order: one claim with a large product preview,
then a section per block that says what the feature does, how it does it and
what it helps with, then a link to the docs. The previews in
`components/product-preview` already cover every page.

## Menu

`components/features-menu.tsx` replaces the Features link when the toggle is
on. The panel hangs below the header across the page's 1200px column, five
columns of two cells. The columns read plan, run, scale up, verify, ship, and
the list runs down each column.

- Hovering Features with a mouse opens the panel. Clicking Features still goes
  to the feature index on the homepage, and closes the panel.
- The panel stays open while the cursor is on Features, on the panel, or
  inside the triangle between the cursor's last position on Features and the
  panel's two top corners. A diagonal move to a far cell stays inside that
  triangle. Outside it, the panel closes after 150 ms unless the cursor comes
  back.
- Focusing Features opens the panel and Tab walks its links. It closes when
  focus leaves, and a mouse move does not close it while keyboard focus is
  inside. Escape closes it.
- Choosing a page closes it.
- The closed panel stays in the HTML, hidden, so crawlers find the links.

Below 768px the hover menu is gone. The header's phone menu
([landing-hero.md](landing-hero.md)) lists the ten page titles in two columns
under its Features link, without taglines. Touch devices wider than that go to
the feature index on tap.

## Verification

`app/seo.test.mjs` follows the build it reads. With the toggle off it checks
that no feature page was prerendered or listed and that the header has no
menu. With it on it checks each page's canonical, title, description, single
`h1` and sitemap entry.

`components/features-menu.test.mjs` needs a build with the toggle on and skips
otherwise. It drives the built site in Chromium: a pause on the diagonal to
the first and last column keeps the menu open, a sideways move to Changelog
closes it, and it covers Escape, keyboard focus and choosing a page.
