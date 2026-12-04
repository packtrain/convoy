# Landing feature pages

The landing site gets one page per feature area at `/features/<slug>`, reached
from a menu under the header's Features link. The model is Linear's product
menu: a title and a short line per area, each opening a page that sells that
area. Planning record: OS-2735.

Status: the menu and ten pages are built behind a toggle. Tasks and lists
(OS-2745) is finished. The other nine are stubs.

## Toggle

`LANDING_FEATURE_PAGES=1` at build time turns the feature on
(`featurePagesEnabled` in `apps/landing/lib/features.ts`). Any other value
leaves the site as it was: the header keeps its plain Features link to
`/#features`, `/features/*` returns 404, and the sitemap lists no feature page.
It is a build-time variable like `LANDING_REPO_URL`, because every landing page
is prerendered. Remove the toggle once the pages are written.

## Pages

`featurePages` in `lib/features.ts` is the one list behind the menu, the
routes and the sitemap. Each page has a `slug`, a `title` and a `tagline` (the
menu's second line, with no full stop). A stub has `blocks`, the headlines of
the sections the finished page will have. A finished page has a
`description` instead: its hero sentence and its meta description, 160
characters at most.

The ten pages, in menu order: Tasks and lists, Plans and artifacts, Agent
threads, Environments, Agents and skills, Multi-agent work, Checks and
evidence, Watch Tower, Pull requests, Self-hosting. Recurring tasks and
triggers get no page until they ship.

A stub shows the title as its `h1`, the tagline, and one section per block
with placeholder text. It uses the changelog's page shell and metadata helper
(`app/changelog/entries.tsx`), so it has its own title, description, canonical
and Open Graph URL.

## Finished pages

The writing and mock rules are the feature page framework (artifact on
OS-2744). `app/features/[slug]/page.tsx` maps a slug to its content; a slug
with no content renders the stub. Content for a page lives beside the route
(`tasks-and-lists.tsx`) as a `FeaturePageContent`: the `h1`, the sections, the
details lists, one docs link and two neighbour slugs.

`components/feature-page` renders it. Its `index.ts` exports
`FeaturePageView` and the content type. The page reads top to bottom:

- **Hero.** The page title as a small label, the `h1`, the `description`.
- **Sections.** Each has a label, an `h2`, a body and at most one link. The
  section `kind` picks its layout:
  - `stage`: the label and `h2` left, body right, then a framed stage. The mock
    sits at its product size, offset from the top left and cropped at the right
    and bottom, with the caption over the faded bottom edge. The caption has
    its own solid backing, so mock text never shows through it. Optional
    caption cells follow, two across, each a small fragment above its
    caption. A fragment starts on the caption's left inset and fades out
    where the cell crops it on the right.
  - `tabs`: the same head, then tabs in a 320px column beside a 520px frame
    that shows the selected tab's mock. All panels are in the HTML; the first
    is shown before scripts run. Arrow keys move between tabs.
  - `split`: the copy in a 320px column beside the mock, `side` left or right.
- **Details.** Plain lists under a label, for facts the sections leave out.
- **Close.** The docs link, the GitHub button, and the two neighbour pages
  with their title and tagline.

Stage and caption-cell mocks are `aria-hidden` and `inert`. Tab and split
mocks stay interactive. Bodies and captions write keys between backticks,
and the page draws them as keycaps; details items draw them as code. The
modifier key is written `Ctrl/⌘`, so it reads on Windows, Linux and a Mac. On a
phone the mocks keep their size and crop at the right edge; the page never
scrolls sideways. Below 640px a stage mock is 640px wide, so the product's
narrow layout applies.

### Tasks and lists

Four sections: Lists (stage with sections and an expanded parent, then the
row menu's Move to backlog and the Priority and Label columns), Views (tabs:
Table and the Board by status, assignee and priority), Keyboard (stage with
Find task open over the Table, then a subtask title in edit mode and the bulk
toolbar), and Agents (split with the task assignment preview). The mocks reuse
`ProjectOrganizationPreview`, which takes `sections` and `groupBy` for this
page, and crops in `project-organization/fragments.tsx`. Each crop names its
`apps/web` source. The crops also show on `/playground/project-organization`.

Copy differs from the outline in the framework where the product does:

- `C` adds a task at the top of the List, and `N` opens the new task dialog.
- `Space` toggles the selected task between Done and To Do.
- Tasks can be grouped by priority, type and label but not filtered by them.
- The row menu has "Move to backlog" and a "Move to" submenu; there is no
  "Move to List" item.
- A task has one Label; Tags are a separate field.
- "Sprint" is not product vocabulary, so the examples are a release and a
  milestone.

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

`components/feature-page/feature-page.test.mjs` needs the same build. It
checks the Tasks and lists page: one `h1`, no images, decorative mocks with no
buttons, the tabs and their Board columns, the docs and neighbour links, and
no sideways scroll at 390px. `project-organization-preview.test.mjs` checks
section grouping and the Board columns per grouping.

`components/features-menu.test.mjs` needs a build with the toggle on and skips
otherwise. It drives the built site in Chromium: a pause on the diagonal to
the first and last column keeps the menu open, a sideways move to Changelog
closes it, and it covers Escape, keyboard focus and choosing a page.
