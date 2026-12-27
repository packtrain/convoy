# PR writes act as the user's own GitHub account

Every change Convoy makes on GitHub (comments, reviews, merges, state changes) runs with the acting user's Linked GitHub account, through a GitHub App user-to-server token. It never runs as a `convoy[bot]` installation token. GitHub then attributes the change to the person, and that person's repository role decides what is allowed, so Convoy grants exactly the rights GitHub does. Reading still uses the project's installation, so members without a Linked GitHub account can browse. The exceptions are Pull request checks, which only an App can create, the Issue back-link ([ADR 0018](0018-issue-back-links-post-as-the-app.md)), and an agent's pushes on a team environment, below.

## Considered Options

- A bot installation token for writes: no per-user setup, but every change shows as the bot and Convoy would have to reimplement GitHub's permission rules on top.
- The lower of the Convoy role and the GitHub role: rejected, because blocking an action in Convoy that the user can do on github.com protects nothing.

## Addition: an agent's pushes on a team environment (OS-2688)

An agent running in a member's Space on a team environment pushes as the App's bot, with an installation token for one repository's contents, valid an hour. Nobody's GitHub role decides it, and no Linked GitHub account is needed. Every member's run may push to any repository the project links, however its thread started. A project run (an automatic Guide) and a worktree setup script read only. Commits name the bot as author and committer, with no human co-author; Convoy's thread records who asked.

This changes who can cause a push: any project member with `CLI_THREAD`, including one with no write access on GitHub. The project decides who is trusted with that, through its members and roles. GitHub's branch protection and rulesets still apply to the App, which must never be on a bypass list. Access per thread or per Automation is v2 (OS-3231).

Rejected: the member's GitHub role, read through their Linked GitHub account on every token. It made every member link an account and reconnect it, cost a GitHub call per git command, and still handed the member's write access to work they didn't write, such as a Run as Me Guide of an outside pull request. Putting the member's own token in the Space was rejected too: any process there would get the member's full GitHub reach for 8 hours.
