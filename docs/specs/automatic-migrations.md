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

- The tag must be on `main`. [The walk](#the-walk) reads commits from the
  manifest, but older copies of `upgrade.sh` follow tags merged into
  `origin/main`. A squash-merged pull request lands on main's tip at merge
  time, so tag that commit, not the branch's parent.
- Use the UTC date. A second stop on the same day gets `-2`, then `-3`.
  Older copies of `upgrade.sh` sort with `version:refname`, so `-10` sorts
  after `-9`.
- Annotated tags only (`-a`), so `git push --follow-tags` carries them.
- Add the stop to [the manifest](#the-manifest) in the narrowing commit. The
  gate reads only the manifest, so a tag without an entry protects nothing.
- A migration may leave the `runAll` list once a stop exists at a commit that
  lists it. Every install past that stop has waited for it to finish. Keep
  one entry in the list (see [The registry](#the-registry)).
- The first stop is the commit that added `upgrade.sh`, so every stop has
  the wait.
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
- a fetched tag with the entry's id points at the entry's commit;
- every migration in `RUN_ALL` at the merge base with `origin/main` that the
  working tree's `RUN_ALL` drops is in some entry's `migrations`
  ([the rule](#the-rule)). It skips itself when `origin/main` is missing.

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
| marker set, stops after it not passed | exit 10, one `<id> <commit>` line per pending stop on stdout, nothing deployed |
| no marker, a stop not passed | exit 1 with a message: an old backend and one restored or created after a migration left `runAll` look the same, so it never guesses |
| a stop not passed while a later one is | exit 1: a gap |
| a marker the manifest doesn't list | exit 1: the backend runs newer code than the checkout |
| any `convex` call fails or times out (auth, transport) | exit 1, nothing deployed |

Only exit 10 lists stops [the walk](#the-walk) may deploy on its own. The no-marker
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

- It builds the `upgrade` service first: the web image's `deps` stage, which
  ends after `pnpm install`. The gate runs there, so the operator sees the
  pending stops before the Next build. The pnpm store is a BuildKit cache
  mount, so later installs reuse its packages. How long a stop's build takes
  is not measured yet.
- It builds the web image with `--build-arg NEXT_PUBLIC_APP_BUILD_ID=$(git rev-parse HEAD)`.
  `.git` stays out of the image, so the build ID comes in as an argument. It
  passes the same commit to the deploy step as `CONVOY_BACKEND_BUILD_ID`.
- It runs the gate with `--check-upgrade-stops` before the web build and
  before the `convex env set` loop, so nothing on the backend changes when the
  gate blocks.
- On exit 10 it offers [the walk](#the-walk).
- On any other failure it says nothing was deployed and exits 1. The gate's
  message is above it.

### The walk

When the gate exits 10, `start.sh` deploys the pending stops itself, then
this version. The checkout never moves: each stop deploys from
`git archive <commit>`.

**Before the downtime**, it checks what it needs. Without git, or when a stop's
commit is in neither the checkout (`git cat-file -e`) nor origin
(`git fetch origin <sha>`), it prints the manual steps and exits 10. The
manual steps are the commands that check out and deploy each stop from the
repository root, then the operator's branch again, or the commit of a
detached checkout. `printf %q` quotes each name, so a branch named `a;id`
pastes as text. It warns, and still offers the walk, when:

- a stop's commit is not an ancestor of HEAD, as on a fork. The walk deploys
  the stop as published. To keep local changes at each stop, merge each stop
  commit and deploy it by hand.
- the clone is shallow, so the ancestry check below may miss.
- `apps/web/convex` has uncommitted changes. The stops deploy without them,
  this version with them.

It then takes the lock and prints a box: the backup location, each stop with
its commit, and that the web UI is offline until the walk finishes while CLI
workers keep running. It asks `Upgrade now? [y/N]` on a TTY. Without one it
walks only when `CONVOY_UPGRADE=yes` is set, and otherwise prints the manual
steps and exits 10. `CONVOY_UPGRADE=yes` also skips the question on a TTY.

After consent it builds each stop's `deps` image from that stop's tree with
HEAD's `web.Dockerfile`, tagged `convoy-upgrade:<id>`, then the web image.

**The downtime.** It runs `docker compose stop web`, not `down`:
`build web` has already retagged the image, and a failed walk must bring
back the old container, not start HEAD's. Port 3000 then answers 503 with
`Retry-After: 120`, from a `node -e` server in a one-off web container. Direct
backend traffic on 3210 and 3211, CLI workers and crons included, keeps
running. Migrations are written for live writes, so blocking it is out of
scope until a stop's schema rejects writes from clients on the old version.

Then the backup, once per walk:

- SQLite (`DATABASE_URL` unset in `.env`): stop the backend, tar
  `/convex/data` into `convex_data.tar.gz` with `tar -tzf` as the check, start
  the backend with `up -d --wait`. The volume holds data, files, functions,
  schema, environment variables and migration records.
- An external database: `convex export --include-file-storage --path`, checked
  with `unzip -l`. An export has no functions, schema or environment
  variables.

The backup goes to `$CONVOY_UPGRADE_DIR/<compose project>/backup-<UTC time>/`
(default `~/.convoy/upgrade`), mode 700, outside the checkout so `COPY . .`
never puts it in an image. `RESTORE.txt` next to it has the commands, and the
commit and `CONVOY_UPGRADE_STOP` the backend had before the walk. `start.sh`
prints the old commit too. The volume restore brings the marker back with the
data. The export restore sets the marker to its old value, or removes it when
there was none, because the import leaves the current one. The export
restore deploys the old commit after the import. Neither restore has been
rehearsed against a real backend yet.

**Each stop, in order:**

1. Reconcile. `waitForMigrations.mjs --stop <id>` reads the running code's
   `migrations:runAllStatus`. When it lists all of the stop's migrations, it
   starts `runAll` and waits in place, with no push.
2. Otherwise (exit 3) it deploys the stop's commit with that commit's
   `convexDeploy.mjs -y` and `CONVOY_BACKEND_BUILD_ID=<commit>`. It refuses
   first when the deployed build ID is a commit the stop is a strict
   ancestor of: that would put older code over newer. It then runs step 1
   again, which must now find the migrations.
3. Once all of the stop's migrations are done, it sets `CONVOY_UPGRADE_STOP`
   to the stop. A failed migration prints its error and stops the walk.

Then this version deploys as usual. Its gate finds every stop passed.

**Lock and resume.** The lock is a directory next to the backups, so one walk
runs per deployment. It holds the PID, and a lock whose process is gone is
taken over. The `walk` file next to it records the phase before each push,
the deployed commit and the first backup. A later run prints the phase it
stopped at and keeps that backup. Reconcile covers a crash between a push and
the migration run: the pushed code lists the migrations, so the next run
starts them in place. `start.sh` removes the file after a successful run.

**Cleanup.** A `trap` removes the 503 container and the stop trees, runs
`docker compose start web` when the walk stopped the web app and failed, and
releases the lock. On success it removes the 503 container before
`up -d web`, and the stop images at the end.

### The web app

A frontend built from a commit after a stop can reach a backend that hasn't
passed it, for example after `docker compose up -d --build web` without
`start.sh`. The web app checks for that before any page renders, so before
sign-in and app queries, and says what to do instead of failing on missing
functions. The mockup is `/playground/backend-behind`.

- `api.appVersion.core.get` returns `upgradeStop`, the marker, and leaves the
  field out when the marker is unset. The query has been public since the
  initial release, so an old backend answers it, without the field. No new
  function, so no "function not found" case.
- The frontend bundles `upgradeStops.json` and compares stops, not build IDs.
  On Vercel the backend deploys before the new frontend is promoted, and a
  rollback promotes an older frontend.
- The backend is behind when `upgradeStop` is missing, or is a stop before the
  manifest's last. A stop the manifest doesn't list is newer, so the app
  opens: that is an older frontend, as after a rollback.
- The gate sits inside the auth provider and wraps every page. It uses
  `useQuery_experimental`, which returns an error instead of throwing in
  render.
- The auth layer still calls the backend before the gate decides: Convex
  Auth's proxy refreshes the session, and its `SessionWatcher` queries
  `auth:isAuthenticated`. Every backend with Convex Auth has both functions,
  since they shipped together (OS-2492), so a backend that is behind still
  answers them. When the backend is down, a returning visitor's session
  refresh fails in the proxy before the page, and the unreachable screen
  never shows. That is the proxy's outage behavior, not part of this check.
- `next dev` and Vercel previews skip the check. `convex dev` never sets the
  marker, and the deploy step skips the gate and the marker for a preview
  deploy key. `next.config.ts` inlines `VERCEL_ENV` as
  `NEXT_PUBLIC_VERCEL_ENV` for this, not the `NEXT_PUBLIC_APP_VERCEL_ENV`
  label, which an operator can override.
- The query trims the marker, as the deploy gate does, so a padded known stop
  never counts as newer.
- Once the app opens, the gate drops the subscription and never closes the
  app again, so a later error can't unmount open work.
- Once a browser confirms that `NEXT_PUBLIC_CONVEX_URL` has passed this build's
  last stop (`APP_STOP`), the gate caches `(APP_STOP, NEXT_PUBLIC_CONVEX_URL)`
  in `localStorage` so repeat cold loads of the same build skip the blocking
  round trip (OS-3193). A newer build with a newer stop or a different backend
  URL misses the cache and runs the check again.

| State | Screen |
|---|---|
| query loading | today's `Loading…` spinner |
| still loading after 15 s | "Can't reach the Convoy server", with `NEXT_PUBLIC_CONVEX_URL`; Docker adds `docker compose ps backend` |
| query failed | "Couldn't check the server version", the error and a reload button. It never says "upgrade" |
| behind | "The server needs an upgrade". Docker shows `./start.sh`, run from `self-hosted/`; elsewhere it says to deploy the backend for this version. The footer shows both stop ids |

- The screens are the same for every visitor, signed in or not, and show no
  migration details. The only button besides reload copies a command. It is
  hidden when `navigator.clipboard` is missing, as on plain HTTP, and the
  command stays selectable.
- The query is live while the gate holds, and Convex re-runs a query when an
  environment variable it read changes. So the app opens by itself once the
  marker catches up.
- Docker detection is `NEXT_PUBLIC_CONVOY_INSTALL=docker`, a build argument
  `web.Dockerfile` sets by default. Vercel never sets it.
- No `convoy` CLI command (hard rule 19): this is a screen, not an action.
  `convoy` already fails on its own when the backend lacks a function.

### The wait

`start.sh` starts the web app, then runs `apps/web/scripts/waitForMigrations.mjs`
inside the `web` image. It polls `migrations:runAllStatus`, which reports each
`runAll` migration in order, with `unknown` for one the series has not reached
yet. The component's `lib:getStatus` lists only migrations that have started,
so between two migrations it would look finished.

- It exits 0 when every migration is done.
- It exits 1 when the list is empty. `runAll` always lists a migration, so an
  empty list means the backend runs code without it.
- It exits 1 naming a migration that failed or was canceled, and `start.sh`
  fails with it.
- It exits 1 when three polls in a row find nothing running and a migration
  still pending. One idle poll is normal: the next migration is scheduled, not
  yet started.
- `--stop <id>` first checks that the list has every migration of that
  manifest stop, and exits 3 when it doesn't. Then it starts `runAll` and
  waits.

### `upgrade.sh`

`self-hosted/upgrade.sh` is `exec ./start.sh`, kept for the instructions that
name it. Upgrade with `git pull && ./self-hosted/start.sh`.

Older copies, from before the walk, check out each stop tag and run
`start.sh` there, then `main`. Running one still works: the last `start.sh` is
the new one.

The gate catches a skipped stop before the deploy. If `convex deploy` still
fails with a schema validation error, the manifest is missing a stop, and
`start.sh` asks the operator to report it. Installs on Vercel and Convex cloud
deploy each stop by hand, as the "Upgrade stops" section of the public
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
