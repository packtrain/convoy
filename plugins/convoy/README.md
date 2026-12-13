# Convoy Skill

Work with Convoy from Claude Code, Codex, Cursor, OpenCode, or Antigravity, through MCP (Model Context Protocol) or the `convoy` CLI.

## What it does

The skill teaches an agent how to:

- **Set up Convoy access.** Create an API key and write the MCP config by hand or with `convoy init mcp`, then verify it.
- **Work on tasks.** Create, update, search, and organize tasks by ref (`WEB-42`), and keep the task's Plan, Implementation Summary, and Handoff artifacts current as it works.
- **Link work to tasks.** Attach commits, pull requests, and GitHub issues to tasks and threads, and import issues as tasks.
- **Keep a pull request current.** Watch the PR, then fix failed checks, merge conflicts, and review comments as Convoy reports them. After the merge, it runs the cleanup the user confirmed: close the task, remove the worktree, mark the thread done.
- **Coordinate threads.** Message another agent thread, spawn a parallel one, stop a run, or schedule a message to wake itself later.
- **Set up recurring work.** Make a task recurring, with a thread started on every Occurrence if wanted.
- **Create Project agents.** Write the agent's prompt, its `MEMORY.md`, and its runbooks.
- **Share files in a reply.** Attach screenshots and inline HTML pages, and report the thread's checks.
- **Work without MCP.** Every capability is also a one-shot `convoy` command with JSON output.

## Installation

### Recommended (Convoy CLI)

```bash
convoy init skill
```

Pick the target CLIs interactively, or pass flags:

```bash
convoy init skill --cli claude --scope project
convoy init skill --cli codex,cursor --scope user
```

Destinations:

| Target | `project` scope | `user` scope |
|---|---|---|
| Claude Code | plugin, or with `--claude-method raw` `.agents/skills/convoy` linked from `.claude/skills/convoy` | `~/.claude/skills/convoy` |
| Codex | `.agents/skills/convoy` | `${CODEX_HOME:-~/.codex}/skills/convoy` |
| Cursor | `.agents/skills/convoy` | `~/.cursor/skills/convoy` |
| OpenCode | `.opencode/skills/convoy` | `~/.config/opencode/skills/convoy` |
| Antigravity | `.agents/skills/convoy` | `~/.gemini/config/skills/convoy` |

Without the CLI:

```bash
npx skills add https://github.com/packtrain/convoy/tree/main/plugins/convoy/skills --skill convoy
```

### Claude plugin install (manual)

### From local path

```bash
claude plugins install --plugin-dir /path/to/plugins/convoy
```

### From GitHub (after pushing)

```bash
claude plugins install <github-url>/plugins/convoy
```

## Prerequisites

1. A Convoy account with at least one project
2. An API key from **Settings > API Keys** in the Convoy web UI, or a `convoy login`

## Quick start

After installing the skill, ask your agent to set up Convoy MCP:

```
set up Convoy MCP
```

The agent walks you through writing the MCP config (`.mcp.json`, `.codex/config.toml`, or `.cursor/mcp.json`) with your deployment URL and API key.

Once connected, you can use natural language:

```
list my tasks
create a task "Fix login redirect" with high priority
mark WEB-42 as done
what tasks are in progress?
search tasks for "authentication"
watch this PR and fix whatever comes up
make WEB-42 recurring every Monday at 9:00
```

## Package structure

```
convoy/
├── .claude-plugin/
│   └── plugin.json
├── skills/
│   └── convoy/
│       ├── SKILL.md                      # Core skill (process contract for task work)
│       └── references/
│           ├── mcp-setup.md              # Detailed setup & API key management
│           └── inline-html.md            # Inline HTML pages attached to a reply
└── README.md
```

## Available MCP tools

The Convoy MCP server exposes tools for projects, task CRUD and search, comments, external links (commits/branches/PRs), labels, Lists, document artifacts with review comments, skills, prompts, project agents, and agent threads. Agents discover the exact tool names and parameters from the MCP connection itself; the skill intentionally documents the working process rather than the API surface. The `convoy` CLI exposes the same tools as one-shot commands with `--json` output.
