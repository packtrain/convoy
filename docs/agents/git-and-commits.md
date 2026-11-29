# Git & commits

## Non-negotiable

The git hard rules are rules 1 to 4 in [AGENTS.md](../../AGENTS.md#hard-rules):
no commit, pull request, branch or worktree unless the user asked, no
`git stash`, and no cleanup of hunks you did not make. They are stated there
once. This section only adds background.

**Why `git stash` is banned.** Agents have repeatedly corrupted the working
tree with it: a failed `stash push` followed by `stash pop` re-applied the
user's own unrelated stash entry over the checkout. To compare against or test
a clean HEAD, use `git show HEAD:<file>`, or a temporary detached worktree the
user approved.

## Commit messages

Use [Conventional Commits](https://www.conventionalcommits.org/):
`feat(scope): ...`, `fix(scope): ...`, `docs: ...`

Include the task ref when known:

```text
feat(tasks): add compact sidebar task create dialog (OS-647)
```

## Task links

When you create a commit or PR for work tied to a Convoy ticket, attach the
commit or PR URL to the task using Convoy task links. Tickets referenced for
implementation always live in prod — use `mcp__convoy__*` tools. See
[mcp-servers.md](mcp-servers.md).

## Pull requests

- Open a PR only when the user asked (hard rule 1).
- The title is a conventional commit that ends with the task ref, same as a
  commit message: `fix(tasks): due date keeps its time zone (OS-123)`. Convoy
  links a PR to its task from the ref in the title, branch name or a label.
  The description does not count
  ([spec](../specs/github-integration.md#pull-requests-and-tasks)), so the
  ref has to be in the title.
- The body follows [the template](../../.github/pull_request_template.md):
  the problem, the change, the issue, the surfaces covered, and what you
  checked and saw. Under "Issue", write the task ref when there is no GitHub
  issue. End with the model and harness that did the work.
- A UI change you made on your own needs
  [before and after screenshots](ui-verification.md#before-and-after-screenshots).
  Attach them to the thread and say in the body that they are there. Never
  commit them.
- One task is one PR. Split it only when the user asks.
- CI runs the commands under
  [Before you finish any task](../../AGENTS.md#before-you-finish-any-task).
  Run them before you push.
- [CONTRIBUTING.md](../../CONTRIBUTING.md) holds the rules for every PR: one
  problem, surfaces, proof and models. They apply to you too.
