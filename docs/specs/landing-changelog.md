# Landing changelog

`https://convoy.build/changelog` lists what shipped, one entry per day, newest
first. The format follows Conductor's changelog
(`conductor.build/changelog`) in the landing site's styling. Planning record:
OS-2504.

## Entries

Entries live in `apps/landing/lib/changelog.ts` as typed data, newest first.
Each has:

- `date`: the UTC day of the commits, `YYYY-MM-DD`. It is also the entry's
  URL, `/changelog/2026-11-28`.
- `title`: the day's headline change, 2 to 6 words.
- `summary`: 1 or 2 short sentences on the headline change.
- `sections`: `New`, `Improvements` and `Fixes`, in that order, each a list of
  items. An item is one short sentence, two at most. Empty sections are left
  out. An entry runs about 100 words.
- `image`, optional: a screenshot of the headline change, with alt text. The
  file is `public/images/changelog/<date>-<slug>.png`, where the slug is a few
  words naming the change (`2026-12-02-agent-credit.png`). It is captured from
  a 1440px-wide viewport, 900px tall or shorter, at 2x pixel density in dark
  mode. It frames the part of
  the screen that shows the change, such as the thread pane with its menu open,
  as an element screenshot at least 800px wide (1600 device pixels). The full
  viewport (2880x1800) is for a change that spans the page, such as a layout
  or navigation change. The page reads each PNG's size from its header at
  build time, so a shot keeps its own aspect ratio. It shows below the summary
  as the PNG itself: `next/image` re-encodes to lossy WebP, which blurs UI
  text. Clicking it opens it at its CSS size in a lightbox, a native
  `<dialog>` (`app/changelog/screenshot.tsx`). Escape, the close button or a
  click anywhere closes it.
- An entry can use a GIF recording instead (`<date>-<slug>.gif`), when motion
  shows the change better than a still. It is recorded at 1x, 800 to 1440
  pixels wide and at most 900 tall, and shows at its own pixel size.
- `features`, optional: other notable features that shipped the same day. Each
  is a paragraph of 1 or 2 short sentences with its own image below it, after
  the headline's image and before the sections. Conductor's
  [0.97.0 entry](https://www.conductor.build/changelog/0.97.0-first-class-artifacts)
  is the model. A feature's image is a tight crop of the part that changed, such
  as the composer with a mention in it, so it can be as narrow as 240px (480
  device pixels). The other PNG and GIF rules above still apply. An image
  narrower than 800px shows at its own width, centered in the column. Use a GIF when the reader needs
  to see how to do it, such as selecting text to mention it. A feature shown
  here isn't repeated in `sections`. A small change gets no image: it is a line in
  `sections`.

Items are plain text. Text between backticks renders as code. There are no
links or other markup.

Entries are typed data rather than Markdown because the landing app has no
Markdown renderer, and TypeScript checks the shape at build time.

Convoy has no app version number, so an entry is a day, not a release. CLI
versions are left out of the label: users read the day, and the CLI updates
itself.

## Writing entries

The `/changelog` prompt writes entries from the commits on `origin/main`. It is
a Convoy project prompt in the OS project, not a file in this repository, so
edit it in Convoy (or with `update_prompt`). With no day after it, it covers
every commit pushed after the last commit that changed `lib/changelog.ts` on
`origin/main`, through today. With nothing published yet, it starts the day
after the newest entry. It also takes a day or a range of days. Today counts,
so a later run the same day adds the new commits to today's entry instead of
writing a second one.

An entry covers what a user or self-hoster would notice. It leaves out
refactors, tests, internal docs, work behind a developer toggle,
performance work nobody would feel, and every change to the landing site, new
pages included. A fix names the symptom the user saw. Items
carry no task refs or commit hashes. A day with nothing user-facing gets no
entry. A day with only one or two small fixes or improvements gets none
either, unless the fix is a big one. The prompt writes its items to the
"Carried over" comment above `changelog` in `lib/changelog.ts`, and the next
run that writes an entry moves them into it. When the headline change has a screen in the web app, the prompt runs
the app from a `changelog` worktree on `origin/main`, with its own Convex
preview deployment, and screenshots it as the demo user. A screenshot that
wouldn't show the change to someone looking at it is left out. The demo data is a
Convex snapshot outside the repository
(`/workspace-worktrees/changelog-demo`). Each run restores it, migrates it to
`origin/main` through any upgrade stops, and exports it again, so the
snapshot stays on the current schema.
Every run attaches a screenshot of each added or changed entry as it renders
on `/changelog`, served from the worktree, so the user can review it in the
thread. The prompt lists the left-out commits for the user to check, and does
not commit.

## Pages

Pagination and entry pages follow Conductor's changelog.

- `/changelog` is page 1. Older entries are at `/changelog/page/2` and on, 10
  entries per page (`PAGE_SIZE` in `lib/changelog.ts`). `/changelog/page/1`
  redirects permanently to `/changelog` (`next.config.ts`). Any other page
  number is a 404.
- `/changelog/<date>` shows one entry, with "Back to changelog" above it. Its
  title is the `h1`. An unknown date is a 404.

All of them are built ahead of time from `lib/changelog.ts`. The shared view is
`app/changelog/entries.tsx`.

A list page sits on the landing site's 1200px column: the shared header, an
`h1` "Changelog" with no subtitle, one `article` per entry, the page links and
the footer. On wide screens an article is two columns, like the homepage feature
index. The date sits on the left and sticks below the header while its entry
scrolls. Title, summary and sections fill the right column. On narrow screens
the date sits above the entry. The entry title is an `h2` linking to the entry
page, and sections are `h3`.

The page links appear only when there is more than one page. Previous and Next
sit at either end with "Page N of M" between them. Previous is disabled on the
first page, Next on the last. Below them, numbered links show the first page,
the last page and the pages either side of the current one. A skipped run shows
as "…", unless it skips a single page, which is shown instead. The current page
is marked `aria-current="page"`.

A day keeps its own URL as new entries push it to later pages, so share the
entry page, not the list page.

## Navigation

The shared header (`components/header.tsx`) links Product, Agents, Features,
Changelog and Docs on both pages. The section links are root-relative
(`/#product`), so they work from the changelog, and on the homepage they only
scroll. The footer links Changelog beside Documentation and GitHub, then the
community channels: Discord, X (`@convoybuild`) and YouTube (`@useconvoy`).
GitHub and the channels each show a monochrome brand mark (Simple Icons, CC0)
in the link's text color.

## Search

Each page has its own title and canonical: "Changelog | Convoy" at
`/changelog`, "Changelog, page N | Convoy" at `/changelog/page/N`, and
"<entry title> | Convoy changelog" at `/changelog/<date>`, whose description is
the entry's summary. The sitemap lists `/changelog` and every entry page. It
leaves out the numbered pages, because their entries change as new days
arrive. See [landing-seo.md](landing-seo.md).

## Verification

`node --test lib/changelog.test.mjs` checks the page split, the page-link
window, that entry dates are unique and newest first, and that each entry
and feature image is named `<date>-<slug>.png` or `.gif`, exists and is used
once, that a PNG has even sides between 1600 and 2880 pixels wide and at most
1800 tall, that a GIF is 800 to 1440 wide and at most 900 tall, and that each
image has alt text. A feature's PNG can be 480 wide and its GIF 240.
`pnpm --filter @convoy/landing test:seo` checks the list page's canonical,
title, one `h1` and one `main`, entries linking to their pages, each entry
page's canonical, title, `h1` and back link, the page 1 redirect, the homepage
link and the sitemap entries.
