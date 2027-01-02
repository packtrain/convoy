# Convoy

**Open-source project management for teams working with AI coding agents.**

Assign tasks to Claude Code, Codex, OpenCode, Cursor, Antigravity or GitHub Copilot running on
your machines, then follow their conversations, tool calls and diffs in the browser.

[Self-host](#run-it) · [Docs](https://docs.convoy.build) · [Features](#features-and-roadmap)

![Convoy task list, agent conversation and task details](docs/assets/readme/hero.gif)

## Run it

Install Docker with Compose, then:

```bash
git clone https://github.com/packtrain/convoy.git && cd convoy && ./self-hosted/start.sh
```

Open [localhost:3000](http://127.0.0.1:3000) when setup finishes.

The script starts the web app and Convex backend. Choose **Convex Auth** for
accounts with email and password and no outside service, or **Clerk** to sign
in through Clerk.

See the [self-hosting guide](self-hosted/README.md) for configuration and upgrades.

### Connect an agent

On the machine with your repos, install and authenticate a supported coding
agent, then install the Convoy CLI with npm:

```bash
npm install -g @useconvoy/cli
convoy
```

Follow the setup wizard to connect your deployment, project and local repo.
Keep the CLI running, open a thread in the web app, select your connected
profile and agent, and send a message. Run `convoy connect` to reconnect later.

Run `convoy update`, choose **Local → Actions → Update CLI** in `convoy tui`,
or open **Preferences → Background service → Update service** in Desktop.
The local service finishes active runs before restarting.
On macOS, memory warnings leave concurrency unchanged. Critical
pressure pauses new runs. Check `convoy service status` for memory warnings.

See [CLI setup](https://docs.convoy.build/docs/cli/setup-and-connect) for details.

Convoy is developed and tested on macOS. Linux should work but gets less
testing. Native Windows support is in progress; see
[Windows](https://docs.convoy.build/docs/cli#windows) for what is verified so far.
If something breaks on your platform, issues and pull requests are welcome.

## Features and roadmap

| Feature | What it does | Status |
| --- | --- | --- |
| Team environments | Share a machine that the whole team's agents run on, for unattended work. | Next |
| Skills, prompts and workflows packs | Bundle reusable skills, prompts and workflows. | Next |
| Mobile app | Access Convoy from a dedicated mobile app. | Next |
| Live background jobs | See how many Claude and Codex jobs are running on the response's Working line, and open the list. | Available |
| Image annotations | Draw on thread images and add notes. Press L for a straight line and hold Shift while dragging to snap it horizontally or vertically. | Available |
| Scheduled thread messages | Schedule a thread message for later from the CLI or MCP, so an agent can wake itself up to check its work. Optionally continue a thread once a Claude or Codex usage limit resets. | Available |
| Thread subscriptions | An agent that starts a thread with `convoy threads create --subscribe` hears when it finishes, fails, is stopped, or asks a question, so a coordinator can keep going without you relaying results. Ask any thread to answer another thread's question for you with `convoy threads answer`. | Available |
| Automations | Start with a template or set up project rules that start an agent thread or create a task when a pull request opens, is merged, or is closed, when an issue opens, closes, or gets a label, when a task is created or changes status, or when checks fail on a branch, filtered by repository, branch, labels, author, title, List, task type, or status. Automations that hand work to each other through tasks and pull requests stop after three rounds. A project admin can let an automation use chosen tools of a [connected service](docs/specs/connectors.md#allow-for-an-automation) without asking. | Available |
| Bash prechecks | Recurring tasks and Automations can run Bash on your CLI before starting a thread. Exit 0 starts work, 1 skips it, and other exits record a failure. | Available |
| Environments in every project | Enroll a machine once and use it in every project. Hover over its status dot to check connectivity and load. Match its ID in Settings before removing it. | Available |
| Recurring tasks | Create tasks on a repeating schedule, optionally starting an agent thread on each one, in the thread list or as a background thread. | Available |
| GitHub integration for PRs | Connect GitHub repositories and read their pull requests in Convoy: commits, checks, merge status, stacks, referenced tasks, and diffs with Reviewed marks. PR links in tasks and threads open the reader. Comments with attached files, reviews with inline comments, reviewer requests, state changes, and merging run as each member's GitHub account. A thread can watch its pull request, and Convoy wakes the agent when checks fail or pass, the branch conflicts, or someone else comments or reviews. A gray eye marks a watched thread and turns blue while checks run. Merge when ready turns on GitHub's auto-merge from the reader or with the watch, and the watch tells the agent if it turns off. The agent can re-run failed GitHub Actions jobs when a failure isn't the code's fault, and open a pull request as the member with `convoy threads create-pr`, attached to its thread. | Available |
| PR guided reviews | Review pull requests with a guided review flow. | Available |
| Kanban and task lists | Track tasks with custom statuses, priorities, sections and up to 100 labels per project. Set an attached image as a card's cover. Getting started → Organize shows how to create sections, switch board views and schedule recurring tasks. A project can archive Done and Canceled tasks on its own after a set number of days. | Available |
| Claude Code, Codex, OpenCode, Cursor, Antigravity and GitHub Copilot | Run agents against your repos, follow their output and answer questions at the end of the conversation, with Claude's option previews (mockups, code) shown under the choices. The transcript marks model and runtime changes between replies. | Available |
| Diff review | Inspect code changes and leave inline comments. | Available |
| Usage and cost tracking | See reported usage and estimated costs per thread. | Available |
| Agent templates | Start with a code reviewer, bug triage agent, test writer or docs writer in organization settings. Customize the prompt and copy the agent into your projects. | Available |
| Task assignment to agents | Start work automatically when a task is assigned to a project agent. | Available |
| Workflow editor | Define agent stages, checks and human approval gates. | Available |
| [Convoy Desktop for Mac](docs/specs/desktop-onboarding.md) | Approve your Mac in the browser, choose an agent and connect a working folder. Start a thread in another project to set it up there with one confirmation. Use [Desktop Settings](docs/specs/desktop-app.md#settings) to manage projects, agents and active tasks. Preferences sets how many threads run at once across all projects, 10 by default. The redesigned window requires Convoy CLI 0.284.0 or later. Changing or disconnecting projects added with the CLI requires CLI and service 0.295.0. | Source build |
| Shared and isolated environments | Run every project under your own account and logins, or opt in to a Linux account and sandbox per project. | Available |
| Git worktree isolation | Give agent threads separate working copies and branches, optionally set up by a per-repo setup script. | Available |
| Thread concurrency limits | Cap simultaneous agent threads per profile. | Available |
| Quick thread | Click Start thread on a task card, or open its Runs badges and choose Start new. Press Shift+N on any page to start a thread in the background; Cmd/Ctrl+Enter starts it and opens it. | Available |
| Watch Tower | See every thread in a project, your own or the whole team's, sorted by what needs attention. | Available |
| Inline forks | Click Side chat under a reply to ask a side question without adding to the main conversation. The question stays under that reply; click it to reopen the fork. Side chats in the right sidebar lists all of a thread's side chats, so you can continue an old one without scrolling back. | Available |
| Thread sharing | Give project teammates a read-only link to a conversation. | Available |
| Checks and evidence | Give tasks checklists, inspect agent-reported results and evidence, and request another check run. Try the interactive preview on the landing page. | Available |
| Attachments and task documents | Share files and keep plans, reviews and notes with tasks. Play audio and MP4 attachments without downloading them. Type `@` in a thread to mention a file, model, agent, person, skill, workflow, automation or task list, or attach a task or project artifact by reference. Filter by type with the buttons or a prefix like `@a:` for agents and `@m:` for models. A mention alone starts no run and notifies nobody. Type `@@` to set the thread's agent, workflow, model, mode or effort without leaving the keyboard. Type `/` in a Markdown artifact to format a block or insert content. Use the clipboard dropdown to paste as Markdown or format selected text. Compare two versions of an artifact from its Version history. Group a project's artifacts in folders. | Available |
| Pinned projects | Pin projects from any organization to the sidebar, drag them into order, and return to the last page you had open in each. | Available |
| [Connections](docs/specs/connectors.md) | Preview and search the tools a Composio catalog service offers before connecting. | Available |
| Project permissions | Manage organizations, roles and invitations. | Available |
| CLI and MCP server | Manage tasks, place them in order, see and set a task's section, manage sections, and connect external AI tools to Convoy. | Available |
| Terminal UI | Browse environments, projects and execution history with `convoy tui`. | Available |
| Docker self-hosting | Run the web app and backend with Docker Compose. | Available |
| Desktop app | Manage local agent connections from a menubar app. | Postponed |
| Task templates | Create tasks from reusable templates. | Postponed |

Runtime capabilities differ, and Antigravity runs show no cost estimate yet. See [runtime support and deployment status](https://docs.convoy.build/docs/reference/roadmap).

## Develop from source

To test agent reads without a provider account, use the [local reference connector](docs/agents/connectors.md).

Convoy uses Next.js, React, TypeScript and Convex. You'll need Node.js 22+, pnpm 10,
a Convex development deployment and Clerk credentials.

```bash
pnpm install
cp apps/web/.env.example apps/web/.env.local
```

Fill in your Convex and Clerk values, then run these in separate terminals:

```bash
pnpm web:convex:dev
pnpm web:dev
```

`pnpm install` includes Portless; no separate installation is needed.
`pnpm web:dev` starts its HTTPS proxy automatically. On first run, follow any
certificate trust and administrator permission prompts. Docker setup above
doesn't use Portless.

Open [app.convoy.localhost](https://app.convoy.localhost).
The [source setup guide](https://docs.convoy.build/docs/quickstart-source)
covers credentials and connecting a local agent.

## Documentation

[User guides](https://docs.convoy.build) ·
[CLI reference](https://docs.convoy.build/docs/reference/cli-commands) ·
[Contributing](https://docs.convoy.build/docs/contributing)

## License

[Apache License 2.0](LICENSE)

## Screenshots

### Workflows

![Workflow with agent stages, a human approval gate and checks](docs/assets/readme/workflows.png)

### Mobile threads

![Following an agent thread from a phone](docs/assets/readme/mobile.png)

### Terminal UI

![Convoy terminal UI showing a Docker environment and its projects](docs/assets/readme/cli-tui.png)

### Kanban board

![Kanban board grouped by status](docs/assets/readme/kanban.png)

### Self-hosted architecture

![Web app and backend connected to agent machines and model providers](docs/assets/readme/architecture.png)
