# Contributing

Bug fixes, features and docs are all welcome.

Setup is in the [source quickstart](https://docs.convoy.build/docs/quickstart-source).
The repository map is in the [contributing docs](https://docs.convoy.build/docs/contributing).
Agents read [AGENTS.md](AGENTS.md), and so should you: its hard rules apply to
every change.

Link the [GitHub issue](https://github.com/packtrain/convoy/issues) your PR
fixes. For a feature, open one first so we can agree on scope.

## Rules for a pull request

<a id="one-problem"></a>

### One problem per PR

Fix one problem or add one feature. Include every change it needs across the
backend, CLI, UI, tests, spec and docs. Cleanup, refactors and a second fix go
in their own PRs.

<a id="surfaces"></a>

### Cover every surface

A change that works on the path you tested is often missing somewhere else.
Before you open the PR, go through this list and say in the description which
entries applied.

- **Spec.** Specs in `docs/specs/` are authoritative. When behavior changes,
  update the spec in the same PR. See
  [Specs-first workflow](docs/agents/specs-first-workflow.md).
- **CLI.** A feature a user or agent can act on gets a `convoy` command (hard
  rule 19). If you skip it, give the reason in the spec.
- **Public docs.** A user-visible change updates the page under
  `apps/docs/content/` and the README where it applies.
- **UI modes.** Look at light and dark, compact and card rows, and a narrow
  window.
- **Stored data.** If the change removes a field or union value, or makes a
  field required, say so in the description. Self-hosted installs need a
  maintainer to tag an upgrade stop (hard rule 21).

<a id="verification"></a>

### Show that it works

Say what you checked and what you saw. "Tests pass" is not evidence.

- A bug in logic, data or state gets a failing test first, then the fix. See
  [TDD for bug fixes](docs/agents/specs-first-workflow.md#tdd-for-bug-fixes).
- A visual change gets before and after screenshots and no test. Drag them
  into the PR description. Do not commit them. If you have no before
  screenshot, say so. Do not stage one.
- A Convex backend change needs new or updated unit tests.

<a id="models"></a>

### Use a strong model

If an agent wrote any of the code, a strong model must have written it. A
strong model is the top tier of a vendor's current lineup, the one the vendor
sells for long engineering work across many files.

- **Claude.** Opus 5.5, or a tier above it such as Fable 5.2. Sonnet and Haiku
  do not qualify.
- **Other vendors.** The current flagship of the same class. The smaller,
  faster or cheaper variants do not qualify, whatever the name says ("mini",
  "flash", "fast", "lite").
- **Older generations.** A flagship from before Opus 5.5 does not qualify.

If you are not sure your model counts, ask in the issue before you start.

Review time is our limit. Weaker models write changes that pass their own
tests and still miss the spec, the CLI command or a second screen, and a
reviewer has to find that.

End the PR description with the model and harness that did the work, such as
"Claude Opus 5.5 in Claude Code". If you wrote it by hand, say that. We may
close a PR that names a weaker model or does not say how it was written.

<a id="ci"></a>

### Pass CI

CI runs lint, type checks and tests on every PR. Run the same commands before
you push. They are listed under
[Before you finish any task](AGENTS.md#before-you-finish-any-task).

<a id="title"></a>

### Title

Use a [conventional commit](https://www.conventionalcommits.org/) title in
plain language, such as `fix(tasks): due date keeps its time zone`.
