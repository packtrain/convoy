import chalk from "chalk";
import type { Automation } from "./parsers.js";

const WHEN = { "pull_request.opened": "a pull request opens" } satisfies Record<Automation["trigger"]["kind"], string>;
const DO = { start_thread: "start a thread" } satisfies Record<Automation["actions"][number]["kind"], string>;

/** "When a pull request opens, start a thread" (docs/specs/automations.md#ui). */
export function formatRule(automation: Automation): string {
  return `When ${WHEN[automation.trigger.kind]}, ${automation.actions.map((action) => DO[action.kind]).join(" and ")}`;
}

export function formatAutomationRow(automation: Automation): string {
  const state = automation.paused ? chalk.yellow(" paused") : "";
  return `${automation._id}  ${automation.name}${state}\n    ${chalk.dim(formatRule(automation))}`;
}

export function printAutomation(automation: Automation): void {
  console.log(`${automation.name}${automation.paused ? chalk.yellow(" (paused)") : ""}`);
  console.log(`  ID: ${automation._id}`);
  console.log(`  Rule: ${formatRule(automation)}`);
  console.log(`  Runs as: ${automation.actingUser.name}`);
  for (const action of automation.actions) {
    const { composer } = action;
    const runtime = [composer.cliType, composer.cliModel, composer.cliEffort, composer.mode].filter(Boolean).join(" ");
    console.log(`  Thread: profile ${composer.profileId} · path ${composer.pathId} · ${composer.workspace === "worktree" ? "new worktree" : "local"} · ${runtime}`);
    console.log(`  Background thread: ${action.background ? "on" : "off"}`);
    if (action.projectAgentId) console.log(`  Agent: ${action.projectAgentId}`);
    console.log(`  Prompt:\n${composer.prompt.displayContent.replace(/^/gm, "    ")}`);
  }
}
