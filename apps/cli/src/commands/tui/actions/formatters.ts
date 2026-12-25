import { installedVersion } from "../../../lib/version.js";
import { plain, wrapLines } from "../formatters.js";
import type { BrowseState } from "../validators.js";
import { loginRuntimeLabels } from "../../project/validators.js";
import { loginRuntime } from "./validators.js";
import { DEFAULT_MAX_CONCURRENT_CHATS } from "../../../agent/app/runtime-config.js";

export function confirmationLines(state: BrowseState, target: string, width?: number): string[] {
  const action = state.action;
  if (!action?.pending) return [];
  const projects = state.observations[state.scope.connection].profiles, project = projects.find(p => p.profile === action.profile);
  // Only what a yes covers, also when a project registers while this is open.
  const covered = action.projects ?? [], runs = projects.filter(p => covered.some(c => c.profile === p.profile && c.identity === p.identity)).reduce((sum, p) => sum + (p.activeRuns ?? 0), 0);
  const impact = `${project?.activeRuns ?? "Unknown"} observed active runs. Other clients of this project are affected.`;
  let question: string;
  switch (action.kind) {
    case "pause": question = `Pause this project connection and stop its active work? ${impact} Other projects stay connected.`; break;
    case "reload": question = `Reload this project connection, stopping its active work and resuming it with current configuration? ${impact} Other unchanged projects stay connected. Pending registration changes may also reconcile.`; break;
    case "shell": question = action.pauseBeforeShell
      ? `This project needs to be paused before entering its shell. Pause and stop its active work, then open the shell? ${impact} Other projects stay connected. Exit the shell and reload to resume this project.`
      : "Open the project shell for native runtime login or diagnostics? Exit the shell to return here, then reload to resume this project's connection. Activity locks still apply."; break;
    case "login-codex": case "login-claude-code": case "login-antigravity": question = action.environment
      ? `${action.changed ? "The projects changed since you were asked. " : ""}Sign in to ${loginRuntimeLabels[loginRuntime(action.kind)!]} once for every project in ${target}? Afterwards its ${covered.length === 1 ? "project reloads" : `${covered.length} projects reload`}, which stops ${covered.length === 1 ? "its" : "their"} active work${runs ? ` (${runs} active run${runs === 1 ? "" : "s"} now)` : ""}.`
      : `${action.pauseBeforeShell ? `Pause this project connection and stop its active work? ${impact} Other projects stay connected. Then r` : "R"}un only ${loginRuntimeLabels[loginRuntime(action.kind)!]}'s own login in the project shell, and reload the project when it finishes.`; break;
    case "concurrency": {
      // Inspection reports the applied value; no entry means the service never reported it.
      const config = state.observations[state.scope.connection].inspection?.profiles.find(p => p.profile === action.profile);
      const now = config ? ` Now ${config.concurrency ?? `the default (${DEFAULT_MAX_CONCURRENT_CHATS})`}.` : "";
      question = `Set how many runs this project handles at once, 1 to 50; leave it empty for the default (${DEFAULT_MAX_CONCURRENT_CHATS}).${now} Save keeps active runs on the old limit until the next reload. Save and reload restarts this project connection now and stops its active work. ${impact}`; break;
    }
    case "remove": question = `Remove this local registration and stop its connection and active work? ${impact} Private files are retained. The remote project is not deleted. Pending registration changes may also reconcile.`; break;
    case "cancel": question = `Cancel run ${action.row?.run?.runId} in thread ${action.row?.thread.threadId}? All clients observe this cancellation.`; break;
    case "stop": question = "Stop the service? All project connections and active work stop for every attached client. Files and saved logs remain."; break;
    case "unenroll": question = "Remove this environment from which Convoy backend? This deletes the environment there, ends its sessions and stops its projects. Local files stay on the machine. Registering again creates a new environment."; break;
    case "update": question = `Installed ${installedVersion()} → ${action.release}. Update the local CLI? The service waits for active runs before restarting. A stopped service stays stopped.`; break;
    case "start": question = "Start the service? Registered projects resume for all clients."; break;
    case "status": case "logs": case "check": case "enroll": return [];
    default: { const unhandled: never = action.kind; throw new Error(`Unknown action: ${unhandled}`); }
  }
  return [
    `${target}${state.scope.profile ? ` / ${state.scope.profile}` : ""}`,
    "",
    question,
    "",
    "y confirm · n cancel · Tab select · Enter activate",
  ].flatMap(line => width === undefined ? [plain(line)] : wrapLines(plain(line), width));
}
