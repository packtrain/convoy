# Git worktrees (isolated end-to-end environments)

Full details: [`docs/specs/worktree-preview-deployments.md`](../specs/worktree-preview-deployments.md).

## Dev servers: where they may run

**Never start the dev server or any app server in the primary checkout.** The app
is normally already running there.

**In a linked worktree you may run `pnpm web:dev`** when the task needs end-to-end
verification or the user asks for it. It serves an isolated instance at
`https://<branch-slug>.app.convoy.localhost`, backed by that worktree's own
Convex preview deployment. Agent browser login works on that host too (see
[ui-verification.md](ui-verification.md)). Unless `apps/web/.env.local` sets
`NEXT_PUBLIC_AUTH_MODE=clerk` before setup, the preview runs Convex Auth and setup
creates the agent user with the copied organizations
([spec](../specs/worktree-preview-deployments.md#convex-auth-mode)).

Stop the server when you're done with it. While any background job runs, the
thread queues incoming messages, so a server left running blocks the user and
other agents from reaching you. Never leave one up while you wait on replies.

## Creating a worktree

Only when the user asks — the no-branch-creation rule still applies.

Use worktrunk, not raw `git worktree add`, so the automation runs:

```bash
wt switch --create <branch>   # post-create hook: env files, pnpm i, Convex
                              # preview deployment with dev data copied in
```

The worktree is fully usable when creation finishes.

## Working in a worktree

After editing `apps/web/convex/` functions:

```bash
pnpm worktree:convex:deploy   # preview deployments have no watch mode
```

## Removing a worktree

```bash
wt remove                     # cleanup hook kills lingering servers
```

## Troubleshooting

If `wt` fails with a hook-approval error in a non-interactive session, ask the
user to run `wt config approvals add`.

## In the devcontainer

No `wt` and no portless. One-time: put a deploy key generated on the dev
deployment into the primary checkout's `apps/web/.env.local` as
`CONVEX_DEV_DEPLOY_KEY=dev:...` (permissions listed in the spec). Never run `npx convex login` in the
container; that token reaches prod. Details:
[spec](../specs/worktree-preview-deployments.md#devcontainer).

From the worktree root (a Convoy thread worktree under `/workspace-worktrees`
counts):

```bash
cp /workspace/apps/web/.env.local apps/web/ && pnpm i --prefer-offline
pnpm worktree:setup          # preview deployment + dev data; prints the App URL
pnpm worktree:dev            # run in the background; stop it when done
```

To stop the server, kill `next dev` itself. Killing only the `pnpm
worktree:dev` wrapper leaves it running on the port, and the next start fails
with `EADDRINUSE`. The brackets keep `pkill` from matching your own shell:

```bash
set -a; source apps/web/.env.local; set +a
pkill -f "[n]ext dev -p $WORKTREE_DEV_PORT"
```

Log in with the POST flow from [ui-verification.md](ui-verification.md),
using `NEXT_PUBLIC_APP_URL` from the worktree's `.env.local` as the host.
Screenshot with `playwright-cli`, attach with `convoy threads attach`, and give
the user the App URL. It opens from their Mac, and they sign in with their own
dev Clerk account.

If `playwright-cli` is missing, the image is stale. Rebuild it, or in the
meantime run `npx -y @playwright/cli@0.1.21` with a config whose
`executablePath` points at the Chromium under `/usr/local/share/convoy-browsers`.

## Running the dev CLI against the preview

To check a change end to end through a CLI (a run, a key, a failure card),
connect `pnpm cli:dev` to the worktree's preview deployment. It works in the
devcontainer and on the Mac. Do it from the worktree root.

1. Start `pnpm worktree:dev`, log the agent browser in, and create an API key
   in user settings → API keys. Copy it from the textbox whole: keys can
   contain `-`.
2. Find a project the agent user belongs to. `npx convex data projectMembers`
   with the preview key (`CONVEX_DEPLOY_KEY=$CONVEX_PREVIEW_DEPLOY_KEY`,
   `--deployment $CONVEX_PREVIEW_DEPLOYMENT`) lists them. Its own workspace's
   "My First Workspace" is a safe choice.
3. Save a new profile. Use a new profile key and leave the existing ones
   alone; this writes the shared `~/.config/convoy/config.toml`.

   ```bash
   mkdir -p /tmp/scratch-repo && git -C /tmp/scratch-repo init
   pnpm cli:dev setup --url https://$CONVEX_PREVIEW_DEPLOYMENT.convex.cloud \
     --api-key <key> --project <projectId> --profile-key <new-key> \
     --path /tmp/scratch-repo --non-interactive
   pnpm cli:dev keys use <key-name> --profile <new-key>   # optional: the connection's own key
   ```

4. Connect in the background, and stop it before you wait on replies:

   ```bash
   env -u CONVOY_HOST_WORKSPACE -u CONVOY_CONTAINER_WORKSPACE \
     -u CONVOY_THREAD_ID -u CONVOY_WORKER_ID -u CONVOY_PROFILE \
     pnpm cli:dev connect --profile <new-key>
   ```

   The `env -u` matters inside a Convoy thread. The thread's `CONVOY_*`
   variables would pick the thread's own profile, and in the devcontainer the
   workspace variables drop every profile path outside `/workspace`, so the
   connection registers no folder ("Paths:" stays empty). Put `--profile`
   after the subcommand; before it, `paths` and `threads` ignore it. Run from
   the worktree root: from `/tmp`, corepack picks another pnpm version.
5. `pnpm cli:dev threads create --profile <new-key> --profile-id … --path-id …`
   starts a thread; `profiles list` prints the profile ID, and the path ID is
   in the preview's `cliProfiles` row.

A state the CLI can't produce on demand (a usage limit, say) can be seeded
with a throwaway `internalMutation` file deployed to the preview with
`pnpm worktree:convex:deploy` and run with `npx convex run`. Delete the file
and deploy again before you commit.

## Testing Desktop on the Mac

Desktop needs macOS, so the user runs it while `pnpm worktree:dev` serves the
web app from the devcontainer. Fill in the values below before you send the
commands. Everything lives in `~/tmp/convoy/<task>`, so one delete removes the
files. Don't use `/tmp`: on macOS it is a link, which the CLI service refuses
as a home folder.

Set up once, in a Mac terminal. The copy is needed because the worktree's
`node_modules` are Linux builds. Desktop needs Rust.

```bash
T=~/tmp/convoy/<task>
mkdir -p $T/app $T/project
mkdir -m 700 $T/home
ln -s ~/.codex $T/home/.codex   # Codex login; Claude's is in the Keychain
rsync -a --exclude node_modules --exclude .next --exclude .git --exclude .env.local \
  <worktree path on the Mac>/ $T/app/
cd $T/app && pnpm install
```

The devcontainer mounts `<repo>-worktrees` on the Mac as `/workspace-worktrees`.
`$CONVOY_HOST_WORKSPACE` holds the repo's Mac path.

Quit any running Desktop, then start this one. The scratch `HOME` keeps the
user's real Desktop enrollment and CLI service out of the test.

```bash
T=~/tmp/convoy/<task>
cd $T/app
VITE_CONVEX_URL=https://<preview>.convex.cloud \
CARGO_HOME=$HOME/.cargo RUSTUP_HOME=$HOME/.rustup \
HOME=$T/home \
pnpm desktop:dev
```

Pick `$T/project` as the project folder. Default folders are created in
`$T/home/Documents/Convoy`.

To run setup again from the start, quit Desktop, then remove the test computer
and its scratch home. Repeat the `rsync` first if the code changed.

```bash
T=~/tmp/convoy/<task>
cd $T/app
HOME=$T/home pnpm cli:dev environment unenroll
HOME=$T/home pnpm cli:dev service stop
rm -rf $T/home && mkdir -m 700 $T/home && ln -s ~/.codex $T/home/.codex
```

`service stop` fails harmlessly when `unenroll` already stopped the service.

Clean up after quitting Desktop. Stop the service first, because it keeps
running without Desktop.

```bash
T=~/tmp/convoy/<task>
cd $T/app && HOME=$T/home pnpm cli:dev service stop
cd ~ && rm -rf $T
```
