# CLI on native Windows

OS-2665, slice 01 (OS-2982), CLI 0.236.0. Convoy runs on native Windows, not
WSL, as a standard user in shared mode only. This spec covers what each
slice has verified. It claims nothing beyond that. Later slices extend it.

## Scope

- Supported: the published npm package and foreground commands on this
  account. The service does not start on Windows yet (slice 07).
- Not refused, not verified: Linux SSH targets managed from a Windows client
  (slice 12, OS-2987). Saved remotes fail today: `readRemotes` requires POSIX
  private mode bits, which Windows files don't report.
- Refused: local isolation, team hosting, managed Docker. There is no silent
  downgrade to shared mode.
- Out of scope: Windows as a Convoy SSH target.

## Install

Users install the published package with npm:

```powershell
npm install -g @useconvoy/cli
convoy --version
```

npm writes real folders and `.cmd`/`.ps1` shims, with no junctions or
symlinks, and works without admin rights or Developer Mode. Slice 01 verified
the packed candidate this way on Windows 11 26H2 (build 26300) x64, Node
24.24.0, npm 11, as a standard user, into a prefix with spaces.

### Contributor checkouts

A source checkout is a separate path from the package:

- **Symlinks.** Git for Windows checks out symlinks as text files holding the
  link target (`core.symlinks=false`). The CLI keeps no symlinks: its
  generated Convex declarations, `apps/cli/src/convex/_generated/*.d.ts`, are
  plain files. They are deliberately loose (`AnyApi`, string table names),
  like the symlinks they replace, which never resolved the web modules. Other
  symlinks (`CLAUDE.md`, agent skill links, the desktop app's `_generated`)
  are not needed to build or test the CLI.
- **Junctions.** pnpm's default layout links packages with directory
  junctions. Windows can refuse to traverse junctions a standard user created
  ("The path cannot be traversed because it contains an untrusted mount
  point"; Node reports `UNKNOWN: unknown error, open …`). Slice 01 hit this in
  every process under OpenSSH 9.5p2, even for a junction made with
  `mklink /J`. Interactive desktop sessions are unverified, and so is
  GitHub's `windows-latest` runner, an administrator account. The CI job
  uses the default layout, so its first run will show which it is.
- When junctions are refused, install with
  `pnpm install --frozen-lockfile --config.node-linker=hoisted`. It uses the
  same lockfile, needs no edits and no admin rights. Slice 01 verified it on a
  fresh clone, and verified `pnpm cli:build` and the CLI tests on that install.
  It is verified for the CLI only, not the web or desktop apps. Use
  `pnpm exec tsc`, not `npx tsc`: under the hoisted layout `npx` resolved a
  wrong path.

## Refused before side effects

Each refusal exits 1 before any file, Docker or network side effect, with
the message `… is unsupported on Windows. There, Convoy runs foreground
connections (convoy connect) on this account; use a Linux machine for
isolation or managed Docker.`

Command-line requests, checked by a root `preAction` hook
(`windowsRefusal`). It runs after the remote hook, so `--remote` and a
`--target` naming an SSH remote still forward to Linux, and before the
managed Docker hook. For `connect --json` it turns on the event stream first,
so the supervisor still gets its `failed` event:

| Request | Example |
|---|---|
| Bare `run`, which defaults to Docker | `convoy run` |
| Any managed environment command, `env` alias included, except `enroll` and `unenroll` without `--env` | `convoy env status --env demo` |
| A delegated `--env`/`--environment` flag, even an empty one, or `--target` naming a managed environment | `convoy attach --env demo` |
| The `--isolated` sandbox, root or `connect` | `convoy --isolated connect` |
| `--mode isolated` outside `remote` | `convoy project add . --mode isolated` |

Saved state, checked by `refuseSavedOnWindows` in `runConnect`, so every
connect path refuses it, including bare `convoy` and setup's auto-connect:

- a profile with `isolated = true`;
- a profile with an isolated project registration.

The same check runs earlier where a command would otherwise get further:

- `setup` and `login` with a known `--profile-key` check it before browser
  login or any backend call. A key chosen at the prompt is checked once
  chosen, after sign-in.
- `connect` and bare `convoy` check a chosen profile before adding the
  current folder to it.
- The config writer checks it again under the config lock, so `setProfile`
  and `addPathToProfile` never rewrite a profile that another process saved
  with `isolated = true` in the meantime. Rewriting would drop the setting.
  `config delete` stays allowed and is the way out.

The machine record, `~/.convoy/environment.json`, is not checked. Windows
reports no private mode bits, so `readLocalEnvironment` rejects any record as
unsafe before reading its mode. A record written on Windows, for example by a
local `project add`, therefore breaks the next `connect` with "Unsafe
environment record". That predates slice 01, and slice 08 fixes it with the
local registration path.

Later slices add the same rules at their own entry points (service,
enrollment, Local TUI).

## Test suite

`src/__tests__/setup.ts` gives every test file a disposable profile: `HOME`,
`USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, the XDG folders, `TMP` and `TEMP`
point into one private folder, removed after the file. `TMP`/`TEMP` matter on
Windows only, where the temp folder sits inside the profile. `TMPDIR` stays,
so POSIX socket paths keep their length. On macOS the folder is under `/tmp`
for the same reason. On Windows, `os.homedir()` also follows a test's `HOME`
stub.

Fake commands are `/bin/sh` scripts. `fakeCommandPath`
(`src/__tests__/test-helpers.ts`) puts their folder first on `PATH` and throws
unless each fake resolves there, so a broken fake never runs the real command.
Tests whose fakes stand in for `ssh`, `npm`, `gh`, `docker` or the
devcontainer CLI skip on Windows (`POSIX_FAKES`), because Windows runs neither
the scripts nor their shebangs. Slice 01 does not build portable fakes. Each
later slice builds the Windows fixture for the commands it delivers: runtimes
in 02–04, Git in 05, Bash in 06, SSH in 12. Managed Docker stays refused, so
its fakes stay POSIX-only.

## Native CI

The `cli-windows` job in `.github/workflows/ci.yml` runs on `windows-latest`
for every pull request. It has not run yet: slice 01 has not been pushed.
The Linux `cli` job also runs the packed smoke. Required steps:

1. `pnpm install --frozen-lockfile` on a default checkout.
2. A snapshot of the runner's profile, minus `AppData\Local` and the
   registry hive.
3. Build typecheck and `npm pack`.
4. `scripts/packed-smoke.mjs`. It installs the tarball with npm into folders
   with spaces and a throwaway profile, with npm's cache inside it. Then it
   checks `--version`, the refusals above and that nothing was written. On
   Windows it then seeds a profile with `isolated = true`. `setup --force`
   and `connect --json` must refuse it with no backend request, one `failed`
   event and the file unchanged. Last, it signs in against a fake backend:
   `setup` with an API key, an authenticated `projects list`, then
   `config delete`. A read after that exits 1 with "No Convex URL
   configured", and no later request carries the key. The fake is a minimal
   Convex sync WebSocket that answers `projects/core:listAccessible` only for
   its key. A timeout or a signal fails the smoke; on Windows a timeout kills
   the whole process tree.
5. Supported scenarios, files that pass whole on Windows: the harness, the
   refusals (`command.test.ts`, `resolution-windows.test.ts`), setup
   resolution and prompts, browser login and project listing.
6. The full suite as a diagnostic, after a failed scenario too. The log and
   JSON report are uploaded, and the step summary shows counts, failed files
   and unhandled errors. A started run with no report fails the job.
7. Fails on a surviving `node`, `ssh`, `gh`, `docker`, `codex` or `claude`
   process, and on any change in the profile snapshot.

There is no failure allowance: a scenario moves into step 5 when its slice
delivers it.

## Verification record

Slice 01, 2026-12-15, Synology VM, Windows 11 26H2 (build 26300) x64,
standard account, Node 24.24.0, npm 11.21.3, pnpm 10.13.1, MinGit 2.56.1,
over SSH, no WSL:

| Check | Result |
|---|---|
| Fresh clone, `pnpm install --frozen-lockfile` | Fails: untrusted junction (above) |
| Fresh clone, hoisted install | Passes |
| `pnpm cli:build` on the hoisted install | Passes |
| Packed 0.236.0 smoke: install, refusals, no profile writes, sign in with a key, read, sign out | Passes |
| Real profile before and after the full suite | Unchanged |
| Full suite (diagnostic) | 1902 passed, 950 failed, 57 skipped, 115 unhandled errors |
| Browser sign-in approval | Not verified: needs a person to approve it |
| `cli-windows` CI job | Not run yet |

The task report on OS-2982 assigns each full-suite failure cause to a slice.
