# Automatic migrations

Every deploy starts the pending data migrations on the deployment it just
updated. Nobody runs `migrations:runAll` by hand.

## The registry

`migrations:runAll` in `apps/web/convex/migrations.ts` is the only list of
migrations, in the order they run. The `@convex-dev/migrations` component
records progress per deployment. A call skips finished migrations, resumes a
partial one, and does nothing while one is running, so calling it after every
deploy is safe.

Rules for whoever edits the list:

- `runAll` always exists and always lists at least one migration. A runner
  with an empty list throws, and that fails every deploy. When the last
  pending migration is finished everywhere, leave it in the list.
  `migrations.test.ts` calls `runAll` the way a deploy does. It fails on an
  empty list, on a migration that does not finish, and on a second call that
  changes the recorded state.
- A migration must be safe to run twice. A deployment whose record is missing
  runs it again. Check each row before patching it.
- `runAll` runs one batch of the first listed migration inside the call and
  schedules the rest. The rest runs in the background, so the code deployed
  with a migration must read both the old and the new shape. The widen,
  migrate, narrow flow already requires that.

## The deploy step

`apps/web/scripts/convexDeploy.mjs` runs [the gate](#the-gate), then
`convex deploy`, sets [the marker](#the-marker), then runs
`convex run migrations:runAll` on the same deployment. `pnpm convex:deploy`
in `apps/web` calls it.

- Its arguments go to `convex deploy` only, except `--check-upgrade-stops`,
  which runs the gate and exits. Choose the deployment with
  environment variables (`CONVEX_DEPLOYMENT`, `CONVEX_DEPLOY_KEY`,
  `CONVEX_SELF_HOSTED_URL`), from the shell or from `.env.local`, as with the
  Convex CLI.
- It refuses `--env-file`, `--url` and `--admin-key` before deploying. Only
  the deploy would follow them, and migrations would start on another
  deployment.
- A failed deploy starts no migrations and exits with the deploy's code.
- If `runAll` cannot start, the script exits 1. That covers a failed
  `convex run` and a first batch that fails. The runner returns that failure
  as `Status: "Migration failed: ..."` with exit code 0, so the script reads
  the output. A batch that fails later, in the background, does not fail the
  deploy.
- When the script exits 1 for migrations, the backend is already pushed. On
  Vercel the build fails and the previous web build stays live, which the
  widened backend still serves.
- When `runAll` starts, the script prints the command that shows progress:
  `npx convex run --component migrations lib:getStatus`, with `--prod` when the
  deploy went to production through a login or a project key.
- `--dry-run` pushes nothing, so it starts nothing and sets no marker. The
  gate still runs.
- `runAll` is an internal mutation, so a deploy key needs the
  `deployment:functions:runInternalMutations` permission. A key without it
  deploys, then fails at `convex run`.

The script has to pick the target for `convex run` itself, because
`convex deploy` defaults to production and `convex run` defaults to dev:

| Environment | `convex run` target |
|---|---|
| `CONVEX_DEPLOY_KEY` of one deployment (`prod:`, `dev:`, `preview:<name>`) | none needed, the key names it |
| project key | `--prod` |
| preview deploy key (`preview:<team>:<project>`) | not run, see below |
| no key, `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY` | none needed |
| no key, a login with `CONVEX_DEPLOYMENT` | `--prod` |

The rows follow the Convex CLI's precedence, so the gate, the push and the
marker always reach the same deployment. A deploy key wins over a self-hosted
URL. `CONVEX_DEPLOYMENT_TOKEN` counts as the key when `CONVEX_DEPLOY_KEY` is
unset, and the value `<ignore_deploy_key>` counts as no key. A self-hosted URL
without its admin key counts as nothing.

## Deploy paths

| Path | How migrations start |
|---|---|
| Vercel production | `vercel-build` calls the deploy step |
| Vercel preview | `--preview-run migrations:runAll`, passed by the deploy step |
| Self-hosted Docker | `self-hosted/start.sh` calls the deploy step inside the `web` image, then waits for the migrations |
| Contributors | `pnpm web:convex:dev` passes `--run migrations:runAll`, which runs once after the first push |
| Worktree previews | `scripts/worktree-setup.mjs` runs `runAll` by deployment name after the snapshot import and after each `deploy` |
| Manual deploy | `pnpm convex:deploy` from `apps/web` |

### Preview deployments

A preview deploy key names a project, not a deployment, so `convex run` has no
target without a preview name. The Convex CLI also runs `--preview-run` only
when it has just created the preview. A Vercel preview therefore runs
migrations on its first deploy and not on later pushes to the same branch. A
new preview starts empty, so this only matters for data created in the
preview before a later commit added a migration. Run it by hand then:

```bash
npx convex run --preview-name <branch> migrations:runAll
```

Worktree previews hold a copy of dev data, so `worktree-setup.mjs` does not
rely on `--preview-run`. It knows the deployment name and starts
`convex run --deployment <name> migrations:runAll` through the deploy step's
`startMigrations`, with the same first-batch check.

## Upgrade stops

A narrowing commit fails `convex deploy` on any install that has not run the
migration it depends on, and that migration ships with the failed deploy. An
install that skips from before the widened commit to after the narrowing one
is stuck. An upgrade stop is a git tag on a commit such an install must deploy,
and wait on, before going further.

### The rule

Before a commit that narrows the schema lands on `main`, tag the `main` commit
it lands on. Narrowing means stored data might no longer fit: a field or union
value removed, a field made required, a type made stricter. It also means
stored data might no longer be read: a table dropped or renamed, or a read
fallback for an old shape removed. `convex deploy` fails on the first kind
only, so the second needs the stop just as much
([Narrowing the deploy doesn't catch](../guidelines/convex/backend-development.md#narrowing-the-deploy-doesnt-catch)).

```bash
git tag -a upgrade-stop-YYYY-MM-DD <commit> -m "Upgrade stop before <what narrows>"
git push origin upgrade-stop-YYYY-MM-DD
```

- The tag must be on `main`: `upgrade.sh` only follows tags merged into
  `origin/main`. A squash-merged pull request lands on main's tip at merge
  time, so tag that commit, not the branch's parent.
- Use the UTC date. A second stop on the same day gets `-2`, then `-3`.
  `upgrade.sh` sorts with `version:refname`, so `-10` sorts after `-9`.
- Annotated tags only (`-a`), so `git push --follow-tags` carries them.
- Add the stop to [the manifest](#the-manifest) in the narrowing commit. The
  gate reads only the manifest, so a tag without an entry protects nothing.
- A migration may leave the `runAll` list once a stop exists at a commit that
  lists it. Every install past that stop has waited for it to finish. Keep
  one entry in the list (see [The registry](#the-registry)).
- The first stop is the commit that added `upgrade.sh`, so every stop has
  the script and the wait.
- `upgrade-stop-2026-11-27` rejects `tasks.agentThreadWork`, which installs
  from before it may still hold: OS-2614 dropped the field before any
  self-hosted deploy ran its migration. `upgrade-stop-2026-12-14` takes the
  field back and migrates it (OS-2995), and it accepts every schema since the
  initial release. So an install from before the first stop skips it. It
  deploys `upgrade-stop-2026-12-14`, then `main`: the gate blocks `main` until
  that stop's migrations are done.

### The manifest

`apps/web/convex/upgradeStops.json` lists the stops, oldest first:

```json
{ "id": "upgrade-stop-2026-12-14", "commit": "<full sha>", "migrations": ["migrations:moveAgentThreadWorkToTable"] }
```

- `id` is the tag name. `commit` is the commit the tag points at.
- `migrations` are the record names the component stores for that commit's
  `runAll` entries, `migrations:<export>`. They are frozen. Moving or renaming
  the export gives it a new record name, and every install would run it again
  under that name and fail the stop's check.
- The manifest starts with `upgrade-stop-2026-12-14` (`0c15a88f9`). It lists
  all four migrations of that commit's `runAll`. OS-2997 then dropped three of
  them with their legacy fields, and the read fallback `backfillThreadAccess`
  guarded. `upgrade-stop-2026-11-27` is not in it: the 2026-12-14 stop accepts
  everything that stop accepts.
- A commit can't name its own SHA, so every entry is a strict ancestor of the
  code that carries it. Code that lists a stop always comes after the stop.

`apps/web/convex/upgradeStops.test.ts` checks it against git history. CI checks
out full history for it, and it skips itself in a shallow clone:

- each commit is an ancestor of HEAD, and each entry's commit descends from the
  previous entry's;
- ids are unique, and each migration is in its commit's `RUN_ALL`;
- a fetched tag with the entry's id points at the entry's commit.

The task also asked for a check that each stop's schema accepts every shape
the previous stop's schema allowed. It is not built: the manifest has one
entry, so there is no pair to compare. As written it would also fail on the
second stop. That stop comes after the narrowing the first stop protects, so
its schema rejects the shapes the first stop's migrations removed. A useful
version needs to know which shapes those migrations clear.

### The gate

Before `convex deploy`, the deploy step decides whether the backend has passed
every stop in the manifest. It runs on every path through `convexDeploy.mjs`:
Docker, Vercel and `pnpm convex:deploy`. A preview deploy key skips it,
because a preview starts empty. Each check is one `convex` CLI call against the
deploy target. It calls `node_modules/.bin/convex` directly, not `npx`. The
CLI retries an unreachable backend forever, so each call gets a timeout
(`CONVOY_UPGRADE_CHECK_TIMEOUT_MS`, default 120 s). `npx` doesn't pass the kill
on, and the CLI would keep running after the gate gave up:

1. `convex function-spec`. A backend with no functions is new and holds no old
   data, so the gate passes. This lists functions instead of matching error
   text.
2. `convex env get CONVOY_UPGRADE_STOP` reads [the marker](#the-marker).
   It prints nothing when the variable is unset.
3. `convex run --component migrations lib:getStatus '{"names": [...]}'` reads
   the records of the migrations of every stop after the marker. It is skipped
   when the marker is the last stop.

A stop counts as passed when it is at or before the marker in manifest order,
or when all its migrations have done records (`isDone`). Then:

| State | Result |
|---|---|
| every stop passed | deploy |
| marker set, stops after it not passed | exit 10, the pending stop ids on stdout one per line, nothing deployed |
| no marker, a stop not passed | exit 1 with a message: an old backend and one restored or created after a migration left `runAll` look the same, so it never guesses |
| a stop not passed while a later one is | exit 1: a gap |
| a marker the manifest doesn't list | exit 1: the backend runs newer code than the checkout |
| any `convex` call fails or times out (auth, transport) | exit 1, nothing deployed |

Only exit 10 lists stops a walk may deploy on its own (OS-2998). The no-marker
message names the stops and tells the operator to deploy them, or to set the
marker to the last stop the backend passed.

The `dev:` deploy key runs the component query on dev. Whether a production
deploy key may run it is not checked yet. If it can't, the Vercel build fails
at the gate and the old build stays live.

### The marker

`CONVOY_UPGRADE_STOP`, a deployment environment variable, names the last stop
the backend passed. After a successful deploy the deploy step sets it to the
last manifest id, unless it already has that value. It does not wait for the
migrations first: the gate has just shown that every listed stop passed, so
the marker records that check. That covers Vercel and `pnpm convex:deploy`,
which never wait.

- It only moves forward. A marker the manifest doesn't list blocks the deploy,
  so the value written is always at or past the old one. Two overlapping
  deploys from different checkouts can still write in the wrong order. That
  is not guarded: the same race already lets the older push replace the newer
  code, and a marker that is too old only makes the next gate read records
  again. It never passes a stop that wasn't passed.
- A failed `env set` exits 1 after the push, with the value to set by hand.
- In the same step, after the push, the deploy step copies the build metadata
  `CONVOY_BACKEND_BUILD_ID`, `CONVOY_BACKEND_GIT_REF` and
  `CONVOY_BACKEND_VERCEL_ENV` from its own environment onto the deployment,
  skipping empty ones. `vercel-build` passes the Vercel commit, ref and
  environment, and `start.sh` passes the checkout's commit. Writing them after
  the push means a refused deploy leaves the old backend describing the code
  it runs. A preview gets them too, with no target flags, as before.
- It must exist on every install before any migration leaves `runAll`. After
  that, an install with no records for a removed migration still passes on the
  marker.
- `convex export` doesn't carry environment variables. Restoring a backup on
  the same backend keeps a marker that may be newer than the restored data.
  The restore steps must set the marker to the last stop the backup passed, or
  remove it.

### `start.sh`

- It builds the web image with `--build-arg NEXT_PUBLIC_APP_BUILD_ID=$(git rev-parse HEAD)`.
  `.git` stays out of the image, so the build ID comes in as an argument. It
  passes the same commit to the deploy step as `CONVOY_BACKEND_BUILD_ID`.
- It runs the gate with `--check-upgrade-stops` after the image build and
  before the `convex env set` loop, so nothing on the backend changes when the
  gate blocks.
- On exit 10 it prints a box: the commands that check out and deploy each
  pending stop from the repository root, then the operator's branch again, or
  the commit of a detached checkout. `printf %q` quotes each name, so a branch
  named `a;id` pastes as text. Without git it leaves the last line out. It
  exits 10, with a TTY or without. Slice 2 (OS-2998) adds the prompt that walks
  the stops.
- On any other failure it says nothing was deployed and exits 1. The gate's
  message is above it.

### The wait

`start.sh` starts the web app, then runs `apps/web/scripts/waitForMigrations.mjs`
inside the `web` image. It polls `migrations:runAllStatus`, which reports each
`runAll` migration in order, with `unknown` for one the series has not reached
yet. The component's `lib:getStatus` lists only migrations that have started,
so between two migrations it would look finished.

- It exits 0 when every migration is done.
- It exits 1 naming a migration that failed or was canceled, and `start.sh`
  fails with it.
- It exits 1 when three polls in a row find nothing running and a migration
  still pending. One idle poll is normal: the next migration is scheduled, not
  yet started.

### `upgrade.sh`

`self-hosted/upgrade.sh` replaces `git pull` for Docker installs:

1. Refuse to run with uncommitted changes to tracked files.
2. `git fetch --tags origin`.
3. For each tag from
   `git tag --merged origin/main --no-merged HEAD --list 'upgrade-stop-*' --sort=version:refname`,
   check it out and run `start.sh`.
4. Check out `main`, fast-forward to `origin/main`, run `start.sh`.

A failed `start.sh` stops the script and leaves HEAD detached at that stop.
`--no-merged HEAD` would then skip it, so a run that starts detached deploys
the stop at HEAD first. The body is one function called on the last line,
because the checkout rewrites the file while bash is reading it.

The gate catches a skipped stop before the deploy. If `convex deploy` still
fails with a schema validation error, the manifest is missing a stop, and
`start.sh` asks the operator to report it. Installs on Vercel and Convex cloud
deploy each stop tag by hand, as the "Upgrade stops" section of the public
upgrading doc describes.

## What the automatic path leaves out

- No dry run on production. The migration's tests and its run on the dev
  deployment replace it. A maintainer can still dry-run a risky migration by
  hand before pushing.
- No waiting on Vercel or in `pnpm convex:deploy`. They report that
  migrations started, not that they finished. Only `start.sh` waits (see
  [Upgrade stops](#upgrade-stops)).
- No `verify*` queries. They stay the maintainer's check before a narrowing
  commit.
- No `convoy` CLI command (hard rule 19). This is deploy tooling for operators,
  run through `pnpm` and `start.sh`, not an action inside the product.

Public docs: `apps/docs/content/docs/operations/migrations.mdx`.
