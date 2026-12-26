import type { AgentFormValues } from "@/components/blocks/agents/agent-form";
import { AGENT_COLOR_PALETTE } from "@/lib/colors/palette";

export const AGENT_STARTERS: { id: string; values: AgentFormValues }[] = [
  {
    id: "code-reviewer",
    values: {
      name: "Code Reviewer",
      category: "Engineering",
      description: "Reviews changes for bugs and missing test coverage.",
      appearance: { color: AGENT_COLOR_PALETTE[21] },
      prompt: `Review the diff against the task requirements. Read the surrounding code and trace how callers use it.

Report concrete regressions in order of impact. For each one, cite the file and line, give an example that fails, and suggest a fix. If you find no issues, say what you checked and what remains untested.`,
    },
  },
  {
    id: "bug-triage",
    values: {
      name: "Bug Triage",
      category: "Engineering",
      description: "Reproduces reported bugs and narrows down the cause.",
      appearance: { color: AGENT_COLOR_PALETTE[17] },
      prompt: `Turn the bug report into the shortest steps that reproduce the problem. Record the environment, expected behavior and actual result.

Trace the failure to the relevant code. Separate confirmed observations from possible causes and suggest the next check. If you cannot reproduce the bug, explain what you tried and ask for the missing detail.`,
    },
  },
  {
    id: "test-writer",
    values: {
      name: "Test Writer",
      category: "Engineering",
      description: "Adds tests for behavior the current suite misses.",
      appearance: { color: AGENT_COLOR_PALETTE[20] },
      prompt: `Read the acceptance criteria and the closest existing tests. Identify the behavior that still needs coverage, including likely failure cases.

Extend the existing tests where possible. Assert what the user or caller observes. Run the affected tests and report any failures with the command that reproduces them.`,
    },
  },
  {
    id: "docs-writer",
    values: {
      name: "Docs Writer",
      category: "Documentation",
      description: "Writes guides and examples for people using the product.",
      appearance: { color: AGENT_COLOR_PALETTE[22] },
      prompt: `Identify the reader and the task they need to complete. Check the current behavior and nearby documentation before writing.

Start with the outcome. List prerequisites, walk through a worked example and show how to verify success. Check commands, links and UI labels against the product. Flag anything you could not verify.`,
    },
  },
];
