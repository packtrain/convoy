// Changelog entries, newest first, one per UTC day. Format and writing rules: docs/specs/landing-changelog.md.
// Wrap code in `backticks`. Add entries with the project's /changelog prompt in Convoy.
// Pages hold PAGE_SIZE entries: /changelog, then /changelog/page/2 and on.

export type ChangelogSection = { heading: "New" | "Improvements" | "Fixes"; items: string[] };
export type ChangelogShot = { src: string; alt: string };
export type ChangelogEntry = {
  /** UTC day of the commits, YYYY-MM-DD; also the entry's URL, /changelog/<date>. */
  date: string;
  title: string;
  summary: string;
  sections: ChangelogSection[];
  /** Screenshot of the headline change, at public/images/changelog/<date>-<slug>.png, or a .gif recording. */
  image?: ChangelogShot;
  /** Other notable features of the day, each a short paragraph with its own tightly cropped shot. */
  features?: { text: string; image: ChangelogShot }[];
};

// Carried over: items from days too small for their own entry. The next entry takes them and clears this list.
export const changelog: ChangelogEntry[] = [
  {
    date: "2027-01-01",
    title: "See edits before you approve",
    summary:
      "When an agent asks to edit files, the approval card shows the diff of each one. You can read the change before you allow it.",
    image: {
      src: "/images/changelog/2027-01-01-edit-approval.png",
      alt: "An approval card in a thread, showing one line removed and one added in webhooks.js above the Allow, Always allow and Deny buttons",
    },
    features: [
      {
        text: "The thread's sidebar has a Side chats tab that lists every side chat, newest first. Open one to read it and reply there.",
        image: {
          src: "/images/changelog/2027-01-01-side-chats.png",
          alt: "The Side chats tab in a thread's sidebar, listing three questions with when each was asked and dots on the two unread ones",
        },
      },
      {
        text: "Type `{{` in an automation's prompt to name a field of the event that started it, such as its title. The agent gets the value from each event.",
        image: {
          src: "/images/changelog/2027-01-01-event-fields.png",
          alt: "An automation's prompt with the Title field in it, and the menu of event fields open after typing two braces",
        },
      },
    ],
    sections: [
      {
        heading: "New",
        items: [
          "Automations that create a task can set its title and description from the event's fields.",
          "Move a connected workspace to another folder with `convoy project change-folder`. It doesn't move any files.",
          "Agents can show a file from another thread's reply with `convoy threads attach --reuse`, without uploading it again.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "Search the composer's agent menu by name, or create an agent from it. Default is now called No agent.",
          "An automation's page now has Edit and Runs tabs.",
          "Agents save what they learn to memory as they work, and correct wrong entries.",
        ],
      },
    ],
  },
  {
    date: "2026-12-31",
    title: "Mention anything with @",
    summary:
      "Type @ in a message to name people, agents, skills, workflows and automations, as well as files. The agent knows which one you mean.",
    image: {
      src: "/images/changelog/2026-12-31-mentions.png",
      alt: "A message mentioning the Code Reviewer agent and a file, with the @ menu open on artifacts, agents and people under a row of filters",
    },
    features: [
      {
        text: "Type `@@` to set up the thread from the keyboard. Pick an agent, workflow, model, mode or effort, and the composer switches to it.",
        image: {
          src: "/images/changelog/2026-12-31-configure-thread.png",
          alt: "The composer with @@review typed and the Configure thread menu offering to set the Review and release workflow or the Code Reviewer agent",
        },
      },
    ],
    sections: [
      {
        heading: "New",
        items: [
          "Narrow the @ menu with its filters, or type a prefix such as `@p:` for people or `@s:` for skills.",
          "Mentioning someone doesn't notify them, and mentioning a workflow or automation doesn't start it.",
          "Paste Markdown into an artifact and Convoy offers to format it. For text already there, select it, right-click and choose Format as Markdown.",
          "Send `/usage` in an Antigravity thread to see how much of your quota is left. It needs `agy` 1.5.22 or newer.",
        ],
      },
      {
        heading: "Improvements",
        items: ["Settings, issues and tasks have the same breadcrumb at the top, with a link to the page above."],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed messages losing their mentions, files or attached task when you edited them.",
          "Fixed the pull request above a message taking you out of the thread. It now opens in the sidebar.",
          "Fixed artifact links in messages showing the external link warning.",
          "Fixed the Tasks tab beside a thread ignoring the list's grouping.",
          "Fixed the last reply moving while a side chat above it was still being written.",
          "Fixed runs that ended without a reply looking blank. The thread now says so.",
          "Fixed clicks beside a line in an artifact putting the cursor at the end of the document.",
          "Fixed `[blocked]` appearing after links to local files in a reply.",
        ],
      },
    ],
  },
  {
    date: "2026-12-30",
    title: "Separate default lists",
    summary:
      "A workspace can now open on one list and send new tasks to another. Open on the current sprint while unsorted tasks go to Inbox.",
    image: {
      src: "/images/changelog/2026-12-30-default-lists.png",
      alt: "General workspace settings, with Default task list set to Inbox and Default view list set to Sprint 14",
    },
    sections: [
      {
        heading: "New",
        items: [
          "Set Default task list and Default view list in Workspace settings → General, or from a list's menu.",
          "Backlog can be either one.",
          "Agents and scripts can change them with `convoy lists set-default`.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "The app now calls a project a workspace. Your links still work.",
          "`convoy` commands take `--workspace` as another name for `--project`.",
          "To choose where a thread runs, use `--run-in local` or `--run-in worktree`. Scripts that pass `--workspace local` or `--workspace worktree` need this change.",
        ],
      },
    ],
  },
  {
    date: "2026-12-29",
    title: "Open pull requests beside the thread",
    summary:
      "Click a pull request in a thread and it opens in the sidebar. You can read the changes without leaving the conversation.",
    image: {
      src: "/images/changelog/2026-12-29-pull-request-sidebar.png",
      alt: "A thread listing two pull requests ready for review, with the first one, about webhook retries, open in a sidebar tab beside the conversation",
    },
    features: [
      {
        text: "Pin projects from any organization as tiles at the top of the sidebar. Click one to return to the page you left, or drag to reorder.",
        image: {
          src: "/images/changelog/2026-12-29-pinned-projects.png",
          alt: "The sidebar with five pinned projects as colored tiles under the project switcher, and a tooltip naming one from another organization",
        },
      },
    ],
    sections: [
      {
        heading: "New",
        items: [
          "Open a pull request from its preview in a message, the badge above the composer or its badge in the thread list. Connect the repository to the project first.",
          "An agent can subscribe to a thread it started and get a message when that thread asks a question.",
          "Tell the agent to answer for you, and the other thread continues. Approvals and secrets still wait for a person.",
          "Ask an agent to rename its thread, or do it yourself with `convoy threads rename`.",
          "Pick a color when you create a project. There are now 24 to choose from.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "Notes and arrows you draw on an image go into your message when you close it. The save button is gone.",
          "Notifications moved to a bell at the top of the sidebar. Automations and Invite members are icons on the Settings row.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed the conversation jumping sideways when you opened a thread with the sidebar open.",
          "Fixed sign-in sometimes getting stuck on \"Setting up your account\".",
        ],
      },
    ],
  },
  {
    date: "2026-12-28",
    title: "Cover images on board cards",
    summary:
      "Pick an image attached to a task and the board shows it above the title. You can spot a design or a bug by its picture.",
    image: {
      src: "/images/changelog/2026-12-28-task-covers.png",
      alt: "The Lumen Web board with cover images above the titles of four task cards, including a share dialog, a chart and an onboarding checklist",
    },
    sections: [
      {
        heading: "New",
        items: [
          "Right-click an image in a task's Resources and choose Set as cover.",
          "Agents can set one with `convoy tasks attach --cover` or the `attach_task_file` MCP tool.",
          "MP3 and other audio attachments play in the same popup as images and videos.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "The project switcher is now at the top of the sidebar. Your settings sections are in the menu under your name.",
          "You can write to an agent from a task before connecting a machine. Send shows the setup steps and keeps your draft.",
          "When a new worktree can't fetch its base branch, the thread says why and what to do.",
          "Agents watching a pull request with no CI checks are told after 15 minutes, so they stop waiting.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed new threads failing because the composer remembered a deleted base branch.",
          "Fixed pages ignoring clicks after you closed a dialog opened from a menu.",
          "Fixed menus opening behind the bottom bar on a phone.",
          "Fixed messages sometimes staying queued until you sent another one.",
          "Fixed Mermaid diagrams showing as code when the block was marked `Mermaid` or `MERMAID`.",
        ],
      },
    ],
  },
  {
    date: "2026-12-27",
    title: "See how busy each machine is",
    summary:
      "Convoy now shows the load on every machine you've enrolled as an environment. Pick a calmer one before you send.",
    image: {
      src: "/images/changelog/2026-12-27-machine-load.png",
      alt: "Environments in Profile settings with Studio Mac mini marked Busy, and a popover showing its CPU, memory, disk and running threads by project",
    },
    sections: [
      {
        heading: "New",
        items: [
          "Profile settings → Environments shows each machine's CPU, memory, disk and running threads. `convoy environment list` prints the load in your terminal.",
          "The composer warns you when the selected machine is overloaded, and suggests a less loaded one if you have it.",
          "Agents can open a pull request under your linked GitHub account with `convoy threads create-pr`.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "Resources on a task shows the first 10 attachments and artifacts, with a button for the rest.",
          "On a phone, Profile settings opens as a sheet with a list of sections.",
          "Environments show their ID in settings. The command that removes one includes the ID, so it can't remove another.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed Cmd+Shift+A doing nothing in the board view. It now opens Archive completed tasks, as in the list.",
          "Fixed Android Back leaving the page instead of closing an open image or video.",
          "Fixed new threads picking an agent the selected machine doesn't have.",
          "Fixed environment setup staying pending when the workspace couldn't start. You now see the error and Retry.",
        ],
      },
    ],
  },
  {
    date: "2026-12-26",
    title: "Run threads with GitHub Copilot",
    summary:
      "Everyone can now pick GitHub Copilot in the composer. It runs on your machine with your own Copilot account.",
    image: {
      src: "/images/changelog/2026-12-26-github-copilot.png",
      alt: "A new thread with the agent menu open on Claude Code, Codex, OpenCode, Cursor, Antigravity and Copilot, with Copilot selected in Ask to approve mode",
    },
    sections: [
      {
        heading: "New",
        items: [
          "Install Copilot with `convoy acp install github-copilot`, then sign in with `convoy acp login github-copilot`.",
          "Copilot threads run in Act or Ask to approve, on any model your account offers.",
          "The sidebar shows only the project you're working in. Click your name at the bottom to switch projects or organizations.",
          "Organization settings → Agents offers four examples when you have no agents: Code Reviewer, Bug Triage, Test Writer and Docs Writer.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "Notifications, Automations, Invite members and Settings have their own rows above your name.",
          "The unread count and pop-up notifications cover only the current project.",
          "Archive or delete a project from its settings, under Danger zone. The sidebar's project menu is gone.",
          "In `convoy tui`, Enroll and Unenroll are now Register with Convoy and Remove from Convoy.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed Start in, Base branch and Workflow highlighting their first row when you open them, not your selection.",
        ],
      },
    ],
  },
  {
    date: "2026-12-25",
    title: "Threads know how to use Convoy",
    summary:
      "Ask an agent to bring in another thread or check back later, in your own words. You don't need to install a skill first.",
    image: {
      src: "/images/changelog/2026-12-25-another-thread.png",
      alt: "A thread asking for another thread to review webhook retries, with the new thread in a second tab and its two findings delivered back as a message",
    },
    sections: [
      {
        heading: "New",
        items: [
          "Say \"have another thread review this and tell me when it's done\". The result comes back to the thread you asked in.",
          "Ask for another check in 30 minutes and the agent schedules a message to its own thread. Weekly work becomes a recurring task.",
          "On Windows, `convoy tui` manages the PC's service and projects. `convoy remote` manages Linux machines over SSH.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "After `convoy update`, the local service finishes active runs and restarts by itself.",
          "Pull Requests shows in the sidebar only for projects with a connected GitHub repository.",
          "Runs per hour stays hidden on the Automations page until you add an automation.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed messages staying queued on a Mac with a memory warning. Only critical memory pressure holds new runs now.",
          "Fixed an artifact picked from the `@` menu vanishing from your message text.",
        ],
      },
    ],
  },
  {
    date: "2026-12-24",
    title: "Start automations from templates",
    summary:
      "A project with no automations now offers four templates. Each one opens a draft you can edit before anything runs.",
    image: {
      src: "/images/changelog/2026-12-24-automation-templates.png",
      alt: "The empty Automations settings page with Runs per hour above four template cards: Write a PR Guide, Issue to task, Debug failures and Plan new tasks",
    },
    sections: [
      {
        heading: "New",
        items: [
          "Project settings → Automations offers Write a PR Guide, Issue to task, Debug failures and Plan new tasks until you add your first rule.",
          "Getting started → Organize plays short videos of task sections, the board view and recurring tasks.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "Runs per hour sits on the Automations page instead of a dialog. It saves when you press Enter or leave the field.",
          "Long profile keys show their last five characters in Connected CLIs and the working directory picker.",
          "On mobile, Getting started is one row in the menu, so more projects fit on screen.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed a failed run failing every queued message behind it. The queue now waits for Continue, Retry or Send now.",
          "Fixed long names in the working directory picker running under its action buttons.",
        ],
      },
    ],
  },
  {
    date: "2026-12-23",
    title: "Side chats under replies",
    summary:
      "Ask a quick question about a reply without adding it to the main conversation. The side chat stays under that reply.",
    image: {
      src: "/images/changelog/2026-12-23-side-chat.png",
      alt: "A side chat expanded under a finished reply in the Stop duplicate webhook retries thread, with its own question, answer and composer",
    },
    sections: [
      {
        heading: "New",
        items: [
          "Click Side chat under a finished reply to open a composer there. Afterwards the chat folds into one line you can expand again.",
          "In a Markdown artifact, type `/` to search editor commands such as headings, to-do lists, tables and code blocks.",
          "A Getting started card in the sidebar links to each page that finishes your project setup. Help & resources reopens it after you dismiss it.",
          "Convoy can archive Done and Canceled tasks a set number of days after they close. Turn it on in Project settings → General or with `convoy projects auto-archive`.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "When earlier messages take too long to load, the thread offers Retry instead of a stuck skeleton.",
          "Code blocks and diffs no longer freeze the page while they highlight.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed a pull request watch staying silent when CI passed after the agent started watching.",
          "Fixed the pull request watch icon disappearing from thread lists next to a thread's status.",
          "Fixed the image viewer opening with a focus ring on the Select tool.",
        ],
      },
    ],
  },
  {
    date: "2026-12-22",
    title: "Draw straight lines on images",
    summary:
      "The image annotator has a Line tool, so you can point at part of a screenshot before you send it back to the agent.",
    image: {
      src: "/images/changelog/2026-12-22-line-tool.png",
      alt: "The image annotator with the Line tool selected and two red lines underlining task names in a screenshot of the Lumen Web task list",
    },
    sections: [
      {
        heading: "New",
        items: [
          "Pick Line in the annotator toolbar or press `L`, then drag. Hold Shift to keep the line horizontal or vertical.",
          "`convoy profiles rename` changes the name a machine shows in Convoy.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "On mobile, the composer's attachment menu opens in a drawer.",
          "A finished \"Moved N tasks\" row hides its task list until you expand it.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed a stopped reply losing its last text.",
          "Fixed MP4 attachments showing as files instead of playing in the video player.",
          "Fixed Handoff from here not opening the composer on mobile.",
          "Fixed a new tab in a thread group ignoring the model you last sent with.",
          "Fixed Escape on the Default view menu closing the whole list dialog.",
        ],
      },
    ],
  },
  {
    date: "2026-12-21",
    title: "Clean up idle worktrees",
    summary:
      "Your environments can remove worktree folders nobody uses, so a busy machine doesn't fill its disk. Uncommitted changes come back on your next message.",
    image: {
      src: "/images/changelog/2026-12-21-worktree-cleanup.png",
      alt: "The Worktree cleanup dialog for the Studio Mac mini environment, with Clean up worktrees switched on and 7 idle days before removal",
    },
    sections: [
      {
        heading: "New",
        items: [
          "Open an environment's menu in Settings → Environments and choose Worktree cleanup. It's off by default on your own machines.",
          "Cleanup removes a worktree 24 hours after its threads are done, or after the idle days you set. Branches stay; ignored files like `.env` don't.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "Long threads use less memory and stay responsive while a reply streams.",
          "Swipe a toast left, right or down to dismiss it.",
          "Threads open faster.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed Show earlier messages stopping at \"Beginning of loaded history\" in threads over 50 messages. It now reaches the first message.",
          "Fixed a model switch showing after you stopped a Codex reply on AWS.",
          "Fixed the CLI profile hover card in a thread not listing the thread's worktree.",
          "Fixed the thread jumping while Working showed after a follow-up.",
          "Fixed the Antigravity context meter keeping the old size after `/compact`. The new size shows after your next message.",
        ],
      },
    ],
  },
  {
    date: "2026-12-20",
    title: "Windows PCs run web threads",
    summary:
      "Enroll a Windows PC as a personal environment and start threads on it from the web. Its service comes back each time you sign in.",
    sections: [
      {
        heading: "New",
        items: [
          "`convoy environment enroll` makes a Windows PC a personal environment. It shows as Online in Settings → Environments.",
          "`convoy service enable` starts the service each time you sign in to Windows.",
          "`convoy keys` adds, rotates and removes managed provider keys for the PC's projects.",
          "Claude and Codex jobs show in a card at the end of the response that started them, instead of in the composer.",
          "The pull request sidebar shows each open pull request's merge status. Hover the icon to see why.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "The image annotator has a Download button and zoom controls, with `+`, `-` and `0` as shortcuts.",
          "A full-page artifact's details panel has a Properties header. Drag its left edge to resize it.",
          "The agent menu widens to fit long favorite model names.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed the desktop app's memory use growing until macOS ran out. New runs now wait when memory is low.",
          "Fixed Changes failing to load a very large diff. It now shows the diff cut short.",
          "Fixed threads showing a model switch that never happened.",
          "Fixed a table column not moving while you drag its border in a task or artifact.",
          "Fixed the lightbox arrows no longer moving between images after you saved notes.",
          "Fixed task type icons shrinking in task chips with long names.",
        ],
      },
    ],
  },
  {
    date: "2026-12-19",
    title: "Compare artifact versions",
    summary:
      "Version history can now compare any two versions of an artifact. You see what changed down to the letter, in one read-only document.",
    image: {
      src: "/images/changelog/2026-12-19-compare-versions.png",
      alt: "The Q1 2027 roadmap artifact comparing two versions, with deleted text in red, inserted text in green, a new table row and Version history open beside it",
    },
    sections: [
      {
        heading: "New",
        items: [
          "Click Compare in Version history to see two versions as one document, with deletions in red and insertions in green.",
          "Step through the changes with the arrows by the change count. Source shows the raw Markdown, so a change that renders the same still shows.",
          "Recurring tasks and Automations can run a Bash precheck on your machine first. Exit 0 starts the work, 1 skips it.",
          "A full-page artifact has a details panel. Its composer starts a thread with the artifact attached, and it lists the threads about it.",
          "The settings menu in the mobile thread list opens Shared threads and Background threads.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "Each run in an Automation's Runs list links to its pull request, issue or commit.",
          "On a phone, the image annotator opens in Select, pinches to zoom, and keeps its tools at the bottom and Save at the top.",
          "Hold ⌘ or Ctrl and scroll, or pinch on a trackpad, to zoom in the image annotator.",
          "The image annotator shows an image's full caption, with More and Less for a long one.",
          "On touch screens, Add to chat sits below the selection, where the copy menu can't cover it.",
          "Two artifacts can have the same name, so a new one no longer gets `-2` because a teammate has a private one.",
          "An issue's state is the first row of its sidebar.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed tall images opening cropped in the image annotator. Every image now fits.",
          "Fixed a Claude Code question never reaching you late in a long turn with background agents.",
        ],
      },
    ],
  },
  {
    date: "2026-12-18",
    title: "Automations for tasks and issues",
    summary:
      "Automations can now start from tasks, GitHub issues and failed checks. New Actions create a task or write a PR Guide.",
    image: {
      src: "/images/changelog/2026-12-18-automation-triggers.png",
      alt: "The New automation form in Lumen Web's project settings, with the Trigger picker open on Task, GitHub Issues and Checks triggers",
    },
    sections: [
      {
        heading: "New",
        items: [
          "Task created and Task status changed set off an Automation. Conditions narrow it by List, type, label or status.",
          "Issue opened, Issue closed and Label added to an issue react to GitHub issues. Create a task turns the issue into a task, with a thread if you want one.",
          "Checks failed on a branch runs when a check fails on a branch's newest commit.",
          "Generate a PR Guide writes a Guide for each pull request, from the project's Guide prompt or your own.",
          "The Convoy CLI runs on native Windows, without WSL. Codex and Claude Code threads, worktrees and setup scripts work there.",
          "Type @ in the composer to attach an artifact to your message.",
          "Every Fix button on a pull request page has a menu that sends the draft to one of your threads on it.",
          "The image annotator has Rectangle and Filled rectangle tools. A filled rectangle hides what's under it from the agent.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "An Automation runs at most 3 times in a row on work it started, so Automations can't keep setting each other off.",
          "An agent's questions now fill the thread pane instead of a short box above the composer.",
          "Comments on a project artifact send you a notification.",
          "The Artifacts toolbar puts layout, type, owner and sort in one filter menu.",
          "A Markdown project artifact shows its name as a large title above the document.",
          "The MCP artifact tools drop `task` from their names, as in `create_artifact`. The old names still work.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed a Claude Code thread losing its conversation when you sent a message after Stop.",
          "Fixed worktree threads failing to start when an agent asked to branch from `origin/main`.",
          "Fixed clicks outside the image annotator not closing it.",
        ],
      },
    ],
  },
  {
    date: "2026-12-17",
    title: "Artifacts for the whole project",
    summary:
      "Plans, runbooks and PRDs no longer need a task. Each project has an Artifacts page, with pins, private drafts and version history.",
    image: {
      src: "/images/changelog/2026-12-17-project-artifacts.png",
      alt: "The Lumen Web Artifacts page as a grid of document cards, with two pinned documents listed under Artifacts in the sidebar and a lock on a private one",
    },
    sections: [
      {
        heading: "New",
        items: [
          "Open Artifacts under a project's Threads to search and filter its documents as cards or a list.",
          "Pick Private document from the New document menu to keep a draft to yourself. The Team/Private menu in its header switches it later.",
          "Pin an artifact to list it in the sidebar. Drag a task's artifact onto Artifacts to move it to the project.",
          "Version history in the artifact header shows earlier versions, and you can restore any of them.",
          "Agents get the same with `convoy artifacts` and the MCP artifact tools.",
          "Automations can start a thread when a pull request merges or closes. Conditions narrow it by branch, labels, author or title.",
          "An Automation's page lists its recent runs. Runs per hour pauses one that fires too often.",
          "A recurring task can run each occurrence in a background thread. Turn on Run in a background thread under Start a thread.",
          "`convoy tasks move` takes `--after`, `--before` or `--first` to place tasks in their list. The MCP `move_task` tool can too.",
          "Delete a project artifact from the actions menu in its header, which also has Copy link.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "Clicking a thread image opens the annotator. Arrows and the left and right keys move between the message's images.",
          "When Send is blocked, a warning icon in the composer says why, such as a Convoy CLI that needs updating.",
          "Automation and recurring task composers have the Work locally / New worktree picker, and show model and mode names.",
          "On mobile, Automation pickers open as bottom drawers.",
          "The image annotator closes from an X in its corner. Save stays dimmed until you mark something, and closing asks before discarding marks.",
        ],
      },
    ],
  },
  {
    date: "2026-12-16",
    title: "Mark up images for the agent",
    summary:
      "Draw on any image in a thread and send it back. The agent gets the marked-up picture and each note as text.",
    image: {
      src: "/images/changelog/2026-12-16-image-annotations.gif",
      alt: "Recording: notes added to two crops of a tall settings page screenshot, sent with Add to message, and the agent's reply fixing both rows",
    },
    sections: [
      {
        heading: "New",
        items: [
          "Open a thread image and click the pencil to add numbered notes, arrows and freehand marks. Save adds it to your message.",
          "On a tall screenshot, the agent gets crops around your marks instead of the whole page.",
          "Project settings have an Automations section. The first one starts a background thread when a pull request opens, and `convoy automations` manages them.",
          "Live task descriptions and Markdown artifacts show who else has them open, with avatars in the toolbar and a named caret at each person's last edit.",
          "Drag a table column's border to resize it. The selected cell gets Row options and Column options buttons.",
          "Hover an agent's question card and click Copy to get its questions and options as Markdown.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "New worktree now sits right after Work locally in the Start in menu.",
          "The pull request list sidebar uses compact rows by default.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed the browser warning about unsaved changes when you reloaded a page with a task description or artifact open.",
          "Fixed Enter after a group's last task opening an empty draft instead of the group's Add task row.",
          "Fixed a long-press on a thread row on mobile not showing which thread the menu was for.",
          "Fixed oversized headings in the slash-command preview card.",
        ],
      },
    ],
  },
  {
    date: "2026-12-15",
    title: "Usage limit warnings on keys",
    summary:
      "When a run stops at a usage limit, Convoy remembers which key hit it. The model picker warns you before you pick that key again.",
    image: {
      src: "/images/changelog/2026-12-15-key-usage-limits.png",
      alt: "A thread with its model picker open on the Key section, where the claude-max key has a second amber line reading Usage limit, resets in 2h 14m",
    },
    sections: [
      {
        heading: "New",
        items: [
          "A key that hit a usage limit gets a second line in the model picker's Key section and the Continue on menu, with the time until it resets.",
          "The warning shows in your other threads and new composers on the same connection. A successful run on the key clears it.",
          "On a self-hosted install, `./self-hosted/start.sh` offers to walk the upgrade stops you skipped. It backs up the backend, deploys each stop and waits for its migrations.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "A failed Claude Code run says what went wrong in plain words. The raw detail sits under Diagnostics on the card.",
          "`convoy threads list` and the MCP `list_threads` tool leave out context window usage. Pass `--include-context` or `includeContext` to get it.",
          "A self-hosted app whose backend is behind its upgrade stops shows a screen with the fix, such as running `./start.sh`, instead of loading.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed Download as PDF switching the app to the light theme behind the print dialog.",
          "Fixed worktree runs failing when the repository's remote used an SSH host alias or an `insteadOf` rewrite.",
        ],
      },
    ],
  },
  {
    date: "2026-12-14",
    title: "Quote diff lines into chat",
    summary:
      "Select lines in a run's diff and add them to your next message. The agent gets the file, the line range and the lines.",
    image: {
      src: "/images/changelog/2026-12-14-quote-diff-lines.png",
      alt: "A thread beside its run diff, with lines 6 to 8 of tooltip.js selected, an Add to chat button under them, and the same lines cited in the composer above a typed note",
    },
    sections: [
      {
        heading: "New",
        items: [
          "Select lines in a run diff or a pull request's line editor, then click Add to chat or press Cmd/Ctrl+L.",
          "The sent message shows the citation as a chip. Hover it to read the lines.",
          "The description and artifact editors have an Insert table button. Table options adds and deletes rows and columns.",
          "Agents can re-run a pull request's failed checks with `convoy threads rerun-checks` or the MCP `rerun_failed_checks` tool. On a self-hosted install, give the GitHub App Actions read and write.",
          "`convoy threads send` takes `--cli-model`, `--cli-effort` and `--cli-mode`. The MCP `send_thread_message` tool takes the same three.",
          "The MCP tools `watch_pull_request` and `unwatch_pull_request` let an agent without a shell watch its thread's pull request.",
          "Press Cmd/Ctrl+Shift+comma or period in the composer to lower or raise the reasoning effort.",
          "The artifact panel's Download button is a menu. Pick the source file, or PDF to open the browser's print dialog.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "The composer's Worktree chip opens the worktree's changes in the sidebar.",
          "A full-page artifact shows its task after the artifact name, linked to the task page.",
          "`convoy remote list` labels Tailscale hosts. An unreachable one gets a hint that Tailscale may be off.",
          "A CLI older than 0.183.0 now gets an upgrade message when it connects.",
          "A self-hosted deploy that skipped an upgrade stop now stops before it pushes and lists the stops you missed.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed new-thread composers staying on one model after you sent with another.",
          "Fixed the model picker's search losing keystrokes while the pointer sat on a row. Arrow keys and Enter now pick a result.",
          "Fixed checkboxes in an artifact ignoring clicks.",
          "Fixed slash-command links showing as raw Markdown in run labels, scheduled messages and thread titles.",
          "Fixed `convoy connect` in a devcontainer dropping folders outside the workspace mapping without a word. It now warns, and refuses when no folder maps.",
          "Fixed self-hosted installs from the first release failing to deploy the latest `main`.",
        ],
      },
    ],
  },
  {
    date: "2026-12-13",
    title: "Live editing for Markdown artifacts",
    summary:
      "Markdown artifacts open in a live editor. Several people can type in one at once, and an agent's edit keeps yours.",
    image: {
      src: "/images/changelog/2026-12-13-live-artifact-editing.png",
      alt: "The Billing plan artifact open in the live editor beside its task, with a formatting toolbar, a checklist, a pricing table and a code block",
    },
    sections: [
      {
        heading: "New",
        items: [
          "A Markdown artifact has the description editor's toolbar, comments, a table of contents and a source mode for the raw Markdown.",
          "Paste or upload images into an artifact. Code blocks have a language picker, and `mermaid` blocks render as diagrams.",
          "A new account starts with a setup wizard. Name your organization and first project, then connect a machine and let an agent plan three starter tasks.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "On a phone, the composer's model, mode, agent, environment and branch selectors open as bottom sheets.",
          "On a phone, a pull request's Refresh from GitHub and Open on GitHub sit in its More actions menu.",
        ],
      },
    ],
  },
  {
    date: "2026-12-12",
    title: "Start threads from task cards",
    summary:
      "Every task card has a Start thread button. Hand a task to an agent from the board without opening it.",
    image: {
      src: "/images/changelog/2026-12-12-start-thread-cards.png",
      alt: "The Lumen Web board with the New thread composer open from a task card in the In Progress column, the task attached and a prompt typed",
    },
    sections: [
      {
        heading: "New",
        items: [
          "Click Start thread on a board, list or subtask card. The composer opens with the task attached.",
          "A card with runs shows the table's Runs badges. Click them to preview a run, or choose Start new.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "A failed command's tooltip shows the last 8 lines of its output, not the whole transcript.",
          "Thread costs now cover one more model on Amazon Bedrock.",
          "The task page drops the Description heading above the description.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed subtasks on the task page showing as cards you couldn't drag to reorder.",
          "Fixed link chips in a thread touching each other when they wrapped to a second line.",
        ],
      },
    ],
  },
  {
    date: "2026-12-11",
    title: "GitHub Issues in Convoy",
    summary:
      "Each project gets an Issues page for its connected repositories. Triage an issue, turn it into a task and start an agent thread on it without leaving Convoy.",
    image: {
      src: "/images/changelog/2026-12-11-github-issues.png",
      alt: "The Issues page of the Lumen Web project with nine open issues, each with its labels, tracked task, linked pull request and assignees, and Issues selected in the sidebar",
    },
    sections: [
      {
        heading: "New",
        items: [
          "Turn on Show Issues in Settings, Integrations, GitHub. The Issues page has search, filters, and Open and Closed tabs.",
          "Open an issue to comment, edit it, and close or reopen it as your Linked GitHub account.",
          "Import an issue as a task, link it to an existing task, or start a thread with the issue attached. The CLI has `convoy tasks import-issue`, `convoy tasks link-issue` and `convoy threads attach-issue`.",
          "Task descriptions sync live. Everyone with the task open sees the others typing, and an agent's edit keeps yours.",
          "Every task has its own page. Copy link, notifications and the side panel's Open full page button open it.",
          "Agents keep a memory and their own files. Edit them under Agent files on the agent's page, or with `convoy agent files`.",
          "Select text in a thread and click Add to chat, or press Cmd/Ctrl+L, to quote it in the composer.",
          "Tables in a reply have a copy menu: aligned text, HTML or an image.",
          "`convoy threads stop` and the MCP `stop_thread` tool stop a thread's run.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "In issue and pull request text, `#123` opens that issue or pull request, and task refs show as task chips.",
          "The pull request Merge status popup has Refresh from GitHub.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed Merge status staying on \"Checking mergeability…\" after a push and never showing finished checks.",
          "Fixed pull request checks showing raw values like `in_progress`.",
          "Fixed the slash menu jumping back to the highlighted row when you scrolled it with a preview open.",
        ],
      },
    ],
  },
  {
    date: "2026-12-10",
    title: "Markdown task descriptions for agents",
    summary:
      "Agents now read and write task descriptions as Markdown. Task lists, tables and highlights no longer get lost when an agent edits a description.",
    image: {
      src: "/images/changelog/2026-12-10-markdown-descriptions.png",
      alt: "A task's description in the editor with a heading, a highlighted sentence, a task list with two of four items checked and a three-column table",
    },
    sections: [
      {
        heading: "New",
        items: [
          "`convoy tasks get`, `convoy tasks refs` and the MCP task reads return the description as Markdown. Write it back with `convoy tasks update --description`.",
          "The description editor shows the tables, task lists, rules and `==highlight==` an agent writes.",
          "`convoy keys add <name> --provider anthropic-api` stores an Anthropic API key. Pick it in the model picker's Key section.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "A CLI profile with no concurrency setting runs up to 10 chats at once, up from 5.",
          "A message sent while the machine is offline shows as a bubble in the thread, not only in the composer.",
          "The description toolbar drops text alignment and highlight colors, which Markdown can't hold.",
          "Cmd+K quick-open has the same search input as the status and type pickers.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed prompt and Skill pills turning into raw links when you edited a queued message.",
          "Fixed a thin gap between the thread composer and the context that slides over it.",
        ],
      },
    ],
  },
  {
    date: "2026-12-08",
    title: "Recurring tasks",
    summary:
      "Set Repeat on a task and Convoy copies it on a schedule. Each copy can start an agent thread.",
    image: {
      src: "/images/changelog/2026-12-08-recurring-tasks.png",
      alt: "The Repeat popup on a Weekly dependency audit task, set to every week on Monday at 09:00 with a thread on Sam's MacBook in a new worktree, above the task's row and its repeat chip",
    },
    sections: [
      {
        heading: "New",
        items: [
          "Set Repeat from the sidebar or the table's repeat chip: every N hours, days, weeks, months or years.",
          "Each run copies the task and its subtasks as an Occurrence. It can start a thread or a workflow run.",
          "Pause, Resume and Remove are in the Repeat popup. The CLI has `convoy tasks recurrence`, and MCP has `run_recurring_task`.",
          "The pull request Guide tab has Previous and Next step buttons.",
          "A Recurring task pauses itself when nobody has opened its project for 60 days. Resume it from the Repeat popup.",
          "Hover a checkout under a Connected CLI for its repository, path, branch and last commit.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "The Pull request checks card lists failed checks first and folds passed ones into one row. Click a row's date for the answer, reporter and earlier results.",
          "Activity in the task sidebar has Start a thread and Add comment buttons. Its composer shows its context when you click into it.",
          "Drag the thread sidebar up to 70% of the pane.",
          "Marking a thread group done no longer overwrites each thread's own mark.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed a thread tab losing its pull request ref when you switched tabs.",
          "Fixed queued messages showing a file icon for images.",
        ],
      },
    ],
  },
  {
    date: "2026-12-07",
    title: "Reference pull requests with #",
    summary:
      "Type # in a thread's composer to pick one of the project's pull requests, and the agent gets it as `owner/repo#123`. In the thread it shows as a chip, and hovering the chip shows the pull request's state, title and author.",
    image: {
      src: "/images/changelog/2026-12-07-pull-request-references.png",
      alt: "A thread's composer with # typed and the menu above it listing six open pull requests, #218 Retry failed webhook deliveries with backoff at the top",
    },
    sections: [
      {
        heading: "New",
        items: [
          "The # menu lists the project's open pull requests. Type a number or part of a title to filter. When few match, it also searches GitHub, closed and merged pull requests included, and lists those hits under a GitHub heading.",
          "Sent and queued messages show a pull request from a connected repository as a chip that opens it in the pull request reader. Hover a chip, or its pill in the composer, for the repository, number, state, title, author and last update.",
          "Attachments moved from # to the @ menu, which lists the draft's attachments above files and models. Attachment pills show a file icon.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "The @ menu has Files and Models headings, and shows \"Searching files…\" while files load, so the rows don't jump when they arrive.",
          "The @, # and / menus stay inside narrow windows and open above the caret when they fit. Escape closes any open menu.",
          "On a board grouped by label, cards no longer repeat the label chip.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed the first line of a description coming out smaller than the rest in the mobile create panel.",
        ],
      },
    ],
  },
  {
    date: "2026-12-06",
    title: "Attach the open task to a thread",
    summary:
      "On the threads page, the Bot icon in the sidebar's task header now attaches that task to the composer beside it. Before, it opened a separate threads page.",
    sections: [
      {
        heading: "New",
        items: [
          "Attach to composer in the task header, or Attach opened task in the composer's + menu, attaches the task open in the sidebar. It works on a new thread and on an existing one.",
          "The TUI's Actions menu has Unenroll environment. It removes the environment from one backend you choose and keeps its other enrollments.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "User settings always list Environments. With no environment yet, the threads page shows `convoy environment enroll` first and moves `connect` under Other ways to connect.",
          "The New worktree selector in the composer turns blue when it's selected.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed code blocks in thread messages losing their syntax colors and picking up nested borders and floating buttons since Dec 4. Blockquotes lost their bar, table headers were centered and Mermaid diagram buttons covered the diagram's label.",
          "Fixed a pasted model mention staying plain text instead of turning into a pill.",
        ],
      },
    ],
  },
  {
    date: "2026-12-04",
    title: "Mention models in the composer",
    summary:
      "Type @ in a thread's composer and pick a model to point the agent at it, for example to ask Codex for a second opinion on Claude Code's fix. The agent gets the same runtime and model values `convoy threads create` takes.",
    image: {
      src: "/images/changelog/2026-12-04-model-mentions.png",
      alt: "A thread composer with Claude Opus 5.5 and GPT-6.2 Sol model pills in the message and the @ menu open, listing Claude Sonnet models below a file result",
    },
    sections: [
      {
        heading: "New",
        items: [
          "The composer's @ menu lists Claude Code, Codex and Antigravity models after the file results, even while the agent is offline. Type part of a model or runtime name to filter it.",
          "A picked model shows as a pill in its runtime's color: orange for Claude Code, blue for Antigravity. Sent and edited messages, restored drafts and thread titles show the model's name.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "A streaming reply fades in word by word instead of landing in half-second chunks, and the thread scrolls smoothly to follow it.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed the sidebar still listing a worktree an agent removed in a shell, or missing one it added, until the CLI restarted. The list now refreshes when each run ends.",
        ],
      },
    ],
  },
  {
    date: "2026-12-03",
    title: "Run agents on the instance role",
    summary:
      "On an AWS machine, Claude Code and Codex can now reach Bedrock or Mantle through the machine's instance role, with no API key stored in Convoy. Add a keyless entry once and assign it like any other key.",
    sections: [
      {
        heading: "New",
        items: [
          "`convoy keys add <name> --provider bedrock --auth iam --region <region>` adds an entry with no secret. `--provider mantle` works the same way. Assigned to a project's Claude Code or Codex, it runs the agent on the instance role of the machine it runs on, for isolated projects on a VM and for shared projects under the service.",
          "The TUI's Add credential form has an Authentication field for AWS Bedrock and Mantle. Choose API key or Instance role, and Instance role hides the API key field.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "`convoy keys status` shows a keyless entry as \"instance role, no stored key\". To re-enable a disabled one, run `convoy keys rotate` or press o in the TUI. Neither asks for a key.",
          "When Codex gets a 401 or 403 on the instance role, the error points at the role's Bedrock permissions. A machine with no role attached gets an error that asks for one.",
          "Docker environments, OpenCode and `--env` targets refuse keyless entries and say why.",
        ],
      },
    ],
  },
  {
    date: "2026-12-02",
    title: "Agents get credit for their work",
    summary:
      "When an agent in a thread writes to Convoy, the result now names the agent and the member it works for, such as \"Claude Code for Alice\". This covers comments, new tasks, activity, artifacts and notifications, from `convoy` commands in any thread and Convoy MCP calls from Claude Code, Codex, OpenCode and Antigravity.",
    image: { src: "/images/changelog/2026-12-02-agent-credit.png", alt: "A task's activity with a comment from Claude Code for Sam Rivera, its author card open showing the runtime and an Open thread link" },
    sections: [
      {
        heading: "New",
        items: [
          "Comments, the Created by line, activity entries and artifact comments show the agent's name next to the member's. A long name is cut short to keep the header on one line. Hover or tap it for the full name, runtime, model, effort and Environment, plus an Open thread link on your own agent's work.",
          "Notifications name the agent and show its avatar, as in \"Claude Code for Alice moved a task to Done\". You still don't get notified about your own agent's changes.",
          "A thread with no Project agent is labeled by its model, or by its runtime if the model is unknown. A Convoy MCP call from outside a Convoy thread shows as \"MCP client for Alice\".",
          "`get_task`, the artifact comment tools and `convoy tasks get --comments` show the agent behind each comment.",
          "`convoy init --cli cursor` adds the Convoy MCP server to the project's `.cursor/mcp.json` and installs the Convoy skill for Cursor.",
          "Press Enter in the label picker to add the label you typed. If no label has that name, Convoy creates it.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "Choosing a List in Move to moves the task right away, into No section. There's no separate section step anymore.",
          "On a phone, notification toasts stay hidden while you type in a field, so they can't cover it. The notification still lands in your inbox.",
          "Cursor threads now load the MCP servers in `.cursor/mcp.json` without you approving them first.",
          "An open thread re-runs fewer queries while its agent works.",
          "Self-hosted: agent credit needs a `THREAD_CONTEXT_SECRET`, which `self-hosted/start.sh` adds to `.env` on its next run. For a manual deploy, run `npx convex env set THREAD_CONTEXT_SECRET \"$(openssl rand -hex 32)\"`.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed Codex rejecting every Convoy MCP tool call under approval policy `never` with the `workspace-write` sandbox.",
          "Fixed OpenCode listing Bedrock models from the AWS account behind a profile's Claude provider key. That key now reaches Claude Code only.",
          "Fixed notification toasts that couldn't be swiped away on a phone.",
          "Fixed the line under the swimlane column headers stopping at the last column.",
          "Fixed the manual self-hosting deploy steps failing while loading `self-hosted/.env`.",
        ],
      },
    ],
  },
  {
    date: "2026-12-01",
    title: "Isolated environments, set up on first use",
    summary:
      "Managed Docker and isolated Linux VM environments now appear in every project, as shared environments already do. Set up asks only for a profile key, and it can clone a repository, private GitHub repositories included.",
    sections: [
      {
        heading: "New",
        items: [
          "Set up on an isolated environment asks for the profile key and creates an empty folder in the environment's workspace. Isolated containers need CLI 0.198.0 or later.",
          "Clone from URL works on isolated environments. A private GitHub repository that the project's GitHub integration links clones with a one-hour token scoped to that repository.",
          "The artifact's hover table of contents shows the artifact's name.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "Enrolling an environment again, or after unenroll or Delete, keeps its isolated projects running. The service gets them new worker keys on its own.",
          "Connected CLIs titles an environment's profile with the environment's name.",
          "Click anywhere on a notification toast to open it.",
          "On Linux, when memory runs out, the kernel now stops agents before the Convoy service or `sshd`.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed Stop leaving processes running that the agent had started, such as a browser and its daemon.",
          "Fixed a thread marked done showing as unread again after later agent activity.",
          "Fixed copy buttons covering the text of code blocks, such as an API key in settings.",
          "Fixed the View button on notification toasts being hard to read in dark mode.",
        ],
      },
    ],
  },
  {
    date: "2026-11-30",
    title: "Scheduled thread messages",
    summary:
      "You can schedule a message to a thread for later, from the CLI or MCP. With a new setting on, a Claude Code or Codex thread that stops at your plan's usage limit picks up again after the limit resets.",
    image: { src: "/images/changelog/2026-11-30-scheduled-messages.png", alt: "A thread whose two scheduled messages wait above the composer, one for today and one for tomorrow, each with Send now and Delete" },
    sections: [
      {
        heading: "New",
        items: [
          "Schedule a message with `convoy threads send --at` or `--in`, list pending ones with `convoy threads scheduled`, and cancel one with `convoy threads unschedule`. MCP `send_thread_message` takes `sendAt`, and an agent can schedule a message to its own thread at least 5 minutes ahead.",
          "Scheduled messages wait in the thread's queue after queued ones, each with Send now and Delete. Past three rows the list collapses to a count.",
          "Turn on Continue after a usage limit in Settings → Agents. When a run stops at your plan's limit, Convoy sends \"Continue where you stopped.\" after the reset, up to 3 times per thread per day.",
          "A thread or group whose pull request is still running CI shows an eye and \"Checks running\" instead of the Working spinner. This covers thread rows, group tabs, the pull request's Threads list, the task timeline and Watch Tower.",
          "Set up on a shared environment has a Source choice, Empty folder or Clone from URL. The URL starts filled in from the git remote of your other profiles in the project.",
          "Fix on the Conflicts card has a menu that sends the rebase message straight to one of your threads attached to the pull request.",
          "`get_thread` and `convoy threads get` show how much of its context window the thread has used.",
          "Convoy has a changelog, the page you're reading. Each day has its own page you can share.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "Branch from here on a reply is now Fork from here.",
          "An agent that stops at its context window says so, in the CLI and the web, so it no longer reads like a usage limit.",
        ],
      },
      {
        heading: "Fixes",
        items: [
          "Fixed a watched thread not hearing that its pull request was merged or closed when you did it yourself on GitHub.",
        ],
      },
    ],
  },
  {
    date: "2026-11-29",
    title: "Set up projects on shared environments",
    summary:
      "A shared environment now shows up in the working-directory dropdown of every project where you can run threads. Choose Set up and a folder, and the machine's Convoy service adds the project and selects the new profile.",
    image: { src: "/images/changelog/2026-11-29-shared-environment-setup.png", alt: "The Set up popup for the Lumen Mobile project on the shared environment Studio Mac mini, asking for the project folder" },
    sections: [
      {
        heading: "New",
        items: [
          "The working-directory dropdown lists shared environments where the project isn't set up yet. Set up asks only for the folder, and you can rename an environment's group.",
          "Convoy flags a Claude Code or Codex runtime that isn't logged in on a shared environment before you send. The picker shows a warning dot, and the runtime's submenu has the login command with a copy button.",
          "`list_cli_profiles` and `convoy profiles list` show when a runtime isn't logged in.",
        ],
      },
      {
        heading: "Improvements",
        items: [
          "Delete in Settings → Environments shows the `convoy environment unenroll` command for the machine, with `--env <name>` filled in for a managed environment.",
          "A Claude Code login failure tells you to run `claude auth login` on the machine, and an API error shows what the API returned.",
        ],
      },
    ],
  },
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
