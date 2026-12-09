import type { FeaturePageContent } from "@/components/feature-page";
import { crops } from "@/components/product-preview/checks";
import { site } from "@/lib/copy";

// Copy is checked against apps/web components/blocks/checks, apps/cli threads checks and attach, docs/using/checks,
// task-checks.md and github-integration.md → Pull request checks.
export const checksAndEvidence: FeaturePageContent = {
  h1: "Agents answer your checklist with proof",
  hero: <crops.ReplyCard />,
  sections: [
    {
      kind: "stage",
      label: "Checks",
      title: "See proof, not just “done”",
      body: "A Check is a question about the work, such as “Mobile layout”. The agent answers each one, and you open a row to review the proof instead of the whole diff.",
      mock: <crops.ChecksTabStage />,
      cells: [
        { title: "Results stay on the task", body: "A teammate who never opened the thread sees every result on the task, with who reported it and from which thread.", mock: <crops.TaskSidebarChecks /> },
      ],
    },
    {
      kind: "cells",
      plain: true,
      label: "Judgment calls",
      title: "Ask the questions CI can't answer",
      body: "CI tells you a command exited cleanly. A Check can ask for a judgment, and the agent answers in a word or two, with its reasons.",
      cells: [
        { title: "Rate the risk, with reasons", body: "Merge risk comes back High, and the note says why: the new signature check has no test.", mock: <crops.MergeRisk /> },
        { title: "Link a document people edit", body: "The agent reports “12 cases” and links the artifact, a document on the task your team can comment on.", mock: <crops.TestCases /> },
        { title: "Hear when it couldn't check", body: "When the agent can't run a Check, it reports Not performed and says why, so you know what to verify yourself.", mock: <crops.NotPerformed /> },
      ],
    },
    {
      kind: "split",
      side: "left",
      label: "Checklists",
      title: "Write the questions once",
      body: "Give each Check an instruction that tells the agent how to prove it. Group them into a Checklist and make it a task type's default, so every new bug starts with Bug fix.",
      caption: [
        { title: "Ask what a reviewer would ask", body: "Name a Check “Performance impact”, not “Diagram attached”. The agent that attaches the file would mark that one passed every time." },
        { title: "Ask for levels, not scores", body: "Have the agent report Low, Medium or High, and say which passes. A model's 0 to 100 score shifts between runs on the same change." },
      ],
      mock: <crops.SettingsChecks />,
    },
    {
      kind: "cells",
      label: "Run checks",
      title: "Send back only what failed",
      body: "The agent answers when someone asks: type “run the checks”, or use the Run checks menu on the Checks tab. After a fix, Pending and failed sends only the Checks with no answer or a failed one. If the agent is busy, the message waits for its turn.",
      cells: [
        { title: "Two Checks still open", body: "Mobile layout failed and Performance impact has no answer, so Pending and failed sends those two. All checks sends all five.", mock: <crops.RunChecksMenu /> },
        { title: "No prompt to write", body: "The message lists each Check's instruction and the command to report it, so the agent knows what proof to attach.", mock: <crops.RunChecksMessage /> },
        { title: "Keep the failed run on record", body: "A rerun adds a newer result, and the old one stays in the row's history with its note and files.", mock: <crops.RowHistory /> },
      ],
    },
    {
      kind: "stage",
      label: "Pull requests",
      title: "Put your questions on every pull request",
      body: "Choose the Checklist every pull request gets, and run it from the pull request's page in Convoy. The answers show there, and on the pull request in GitHub.",
      link: { href: "/features/pull-requests", label: "Pull requests" },
      mock: <crops.PullRequestStage />,
      caption: { title: "Outdated after a push", body: "Results belong to the commit they checked, so a push marks them Outdated until someone runs the checks again." },
      cells: [
        { title: "Publish each answer to GitHub", body: "Each result is its own check run on the commit, so branch protection can require just “Extra database requests”.", mock: <crops.PublishSetting /> },
      ],
    },
    {
      kind: "split",
      side: "right",
      label: "CLI and MCP",
      title: "Report a Check with one command",
      body: "An agent reads its Checks with `convoy threads checks` and reports each with one `convoy threads attach` call, so any agent with a shell can answer. Over MCP, agents read the same list and edit Checks and Checklists.",
      mock: <crops.CliCommands />,
    },
  ],
  details: [
    { label: "Statuses", items: ["Passed", "Warning", "Failed", "Not performed", "Pending"] },
    { label: "Answers and evidence", items: ["A short value", "A note", "Screenshots", "Videos", "Logs and other files", "Artifacts"] },
    { label: "Where results show", items: ["Agent's reply", "Checks tab", "Task sidebar", "Pull request page", "Pull request list", "GitHub check runs"] },
  ],
  docs: { href: `${site.docsUrl}docs/using/checks`, label: "Checks" },
  neighbours: ["pull-requests", "plans-and-artifacts"],
};
