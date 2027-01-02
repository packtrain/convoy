# CLI Git Worktrees Specification

Threads can run in isolated git worktrees: the user picks an existing
worktree or a base ref for a new one when starting a thread; the CLI creates
the worktree on claim, discovers externally-created worktrees, and fulfills
web-requested worktree operations.

Ticket: OS-1106.

## Related Specs

- Context selectors (base-ref selector UI): `docs/specs/cli-thread-context-selectors.md`
- Draft persistence: `docs/specs/cli-thread-drafts.md`
- Runtime architecture: `docs/specs/cli-runtime-architecture.md`

## Core Model

A worktree is a regular `cliProfiles.paths[]` entry with metadata:

```ts
{ id, path, label, gitRemoteUrl?, kind: "worktree", parentPathId, branch, lastCommit? }
```

`lastCommit` (`{ hash, subject, committedAt }`) is the worktree's HEAD at the
last scan, shown in the Connected CLIs hover card
([cli-thread-list.md](cli-thread-list.md#connected-clis-os-1993)). It is a
snapshot: a commit made outside a run shows after the next rescan.

A repo detected inside a multi-repo folder is the same shape with
`kind: "repo"` and the folder as `parentPathId`
([multi-repo projects](cli-multi-repo-projects.md#server)). A repo entry is a
worktree parent like a configured path, so its worktrees sit at
`<folder>/<repo>-worktrees/<name>`. A configured folder that holds repos is not
one ([picking a repo](cli-multi-repo-projects.md#picking-a-repo)).

The existing `pathId → workingDirectory → spawn cwd` pipeline is unchanged.
Worktree entries are managed by the CLI's worktree sync, never by the user's
configured-path list:

- `cli/worktrees.sync` merges CLI-scanned worktrees per parent repo path.
  Entries keep stable ids (matched by path string). Worktrees under a scanned
  parent that are gone from disk are pruned; worktrees under unscanned
  parents are kept. Entries whose parent path left the profile are pruned.
- Reconnect path registration (`mergeProfilePaths`) preserves worktree
  entries whose parent survives; a path reported as a regular configured path
  wins over an old worktree entry at the same path.
- The main checkout (first row of `git worktree list`) must never become a
  worktree entry — filtered CLI-side and guarded server-side.

## Thread Creation Flow

`cli.threads.core.create` accepts an optional worktree spec:

```ts
worktree: { parentPathId, branch, baseRef?, startFromOrigin? }
```

Validation: `parentPathId` must equal the thread's `pathId`; the parent must
not itself be a worktree entry; `branch`/`baseRef` must pass the conservative
branch-name check in `apps/web/lib/threads/worktree-branches.ts`
(server-validated in `create`; the CLI never sanitizes).

The web composer is not the only initiator: MCP `create_thread` and
`convoy threads create --worktree-branch` (OS-2488) forward the same spec,
unsanitized and shape-checked only, to `create` and `addThreadToGroup` alike
(OS-1222). An agent spawning beside a thread that already runs in a
worktree must send the parent repo's `pathId` explicitly, since the inherited
one is a worktree. See [mcp-server.md](mcp-server.md#create_thread).

The thread stores `worktree: { ...spec, status: "pending" }` with `pathId`
pointing at the **parent** repo path. On claim, before the first run of the
run, the CLI:

1. Fails the run if the repo has a setup script the user has not approved
   (see [Worktree setup scripts](#worktree-setup-scripts)). On a team
   environment's Space the script counts as approved: approval guards a
   member's own machine ([team environments](cli-team-environments.md#threads-run-in-worktrees)).
   The script gets a thread context of its own, whose git token only reads
   ([pushing from a Space](cli-team-environments.md#pushing-from-a-space)).
2. Appends an `convoy_notice` chunk ("Creating worktree …") to the
   assistant message (bridge-level chunk type, normalized runtime-agnostically
   to a `runtime-notice` event).
3. Creates the worktree (see semantics below).
4. Runs the repo's approved setup script in it, unless the worktree's marker
   says it already ran.
5. Calls `cli/worktrees.resolveCreated`, which upserts the worktree path
   entry, repoints the thread (`pathId`, `path` snapshot), and sets
   `worktree.status = "created"`. Idempotent.
6. Executes the runtime with the worktree as `cwd`.

Failure at any step fails the assistant run with the git or script error
through the existing retryable-failure path; `worktree.status` stays `pending`
and retry re-attempts creation.

## Creation Semantics (`createWorktree`, apps/cli/src/lib/git/worktrees.ts)

- A worktree already checked out on the branch is **reused** (retry path,
  and branch-collision behavior). When its folder was moved by hand and
  something else is in its place, creation fails instead (OS-3359).
- An existing local branch without a worktree gets a worktree attached
  (`baseRef` ignored).
- Otherwise a new branch is created from `baseRef` → repo default branch
  (`origin/HEAD`) → `HEAD`. With `startFromOrigin`, the CLI fetches and bases
  on `origin/<baseRef>`; fetch failure fails creation (retryable). A `baseRef`
  of `origin/<branch>` is read as `<branch>`, since agents often send it that way.
  Without `startFromOrigin`, a `baseRef` that names nothing local falls back to
  `origin/<baseRef>` as last fetched (CLI 0.278.1+, OS-3372). A local branch, tag
  or commit with that name wins.
  The fetch never prompts (`GIT_TERMINAL_PROMPT=0`): a missing login fails it.
  [Why the fetch failed](#why-the-fetch-failed) lists what the thread then says.
  It skips submodules (`--no-recurse-submodules`, CLI 0.299.0+, OS-3487). Git
  otherwise also fetches every checked-out submodule that the new commits move,
  and one it can't reach fails the command after the base branch has arrived.
- Location (v1, not configurable): sibling folder
  `<repoDirname>/<repoName>-worktrees/<branch-with-slashes-as-dashes>`.
- The path it returns is the folder's realpath, the spelling `git worktree
  list` prints (OS-2781). Git resolves symlinks and, on Windows, case, and
  the server keys path entries by the exact string, so a parent configured
  through a symlink or typed in another case must not save a path the next
  scan doesn't report. The `<repo>-worktrees` folder itself is still named
  from the configured spelling, which registration resolves the same way
  ([cli-windows.md](cli-windows.md#worktrees)).
- A target directory that exists as a worktree of another branch is an error.
  The check compares Git's listing with the target's realpath. Where the two
  disagree (a `subst` drive, say) the check misses and Git refuses the
  existing folder with its own message.
  Known v1 limitation: the slash→dash mapping means `feat/x` and `feat-x`
  collide on the same directory — guarded (creation errors, no data loss) but
  the two branches can't both have default-located worktrees. Revisit with a
  disambiguating suffix.
- Creation never touches the parent checkout's state.

## Discovery

- At registration the CLI scans each configured path with
  `git worktree list --porcelain` (location-independent — reads
  `.git/worktrees/` metadata) and calls `cli/worktrees.sync`.
- Scans exclude the main checkout and detached-HEAD worktrees.
- Paths are native: Git for Windows prints `C:/a/b`, and the CLI reports
  `C:\a\b`, like the configured paths it sends. Paths Git prints must be
  absolute (`nativeGitPath` in `lib/git/repo.ts`).
- Each scanned worktree carries its HEAD commit (`readHeadCommit`, one
  `git log -1` per worktree, CLI 0.217.0+). A failed read sends none. The
  profile is written only when an entry changed, so an unchanged HEAD costs
  no write.
- Scans exclude worktrees whose directory is missing on this machine (pruned
  or locked worktrees, or host paths seen from a devcontainer that shares the
  repo's `.git`). Git still lists them; opening one would run git in a missing
  directory. `runGit` reports a missing cwd as
  `Working directory does not exist: <path>`, not Node's `spawn git ENOENT`.
- A path that fails to scan (not a repo, transient git error) is excluded
  from `scannedParentPaths` entirely so its entries are never pruned on bad
  data.
- Rescan also happens after fulfilling any worktree op.
- An op on a worktree carries its repository in `parentPath`. The CLI fails the op
  when the two folders no longer share one Git repository.

## Worktree Ops Channel (`cliWorktreeOps`)

Web-enqueued filesystem operations fulfilled by the profile's CLI, mirroring
the pending-threads subscription pattern. Rows are ephemeral (scheduler-pruned
after 1h TTL; 10 min for file ops, whose results carry file contents).

- `enqueue` (web): `{ profileId, kind: "rescan" | "remove" | "readFile" |
"diffFile" | "revertRun" | "revertFile" | "searchFiles" | "worktreeChanges" |
"revertWorkingFile" | "revertWorkingTree" | "downloadFile" | "gitLog" |
"commitPatch", pathId }` plus
  `filePath`/`preRef`/`postRef` for file/revert ops, `filePaths` for
  `revertWorkingTree`, `query` for searches, `cursor` for `gitLog`, and
  `scope: "branch"` for `gitLog` and `worktreeChanges` (dropped for any other kind). `readFile` needs only `filePath`:
  without `postRef` it reads the working tree (OS-2041).
  The server resolves and snapshots `path` (and a worktree's `parentPath`) so
  the CLI stays stateless. Rescan ops dedupe against a pending rescan of the
  same path. Remove ops require a `kind: "worktree"` entry and reject when an
  actively claimed thread points at it. File ops (`readFile`/`diffFile`) and
  run reverts (`revertRun`) serve the run-diff viewer and Undo button — see
  `docs/specs/cli-thread-run-diffs.md`. `searchFiles` serves the composer's
  @-file-mention autocomplete — see
  `docs/specs/cli-composer-file-mentions.md`. `worktreeChanges`,
  `revertWorkingFile`, `revertWorkingTree`, `downloadFile` and ref-less
  `readFile` serve the worktree changes view below and the thread Changes
  tab's Working tree view (`cli-thread-run-diffs.md`).
- `get` (web): watch a single op row; only the requesting user can read it.
- `listPending` (CLI): standing realtime subscription per profile.
- `complete` (CLI): marks `done` (with optional `resultJson`, or `storageId`
  for a download) or `failed`.
- `generateUploadUrl` (CLI): storage upload URL for one pending `downloadFile`
  op of the session's profile (OS-2050).
- `discard` (web): deletes a settled op and its blob; requester only (OS-2050).

### Rescan

Fired when the base-ref selector opens (deduped). The CLI returns
`resultJson = { refs: [{ name, isCurrent, remoteOnly, ahead?, isDefault?, onOrigin? }] }` — local branches
plus `origin/*` branches deduped onto local names, most recent committer date
first, local and origin branches capped at 500 each so new local branches never push origin's out — and re-syncs the parent's worktrees. `ahead` (CLI
0.235.0+) counts a local branch's commits that aren't on `origin/<name>`, read
from its upstream; a branch whose upstream isn't `origin/<name>` has none.
`isDefault` marks the branch a new worktree without a `baseRef` starts from.
`onOrigin` (CLI 0.242.0+) marks a local branch that `origin/<name>` also
exists for, whatever it tracks; a [team Space](cli-team-environments.md#threads-run-in-worktrees)
lists only those and the remote-only ones. Refs are
deliberately NOT stored in `cliProfiles` (realtime-subscribed doc; hundreds of
entries would churn it).

### Run-end rescan

The profile's worktree entries are a stored list, not a view of the disk, so a
worktree an agent adds or removes with a shell command would stay stale until
the base-ref selector opens or the CLI restarts. When a run ends (finished,
failed, or stopped) the CLI rescans one parent: the thread worktree's
`parentPath`, or the working directory for a main-checkout thread. That is one
`git worktree list` and one `cli/worktrees.sync` call per run. The scan is not
awaited and its errors are dropped, so it never delays the next run. `sync`
leaves the profile untouched when the list matches, so an unchanged run
wakes no subscription.

Not covered: a thread in a multi-repo folder (the folder is not a Git
checkout, so the scan sends nothing), and a worktree you remove in your own
terminal while no run ends. The base-ref selector's rescan still picks those
up.

### Remove

The CLI refuses to remove a dirty worktree (surfaced as op failure; no force
in v1). When `git worktree remove` fails but Git no longer has the
worktree registered and its folder is empty or gone (a link there is
neither), the removal counts as done: Windows leaves a folder that another
process has open after Git deleted its files and unregistered it
([cli-windows.md](cli-windows.md#worktrees)). A registered worktree whose
folder is gone (a locked one, say) keeps Git's error. On success it runs `git worktree remove` with a 10-minute timeout
instead of the 30-second git default: git deletes ignored files such as an
installed `node_modules` before it unregisters the worktree, and a kill
partway through leaves a registered worktree with most tracked files deleted.
It then re-syncs the parent (entry
disappears from the profile), and completes the op. The local branch is not
deleted. Threads keep their path snapshot until the next run validates and,
when necessary, repairs their execution target.

The web removes a worktree from three places (OS-2459): the composer's
environment dropdown (two-step inline confirm), the Connected CLIs worktree
row, and the worktree changes view header. The last two sit inside the
worktrees module and share `useWorktreeRemoval` (`lib/worktrees/hooks/`) and
a confirm dialog; each toasts "Worktree removed" or the CLI's error. There is
no `convoy` command for it: the CLI runs on the machine that owns the
worktree, where `git worktree remove` already does the job and the next
rescan prunes the entry ([run-end rescan](#run-end-rescan) when an agent ran
it).

### Worktree changes (OS-2036)

`{ kind: "worktreeChanges", pathId }` for any path entry, main checkout or
worktree. The CLI returns `resultJson = { patch, truncated }`: one unified
patch of the working tree against `HEAD`, untracked (not ignored) files
included, produced from a temporary index (`GIT_INDEX_FILE` → `read-tree
HEAD` → `add -A` → `diff --cached`, the checkpoint capture recipe in
`apps/cli/src/lib/git/working-tree.ts`). The user's index, HEAD and branches
are never touched. Every diff the CLI produces for the web pins its format
(`DIFF_ARGS` in `checkpoint.ts`: no prefix overrides, no mnemonic prefixes,
no color, no external diff, no renames) so user git config cannot change the
`a/`/`b/` headers the web parser keys on. Results are capped by serialized
size, not characters: `capFileOpText` trims the text so the JSON result stays
under 700 kB (`MAX_FILE_OP_BYTES`), shared with `readFile`/`diffFile`.
If `git diff` exceeds the CLI's 10 MiB output buffer, Changes still shows
the start of the patch with `truncated: true`. This applies to comparisons
against HEAD or a selected base, including large untracked files.
Rows use the 10-minute file-op TTL. A distinct kind: a CLI older than 0.77.0 has
no handler for it and completes the op with `Unsupported operation … update
@useconvoy/cli`, and the web does not enqueue it at all when the profile's
reported `appVersion` is older. The web never caches the result: the working
tree is mutable.

With `scope: "branch"` (OS-2596, CLI 0.177.0, the view's "vs main") the
same temp index is diffed against the branch's fork point instead of `HEAD`:
every committed and uncommitted change since the branch left the default
branch, which is what its pull request will contain. The fork point is the
merge-base the History branch scope reports (`fork` below, `findBranchFork`
in `history.ts`): Convoy doesn't record whether a worktree started from `main`
or `origin/main`, so of the two it takes the one HEAD has the fewest own
commits against, which is the newer merge-base. It is the merge-base, not the
default branch's tip, so the default branch's newer commits don't show up as
reversed changes. On the default branch itself only origin's copy counts,
which leaves the unpushed and uncommitted work. No commit on HEAD, or no
default branch to compare with, fails the op with "No default branch to
compare with". The 700 kB cap and `truncated` flag are the same. A CLI before
0.177.0 ignores the scope and returns the uncommitted patch, so the web only
sends it to 0.177.0 and newer.

### Commit history (OS-2534)

Two read-only kinds for any path entry, on the 10-minute file-op TTL. The CLI
side lives in `apps/cli/src/lib/git/history.ts`.

- `{ kind: "gitLog", pathId, cursor? }` returns `resultJson = { commits,
  nextCursor? }`: 50 commits of `git log --topo-order HEAD <origin default>
  <local default>`, newest first. `<origin default>` is the first of
  `refs/remotes/origin/HEAD`, `origin/main` and `origin/master` that resolves
  to a commit (OS-2536); `<local default>` is the first of `refs/heads/main`
  and `refs/heads/master` (OS-2586). Each is left out when none resolves or
  when it is the same commit as an earlier tip. Both are walked because Convoy
  doesn't store which ref a worktree was created from: `createWorktree`
  branches from local `main` by default, or from `origin/main` when
  `startFromOrigin` fetches first. So a worktree shows its branch splitting
  off the default branch and merging back: when local `main` has moved on, it
  gets its own lane that joins the branch at the fork point, and when it
  hasn't, its ref badge sits on the commit the branch started from. The main
  checkout shows the default branch plus unpushed commits. Other branches stay hidden; their names can still show as
  ref badges on commits in the walk. Both layouts get the same pages. Git's
  topo order puts the tip with the newer commit first, so commits on the
  default branch newer than `HEAD` come above it, and a branch far behind a
  busy default branch can have its own commits on page 2; History then
  pages on to `HEAD` (Layout, below).
  Each commit has `hash`, `parents` (full hashes, first parent first),
  `authorName`, `authorEmail`, `committedAt` (committer time, ms), `refs`
  (`%D` entries such as `HEAD -> main`, `origin/main`, `tag: v1`; Convoy's
  `refs/convoy/*` checkpoint refs are excluded, at most 20) and `subject`
  (git's first paragraph). Display fields are cut: the subject at 500
  characters, author name, email and each ref at 200. The page also has a
  byte budget, the file ops' 700 kB: when the serialized commits would pass
  it, the page ends early and `nextCursor` resumes after the last commit
  returned. The parents and
  refs are there for the commit graph (OS-2536), so the graph needs no new
  request. `nextCursor` is `<tip>[,<tip>[,<tip>]]:<skip>` (`HEAD`, then the
  origin and local default branches), present when more commits follow. Later pages walk from the first
  page's tips, so commits made or fetched while the user pages don't shift or
  repeat rows. `enqueue` and the CLI both reject
  any other cursor shape. An unborn branch returns `{ commits: [] }`.
- `gitLog` with `scope: "branch"` (OS-2595, CLI 0.176.0) walks `HEAD --not
  <origin default> <local default>`: only the commits no default branch has,
  so main's commits merged into the branch are left out too. On the local
  default branch itself only origin's copy is excluded, which leaves the
  unpushed commits. The cursor carries the excluded tips with a `^` prefix
  (`<HEAD>,^<tip>[,^<tip>]:<skip>`), so later pages need no scope. The first
  page also has `fork = { ref, hash, behind }`: of the excluded branches, the
  one HEAD has the fewest own commits against (local on a tie), named as git
  abbreviates it (`main`, `origin/main`), its merge-base with HEAD, and how
  many of its commits HEAD doesn't have. No default branch to exclude means
  no `fork`. A CLI before 0.176.0 ignores the scope and walks everything.
  The web caches the loaded rows per browser tab and scope (20 entries, oldest
  dropped). A History remount within 60 s of the first page, with no run
  finished since, shows them with no request; otherwise it shows them while
  the first page is fetched again. The age is checked when History can first
  fetch. Refresh and a finished run always fetch; a failed one leaves the age.
- `{ kind: "commitPatch", pathId, postRef }` returns `resultJson = { body,
  patch, truncated }` for the commit in `postRef`. `enqueue` accepts a full
  40- or 64-character lowercase hex hash only, and the CLI checks it again
  before git sees it. The patch is `git show --cc` with the pinned diff format
  (`SHOW_ARGS`, the `git show` form of `DIFF_ARGS`) on `<hash>^{commit}`, so
  an annotated tag's hash shows its commit, capped by `capFileOpText`. A
  patch past `runGit`'s 10 MiB output cap (a huge root commit) is not an
  error: `allowTruncatedOutput` keeps the first part, and the result is
  `truncated` like any patch past the display cap. The body and the patch
  come from two `git show` calls (`-s --format=%b` and `--format=`), so a
  huge commit message can't use up the patch's output budget.
  A merge commit gets git's dense combined diff (`diff --cc`), which holds only
  conflict resolutions, so a clean merge has an empty patch. A root commit
  shows its files as added. `body` is the message after the subject, cut at
  20,000 characters.

A CLI older than 0.171.0 fails both kinds with `Unsupported operation`, and the
web shows an update prompt instead of enqueueing. A CLI older than 0.172.0
walks `HEAD` only, and one older than 0.175.0 leaves out the local default
branch; the graph draws whatever tips it gets, so there is no version gate for
either. There is no `convoy`
command for history: anyone at the terminal already has `git log`.

### Revert a working file (OS-2043)

`{ kind: "revertWorkingFile", pathId, filePath }` discards one file's
uncommitted changes; no refs, file-op TTL, and the same in-use guard as the
checkpoint reverts (rejected while a claimed thread runs in the path). The
CLI (`revertWorkingFile` in `working-tree.ts`) refuses a path that resolves
outside the checkout, then: a file present in `HEAD` is restored from it in
both worktree and index (`git restore --source HEAD --worktree --staged`),
so a deleted or staged file comes back too; a file absent from `HEAD` is
deleted and its staged entry dropped. In a folder that is no repository
nothing says what the file was, so the op fails and the file stays (OS-3358).
The same goes for a folder inside a larger repository, whose `HEAD` has other
paths, and for a `HEAD` Git can't read. The op also fails, and changes nothing,
when something else took the file's place, on disk or staged: Git would clear a
folder there with everything in it. That covers a file that became a folder, a
folder on its path that became a file, and a path that goes through a link. A
submodule is one entry: only its staged commit is reset. Its own files, index
and commit stay as they are, also when the user's Git has `submodule.recurse`
on; undoing a run and restoring saved worktree changes leave them alone too. A
path that is Git's own (`.git`, at any depth) is refused (OS-3359).
Unlike the thread tab's checkpoint
revert there is nothing to restore from afterwards, which is why the web
confirms first. A CLI older than 0.78.0 fails the op with the "update
@useconvoy/cli" error; the web does not hide the action for it.

### Revert all working changes (OS-2234)

`{ kind: "revertWorkingTree", pathId, filePaths }` discards the uncommitted
changes of exactly the listed files, the ones the user saw in the patch when
confirming. A file changed after the view loaded but missing from the list is
left alone. `filePaths` is required, non-empty and capped at 2000 entries.
File-op TTL and the same in-use guard as `revertWorkingFile`: enqueue rejects
while a claimed thread runs in the path, whichever thread it is. The CLI
(`revertWorkingTree` in `working-tree.ts`) checks every path before touching
any, refusing the whole op if one resolves outside the checkout, then reverts
each file with the `revertWorkingFile` recipe: new files first, since one may be
where a deleted file or its folder was. A failure midway
leaves earlier files reverted; the error names the file it stopped on. A
distinct kind: a CLI older than 0.125.0 fails it with the "update
@useconvoy/cli" error, and the web hides Revert all for it.

### Automatic cleanup

OS-2832. On an environment ([team](cli-team-environments.md) or
[user](cli-user-environments.md)) the CLI removes worktrees nobody uses, so a
machine fed by many threads doesn't fill its disk. A worktree goes when its
threads have no run and nothing queued, and one of these holds:

| Rule | When |
|---|---|
| Done | Every thread in it was marked done at least 24 hours ago. For an [Inline fork](cli-thread-fork.md#inline-forks) its last activity counts instead |
| Idle | No thread in it had activity for the environment's idle days (default 7, 1 to 30) |
| Project cap | The project has more than 30 worktrees across its profiles on the environment |
| Disk pressure | Under 15% free disk: the profile's worktrees go oldest first, until free space is over 25% |

Cap and disk pressure never take a worktree used in the last hour.

A team environment has it on; a user's own environment has it off, since the
disk is theirs. The row menu's **Worktree cleanup** dialog, in Organization
settings for a team environment and Settings → Environments for a user's
own, sets it: on or off, and the idle days. The description explains that cleanup
removes folders, keeps branches, restores uncommitted changes on the next message
and loses ignored files such as `.env`. The **Clean up worktrees** hint gives the
24-hour and idle rules and the earlier thresholds for disk space and project size.
When off, the hint says all folders stay even under disk pressure. An idle-days value
outside 1 to 30 says "Enter a whole number from 1 to 30." and disables Save. Who may rename the environment may
change it (`cli/environments.setWorktreeCleanup`). A profile with no
environment never cleans up. There is no `convoy` command: it is a machine
setting an admin sets once, next to Rename, and no agent needs to
change it.

**Who decides.** The backend, because only it knows each thread's state.
Every 5 minutes the worker reads the free disk space of its configured paths
(`statfs`; the lowest one it can measure counts, and one it can't, such as an
unmounted volume, is skipped). Hourly, or every 15 minutes while under
15%, it calls `cli/worktrees.planCleanup` with that number; a mutation, since a
query can't read the clock. The plan lists this profile's worktrees to remove,
in the order of the table, with their threads. A worktree with no live thread
(made in a shell, or its threads deleted) or more than 50 threads is never
listed, and so is a path whose threads ran on another branch than the one now
checked out there (another worktree took the path). A plan reads at most 100 worktree entries; a profile with more is read
100 at a time, a different window each hour.

For the cap, every profile on the environment counts by its worktree entries,
shell-made ones included, so no other member's threads are read. The excess is
split across the project's profiles by largest remainder, in profile ID order,
so every worker computes the same shares and they add up to the excess. A
profile's share is reduced by what its done and idle rules picked. A worktree
reported too large to save is listed again but takes no share, so the next one
goes.

**Nothing is lost.** The branch stays, with its commits. For each listed
worktree the worker holds its threads (`runExclusive`: a new message's pickup
waits until the worktree is gone, then runs) and the branch: the queue that
`prepareWorktree` uses to create that branch's worktree, so a workflow lane on
the same branch waits too, and Stop still returns at once. Then:

1. Checks that git lists the folder as a linked worktree of the planned parent,
   on the planned branch, and not locked. It keeps the worktree otherwise, and
   when git is told to hide changes to a file (`assume-unchanged`,
   `skip-worktree`, sparse checkout), when staged content differs from the file
   on disk, when it holds a submodule's repository (removal would take
   unpushed commits): in its git folder (`git rev-parse --git-path modules`
   has entries, deinit keeps them there) or, for a committed gitlink, as a
   `.git` in the checkout. It also keeps it when a nested repository has
   changes, or when it has unmerged files. A worktree kept for a submodule is never cleaned
   automatically and still counts toward the cap.
2. Adds up the changed and untracked files' sizes before staging anything. A
   size it can't read (a file name that isn't UTF-8) keeps the worktree. Over
   5 MB keeps the worktree, and the worker reports it with
   `reportOversizedWorktrees`, which replaces the flags only of the worktrees
   that sweep measured; Workspaces and Settings → Environments show how many and
   how large, never the path.
3. Builds a commit from a copy of the real index plus every change on disk
   (edits, deletions, untracked files, staged and force-added files, any
   bytes), with HEAD as its parent, and stores it at
   `refs/convoy/cleanup/<branch>`. Ignored files such as `node_modules` and
   `.env` are not saved. A clean worktree saves nothing. One that step 1 saw
   clean but that has changes by the snapshot is kept: those files were never
   measured. A save whose removal
   never happened (the worker stopped) is reused, after the checks of steps 1
   and 2, while the files still match it; one that no longer matches keeps the
   worktree.
4. Re-checks disk pressure for a disk candidate (each filesystem's pressure is
   taken when the sweep starts, before any removal, and holds until that
   filesystem is back over 25%), then calls
   `cli/worktrees.removeForCleanup`. It checks again that cleanup is on, that
   no thread in it is claimed, queued or still running after an agent move,
   that no thread this session is setting up is a pending worktree on the same
   parent and branch, and that a rule still holds: done or idle, or for cap and
   disk the hour's floor, and for cap a share left. The plan can be minutes
   old. The notice names the rule that holds now. If none does, it answers
   false, the worker drops the save (that exact commit), and the worktree stays.
   Otherwise it points every thread back at the parent with a pending worktree
   spec carrying `restore` (why and when), and drops the path entry so no new
   thread can pick the folder. From just before this call until the folder is
   gone or kept, the worker's own scans leave the path out of what they
   publish, even a scan that started earlier.
5. Runs the checks of steps 1 and 2 again, and checks that the folder still
   matches the save and that the saved ref is still there; another run that
   restored it, or a write in between, keeps the folder and drops the save. Then `git worktree remove --force` (10-minute
   timeout). If git refuses, the folder stays; Convoy never deletes it by hand.
   The worker rescans the parent even when a later step fails.

Nothing leaves the machine: the saved changes stay in git there, as unpushed
commits already do. The CLI never pushes to save work, since pushing needs the
member's GitHub write access (OS-2688).

**Coming back.** Whichever run next creates the branch's worktree, the
thread's own or another thread or lane on the same branch, attaches the kept
branch without a fetch, so a branch deleted on origin after its PR merged comes
back too. When git still registers the target path but its folder is gone (an
interrupted removal), `worktree add -f` replaces that one registration; other
missing ones are left to git. It then restores `refs/convoy/cleanup/<branch>`
when it exists, unless git is told to hide changes to some files there:

| The new worktree | Result |
|---|---|
| Clean, at the saved commit's parent | `git restore --source=<ref> --worktree -- :/`; a new file that an ignore rule now hides goes back in the index (`add -f --intent-to-add`), so a later cleanup saves it again |
| Already holds the saved files (a removal that never finished) | The ref is deleted |
| On a different commit, or with other changes | Nothing is touched; the ref stays and the notice suggests `git cherry-pick --no-commit <ref>` |

The ref is deleted only once a fresh snapshot of the checkout matches it. The
changes come back uncommitted, before the setup script runs, and the run shows
a `worktree-restored` notice right away, before setup or `resolveCreated` can
fail; a notice that fails to send doesn't fail the creation: e.g. "Worktree removed after 7 idle days. Changes saved and restored.
Ignored files, such as .env, weren't kept." A reused worktree with nothing to
restore shows none: cleanup kept it, or another thread restored it. A restore
never fails the run. `resolveCreated` drops `restore`.

Not covered: two CLI processes on one machine order removal and restore only
through the checks above, not a lock between processes. A worker killed in the
middle of `git worktree remove` can leave a partial folder that the next run
reuses; the notice says the saved changes weren't restored and where they are.
A branch deleted locally after cleanup is recreated from its base, and its
saved ref then doesn't match. A thread deleted before it runs again leaves its
saved ref in the repository. A worktree too large to save stays until the
member commits or removes the changes; one that can't be saved for another
reason (staged-only content, say) keeps its cap slot until then. A folder kept
after the backend accepted (a write in between, or git refused) has no thread
on it until one of its threads runs again and reuses it; until then no plan
lists it, and it counts toward the cap. Disk pressure is measured on the
configured paths and the worktrees' own filesystems, so a full mount that holds
only worktrees of healthy configured paths doesn't start a disk sweep.

Cost: per worker, one `planCleanup` an hour: the session, profile and
environment, one indexed read of live threads per worktree entry, at most 100
(`cliThreads.by_profileId_and_pathId_and_isDeleted`, at most 51 each), and the
environment's profiles (at most 512) for the cap shares. Each sweep ends with
one `reportOversizedWorktrees`, which writes the profile only when its list
changes. A removal adds one mutation that rereads the worktree's threads, the
session's claimed threads, and for cap the environment's profiles, then writes
each of its threads and the profile's paths; then a rescan. A disabled or
environment-less profile pays the plan's first three reads, hourly, plus one
write to clear a stale oversized list. No subscription changes, and no storage.

### Automatic working directory recovery

The CLI validates the working directory before checkpoints or runtime launch
on every run. Recovery needs no UI action or agent tool call and also covers
worktrees removed through a shell command.

- New and existing-worktree selections snapshot the parent path id, path, and
  Git remote on the thread's worktree metadata. Discovery can prune the profile
  entry without removing this relationship.
- `messages.startRunResponse` returns the canonical workspace under the live
  claim, reusing the profile already loaded for ownership checks. Ordinary
  worktree runs do not issue a separate workspace query. The CLI refreshes via
  `worktrees.getExecutionWorkspace` after creation or for a launch-race retry.
  A stale pending snapshot must not recreate an already-resolved worktree.
  Run-start responses without the workspace field use the query fallback.
- The CLI stores an opaque UUID in `convoy-identity` inside the Git common
  directory and each worktree administrative directory. Creation publishes a
  complete file atomically. These identities survive remounts, metadata restores,
  and `git worktree move`. A replacement clone or checkout gets a new identity.
  No device, inode, or filesystem timestamp is persisted. Copying all Git
  metadata also copies its identity, so a full metadata copy is treated as the
  same repository. These files never enter the working tree or a commit.
- Registered parents may be repository subdirectories. Git membership is
  validated from that configured directory, which remains the fallback target.
- A missing worktree is resolved through `git worktree list` on the recorded
  parent. A folder at the path that Git no longer sees as a checkout counts as
  missing: a dev server still running from a removed worktree can recreate its
  cache folders there. A matching administrative directory identifies a moved worktree even
  if its branch changed. Otherwise the CLI uses the original parent checkout,
  on whatever branch is currently checked out. It never switches branches,
  copies changes, creates a replacement directory, or infers that work was merged.
- Legacy threads with a creation spec can recover through its recorded parent
  path id. The CLI verifies the parent is inside a Git working tree and checks
  the recorded Git remote when available, by [repo key](#repo-key) so an SSH host
  alias or `insteadOf` rewrite still matches, then records its local Git identity. This
  cannot retrospectively distinguish a replacement clone with the same remote.
  Legacy existing-worktree threads can acquire this metadata while their profile
  entry survives. If both the entry and the recorded relationship are absent,
  recovery stops rather than guessing from directory names.
- `worktrees.resolveExecutionWorkspace` validates ownership, project access,
  live claim, expected source path, registered parent, and saved identity. It
  updates the path id, path snapshot, worktree metadata, previous path, and
  current branch together. Recovering to the parent clears the worktree spec.
  Continuation ids, conversation content, and task associations stay intact.
- The assistant run shows a `workspace-recovered` notice (see
  [Worktree change notices](#worktree-change-notices)). The runtime receives
  the new working directory as context, including on resumed runs. The pending
  notice survives process restarts until an ordinary run completes and
  acknowledges that exact directory change in the same transaction. Commands
  and script runs leave it pending. Raw commands are never prefixed with it.
  A runtime that cannot resume fails explicitly; recovery never silently starts
  a fresh conversation.
- If deletion races with launch, a confirmed spawn failure can trigger one
  recovery attempt within the same assistant run, only before any runtime chunk
  arrives and while the claim remains valid. Runners carry `launchFailed` from
  the process-start boundary. Claude observes the SDK spawn callback; Codex and
  Cursor preserve native spawn errors. The processor never matches SDK error
  wording. Cursor emits command inventory only after successful spawn.
  Antigravity sets `launchFailed` when `agy acp` never got a pid, before any chunk.
  OpenCode uses a shared HTTP server and retains preflight recovery; ambiguous
  server/request failures are not replayed. A new checkpoint ref suffix keeps
  the recovered checkout's baseline separate. Other runtime failures are not
  replayed automatically.
- Missing ordinary directories, unavailable/unregistered parents, permission
  failures, and repository identity mismatches stop with a directory-specific
  error.

Checkpoint commits record the checkout identity and relative working-directory
prefix. Moving the same worktree preserves Undo. Legacy Undo is allowed only
when the checkpoint ref identifies a thread still targeting the requested
checkout and that thread has never fallen back to its parent. The permanent
`legacyCheckpointsUnsafe` marker survives notification acknowledgment. New
checkpoints carry their own identity and remain usable after parent recovery.
See `cli-thread-run-diffs.md`.

### Agent-driven worktree move

A thread's working directory changes after creation only through recovery or
through its agent (OS-2622). When the user asks the agent to move its changes
off the local checkout, the agent creates the worktree, moves the files, and
runs `convoy threads move-worktree <threadId> <path>`. There is no UI switch:
only the agent knows the changes are in the new folder, and a user-facing
switch could start the next run in a folder without them.

- The command reads the thread's checkout (`getSummary`) and, on this machine,
  looks for `<path>`'s checkout identity among `git worktree list` of that
  checkout (`inspectWorktreeMoveTarget` in `lib/git/worktrees.ts`). This
  proves the repository matches, and records the worktree root exactly as Git
  lists it, so a later discovery sync keeps the entry. The main checkout,
  another repository, and a detached HEAD are refused. A worktree made with
  plain `git worktree add` works.
- `worktrees.moveThread` authenticates the user (no session or claim: the
  agent's shell has neither) and checks thread ownership, project access, and
  that the thread is not a container and its worktree is not pending. A stored
  `repositoryId` must match. The parent is the current worktree's parent, or
  the thread's own path entry for a local thread. It upserts the worktree path
  entry and repoints the thread like recovery does: path id, path snapshot, a
  `created` worktree spec with both identities, `previousWorkingDirectory`, and
  the branch, plus `git.movedByAgent`. Moving to the current path is a no-op.
  It also sets `legacyCheckpointsUnsafe`: checkpoints without a checkout
  identity came from the old checkout and must not be undone in the new one.
- The move takes effect on the next run. The current run finishes in the old
  checkout. Its branch and PR reports carry the path they were read from, and
  the server drops a report from the checkout the agent moved away from, so it
  cannot overwrite the new branch. The completion of the current run does not
  acknowledge the move, since its notice names other directories.
- While a move is pending, `previousWorkingDirectory` is the directory the
  thread last ran in. A second move during the same run keeps it, and moving
  back to it clears the pending move. A claimed thread with a pending move also
  counts as running in that directory, so discards, Undo, and worktree removal
  there stay refused until the run ends.
- Run start returns `movedByAgent` with the workspace. The first run in the
  new path shows a `workspace-moved` divider and the runtime gets the usual
  directory-change context. The completed run acknowledges both
  `previousWorkingDirectory` and `movedByAgent`. A run that fails before
  completing leaves them pending, so the next run shows the divider again.
- Claude Code resumes a session from another directory by session ID, so the
  conversation continues in the worktree. Codex, Cursor, OpenCode, and
  Antigravity are not verified yet; a runtime that cannot resume fails the run
  explicitly, as on recovery.

Cost: one profile read and one thread write (plus a profile write for a new
worktree entry) per move. Branch and PR reports and the in-use check read
nothing extra. No new query or subscription.

### Worktree change notices

Each change of a thread's working directory renders as one transcript divider
(OS-2609): an icon, the old directory, an arrow, the new directory, and a short
cause. The new directory never truncates first; the cause and then the old
directory give way on a narrow thread. When the two basenames match (a moved
worktree) the chips show the last two folders. A gone directory is struck through.
Clicking the divider opens the full new and old paths, the branch, and one
sentence on what happened. The mockup is `/playground/workspace-recovered`.

| `code` | `change` | When | Cause label |
|---|---|---|---|
| `worktree-create` | — | Before creation; renders "Creating worktree `branch` from `baseRef`…" | — |
| `worktree-created` | `created` | After `resolveCreated`; replaces the `worktree-create` part in place | new worktree |
| `workspace-recovered` | `moved` | Git found the same worktree at a new path | worktree moved |
| `workspace-recovered` | `parent` | Fell back to the parent checkout | worktree removed |
| `workspace-moved` | `agent` | First run after `convoy threads move-worktree` | moved by agent |

The `convoy_notice` chunk carries `previousPath`, `path`, `change`, and
`branch` next to `code`, `title`, and `message`; creation adds `baseRef`, and
`worktree-create` sends only `previousPath`, `branch`, and `baseRef`. The branch
is the recovered checkout's current branch, read locally, and is omitted on a
detached HEAD. Bridge normalization (`convex/cli/lib/chunks/normalizedEvents.ts`)
stores every field other than `code`, `title`, and `message` as the notice's
`detailsJson`. A notice without valid fields (an older CLI) keeps the generic
`title: message` row, and older web builds show `message`. A `worktree-create`
whose creation failed stays as the "Creating worktree…" divider; the run's error
explains the failure. The text passed to the runtime (`workspaceNotice`) is
unchanged.

### Recovery request cost

With the workspace included in run start, healthy worktree runs add no backend
requests or document reads. The workspace projection uses already-loaded rows.
The explicit workspace query and repair mutation reuse the profile loaded for
session ownership instead of fetching it again.

| Scenario | Extra backend calls compared with execution without recovery |
|---|---|
| Ordinary checkout or healthy worktree with saved identity | None |
| First run in an existing worktree without saved identity | One identity mutation |
| First run creating a new worktree | One post-creation query, one identity mutation, and the `worktree-created` notice append |
| Recovery before launch | Target mutation and notice append |
| Deletion during launch | One heartbeat, workspace query, target mutation, notice append, and branch report beyond initial preparation |

Notice acknowledgment uses the existing completion mutation. These counts
exclude existing worktree creation calls, periodic claim heartbeats, and
subscription re-executions. No polling or subscription is added.

### Download a file (OS-2050)

`{ kind: "downloadFile", pathId, filePath }` saves a file's current on-disk
bytes through the browser, binary files and files past the 700 kB op cap
included. Op results are Convex documents, so the bytes cannot ride the row:
the CLI (`readWorkingFileBytes` in `working-tree.ts`, path-escape refusal,
50 MB cap, no binary check) asks `generateUploadUrl` for an upload URL tied
to this pending op, POSTs the bytes to file storage, and completes the op
with the `storageId`. `complete` is the trust boundary for the cap: a blob
over `MAX_DOWNLOAD_FILE_BYTES` (50 MB, `cli/lib/constants.ts`) is deleted and
the op fails with "File is too large to download". `get` adds a signed
`downloadUrl` for the requesting user. A blob any attachment flow claims is
refused ("not this operation's upload") and left alone, and the op row is
itself a storage reference (`storageRepo.ts`, `by_storageId`), so no
attachment flow can claim a download blob; a completion arriving after the
op was pruned deletes its unreferenced blob before failing. Once the browser
has fetched it the
web calls `discard`, which deletes the blob and the row at once (requester
only, never a pending op); `prune` does the same on the file-op TTL as the
fallback for a closed tab, so nothing outlives ten minutes. The web gates
the action on CLI 0.83.0 or newer.

### Open a file from disk (OS-2041)

`{ kind: "readFile", pathId, filePath }` with no `postRef` returns the file's
current on-disk content (`readWorkingFile` in `working-tree.ts`): the same
path-escape refusal as the revert, "File not found in the working tree" for
a missing path, and the binary (NUL byte) and 5 MB guards of `readFileAtRef`.
A CLI older than 0.82.0 fails the op with its missing-ref message, so the
web hides the action when the profile's `appVersion` is older.

## Web UI

### Base-Ref Selection UI (`components/blocks/thread/base-ref-selector.tsx`)

New-thread composers only and only when the selected path has a
`gitRemoteUrl`. Every composer surface uses the same layout (single shared
composer layout, see `docs/specs/cli-thread-context-selectors.md`): the split
**environment + branch** selectors (`WorkspaceSelectors`, OS-1218) in the
context bar **above** the input, right after the working-directory selector.
  - **Environment selector** ("Start in"): trigger shows `Work locally`
    (laptop icon) / `Worktree` (folder-git icon) / `New worktree` (plus icon).
    `New worktree` colors the trigger text `info` blue so the user
    notices it before sending.
    The branch icon belongs to the branch chip alone: a narrow composer bar
    hides the environment label, and two branch icons side by side read as
    one control.
    Dropdown (no search input): "Work locally" (badge shows the current
    branch when known), "New worktree" (selecting it commits a
    bare `{ type: "branch" }` selection — new worktree from the repo's
    default branch with an auto-derived name), the parent's worktrees
    (folder-git icon, each with the inline two-step-confirm remove action),
    then below a separator a
    **disabled "Cloud" row with a "Soon" badge** — a preview of the cloud
    execution environment, not selectable until that runtime exists. The
    row and its separator only render under [`Show unfinished items`](user-settings-developer-section.md#unfinished-items).
  - **Branch control**: for `Work locally` a read-only chip with the
    locally checked-out branch (hidden until a scan reports it); for an
    existing worktree a read-only chip with the worktree's branch; for
    `New worktree` an editable dropdown — searchable base-branch list
    (`current`/`origin` badges; picking a base updates `baseRef` and keeps
    any explicit branch name), a "Start from origin" toggle that updates the
    selection in place, and "＋ Create new branch…" opening the named-branch
    dialog (which preserves the picked `baseRef`). Trigger label: the
    explicit branch name, else `From <base>`, else "Default branch".

When the selected path has no detected `gitRemoteUrl`, the composer shows a
static "Work locally" summary in the context bar instead of the selectors. The
summary has a hover/focus tooltip explaining that worktree options require a
detected Git origin and that the user should add an origin remote, then
reconnect the CLI. The tooltip uses a 500 ms delay so it does not flash during
incidental pointer movement.

Started-thread composers show read-only environment and branch chips
(OS-1988). Local checkouts show a laptop icon with `Work locally`; worktrees
show a folder-git icon with `Worktree`. While the thread's profile still
lists its worktree, the `Worktree` chip links to that worktree's changes view,
the page its Connected CLIs row opens; the sidebar then reveals the row. A separate branch chip uses the detail
query's canonical `branch`, with the precedence defined below in Thread List
Branch Display, and updates when the CLI reports a changed branch. The
thread's stored worktree metadata preserves its environment when its profile
path is unavailable. Legacy worktree paths can supply the environment when
stored worktree metadata is absent.

Creating a local thread carries the displayed scan's current branch into the
thread's initial branch snapshot through the optional `initialBranch` create
argument. The shared submit pipeline reads the same scan cache as the draft
selector, scoped by profile and target path. This also applies to new group
children. Worktree targets ignore this local hint and use their own branch.
The snapshot affects display only; it never selects or switches a Git branch.

The first CLI execution report replaces the snapshot, or clears it when no
branch is reported. Follow-ups do not fall back to browser scan data after
that report. If no branch was known at creation, omit the branch chip until
one is reported. No extra scans run for follow-ups. Non-Git paths still show
only the environment chip. Workspace controls remain locked after creation;
only the agent can move a thread (see
[Agent-driven worktree move](#agent-driven-worktree-move)).

**Named-branch dialog** ("Create branch in new worktree",
`create-worktree-branch-dialog.tsx`): opened by the bottom button (the
dropdown closes first — a modal dialog never nests inside the open
dropdown). Branch-name input with live validation messages
(`getWorktreeBranchNameError`), Close / "Create worktree" (disabled while
empty or invalid). Commits `{ type: "branch", branch, baseRef: undefined }` —
an absent `baseRef` means the CLI bases the branch on the repo's default
branch. A name matching an existing branch attaches the worktree to it.

Refs load stale-while-revalidate: a background rescan fires on mount/path
change (preload) and again on each open; the last completed scan keeps
rendering while a refresh runs, and is also persisted to `localStorage`
(keyed by profile + path) so a fresh page load renders the full list
instantly. A loading state is shown only before the first-ever scan.
Row badges/actions/check render right-aligned in the `command-shortcut` slot
so unselected rows reserve no trailing check space.

### Selection Model (`lib/threads/base-ref-selection.ts`)

`BaseRefSelection = current | worktree(pathId) | branch(baseRef,
startFromOrigin, branch?, deletedBase?)`, persisted on the composer draft (`draft.baseRef`)
and scoped to the working directory: changing the working directory clears
it, and stale selections (worktree removed / different parent) resolve back
to `current`. `resolveThreadTarget` maps the selection to the
`threads.create` payload at submit.

**Start from origin is remembered (OS-2992).** Every new-worktree change in
the selectors stores its `startFromOrigin` in local storage
(`convoy.base-ref-start-from-origin`, per browser), and picking "New worktree"
starts from the stored value. Worktree selections seeded by a workflow or a
Project agent keep `startFromOrigin: false`.

**Unpushed base warning (OS-2992).** When a new-worktree change leaves
`startFromOrigin` off and its base (the picked branch, or the `isDefault` ref
for no `baseRef`) has `ahead > 0`, the selector applies nothing and opens a
confirmation: "`<name>` has N commits that aren't on origin/`<name>`. They will
be part of this branch and its pull request." **Start from origin** applies the
selection with `startFromOrigin: true`; **Keep local base** applies it as is;
**Cancel** keeps the previous selection. This covers picking "New worktree",
picking a base branch, and turning the toggle off. A CLI without `ahead`
never triggers it.

### A deleted base branch

The composer remembers the base branch with its draft (OS-3372). When that
branch is gone, the selection goes back to the default branch, keeps its
branch name and its Start from origin setting, and stores the old base as
`deletedBase`. A notice above the context bar says "`<name>` was deleted.
Starting from the default branch." (`DeletedBaseNotice`). With Start from
origin off, the notice also counts the default branch's unpushed commits,
because this change skips the unpushed base warning. The notice stays in the
draft until the user changes the selection or sends.

`isBaseRefGone` decides, and only from a scan of the path's current folder that
this composer asked for and the machine finished. When Desktop finds a moved
folder again, the composer asks for a new scan. A list from local storage, an offline machine, or a
failed or pending scan changes nothing. The scan also has to be complete:

- Fewer than 500 local branches and fewer than 499 origin ones. The CLI cuts
  each list at 500 without saying so, and `origin/HEAD` takes one origin place.
- At least one ref with `onOrigin`. Without it, the CLI is older than 0.242.0,
  or the repository has no fetched branches.

On a personal machine the base is gone when neither a local nor an origin
branch has its name, so a branch that was never pushed stays. In a
[team Space](cli-team-environments.md#threads-run-in-worktrees) only origin's
branches count, because every worktree there starts from a fresh fetch. A
selection whose new branch name already exists keeps its base: that worktree
attaches to the branch and never reads the base.

**What the scan can't see.** It reads the machine's own refs and doesn't fetch.
A branch deleted on GitHub stays listed until something on the machine prunes
it, for example `git fetch --prune` or a failed start (below). A branch that was
pruned and later recreated on GitHub counts as deleted until the next fetch.

**A failed start forgets the branch** (CLI 0.278.1+). When the fetch says
`couldn't find remote ref <name>`, the CLI deletes `refs/remotes/origin/<name>`
and fails with the same error. It deletes nothing when another repository took
the folder's place during the fetch, or when that ref changed meanwhile
(OS-3156). Any other failure deletes nothing, and a local branch is never touched. The fetch runs with `LC_ALL=C`, because git translates
that message. After any failed worktree creation, the CLI also answers the
repository's last rescan again (`resendBranches`), so a composer that is still
open, such as the one on a task page, falls back too. `complete` accepts a
second result for a finished rescan only, and only for the folder the path still
has. A worker that disconnects sends such a result first (OS-3156). The composer
falls back only when it next asks for a scan if:

- an older server refuses the second result;
- the scan is older than an hour, because Convoy deletes it then. A thread that
  waits for [one of the computer's runs](cli-user-environments.md#threads-at-once)
  can take longer;
- the checkout no longer belongs to the project, for example because a link or
  another folder took its place. The CLI then reads and sends nothing (OS-3156);
- the worker started after the scan, so it knows no rescan to answer again. An
  [on-demand project's](cli-user-environments.md#on-demand-projects) worker exits
  after 15 idle minutes.

On a personal machine, a local branch with the same name keeps the base
selected. With Start from origin on, each start from it then fails until the
user turns that off or picks another base.

**When the start fails.** The failure card replaces git's error for a missing
base ([failed message actions](cli-thread-failed-message-actions.md#failure-card)).

**Starts without a composer never fall back.** Automations, `convoy threads
create --base-ref`, `convoy workflows start --worktree-base` and the MCP
`create_thread` tool name their base, and the run fails if it is gone.
Recurring tasks store no base and use the default branch.

### Why the fetch failed

When Start from origin is on and the fetch fails for a cause the CLI knows, the
run's error is a title, one line of advice, then git's own words (CLI 0.283.0+,
OS-3401). The failure card splits it there, so an older web app shows it too.
`explainFetchError` works the cause out from git's whole error output:

| Cause | Title | Advice |
|---|---|---|
| Git ran past its 2 minutes | Fetching the base branch timed out | Retry |
| No login, a refused one, HTTP 401 or 403, or "repository not found" | Git has no access to the remote | Sign in to Git on the thread's machine with an account that can read the repository, then Retry |
| Unknown host, refused, dropped or timed out connection | Git couldn't reach the remote | Check the network connection on the thread's machine, then Retry |

- GitHub answers "Repository not found" for a private repository the login
  can't see, so it counts as missing access.
- In a team environment, a `github.com` remote's advice is to check the
  repository's connection in Integrations settings, because git there uses
  [Convoy's GitHub App](cli-team-environments.md#git-in-a-space). Other hosts
  keep the sign-in advice.
- Over SSH, git ends every one of these with `fatal: Could not read from remote
  repository.` The error then also carries the line above it that named the
  cause, such as `git@github.com: Permission denied (publickey).`
- Anything else keeps git's line alone: a deleted base branch (above), a
  certificate or host key git doesn't trust, a 5xx answer.

**A dropped connection gets one more try** (CLI 0.299.0+, OS-3487). When the
remote resets or closes the connection, before it answers or midway through the
download, the CLI runs the fetch again at once, with its own 2 minutes. Nobody
is there to press Retry for a thread an automation or a recurring task started.
Only the second failure reaches the thread.

- `DROPPED` in `worktrees.ts` lists the wordings: those of ssh and curl, and of
  curl's TLS libraries (OpenSSL, GnuTLS, Git for Windows' Schannel), which each
  name a cut connection differently.
- The CLI doesn't repeat a refused login, an unknown host, a refused connection,
  a 5xx answer or a timeout, curl's own included. That holds when a dropped
  connection follows the cause in git's output, as behind an SSH proxy.

The thread never starts from the old local copy instead.

### Working Directory Selector

Worktree entries never appear in the working-directory selector list (they
are selected via the base-ref selector). For an existing thread that
points at one, the trigger shows its repository, and the full path in its title.

### Thread List Branch Display

Thread query results expose an optional canonical `branch` field, resolved in
precedence order:

1. `cliThreads.git.executionBranch` — initially seeded from the composer's
   known local branch when supplied, then replaced by the branch checked out when the
   CLI last started executing the thread (OS-1247). The CLI detects it with
   `getCurrentBranch` after the working directory is final (post worktree
   resolution) and reports it via `cli/threads/runControl.reportExecutionBranch` on
   every run start **and again after each run completes** (a run that
   switches or creates a branch — e.g. the agent branches off to open a PR —
   must not leave the row showing the pre-run branch), so the snapshot always
   reflects the most recent run — including "Work locally" threads and
   worktrees where the user checked out a different branch than the worktree
   was created on. Detached HEAD and
   non-Git paths report no branch, which clears the snapshot. Reporting is
   fail-soft on both sides: git or mutation failures never block the run,
   and reports from a session that no longer holds the claim are ignored.
2. The thread's resolved profile path entry (synced worktree entries carry a
   `branch`).
3. `cliThreads.git.worktree.branch` — while a worktree is pending or after its
   synced profile path has been removed.

In a multi-repo folder the CLI reports each repo's branch instead, and the
thread shows `N repos` while they differ ([Multi-repo projects → Branch and
pull requests](cli-multi-repo-projects.md#branch-and-pull-requests)).

Threads that predate the snapshot (or whose CLI has not run since) fall back
to 2/3 and may show no branch at all — rows fail soft. Resolving this field
reuses the existing grouped thread-to-profile enrichment; it does not add
another database join.

- Non-compact thread rows show the branch inline in their metadata row.
- Compact thread rows keep the row dense and show the branch in a hover/focus
  card positioned to the right of the row.
- Rows omit branch UI when the optional field is unavailable.

### Worktree changes view (OS-1980, `components/blocks/worktrees/`)

Opened from an expanded Connected CLIs row (see
[cli-thread-list.md](cli-thread-list.md#connected-clis-os-1993)) at
`/threads?profileId&pathId&view=changes` (`view=history` for the History
tab), recognised by
`parseWorktreeChangesTarget` in `lib/navigation`. On a multi-repo folder the
URL adds `&repo=<repo entry id>` and the toolbar row starts with a repo
switcher ([Multi-repo projects](cli-multi-repo-projects.md#repo-switcher)). `ThreadWorkspaceHost`
renders it in place of the new-thread composer; a thread URL still wins. The
threads layout uses the same helper, so on mobile the view is a full-screen
conversation like a thread, not the list. The view's grid column is
`minmax(0,1fr)`: an auto column takes the longest diff line's width and pushes
every row, header included, past a phone viewport. The right pane is the file tree
(below); the task pane is absent, and a `task=` param is ignored while
`view=changes` is present.

- Header: the worktree's branch (or the checkout's label) and a Refresh
  button. While a refresh runs the button is `aria-disabled` (not
  `disabled`, which would drop keyboard focus) and its icon spins. Below it a 41px toolbar row (same height as the thread Changes
  toolbar, so it lines up with the sidebar's "New thread" row) with a
  Changes | History tabs (underline tabs, as in the PR reader; Changes carries the file count once the patch
  has files), the full path (not on a phone, where only a few characters
  fit), `N files +A -D` once the patch is in (Changes
  only), and the Changes tab's three
  toggles on the right: collapse/expand all, split/unified, word wrap
  (`components/custom/diff/changes-view-toggles.tsx`, shared with
  `ThreadChangesToolbar`). Diff style and
  wrap read and write the same localStorage preferences as the thread tab.
- Remove worktree (OS-2459): for a worktree entry, a `⋯` menu after Refresh
  holds "Remove worktree". It is disabled with the hint "Commit or revert
  changes first" while the patch on screen has files; while the patch loads
  or after a failed fetch the CLI's own dirty check decides. The item opens
  the confirm dialog (path deleted from disk, branch kept). On success the
  page goes to the threads page. A main checkout has no menu.
- Body: one `PatchFileSection` per file (OS-2040,
  `components/custom/diff/patch-file-sections.tsx`, shared with the thread
  Changes tab, see `cli-thread-run-diffs.md` → UI): sticky header with
  chevron, path and ±counts, the `@pierre/diffs` patch below, mounted lazily
  as it scrolls into view. [Generated files](cli-thread-run-diffs.md#generated-files)
  start folded. Files come from the patch itself
  (`splitRunPatch` / `parseRunPatchFiles`, `--no-renames`). Binary files show
  a note instead of a diff; a clean tree shows the "No uncommitted changes"
  empty state. Where the scope switch is shown, it carries a "Show changes vs
  main" button that switches the scope to vs main.
- Scope (OS-2596): an "Uncommitted | vs main" switch opens the Changes
  toolbar's right group (text buttons, `aria-pressed`, group "Changes
  scope"), on worktrees and the main checkout alike, hidden on CLIs older than
  0.177.0. The page opens on Uncommitted; the choice lasts until the page is
  left and is not stored. vs main sends `worktreeChanges` with `scope:
  "branch"` (above) and reuses the body, file tree, file tabs and diff
  toggles. Switching shows the loading state until that scope's patch is in;
  nothing is cached. Revert is gone in vs main (section button, file-tree
  menu item, Revert all), since a revert only undoes uncommitted work. Open file
  and Download stay. An empty result shows the "No changes against main" empty
  state. Remove worktree reads the patch on screen as dirty only in
  Uncommitted; in vs main the CLI's own dirty check decides. The label says
  "main" whatever the default branch is called. The thread sidebar's Working
  tree panel stays uncommitted-only.
- Fetching: a `worktreeChanges` op is enqueued on open and on each Refresh
  (`lib/worktrees/hooks/use-worktree-op.ts`). Each request carries a
  generation; a stale op never overwrites a newer outcome, an outcome is
  forgotten once the request key changes (a file, a scope), so coming back to
  it loads afresh instead of showing the old result, and a pending row
  pruned before the CLI answers settles as an error with Refresh enabled.
  The previous patch stays on screen while a refresh runs and when a refresh
  fails, with the error as a banner above it. Reload refetches; nothing is
  cached. The CLI offline shows the same placeholder copy as the thread
  Changes tab; a CLI older than 0.77.0 shows an update prompt instead of
  enqueueing. A path no longer on the profile shows "This checkout is no
  longer registered on the CLI."
- Files without content lines (empty files, mode-only changes) are listed
  with zero counts and a "No content change" note instead of a diff.
- Open file (OS-2041): an "Open file" button in each section header (not for
  deleted or binary files, hidden on CLIs older than 0.82.0), or the same
  entry in every file-tree row's right-click menu (disabled in those cases
  instead of hidden), adds a tab to a
  strip above the sections — "Changes" plus one closable tab per file, the
  thread Changes tab's `FileTabStrip` (`components/custom/diff/`), with the
  file icon and base name. A tab shows the file's on-disk content read-only;
  it is re-read on every activation and on Refresh, never cached. Closing
  the active tab returns to Changes; a file-tree click does too. Tabs live in
  component state and are gone after a reload. Reverting an added file closes
  its tab, since the file is deleted.
- Download (OS-2050): a download button in each section header, or
  "Download" in a file-tree row's right-click menu (neither for deleted files,
  hidden or disabled on CLIs older than 0.83.0), enqueues `downloadFile`;
  once the op settles the browser saves the file under its base name
  (`downloadFile` in `lib/tasks/files.ts` fetches the storage URL and clicks
  an object-URL link, since a cross-origin URL ignores `download`). The CLI's
  error lands in a toast. One such op at a time: revert and download buttons
  are disabled until it settles.
- Revert (OS-2043): a revert button in each section header, or "Revert" in a
  file-tree row's right-click menu, opens an
  `AlertDialog` naming the file ("The file will be deleted" for an added
  file, "Uncommitted changes … discarded" otherwise, "This cannot be
  undone"). Confirming enqueues `revertWorkingFile`; every revert button is
  disabled until the op settles, then a toast reports success or the CLI's
  error and the view refreshes, so the file leaves the list.
- Revert all (OS-2234): a "Revert all" button beside the file count, shown
  once the patch has files and hidden on CLIs older than 0.125.0. It opens a
  dialog listing the counts that will be lost ("N files: M modified, K new
  files deleted, D deleted files restored") and "This cannot be undone." The
  Revert all button stays disabled until the user types `revert` into the
  dialog's field. Confirming enqueues `revertWorkingTree` with the paths of
  the patch on screen. It shares the busy state with per-file revert and
  download; a toast reports the outcome and the view refreshes. A truncated
  patch disables Revert all, since the file list on screen is incomplete.
- History (OS-2534, `worktree-history.tsx`, mockup `/playground/git-history`):
  the commit list on the left (`clamp(240px, 40%, 420px)`) and the selected
  commit on the right, for a worktree and the main checkout alike. The
  thread Changes tab shows the same view (OS-2535, `cli-thread-run-diffs.md`
  → History). Rows are
  two lines: subject, then author (cut at 8rem), relative time, short hash
  and ref badges (the `HEAD ->` branch highlighted, a tag as a tag icon and
  its name; badges shrink before the author does); a merge row has a merge
  icon and a muted subject. Clicking a row's badges, in either layout, opens
  a menu titled "Branches and tags at <short hash>" instead of the commit
  (OS-2586): every ref as plain text with a branch or tag icon, no badges.
  Picking one copies its name (the branch for `HEAD -> x`, the tag for
  `tag: x`) and toasts "<name> copied to clipboard". The trigger is a `role="button"` span inside the row's
  option, out of the Tab order; closing the menu puts focus back on the row. The open row has `bg-muted` and a 2px primary
  bar on its left edge. `origin/HEAD` (that exact ref) gets no badge, since
  it repeats the default branch's. A row's accessible name is its subject (cut at 120
  characters), its refs in words (`HEAD, branch main`, `remote branch origin/main`,
  `tag v1`), "merge"
  for a merge, author, date and short hash, since the graph and badges are
  visual only. The newest commit opens first. The detail shows subject, body
  (git's hard-wrapped lines joined into paragraphs; a paragraph with list or
  indented lines keeps its breaks, except a list item's wrapped lines indented
  to the item's text, which join it), author (email on hover), date, a copy
  button for the full hash, and the parents as dotted-underlined links with
  a 24px hit area. A parent in the loaded list opens that commit; one past
  the loaded pages is found by paging (below), and is disabled only when no
  page is left. Below,
  `N files +A -D` (no counts when every file is binary) and one
  `PatchFileSection` per file with `PatchDiff`, using the toolbar's toggles.
  A combined (`diff --cc`) section shows as text under "Combined diff of the
  merge resolution, shown unified.", since the diff viewer reads two-sided
  patches only: git's `diff --cc`/`index`/`---`/`+++` lines are dropped, a
  line with a `+` in its parent columns gets a green row tint, one with a
  `-` a red tint, with the foreground text color for contrast, and it
  wraps with the toolbar's word wrap; its ±counts read every parent column,
  and a binary resolution keeps its row with the binary note. "Load more"
  under the list fetches the next page, keeps the rows above, and moves focus
  to the first new row.
  - URL: the tab and the open commit are `view=history&commit=<hash>` on the
    worktree page URL (`appRoute.projectThreadsWithPreselection`,
    `parseWorktreeChangesTarget`), so a reload or a shared link reopens them.
    Switching tabs replaces the URL; Changes drops `commit` and History
    brings it back. Selecting a commit replaces the URL in the two-pane
    layout and pushes it in the one-pane layout, so Back returns to the
    list, and "All commits" pops that entry instead of adding one. A full or
    short (7+ characters) `commit` that is not in the loaded pages is paged
    to: Load more runs until its row arrives, and meanwhile the detail shows
    a spinner status "Finding commit <short>… N commits searched" (or keeps
    the commit that was open). After 1,000 rows, or when no page is left,
    the param is dropped, the newest commit opens (or the one that was open,
    if it is still in the loaded history; a rebase or reset can drop it),
    and a note above the list says "Commit <short> isn't in this
    checkout's history." until the next commit is opened. In one-pane mode a
    failed page during that search shows its error and Retry in the commit
    pane too, since the list (where Load more's error sits) is hidden.
  - `gitLog` is first sent when History opens, and the list stays across tab
    switches; opening another checkout starts from a fresh view. Refresh on
    the History tab starts over from the first page; with one page loaded the
    rows stay while it runs and the button spins. The open commit stays open
    through a Refresh, and the list pages back to its row. A commit's patch
    is fetched once per browser tab and served from an in-memory cache after
    that (100 commits, oldest dropped), since a commit never changes.
  - Keyboard: the list is a `listbox` with one Tab stop (the last focused
    row, else the open one, else `HEAD`'s, else the first). ↑/↓, j/k, Home and End move
    through it; in the two-pane layout the move also opens the commit.
    Escape in the Graph table leaves a file's diff for the graph first,
    then closes the commit sidebar, and in one pane goes back to the list,
    like "All commits"; focus returns to the row. A
    parent click focuses that commit's row (its heading, in one-pane mode),
    once the row has loaded.
  - Scope (OS-2595): a "This branch | All" switch opens the toolbar's right
    group, left of the diff toggles (text buttons, `aria-pressed`, group
    "History scope"). A worktree opens
    on This branch, the main checkout on All, and a link with `commit=` on
    All, since the commit may be on the default branch. The choice lasts
    until the page is left, not stored: a worktree should open on its own
    work every time. Switching drops `commit` from the URL and starts the list
    over. This branch sends `gitLog` with `scope: "branch"`; after its last
    page comes a row "Branched from <ref> at <short> · N newer commits on
    <ref>" (the count only when N > 0) with a "Show full history" button that
    switches to All. A branch with none of its own commits shows "No commits
    on this branch yet." and that row. A CLI before 0.176.0 gets no switch and
    the full history. The thread Changes tab's History keeps the full walk.
  - States: skeleton rows of the loaded row's height while the first page
    loads, "No commits on this branch yet.", "This checkout is no longer
    registered on the CLI." (nothing is fetched), the offline and update-prompt
    copy, and the CLI's error with Retry, which re-sends the failed page. A
    malformed CLI answer is that error too. The first-page skeleton covers
    both panes: list rows, and the detail's header and file bars. The file
    tree and its "Show files" button are hidden on History.
  - One-pane layout, on a phone or when the History pane is narrower than
    600px (the list's 240px plus a 360px detail): the list, then the tapped commit full width under an "← All
    commits" back row. The list stays mounted but hidden behind the commit,
    so it keeps its scroll position; focus moves to the commit's heading on
    open and back to its row on return, by the back row or browser Back, and
    that row stays marked as selected. Browser Forward to a commit focuses
    its heading too, unless focus sits on a control outside the view (the
    thread's layout toggle, whose switch remounts the view). On a phone both scrollers end with
    `--mobile-nav-clearance` padding, so the floating nav covers nothing.
    On a phone the 41px toolbar shows the layout toggle over the list and
    the diff toggles only over a commit, so it fits 390px. On a desktop the
    diff toggles follow the view's report of a diff on screen
    (`onDiffShownChange`): left out over the Graph table (a commit's
    sidebar included, until a file opens its diff) or a one-pane list with
    no commit open. List | Graph is always last in the toolbar, so the diff
    toggles come and go on its left and it never moves.
    A Refresh that drops later pages scrolls the list back to the top when
    no commit is picked.
  - Layout (OS-2536, `commit-graph.tsx`, `lib/worktrees/commit-graph.ts`): a
    List | Graph toggle of two icon buttons with tooltips and aria-labels,
    styled like the project header's List | Board switch, List by default,
    kept per browser in localStorage
    (`convoy.history-layout`) and shared by the worktree page (in the 41px
    toolbar, at its right end after the diff toggles) and the thread Changes tab (in its
    Refresh row). List is the view above, over the same commits (default
    branch included); with no commit picked it opens `HEAD`'s commit (the
    row with `HEAD` or `HEAD -> `). When the default branch fills the first
    page, both layouts load more pages (up to 1,000 rows) until `HEAD`'s row
    arrives, List's detail says "Finding HEAD… N commits searched", and the
    row scrolls to the middle of the list. With no `HEAD` in reach the first
    row opens. Graph in a History pane of 900px or more is a table that
    fills the pane, with the columns Refs (up to 180px: the first ref badge,
    then "+N" whose title names the rest, right-aligned against the graph;
    both open the copy menu with every ref),
    Graph, Description (at least
    160px), Date (up to 150px, the year only outside the current one),
    Author (up to 120px) and Commit, 28px rows under a sticky header; Refs,
    Date and Author give way before Description does. No commit is open
    until a row is picked. A picked row opens a right sidebar
    (`commit-sidebar.tsx` in `ThreadWorkspaceSplitPane`, resizable from 320
    to 480px, 360px by default, its width kept per browser as
    `worktree-commit-sidebar-width`): a "Commit" header level with the
    table's, with "Close commit"; the author, date, email (no row without
    one), the full hash (a copy button) and every ref badge; the message under a
    "Message" toggle that collapses it; then "N Changed Files" with ±counts
    and the files in `WorktreeFileTree` (no context menu: a commit has
    nothing to open, download or revert). The patch is `useCommitPatch`'s,
    fetched once. A file click puts the commit's whole diff in the table's
    place, every file in patch order, scrolled to that file (expanded first if
    collapsed), under a "← Back to graph" row with the subject and a "Close
    diff" X level with the sidebar's; the sidebar stays and marks the file.
    Back, the X or Escape shows the table again with the
    row still selected and focused; the table stays mounted but hidden
    meanwhile, so it keeps its scroll position. The diff scroller takes
    focus on a click, so Escape works after a click into the diff's text.
    The diff is local state, not in the URL, and closes when the commit
    changes or the table gives way (List, a narrower pane). A linked commit
    (`commit=`) opens the sidebar and scrolls its row to the middle of the
    table, once; later picks scroll only as far as needed. While no commit is open, ↑/↓ only move
    focus; Enter or a click opens one, and after that the keys open the next
    commit in the sidebar. The table
    scroller has a 32px `scroll-padding-top`, so a row reached by keyboard
    stops below the sticky header. Graph in one pane (the thread panel, a phone, a pane
    under 900px) keeps the two-line rows and puts the graph column where the
    commit icon was, with no row borders so the lines run on; lane 0 sits
    12px in, where List's icon is, and the first-page skeleton draws those
    rows (a lane stub, no borders). There a tapped commit opens the one-pane
    commit view above (meta, message, every file's diff): on a phone that
    view stands in for the sidebar. The two-pane Graph skeleton is the table
    rows, plus the sidebar's meta, message and tree rows when `commit=` is
    set.
  - Lane layout: a pure function over the loaded, newest-first commits. It
    keeps a list of open lanes, each waiting for a parent hash. A commit
    takes the leftmost lane waiting for it, or the first free one; other
    lanes waiting for it join it there. The first parent continues the
    lane, and each extra parent opens a lane unless one already waits for
    it. The layout runs over every loaded page, so lines open at the end of
    a page run off the bottom edge and continue when Load more adds rows.
    The column only widens while the view is mounted, so a Refresh back to
    page 1 does not shift the rows.
    Each row draws one SVG at the row height: 14px per lane, colors cycling
    through `--info`, `--warning`, `--success`, `--chart-4`, `--chart-5` by
    lane, a filled node for `HEAD`, a smaller node for a merge.
  - Copying the hash toasts "Commit hash copied"; where the clipboard is
    missing or denied it toasts "Failed to copy the hash" ("The full hash is
    selected beside it. Press Ctrl+C."), and a read-only field with the full
    hash takes the button's place, selected for Ctrl+C.
- File tree (OS-2037, `components/custom/diff/worktree-file-tree.tsx`): the changed files nested by
  folder in `ThreadWorkspaceSplitPane`'s sidebar, titled "Files". The split
  pane sits below the header and the Changes | History tabs row, so both span
  the full width and switching tabs never moves them; the tree starts under
  the tabs with its "Files" row (`FileTreeHeader`), as tall as the first diff
  file header beside it and, like it, without the toolbar's background. Folders come
  first, in patch order, each with the ±sum of its files and a chevron that
  collapses it; single-child folder chains are joined into one row
  (`components/custom/diff/file-tree.ts`). File rows show the name, ±counts (or
  "binary"), deleted files struck through. Clicking a file marks it selected,
  expands its section if collapsed, and scrolls the middle pane to it. The
  pane only appears once the patch has files and hides on mobile. A file tree
  toggle at the end of the changes toolbar stays put and shows whether the
  tree is open; clicking it closes or reopens the tree, as does the pane's
  close button.
- Icons (OS-2039, `lib/file-icons.ts`): the vscode-icons theme.
  `vscode-icons-js` maps a lowercased file name or a folder's last segment to
  an SVG name (open folders use the `_opened` variant, unknown names the
  default file or folder icon); the SVGs are plain `<img>` tags served from
  `apps/web/public/file-icons/` so the bundle never carries them. That folder
  is generated by `pnpm exec tsx apps/web/scripts/syncFileIcons.ts <checkout>`
  from a `github.com/vscode-icons/vscode-icons` clone (MIT, LICENSE copied
  alongside), limited to the names the package can return; a name upstream has
  renamed since gets the default file icon instead of a broken image.
- The module is a deep module (`docs/guidelines/architecture.md`): only
  `@/components/blocks/worktrees` is importable from outside, enforced by
  `no-restricted-imports` in `apps/web/eslint.config.mjs`.

## Worktree setup scripts

Tickets: OS-1116 (epic), OS-2572 (setup scripts), OS-2573 (teammate approval), OS-2574 (`convoy worktree-setups`). A worktree the CLI creates has
none of the parent's ignored files (`.mcp.json`, `.env.local`) and no
installed dependencies. A project can hold one bash script per repo, and the
CLI runs it in every worktree it creates for that repo, before the agent
starts:

```bash
cp "$CONVOY_PARENT_PATH/.mcp.json" .
cp "$CONVOY_PARENT_PATH/apps/web/.env.local" apps/web/
pnpm i
```

### Data model

- `projectWorktreeSetups`: `projectId`, `repoKey`, `script`, `revision`,
  `createdBy`/`updatedBy`, `createdAt`/`updatedAt`, indexed
  `by_projectId_and_repoKey`. One row per project and repo. `revision` goes up
  by one each time the script text changes. Removing a setup deletes the row;
  there is no soft delete.
- `projectWorktreeSetupApprovals`: `userId`, `setupId`, `revision`,
  `approvedAt`, indexed `by_userId_and_setupId`. One row per user and setup,
  overwritten on re-approval. A user has approved a setup when
  `approval.revision === setup.revision`. Removing a setup leaves its approval
  rows behind. They never match again, because a recreated setup gets a new
  `_id`.
- At most 100 setups per project and 10,000 characters per script. `save`
  trims the script and rejects an empty one; `remove` clears a setup.

### Repo key

`toRepoKey` (`apps/web/convex/cli/lib/normalize.ts`) turns a path's
`gitRemoteUrl` into `owner/repo`. It takes the path of a URL or of an
scp-like `host:path`, drops a trailing `/` and `.git`, keeps the last two
segments, and lowercases them. The host is ignored, because SSH host aliases
(two GitHub accounts on one machine) make it unmatchable:
`git@github-personal:packtrain/convoy.git`, `git@github.com:packtrain/convoy.git`,
`ssh://git@github.com/packtrain/convoy.git` and `https://github.com/packtrain/convoy`
all give `packtrain/convoy`. A GitLab subgroup path keeps its last two
segments (`acme/platform/api` gives `platform/api`). Azure DevOps HTTPS
remotes (`dev.azure.com`, `*.visualstudio.com`) drop the `_git` segment in
front of the repo, so `https://dev.azure.com/acme/Shop/_git/api`
and `git@ssh.dev.azure.com:v3/acme/Shop/api` both give `shop/api`. No key, and
so no setup, for:

- fewer than two segments, a character outside `[\w.-]`, or a `.`/`..` segment;
- a remote with no host: a local path, `file://`, or a Windows drive path
  (`C:/repos/convoy`; git treats a one-letter `host:` as a drive).

`save` accepts only the stored form (`isRepoKey`): two lowercase segments.

A fork has its own key: `you/convoy` does not match `packtrain/convoy`, so a
fork's worktrees run no script.

### Functions (`apps/web/convex/cli/worktreeSetups.ts`)

| Function | Permission | Notes |
|---|---|---|
| `list({ projectId, apiKey? })` | `cli:thread` | The project's setups, plus the repo keys of the caller's own profiles in this project that have none yet (`setup: null`). Sorted by repo key in code-unit order, like the index. Each setup carries `script`, `revision`, `updatedByName`, `updatedAt`, and the caller's `approval`: `approved`, `never`, or `changed`. Reads at most 100 setups, one approval point read per setup, the caller's profiles, and the editors' user rows. |
| `save({ projectId, repoKey, script, expected?, apiKey? })` | `project:update` | Inserts with `revision: 1` or bumps `revision` when the text changed. With `expected` (the web editor sends the `{ setupId, revision }` it opened, `null` for none), any other current setup or revision rejects the save with "The script changed. Review the new version." The setup ID matters because a removed and recreated setup starts again at revision 1. The CLI omits it. A web session also writes the saver's approval in the same mutation; saving unchanged text keeps the revision and approves it. A save by API key writes no approval, so it changes text without approving it, and a bump stops the saver's earlier approval from matching. Returns `{ setupId, revision, changed, settingsUrl }`; the URL is Project settings → Worktrees (one organization read). |
| `remove({ projectId, repoKey, apiKey? })` | `project:update` | Deletes the row; fails when the repo has no setup. |
| `approve({ setupId, revision })` | `cli:thread` | Web session only: no `apiKey` argument, and a principal with an `apiKeyScope` is refused ("Approve setup scripts in the web app"). Upserts the caller's approval row with the current revision. |

An API key never approves a script, including its owner's. In
`getAuthenticatedAccess` a web session has `principal.apiKeyScope === null`;
anything else is an API key. An agent runs with the user's API key. If a save
through the key counted as approval, the agent could write a script, start a
worktree thread, and have the CLI run the script outside the agent's
permission mode and sandbox. For the same reason there is no MCP tool and no
approve command.

### Commands

`convoy worktree-setups list | get [repo] | set [repo] --file <path> | --script <text> | delete [repo]`
(`apps/cli/src/commands/worktree-setups/`). Without `[repo]`, the CLI derives
the key from the current directory's `origin` remote with its own copy of
`toRepoKey` (`apps/cli/src/commands/worktree-setups/normalize.ts`). The server's
`normalize.test.ts` runs both copies, and both `isRepoKey`s, on the same
cases. `set` prints the settings URL and asks for approval in the web: the
script runs for nobody, the saver included, until each user approves it in the
settings page. There is no draft, so a changed script makes new worktrees for
that repo fail for every teammate until they approve it, as a web save does.
Details: [cli-one-shot-commands.md](cli-one-shot-commands.md#worktree-setups-list--get--set--delete).
There is no MCP tool: agents that need this have a shell (hard rule 19).

### Approval

A script runs on a user's machine only if that user approved its current
revision in the web. `list` gives each setup one of three states for the
caller, and the settings row shows it as a badge:

| `approval` | Badge | Meaning |
|---|---|---|
| `approved` | Approved | The caller's approval row has the current revision. |
| `never` | Needs your approval | The caller has no approval row for this setup. |
| `changed` | Changed since you approved | The caller approved an older revision. |

Saving in the web approves for the saver; a save from the CLI approves for
nobody. Everyone else with `cli:thread` approves in
the settings page. `approve` takes the revision the page showed; if the
setup has moved on, it fails with "The script changed. Review the new
version.", so nobody approves text they did not read. A script change bumps
the revision, so every earlier approval stops matching. There is no revoke.

#### Approve from the blocked thread (OS-2584)

A run that failed on an unapproved script shows one red callout in place of
the notice and the failure text: "Run stopped for setup script approval",
saying the script for the repo key wasn't approved when the run started, so no
worktree was created. The past tense stays true once the script is approved
elsewhere. "Review script" is the primary action, with Retry beside it (for a
script approved elsewhere since; disabled while a retry is in flight). It shows
on the thread's latest message when that run failed with a
`worktree-setup-unapproved` notice and the viewer can retry; the repo key comes
from the notice's backticked text (`unapprovedWorktreeSetupRepoKey`,
`lib/cli-stream-ui/runtime-notices.ts`).

- "Review script" opens the settings editor (`ScriptDialog`) over the thread,
  read-only even for admins, so the reader sees the exact text first. Its
  `list` subscription runs only while reviewing; until it loads, the button is
  disabled and `aria-busy`. Focus starts on the script, unwrapped
  (`wrap="off"`) on a muted background, and the action sits after it in the
  footer, so Enter cannot approve it unread.
- "Approve and retry" calls `approve` with the revision on screen, closes the
  dialog, then retries the failed message with no second confirm and focuses
  the composer (the callout holding focus unmounts). A rejected approval keeps
  the dialog open and does not retry; a failed retry after a good approval
  toasts "Approved, but the retry failed" with "Press Retry to try again." (or
  the mapped server error) as its description.
- When nothing needs the viewer's approval, the footer offers Retry instead,
  also with no second confirm. If the script was approved elsewhere, the
  dialog shows it. If it was removed, the description says "The setup script
  for `<repo>` was removed after this run stopped. Retry runs without a setup
  step." and the dialog shows no script, no editor copy and no variables. A
  failed Retry toasts "Couldn't retry the run".
- While a retry is in flight, the callout's Retry and the dialog's Retry and
  Approve and retry are disabled, and a second confirm-free retry is ignored.
- Older failed runs, a read-only viewer of a shared thread, and a thread that
  is processing again keep the notice with its "Review script" link to
  Project settings → Worktrees.
- No new CLI command or MCP tool: approval stays web only.

### Run start

`cli/messages.startRunResponse` returns `worktreeSetup` next to `workspace`
when the workspace's worktree is `pending`:

- `{ status: "approved", repoKey, script, revision }` when the caller
  approved the current revision.
- `{ status: "unapproved", repoKey }` otherwise.
- Absent when the repo has no key or no setup.

Cost: two indexed point reads (setup, then approval), only on runs whose
worktree is still pending. Other runs read nothing new.

### CLI (`apps/cli/src/agent/app/worktree-setup.ts`)

The pending-worktree block of the thread processor:

- `unapproved`: fails the run before creating the worktree, with "This
  project has a worktree setup script for `<repoKey>` that you haven't
  approved. Review it in Project settings → Worktrees, then retry." Before
  failing it appends a `convoy_notice` chunk with `code:
  "worktree-setup-unapproved"` ("The setup script for `<repoKey>` needs your
  approval."), which the thread renders with a "Review script" link to
  Project settings → Worktrees (`appRoute.projectSettings`). Outside a
  project route the notice shows its text only; the failure message is the
  fallback for CLIs older than 0.178.0. The check
  runs before the CLI knows whether a reused worktree already ran its setup,
  so a second thread on a set-up branch also fails after someone changes the
  script. Accepted: approving fixes both.
- `approved`: `prepareWorktree` creates the worktree, appends a
  `convoy_notice` chunk (`code: "worktree-setup"`, "Running worktree setup for
  `<repoKey>`…"), runs the script through `createScriptRunner`, and streams
  its output as `convoy_script_output` chunks, then the runner's `script-exit`
  notice.
- The script runs as `bash -c` (Git Bash on Windows, never WSL's `bash`:
  [cli-windows.md](cli-windows.md#scripts)) with the new worktree's root as cwd and the
  CLI's own environment plus `CONVOY_PARENT_PATH` (root of the checkout the
  worktree came from, `git rev-parse --show-toplevel` there, since a
  registered path may be a subdirectory), `CONVOY_WORKTREE_PATH` (root of the
  new worktree) and `CONVOY_BRANCH`.
- The timeout is a fixed 30 minutes. Stop, a lost claim, and a dead output
  stream (an append the server rejects) abort one latched signal per run. A
  rejected append aborts it as soon as the send fails for good (the flush
  buffer's `onFailure`), so a script that printed one line and went quiet
  stops too. The CLI checks it before creating the worktree, while waiting
  behind another Lane, and right before spawning the script, and a running
  script's process group is killed, as for a Workflow Bash step. A CLI
  shutdown during setup fails the run with "CLI stopped during response
  generation", like an agent run. A shutdown whose abort loop ran before
  the setup runner was registered aborts it on registration, and the
  thread processor waits for the setup script's kill before going on
  (OS-2985).
- A non-zero exit or a timeout fails the run ("Worktree setup for
  `<repoKey>` exited with code N. Retry runs it again in the same
  worktree."). `resolveCreated` runs only after the script succeeds, so the
  thread's worktree stays `pending` and Retry reuses the worktree and runs the
  script again. A script must be safe to run twice after a partial failure.
- The marker `convoy-worktree-setup` sits in the worktree's git
  administrative directory, next to `convoy-identity`, so it never enters the
  working tree or a commit. The CLI writes `pending` when it creates the
  worktree and `done <revision>` after the script succeeds. A reused worktree
  runs the script only while its marker says `pending` (Retry after a failed
  script). With `done` it skips the script, also when a later thread reaches it
  through a pending spec with the same branch.
- A reused worktree with no marker was not created by Convoy (`wt`, `git
  worktree add`, or a CLI older than 0.178.0). It is never set up; the thread
  gets a `worktree-setup-skipped` notice instead ("The worktree for `<branch>`
  already existed and Convoy did not create it, so its setup script did not
  run."). An existing worktree picked in the composer has no pending spec, so
  it is never set up either.
- Creation and setup for the same parent path and branch queue inside one CLI
  process. Workflow Lanes share the run's worktree spec, so the first Lane
  creates the worktree and runs the script, and the others wait, reuse the
  worktree, and see `done`. A stopped caller stops waiting at once, but the
  lock stays held until the work it queued settles, so the next caller still
  waits. Two CLI processes on one machine can still race.

The script runs with the CLI's own rights, like a Workflow Bash step. In
isolated project mode that is inside the project's boundary. Under the legacy
`isolated` flag it is not sandboxed.

### A CLI older than 0.178.0

It ignores `worktreeSetup` and would create the worktree with no setup. It
does call `resolveCreated` right after, so that mutation refuses a pending
worktree whose repo has a setup when the session's `appVersion` is below
`WORKTREE_SETUP_MIN_CLI_VERSION` (`apps/web/lib/worktrees/cli-version.ts`):
"This workspace has a worktree setup script for `<repoKey>`. Update
@useconvoy/cli to 0.178.0 or later, remove the worktree at `<path>`, then
retry." The run fails through the retryable path and the thread's worktree
stays `pending`. The older CLI wrote no marker, so an updated CLI would treat
the leftover worktree as made outside Convoy and skip the script. Removing it
first lets Retry create a fresh one and set it up. The extra setup read
happens only for older CLIs.

### Not built yet

- A notice when a repo has no setup but another repo key would match, such as
  a fork of a repo that has one. The epic asks for it; today a fork's thread
  runs no script and says nothing.
- A script that runs before a worktree is removed, a diff between approved and
  current script, and version history.

## QA Checklist

- Create a thread with "New worktree from branch" → worktree created next to
  the repo, thread runs in it, entry appears in the base-ref selector.
- Retry after a failed creation reuses the branch/worktree (no duplicate).
- `wt`/manually created worktrees appear after opening the selector (rescan)
  and at CLI reconnect.
- Removing a dirty worktree fails with a toast; a clean one disappears from
  the selector.
- Removing a clean worktree from its Connected CLIs row or its changes view
  menu removes the row; with its changes view open, the page returns to the
  threads page. A dirty one is refused with a toast whose "View changes" opens
  its changes view (row) or is disabled up front (changes view menu).
- Selecting a worktree, then switching the working directory, resets the
  selection to the current checkout.
- Non-git paths show no base-ref selector.
- Pick a base branch, delete it with `git push origin --delete`, reload → the
  base goes back to the default branch and the notice names the deleted one.
  With the CLI stopped, a reload changes nothing.
- With a saved setup script for the repo, "New worktree" shows "Running
  worktree setup for `<repo>`…", the script's output, then the agent. The
  script's files (`.mcp.json`) exist in the worktree.
- A teammate who has not saved the current revision gets a failed run naming
  the repo and Project settings → Worktrees; no worktree is created.
- A failing script fails the run; Retry runs it again in the same worktree.
  After one success, a second thread on the same branch skips it.
