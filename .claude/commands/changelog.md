---
description: Write landing changelog entries from the commits pushed to main, one per day
---

Write changelog entries for the landing site's `/changelog` page: $ARGUMENTS

The arguments name a day (`2026-11-28`) or a range (`2026-11-25..2026-11-28`).
With none, cover everything pushed since the last published changelog, through
today. Format and rules:
[docs/specs/landing-changelog.md](../../docs/specs/landing-changelog.md). Read
it first.

## Gather

1. `git fetch origin main`. Only pushed commits count, so read `origin/main`,
   never the local branch.
2. List the commits to cover, with their UTC commit day:
   `TZ=UTC git log <range> --format='%h %cd %s%n%b' --date=format-local:%Y-%m-%d`
   - No arguments: `<range>` is `<last>..origin/main`, where `<last>` is the
     last published changelog,
     `git log -1 --format=%h origin/main -- apps/landing/lib/changelog.ts`. If
     that prints nothing, use `origin/main --since=<day after the newest entry>T00:00Z`.
   - A day or range: `origin/main --since=<first day>T00:00Z --until=<day after the last>T00:00Z`.
   Group the commits by their UTC day.
3. Read each commit's body. When a commit names a task (`OS-1234`) and the body
   doesn't make the user-facing effect clear, read the task with
   `mcp__convoy__get_task`. Open the diff only when both leave it unclear.

## Choose

Keep what a Convoy user or self-hoster would notice: features, visible UX
changes, CLI commands and flags, MCP tool changes agents feel, self-hosting and
upgrade steps, and fixes to bugs a user could hit.

Leave out:

- refactors, tests, CI, internal docs, specs, ADRs, agent instructions and
  playground work;
- anything behind a developer toggle or feature flag that is off by default;
- performance work, unless a user would feel it (fewer calls, faster load). One
  Improvements line can cover several of these;
- the landing site's own changes, except a new page.

Merge commits that build one feature into one item. Fold a fix to something
that first shipped the same day into that feature's item.

A day with nothing left gets no entry. Say which days you skipped and why.

## Write

One entry per day, added at the top of `changelog` in
`apps/landing/lib/changelog.ts`, newest first. If a day already has an entry
(today's, published earlier in the day), add the new items to it and update
its title and summary if the headline changed. Never add a second entry for a
day.

- `title`: the day's headline change in 2 to 6 words, sentence case, no period.
- `summary`: 1 to 3 sentences on the headline change and why it matters.
- `sections`: `New`, `Improvements`, `Fixes`, in that order. Leave out an empty
  section.
- Items are one or two plain sentences in the second person or about the
  product. A fix starts with "Fixed" and names the symptom the user saw, not
  the cause. Name UI as the app labels it. Wrap commands, flags, file names and
  tool names in backticks.
- No task refs, commit hashes, internal function or table names, or model names.

Apply the `unslop` skill to every line.

## Screenshot

Give each entry one screenshot of its headline change, when that change is
something you can see in the web app. Leave it out for a CLI-only or
backend-only headline, and say so.

1. Capture from the app already running at `https://app.convoy.localhost`,
   signed in as the preview user
   ([UI verification](../../docs/agents/ui-verification.md)). Never use a real
   person's session, and never start a server. If the app isn't running, skip
   the screenshot and tell the user. The local app runs the working tree, so
   check that the screen matches what is on `origin/main`.
2. The page is public. Show only demo data: no real people, emails, tokens,
   organization names or private repositories. Set up the state that shows the
   change (open the picker, hover the row) before you capture.
3. Use a named session: `playwright-cli -s=changelog open --config=/usr/local/share/playwright-cli/config.json`,
   then `resize 1440 900`, `set-color-scheme dark`, and screenshot the viewport
   to `apps/landing/public/images/changelog/<date>.png`. Close the session.
4. Set the entry's `image` to
   `{ src: "/images/changelog/<date>.png", alt: "<what the screenshot shows>" }`.
5. Look at the file before you keep it. If the run gave you a
   `convoy threads attach` command, attach each screenshot with a caption, so
   the user can review it.

## Check

Run in `apps/landing`: `pnpm lint`, `npx tsc --noEmit`, `pnpm build`, then
`pnpm test:seo` and `node --test lib/changelog.test.mjs`. Show the user the new
entries, their screenshots and the commits you left out. Do
not commit unless asked.
