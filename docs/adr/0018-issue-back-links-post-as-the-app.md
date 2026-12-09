# Issue back-links post as the Convoy App

When a member imports an Issue as a Task, or links an Issue to an existing Task, Convoy adds the shared `convoy` label to the Issue and posts one comment that links back to the Task. Both are written with the project's installation token, so they show as `convoy[bot]`. This is the one exception to [ADR 0012](0012-pr-writes-act-as-the-users-own-github-account.md). The back-link is Convoy's own bookkeeping, with fixed content the member did not write. Posting it as the App lets every member who can create tasks import, linked GitHub account or not, and the marker looks the same on every Issue.

Both writes are best-effort. If GitHub refuses them, the Task and the link are still created. Convoy writes them once and never reads them back. Unlinking or deleting the Task leaves them on GitHub.

## Considered Options

- Posting as the importer's Linked GitHub account, per ADR 0012: members without a linked account or the triage role would get no marker, so whether an Issue shows as tracked on GitHub would depend on who imported it.
- One label per Task ref (`OS-123`): it shows the ref on GitHub, but a repo's label list would grow by one label for every import.
