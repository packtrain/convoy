import type { FeaturePageContent } from "@/components/feature-page";
import { crops } from "@/components/product-preview/agents-and-skills";
import { site } from "@/lib/copy";

// Copy is checked against apps/web, apps/cli, docs/using/{project-agents,skills,prompts} and the agents, agent-files, skills,
// agent-automation, cli-thread-agents and slash-commands specs. The prompts in the mocks are our organization's own, shown as example data.
export const agentsAndSkills: FeaturePageContent = {
  h1: "Write your team's instructions once, for every thread",
  hero: <crops.AgentMenu />,
  sections: [
    {
      kind: "stage",
      label: "Shared instructions",
      title: "Reach the whole playbook from any thread",
      body: "In a terminal, instructions live in CLAUDE.md files and skill folders that every repo and laptop needs a copy of. Convoy keeps them in one place for the team, and every thread in a project can use them.",
      mock: <crops.SlashStage />,
      caption: { title: "One menu for the whole playbook", body: "Organization prompts, this project's prompts and its skills, filtered as you type." },
    },
    {
      kind: "cells",
      plain: true,
      label: "Agents, skills and prompts",
      title: "Know when to use an agent, a skill or a prompt",
      body: "An agent lasts the whole thread, a skill holds a procedure, and a prompt fills one message. Use them together: a Reviewer thread loads your webhook skill when the change touches webhooks.",
      cells: [
        { title: "An agent sets the role", body: "An agent is a saved role, such as Reviewer. Pick it when you start a thread, and its instructions shape every reply until the thread ends.", mock: <crops.ThreadRole /> },
        { title: "A skill loads when it's needed", body: "Nobody has to name it. Claude Code or Codex finds the skill by its description and loads it when the work calls for it.", mock: <crops.SkillLoad /> },
        { title: "A prompt saves a request you retype", body: "Type `/`, pick the prompt, and add this task's details around it.", mock: <crops.PromptPill /> },
      ],
    },
    {
      kind: "split",
      side: "left",
      label: "Agents",
      title: "Turn your review instructions into a Reviewer",
      body: "Save the instructions you keep pasting as an agent. Turn on automation with a first message, and assigning the agent a task opens a thread ready to send.",
      link: { href: "/features/tasks-and-lists", label: "Tasks and lists" },
      caption: { title: "Describe how it works, not one task", body: "Keep Reviewer's instructions about how it works on any task, and put each task's own request in the thread's first message." },
      mock: <crops.AgentEditor />,
    },
    {
      kind: "stage",
      label: "Memory and files",
      title: "Correct an agent once, not in every thread",
      body: "An agent writes what it learns to its memory, such as who owns billing. Every new thread with that agent starts with that memory, plus a list of the runbooks and checklists it keeps as files.",
      mock: <crops.MemoryStage />,
      cells: [
        { title: "Tell it in the thread", body: "When you correct it, the agent adds the fact to its memory with `convoy agent files`. Settings show who changed the memory last, such as Reviewer for Maya Chen.", mock: <crops.MemoryWrite /> },
        { title: "Keep a procedure as a file", body: "Ask the agent to write down a procedure, and it saves a runbook with `convoy agent files`. Later threads see it in the file list and read it when the work needs it.", mock: <crops.RunbookWrite /> },
      ],
    },
    {
      kind: "stage",
      label: "Skills",
      title: "Stop pasting long procedures into threads",
      body: "A skill is a SKILL.md file with the steps, plus the files it refers to. Write a procedure in one place instead of in every agent's instructions.",
      mock: <crops.SkillEditorStage />,
      cells: [
        { title: "Keep reference data in its own file", body: "The council skill keeps its model table in models.md, so the steps stay short and the table is one file to edit.", mock: <crops.SkillFiles /> },
        { title: "Fix the skill where it failed", body: "After a bad run, ask the thread to fix the skill with `update_skill`, and the next thread that loads it gets the fix.", mock: <crops.SkillFix /> },
      ],
    },
    {
      kind: "diagram",
      label: "Prompts",
      title: "Run a team of models from one command",
      body: "Save a routine as a prompt, and one command plans the task with three models, builds it, and has it reviewed until a review comes back clean. You come back to a report on the task.",
      link: { href: `${site.docsUrl}docs/using/prompts`, label: "Prompts / Slash commands" },
      diagram: <crops.TeamDiagram />,
      mock: <crops.TeamPrompt />,
      caption: { title: "Ask for other threads in plain words", body: "Every thread has Convoy's tools to start a thread on another model, send it a message and read its reply. So the prompt only has to say which threads to start and what to do with their answers." },
    },
    {
      kind: "stage",
      label: "Templates",
      title: "Roll it out to every project",
      body: "Write an agent or a skill as an organization template, then install a copy in each project. Improve the template, and each copy offers Update, which keeps the memory each project built.",
      mock: <crops.TemplatesStage />,
      cells: [
        { title: "Tune a copy for one project", body: "A project can edit its copy. The version badge turns red, so you can see which copies differ from the template.", mock: <crops.EditedCopy /> },
        { title: "Undo a project's own edits", body: "Reset replaces an edited copy with the template's current version, for a skill or an agent.", mock: <crops.SkillReset /> },
      ],
    },
    {
      kind: "split",
      side: "right",
      label: "CLI and MCP",
      title: "Script it, or let an agent do it",
      body: "Create and edit agents, skills and prompts with `convoy` commands from any shell, and an agent edits its own memory and files with `convoy agent files`. Threads without a shell get the same actions as MCP tools.",
      mock: <crops.CliCommands />,
    },
  ],
  details: [
    { label: "Runs on", items: ["Claude Code", "Codex", "Cursor", "OpenCode", "Antigravity", "GitHub Copilot"] },
    { label: "Skill limits", items: ["50 files", "256 KB per file", "1 MB per skill"] },
    { label: "Agent file limits", items: ["16 KB memory", "50 files", "256 KB per file", "1 MB per agent"] },
    { label: "Prompt options", items: ["Auto expand", "Autosubmit"] },
    { label: "Slash menu filters", items: ["`project:`", "`org:`", "`skill:`"] },
  ],
  docs: { href: `${site.docsUrl}docs/using/skills`, label: "Skills in Convoy" },
  start: { href: `${site.docsUrl}docs/using/project-agents`, label: "Project agents" },
  neighbours: ["tasks-and-lists", "agent-threads"],
};
