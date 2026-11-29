// Changelog entries, newest first, one per UTC day. Format and writing rules: docs/specs/landing-changelog.md.
// Wrap code in `backticks`. Add entries with the /changelog command (.claude/commands/changelog.md).
// Pages hold PAGE_SIZE entries: /changelog, then /changelog/page/2 and on.

export type ChangelogSection = { heading: "New" | "Improvements" | "Fixes"; items: string[] };
export type ChangelogEntry = {
  /** UTC day of the commits, YYYY-MM-DD; also the entry's URL, /changelog/<date>. */
  date: string;
  title: string;
  summary: string;
  sections: ChangelogSection[];
  /** Screenshot of the headline change, at public/images/changelog/<date>.png. */
  image?: { src: string; alt: string };
};

export const changelog: ChangelogEntry[] = [
  {
    date: "2026-11-28",
    title: "Projects with several repositories",
    summary:
      "A project can now be one folder that holds a git repository per subfolder. Convoy finds the repositories, shows each one's changes, branch and pull request, and can start a thread in just one of them.",
    sections: [
      {
        heading: "New",
        items: [
          "`convoy project add` and the TUI list the git repositories inside a project folder. `convoy project repos <path>` lists them without adding the folder.",
          "The working-directory picker shows \"N repos\" on a project folder and lists its repositories under it. Pick one to start a thread there, with or without a worktree. The agent can still reach the rest of the folder.",
          "Changes, History and Revert work per repository. The Changes card groups files by repository, and a repository switcher scopes the thread's Changes tab and the worktree page.",
          "Thread rows, the composer and Watch Tower show each repository's branch on hover and one pull request badge per repository.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed the CLI exiting after a laptop slept for more than 5 minutes. It now registers again and carries on.",
          "A question from an agent whose run stopped shows again as a questionnaire you can answer in your next message.",
          "Fixed a pinch zoom closing the attachment lightbox.",
          "Inactive tabs in a thread group show the attached pull request number, like the active tab.",
        ],
      },
    ],
  },
  {
    date: "2026-11-27",
    title: "Offline CLIs and project concurrency",
    summary:
      "Connected CLIs now lists offline profiles too, and you can change how many threads a project runs at once from the terminal. The CLI also makes far fewer backend calls while it runs.",
    sections: [
      {
        heading: "New",
        items: [
          "Connected CLIs lists profiles with no CLI online as dimmed rows with when they last connected. Their menu copies the `convoy connect --profile` command or deletes the profile.",
          "Set a project's concurrency with `convoy project set <profile> --concurrency <n|default>`, or with Set concurrency in the TUI's project actions.",
          "An agent can move its thread into a linked worktree with `convoy threads move-worktree`. The next run starts there.",
          "Self-hosted installs that skip versions can upgrade with `self-hosted/upgrade.sh`, and every deploy now runs pending data migrations.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "The CLI heartbeat is one call instead of four, and streamed text is sent half as often.",
          "TUI Details marks a service version older than the client and tells you to update it from Actions.",
          "Offline CLI rows show a compact age such as 3h or 29d instead of a date.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "The composer keeps focus after you send a message.",
          "Fixed a thread staying busy with nothing to run after you deleted its queued message.",
          "Fixed agents reading the MCP `list_threads` page flag as a finished group and skipping marking it done.",
        ],
      },
    ],
  },
  {
    date: "2026-11-26",
    title: "Pull request watch and setup scripts",
    summary:
      "A thread can now watch its pull request. Convoy wakes the agent when checks fail, the branch conflicts or a collaborator comments, so it can fix things without you watching GitHub. Repositories can also run a setup script in every new worktree.",
    sections: [
      {
        heading: "New",
        items: [
          "`convoy threads watch-pr` makes a thread watch its pull request. The agent wakes on failed checks, conflicts, and comments or reviews from collaborators, and hears when every required check passes or the pull request closes.",
          "Watch Tower counts a watched thread as Running while its pull request's checks run.",
          "Project settings → Worktrees holds a bash setup script per repository, and the CLI runs it in each new worktree. Each teammate approves a script before it runs on their machine, and `convoy worktree-setups` reads and writes scripts from the terminal.",
          "A run blocked on an unapproved setup script shows \"Setup script needs your approval\", where you can approve it and retry.",
          "The PR reader has a Commits tab, and the Overview header shows when the pull request was opened.",
          "Pull request links in messages show as previews that open the PR reader.",
          "`convoy threads attach --caption` gives each attachment a caption, shown in the lightbox.",
          "`convoy service enable` on Linux starts the service at boot with a systemd user unit.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "Worktree Changes switches between Uncommitted and vs main. A clean tree offers Show changes vs main.",
          "Worktree History opens on the branch's own commits and shows where it forked from main.",
          "Squash and merge fills its commit message with the pull request's commit subjects, oldest first.",
          "When GitHub can't rebase a branch, Merge status offers Fix to start a thread that rebases it.",
          "Long task descriptions fold behind Show more.",
          "A pull request opened by Claude Code shows as one \"Opened pull request\" row instead of raw JSON.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed the \"Refresh required\" banner ignoring taps while the task sidebar was open.",
          "Fixed long pasted paths pushing a message bubble past the edge of the thread.",
          "Fixed a thread group's unread dot pointing at a done thread you couldn't see in the Done menu.",
          "Fixed the \"Working directory recovered\" notice hiding the new path when it was cut short.",
        ],
      },
    ],
  },
  {
    date: "2026-11-25",
    title: "Commit history and graph",
    summary:
      "The worktree page and the thread Changes tab now show commit history. Switch to Graph to see your branch beside the default branch, then pick a commit to read its files.",
    sections: [
      {
        heading: "New",
        items: [
          "The worktree page has a History tab with recent commits. Pick one to read its message and changed files.",
          "Graph shows history as a table of refs, graph, description, date, author and commit, with the default branch alongside. A picked commit opens in a side panel with its file diffs.",
          "The thread Changes tab offers History below Working tree.",
          "Merge status offers Resolve locally beside Resolve on GitHub when a pull request has conflicts.",
          "Hover a queued message to read all of it.",
          "`convoy threads create` takes `--cli-model` and `--cli-effort`.",
          "Settings → Appearance → Diff file tree puts the changed-files tree on the left or the right.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed Merge status saying \"No conflicts\" for a branch GitHub can't rebase, so Rebase and merge failed. Rebase and merge is now blocked for that branch.",
          "Fixed a running thread dropping out of its group's tabs after it was marked done.",
        ],
      },
    ],
  },
  {
    date: "2026-11-24",
    title: "Runtimes in TUI Details",
    summary:
      "TUI Details now lists each runtime with its version and sign-in state, and you can sign in, update it or set its credentials from there. Artifacts also render mermaid diagrams.",
    sections: [
      {
        heading: "New",
        items: [
          "TUI Details has Environment, Runtimes and Projects sections. Each runtime shows its version and sign-in, with actions to sign in, update and manage credentials.",
          "Mermaid code blocks in an artifact show as diagrams. The edit button opens the source.",
          "In the TUI, click form fields and options, and scroll logs with the mouse.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "The TUI wraps long text, marks the selection without relying on color, and lists each view's keys under `?`.",
          "`get_thread`, `create_thread`, `list_threads` and `convoy threads get` return the thread's model and effort.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed tapping the task ref in a thread's header opening the thread sheet on phones.",
          "Fixed a thread group started from a task opening without its task tab.",
          "Fixed Discard in the TUI credentials editor leaving the editor open.",
        ],
      },
    ],
  },
  {
    date: "2026-11-23",
    title: "Archive projects",
    summary:
      "You can archive a project you no longer use. It leaves the sidebar and project pickers but still works by URL and from the CLI. Convoy is also now licensed under Apache 2.0.",
    sections: [
      {
        heading: "New",
        items: [
          "Archive a project from the sidebar's `...` menu or organization settings, and unarchive it from organization settings. `convoy projects list --archived` lists archived projects.",
          "Click and scroll in `convoy tui`: select sidebar rows, press buttons, and pick from menus and dialogs.",
          "Convoy is licensed under Apache 2.0.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "Self-hosted builds with no auth mode set now run Convex Auth, and the local demo mode is gone. Set `NEXT_PUBLIC_AUTH_MODE=clerk` to keep Clerk.",
          "Google sign-in credentials are optional on Convex Auth.",
          "The composer's send button no longer shows a tooltip. Enter still sends and Esc still stops.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed the CLI guessing the wrong HTTP actions address on some self-hosted backends. It now asks the backend.",
          "Fixed a thread losing its worktree when a leftover dev server recreated the removed folder.",
          "Fixed a long branch name drawing over the composer's cost meter.",
          "Fixed the lightbox jumping away from the image you were viewing.",
        ],
      },
    ],
  },
  {
    date: "2026-11-22",
    title: "Email sign-in for self-hosting",
    summary:
      "Self-hosted installs can use Convex Auth instead of Clerk: email and password accounts, email verification, password reset and optional Google sign-in, with no outside auth service. `./start.sh` offers it during setup.",
    sections: [
      {
        heading: "New",
        items: [
          "Sign up and sign in with an email and password on Convex Auth. With a Resend key, sign-up verifies the email address.",
          "\"Forgot password?\" emails a reset link.",
          "\"Continue with Google\" shows when Google sign-in is configured.",
          "Organization invitations work with Convex Auth accounts.",
          "`./start.sh` asks which auth mode to use and, for Convex Auth, takes an optional Resend key.",
          "Guide and checks runs move out of the thread list into a Background threads view, opened from the list settings.",
          "`convoy tasks closed` and the `list_closed_tasks` MCP tool list recently closed tasks.",
          "Antigravity runs show an estimated cost.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "The sign-in and sign-up pages sit on the landing page's animated halftone, and sign-up asks you to confirm your password.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed removing a worktree leaving it half deleted when git took longer than 30 seconds.",
          "Fixed the PR reader squeezing beside the pull request list on phones. It fills the screen, with a back arrow to the list.",
          "Fixed the Worktree and branch chips in a narrow composer showing the same icon.",
        ],
      },
    ],
  },
  {
    date: "2026-11-21",
    title: "Antigravity CLI support",
    summary:
      "Antigravity CLI now works like the other runtimes. Pick a model and thinking level, approve its actions, answer its questions, steer a running thread and use its slash commands. `convoy init`, the TUI and the devcontainer templates set it up.",
    sections: [
      {
        heading: "New",
        items: [
          "The composer lists the models your Antigravity account offers, with a thinking level for models that have one.",
          "In Ask to approve, each Antigravity permission request shows as an approval card, and its questions show as questionnaires.",
          "A message sent mid-run steers Antigravity, and `/` offers its slash commands. Threads show its context meter, take images and resume locally.",
          "`convoy init` sets up the Convoy MCP server and skill for Antigravity. The TUI and `convoy project login --runtime antigravity` detect, install and sign it in, and isolated projects run it inside the sandbox.",
          "Store a Gemini API key with `convoy keys add <name> --provider gemini --auth api-key` and use it for Antigravity.",
          "The devcontainer templates install Antigravity CLI and keep its sign-in.",
          "`convoy threads create --worktree-branch <branch>` starts a thread in a new worktree.",
        ],
      },
      {
        heading: "Improvements",
        items: ["The thread list sorts by last activity by default."],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed sidebar tabs that didn't fit being cut off. They scroll now, and a sideways swipe no longer closes the mobile drawer.",
          "Fixed lag when hovering compact thread rows.",
          "Fixed Backspace doing nothing in an empty \"Add task\" row in a section. It moves to the previous task.",
          "Fixed the model label showing a raw ID while a thread opens.",
          "Fixed a TUI environment result showing both Close and Back.",
        ],
      },
    ],
  },
  {
    date: "2026-11-20",
    title: "Remove worktrees from the web",
    summary:
      "You can now remove a worktree from Connected CLIs or the worktree changes view, after a confirmation. Pull request comments can carry files, and threads can run on Antigravity CLI.",
    sections: [
      {
        heading: "New",
        items: [
          "Remove a worktree from its row in Connected CLIs or from the `...` menu in the worktree changes view, which disables it while files are changed.",
          "Threads can run on Antigravity CLI 1.5.12 or later in Act mode. Runs stream, resume and stop like other runtimes.",
          "Attach files to pull request comments. Convoy hosts each file and the comment links to it, with images shown inline. The composer warns that the link is public.",
          "The Author and Assignee filters on the Pull requests list offer You.",
          "OpenCode can use a managed Bedrock key with `convoy keys use <entry> --runtime opencode`.",
          "Copy the branch name from the composer's branch chip.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed Merge status showing \"Checking mergeability…\" until you reloaded the page after a push.",
          "Fixed the thread header cutting off short titles.",
          "Fixed an agent run ending when the backend stalled while saving its output. The CLI now sends it again.",
        ],
      },
    ],
  },
  {
    date: "2026-11-19",
    title: "GitHub pull requests for everyone",
    summary:
      "The GitHub integration is now on for everyone. Link your GitHub account, then comment on, review, merge and manage pull requests from Convoy as yourself.",
    sections: [
      {
        heading: "New",
        items: [
          "Link your own GitHub account for each organization from profile settings → Connected accounts. Comments, reviews and merges post as you.",
          "Review in the diff: the gutter's + comments on a line, and dragging comments on a range. Request reviewers from the Overview.",
          "Merge from Merge status with the methods the repository allows, update the branch, and merge stacked pull requests.",
          "Close, reopen, convert to draft, mark ready for review and archive from the PR reader. Set assignees, and act on several pull requests at once.",
          "Type @ in a pull request comment to mention its author, reviewers, assignees or commenters.",
          "Without a linked account, pull request actions open a popup with Connect GitHub.",
        ],
      },
      {
        heading: "Improvements",
        items: ["Update guide runs read the earlier guide with `convoy threads read-guide --base` instead of pasting it into the prompt."],
      },
    ],
  },
];

export const PAGE_SIZE = 10;

export const pageCount = (entries: readonly unknown[]) => Math.max(1, Math.ceil(entries.length / PAGE_SIZE));

export const pageEntries = <T,>(page: number, entries: readonly T[]) =>
  entries.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

/** Page links as Conductor shows them: first, last and the current page's neighbours, "gap" for a skipped run. */
export function pageNumbers(page: number, count: number): (number | "gap")[] {
  const shown = [...new Set([1, page - 1, page, page + 1, count])].filter((n) => n >= 1 && n <= count).sort((a, b) => a - b);
  const links: (number | "gap")[] = [];
  for (const n of shown) {
    const prev = links.at(-1) as number | undefined;
    if (prev !== undefined && n - prev === 2) links.push(prev + 1);
    else if (prev !== undefined && n - prev > 2) links.push("gap");
    links.push(n);
  }
  return links;
}
