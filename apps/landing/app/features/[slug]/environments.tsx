import type { FeaturePageContent } from "@/components/feature-page";
import { crops } from "@/components/product-preview/environments";
import { site } from "@/lib/copy";

// Copy is checked against apps/web, apps/cli, docs/cli and the cli-user-environments, cli-shared-environments,
// cli-project-isolation, cli-environments, cli-remote, cli-tui, cli-worktrees and cli-thread-list specs.
export const environments: FeaturePageContent = {
  h1: "Run agents on any machine you control",
  hero: <crops.SettingsList />,
  sections: [
    {
      // The page owner asked for the copy beside the menu, so the first section is a split, not a stage.
      kind: "split",
      side: "left",
      wide: true,
      label: "Environments",
      title: "Choose where each agent runs",
      body: "An environment is a machine you enrolled. Every thread, one agent working on one request, starts by picking one. The menu shows which machines are online and which keep projects isolated.",
      mock: <crops.DirectoryStage />,
    },
    {
      kind: "split",
      side: "right",
      label: "First use",
      title: "Enroll once, use it in every project",
      body: "There's nothing to install per project. The first time you pick the machine in a project, Convoy sets the project up there, in an empty folder or a fresh clone of its repo.",
      mock: <crops.SetupDialog />,
    },
    {
      kind: "cells",
      label: "Getting started",
      title: "Put a machine to work",
      body: "Enrolling takes one command on the machine. The rest happens in your browser.",
      cells: [
        { title: "Enroll the machine", body: "Run `convoy environment enroll` on the machine, then approve it in your browser.", mock: <crops.Enroll /> },
        { title: "Set it up in a project", body: "The machine joins the project's list, with a folder ready for its threads.", mock: <crops.SetUp /> },
        { title: "Start a thread there", body: "The agent runs on the machine you picked. Give the thread a new worktree, and it gets its own checkout of the repo.", mock: <crops.StartThread /> },
      ],
    },
    {
      kind: "split",
      side: "left",
      label: "Checkouts",
      title: "See what every machine is working on",
      body: "The threads sidebar lists each machine with its checkouts and worktrees, so you can tell which branch lives where. Hover a worktree to see its path and last commit.",
      mock: <crops.Checkouts />,
    },
    {
      kind: "stage",
      label: "Changes",
      title: "Review a remote branch from your browser",
      body: "Open any checkout to read its uncommitted changes, or everything the branch changed since main, the same diff its pull request will show. You don't need to SSH in or open an editor on that machine.",
      mock: <crops.ChangesStage />,
      cells: [
        { title: "Follow the branch's history", body: "History lists the branch's own commits, or every commit as a graph, and opens any commit's diff.", mock: <crops.HistoryGraph /> },
      ],
    },
    {
      kind: "split",
      side: "right",
      label: "Modes",
      title: "Keep each project in its own sandbox",
      body: "Shared mode runs every project as your account, which suits your own laptop. Isolated mode gives each project its own Linux account, home and sandbox, so no agent sees another project's files.",
      mock: <crops.ModeForm />,
    },
    {
      kind: "cells",
      label: "Use cases",
      title: "Match the machine to the job",
      body: "Pick the machine and the mode by how long the run takes and how much you trust the code.",
      cells: [
        { title: "Leave long runs on a dev box", body: "Start the thread from your laptop, then shut the lid. The dev box keeps working until the run is done.", mock: <crops.LongRun /> },
        { title: "Open an unknown repo in a container", body: "Give it an isolated Docker environment. Its agent sees only that project, and its network is limited to an allowlist.", mock: <crops.UntrustedRepo /> },
        { title: "Run client projects on one server", body: "One isolated server can hold projects from several organizations, each under its own Linux account.", mock: <crops.ClientServer /> },
        { title: "Give each agent its own worktree", body: "Run several agents on one repo at once. Each works in its own worktree, so their edits never collide.", mock: <crops.Worktrees /> },
      ],
    },
    {
      // OS-2765 removes `soon` once team environments ship (OS-2648), and checks the diagram against what shipped.
      kind: "split",
      side: "left",
      label: "Team environments",
      soon: true,
      title: "Share one machine with the whole team",
      body: "Enroll a machine once for your organization, and every teammate's agents can run on it. Work no longer waits for someone's laptop to be online.",
      mock: <crops.TeamDiagram />,
    },
    {
      kind: "stage",
      label: "CLI",
      title: "Manage every machine from one terminal",
      body: "`convoy tui` shows this machine, its Docker environments and your SSH remotes, with each one's projects and threads. Every step on this page also has a `convoy` command.",
      mock: <crops.TuiStage />,
      cells: [
        { title: "Script the setup", body: "Creating a container, adding a project and saving a remote are each one command, so a script or an agent can do the setup.", mock: <crops.CliCommands /> },
      ],
    },
  ],
  details: [
    { label: "Machines", items: ["Laptop", "Dev box", "VM", "Devcontainer", "Docker container"] },
    { label: "Modes", items: ["Shared on macOS and Linux", "Isolated on Linux", "Isolated on a Mac, in Docker"] },
    { label: "Project source", items: ["Empty folder", "Clone from URL"] },
    { label: "In the browser", items: ["Open a file", "Download a file", "Revert a file", "Revert all", "Remove a worktree"] },
    { label: "In the TUI", items: ["Local", "Managed Docker", "SSH remotes"] },
  ],
  docs: { href: `${site.docsUrl}docs/cli/isolation-options`, label: "Isolation options" },
  start: { href: `${site.docsUrl}docs/reference/cli-commands#managed-environments-and-isolated-projects`, label: "Environment commands" },
  neighbours: ["agent-threads", "agents-and-skills"],
};
