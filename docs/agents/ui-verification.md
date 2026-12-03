# Verifying UI visually

Agents may visually verify protected UI through the local agent browser login
endpoint when it is configured. It signs in a dedicated preview user.

**Do not use a real human browser session, and do not copy raw Clerk cookies.**

## Before and after screenshots

How many screenshots a UI change needs depends on who is watching it (hard
rule 23).

| How the change came about | Screenshots |
|---|---|
| You carry a task or pull request through on your own | Before and after |
| The user asks for the change in the thread, or sends an image of the screen | After only |
| The user asks for a small tweak (padding, a margin, a few pixels) | None |

On your own means the user gave you the task and is not steering each change.
They see the result only through what you attach, so the size of the change
does not matter: a padding fix in an autonomous task still gets both.

The before and after are two screenshots of the same screen in the same
state, one before your first edit and one after your last.

1. Before you edit any UI file, open the screen you are about to change and
   screenshot it. For a bug this is the reproduction. It does the job that
   reading the failing test does for a logic bug.
2. Make the change.
3. Screenshot the same screen again. Take light and dark if colors changed.
4. Attach both to the thread, with a caption on each. Never commit them.

New UI has no before. Attach the after only.

The dev server shows your working tree, so once you edit, the old screen is
gone. If you owed a before and edited first, write "no before capture" in your
report and attach the after. A screenshot from the bug report counts as the
before.

Do not recreate a before screenshot. That means no `git stash`, no reverting
your edit, no second checkout or worktree, and no changing styles in the
browser to imitate the old look. A staged screenshot proves nothing, and the
first three put the working tree at risk.

If the browser is unavailable (see below), say so. The user verifies instead.

## With the environment browser

Open a named session with the configuration from AGENTS.md, then navigate with
`playwright-cli -s=ui goto <url>`:

```text
https://app.convoy.localhost/api/agent/browser-login?secret=$CONVOY_AGENT_BROWSER_AUTH_SECRET&redirect_url=/
```

In Convex Auth mode (`NEXT_PUBLIC_AUTH_MODE=convex`) this is the only way: the
endpoint sets the session cookies on its redirect, so they must land in the
agent's browser. It answers 405 to POST. It also needs
`CONVOY_AGENT_BROWSER_USER_PASSWORD`, which worktree setup writes.

## With shell access (Clerk mode, preferred)

POST keeps the secret out of the URL:

```bash
set -a; source apps/web/.env.local; set +a
curl -sS -X POST "https://app.convoy.localhost/api/agent/browser-login" \
  -H "content-type: application/json" \
  -H "x-convoy-agent-browser-secret: $CONVOY_AGENT_BROWSER_AUTH_SECRET" \
  --data '{"redirectUrl":"/"}'
```

Open the returned `url` with `playwright-cli -s=ui goto <url>`.
Keep the same session for subsequent checks, then close it with
`playwright-cli -s=ui close`.

## Sign-in page reloads in a loop

The page stays on `/auth/sign-in?__clerk_ticket=…`, `playwright-cli eval`
fails with "Execution context was destroyed", and the dev server log prints
`GET /api/app-version` several times a second. Clerk is fine. The dev server
is stuck: Turbopack answers every page load with an HMR `restart` for the
client entry chunk, and the page reloads. It can start when a freshly started
server compiles while several pages hit it, such as browser sessions left
open from before the restart. Once stuck, every page on that server loops, so
a new session, another origin or a Chromium flag won't help.

1. Close every session you opened (`playwright-cli list`, then
   `playwright-cli -s=<name> close`). Ask the user to close any tab they have
   open on the App URL.
2. Stop the dev server, see [worktrees.md](worktrees.md#in-the-devcontainer).
3. Start it again and open a single session.

The console line `Suffixed cookie failed ... (secure-context: false)` is
harmless on a plain http origin; Clerk falls back to unsuffixed cookies. You
don't need `--unsafely-treat-insecure-origin-as-secure`.

## When it is unavailable

If the endpoint is not configured, or the app is not already running, ask the
user to verify UI changes visually. Do not start the app in the primary checkout
to work around this — see [worktrees.md](worktrees.md).

In a linked worktree, the same login flow works against
`https://<branch-slug>.app.convoy.localhost`.

Spec: [`docs/specs/cli-browser-login.md`](../specs/cli-browser-login.md).
