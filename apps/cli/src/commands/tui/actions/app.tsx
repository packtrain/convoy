import { loginRuntime, type Action } from "./validators.js";
import { useEffect, useState } from "react";
import { Text, useInput } from "ink";
import type { Browser } from "../workflow.js";
import { credentialBlock, isSsh, observedMode } from "../resolution.js";
import type { EnvironmentMode } from "../../environment/validators.js";
import type { BrowseState, Row } from "../validators.js";
import { enrollmentLabel, homePath, palette, plain, scrollWindow, terminalJson, wrapLines } from "../formatters.js";
import { confirmationLines } from "./formatters.js";
import { Clickable, Dialog, editText } from "../dialog/index.js";
import { parseConcurrency } from "../../project/validators.js";
import { DEFAULT_MAX_CONCURRENT_CHATS } from "../../../agent/app/runtime-config.js";

const labels: Record<Action, string> = { update: "Update CLI", status: "Service status", logs: "Service logs", start: "Start service", stop: "Stop service", pause: "Pause project", reload: "Reload project", shell: "Project shell", "login-codex": "Log in to Codex", "login-claude-code": "Log in to Claude Code", "login-antigravity": "Log in to Antigravity", check: "Check project", concurrency: "Set concurrency", remove: "Remove project from environment", cancel: "Cancel selected run", enroll: "Register with Convoy", unenroll: "Remove from Convoy" };
/** Only a project known to be isolated has a private shell; a shared one runs as this account, with its logins. */
const actionLabel = (kind: Action, mode?: EnvironmentMode) => kind === "shell" && mode === "isolated" ? "Private project shell" : labels[kind];
export function ActionDialog({ state, browser, width, height, inline = false }: { state: BrowseState; browser: Browser; width: number; height: number; inline?: boolean }) {
  const action = state.action;
  if (!action || action.entries || Boolean(action.pending) === inline) return null;
  if (action.pending && action.kind === "concurrency") return <ConcurrencyDialog state={state} browser={browser} width={width} height={height} />;
  if (action.pending && action.kind === "unenroll") return <UnenrollDialog state={state} browser={browser} width={width} height={height} />;
  const close = () => browser.dismissAction();
  const name = `${plain(browser.targets[state.scope.connection].name)}${action.profile && !action.environment ? ` / ${plain(action.profile)}` : ""}`;
  const message = (action.outcome === "failed" ? homePath(action.message ?? "") : action.message ?? "").split("\n");
  const lines = action.pending ? confirmationLines(state, browser.targets[state.scope.connection].name)
    : action.outcome ? message.slice(1) : [name, ...(action.busy
      ? [action.kind === "start" ? "Starting the service… This can take a minute." : `Working: ${actionLabel(action.kind, observedMode(browser.targets[state.scope.connection], state.observations[state.scope.connection]))}`]
      : message)];
  return <Dialog inline={inline} key={`${action.kind}:${Boolean(action.pending)}`} title={action.outcome ? name : undefined} error={action.outcome === "failed" ? message[0] : undefined} done={action.outcome === "done" ? message[0] : undefined} lines={lines} width={width} height={height} scrollable={!action.pending}
    onCancel={close} buttons={action.pending ? [{ label: "Cancel", activate: close },
      { label: action.environment ? "Sign in" : action.pauseBeforeShell ? loginRuntime(action.kind) ? "Pause and log in" : "Pause and enter shell" : labels[action.kind], activate: () => browser.confirmAction() }]
      : action.busy ? [] : [{ label: "Back", activate: close }]} />;
}

/** Prefilled with the value the connection runs with; empty clears the setting. Spec: docs/specs/cli-tui.md#project-concurrency-cli-01840-os-2612 */
function ConcurrencyDialog({ state, browser, width, height }: { state: BrowseState; browser: Browser; width: number; height: number }) {
  const current = state.observations[state.scope.connection].inspection?.profiles.find(p => p.profile === state.action?.profile)?.concurrency;
  const [value, setValue] = useState(current === undefined ? "" : String(current));
  const [error, setError] = useState<string>();
  const close = () => browser.dismissAction();
  const save = (interrupt: boolean) => {
    const concurrency = value ? parseConcurrency(value) : null;
    if (concurrency === undefined) { setError(`Enter a whole number from 1 to 50, or leave it empty for the default (${DEFAULT_MAX_CONCURRENT_CHATS}).`); return; }
    browser.confirmAction({ concurrency, interrupt });
  };
  return <Dialog width={width} height={height} error={error} onCancel={close} onSubmit={() => save(false)}
    lines={[...confirmationLines(state, browser.targets[state.scope.connection].name).slice(0, -1), `Concurrency: ${value}▏`]}
    onText={(input, key) => setValue(old => editText(old, undefined, input, key, 8)?.value ?? old)}
    buttons={[{ label: "Cancel", activate: close }, { label: "Save", activate: () => save(false) }, { label: "Save and reload", activate: () => save(true) }]} />;
}

/** Picks one of the backends the service reports; Enter or Remove runs `environment unenroll --url`. */
function UnenrollDialog({ state, browser, width, height }: { state: BrowseState; browser: Browser; width: number; height: number }) {
  const enrollments = state.observations[state.scope.connection].snapshot?.enrollments ?? [];
  const [choice, setChoice] = useState(0);
  const close = () => browser.dismissAction();
  const save = () => { if (enrollments[choice]) browser.confirmAction({ url: enrollments[choice].url }); };
  const intro = confirmationLines(state, browser.targets[state.scope.connection].name).slice(0, -1);
  return <Dialog width={width} height={height} onCancel={close} onSubmit={save} highlight={intro.length + choice}
    lines={[...intro,
      ...enrollments.map((item, i) => `${i === choice ? "›" : " "} ${enrollmentLabel(item)} · ${item.state}`), "", "↑/↓ choose · Enter remove · Tab buttons"]}
    onText={(input, key) => setChoice(old => Math.max(0, Math.min(enrollments.length - 1, old + (key.upArrow || input === "k" ? -1 : key.downArrow || input === "j" ? 1 : 0))))}
    buttons={[{ label: "Cancel", activate: close }, { label: "Remove", activate: save }]} />;
}

type Control = { key: string; label: string; section: string }
  & ({ type: "action"; kind: Action } | { type: "environment"; environment: NonNullable<BrowseState["environment"]> } | { type: "credentials" } | { type: "runtime-access" } | { type: "runtimes" });
const service: Control[] = [
  { type: "action", kind: "start", key: "b", label: labels.start, section: "Service" },
  { type: "action", kind: "stop", key: "x", label: labels.stop, section: "Service" },
  { type: "action", kind: "logs", key: "l", label: labels.logs, section: "Service" },
  { type: "action", kind: "enroll", key: "e", label: labels.enroll, section: "Service" },
  { type: "action", kind: "unenroll", key: "n", label: labels.unenroll, section: "Service" },
];
const maintenance: Control[] = [
  { type: "environment", environment: "restart", key: "t", label: "Restart service", section: "Service" },
  { type: "environment", environment: "update", key: "u", label: "Update CLI", section: "Maintenance" },
  { type: "runtimes", key: "r", label: "Agent runtimes", section: "Maintenance" },
  { type: "environment", environment: "start", key: "g", label: "Start environment / recover", section: "Container" },
  { type: "environment", environment: "stop", key: "z", label: "Stop environment", section: "Container" },
  { type: "environment", environment: "delete", key: "D", label: "Delete environment", section: "Container" },
];
const project: Control[] = [
  { type: "action", kind: "pause", key: "p", label: labels.pause, section: "Project" },
  { type: "action", kind: "reload", key: "u", label: labels.reload, section: "Project" },
  { type: "action", kind: "concurrency", key: "l", label: labels.concurrency, section: "Project" },
  { type: "action", kind: "shell", key: "h", label: labels.shell, section: "Project" },
  { type: "action", kind: "login-codex", key: "i", label: labels["login-codex"], section: "Project" },
  { type: "action", kind: "login-claude-code", key: "o", label: labels["login-claude-code"], section: "Project" },
  { type: "action", kind: "login-antigravity", key: "y", label: labels["login-antigravity"], section: "Project" },
  { type: "action", kind: "check", key: "e", label: labels.check, section: "Project" },
  { type: "action", kind: "remove", key: "v", label: labels.remove, section: "Project" },
  { type: "runtime-access", key: "t", label: "Runtime access", section: "Credentials" },
  { type: "credentials", key: "c", label: "Assign or unassign credentials", section: "Credentials" },
];
export function Actions({ browser, state, row, active, width, height, selectedKey, onSelect, onContent, onUsable }: {
  browser: Browser; state: BrowseState; row?: Row; active: boolean; width: number; height: number; selectedKey?: string; onSelect?: (key: string) => void; onContent?: () => void; onUsable?: (usable: boolean) => void;
}) {
  const [selected, setSelected] = useState<number>();
  const [offset, setOffset] = useState(0);
  const action = state.action;
  const target = browser.targets[state.scope.connection];
  const observation = state.observations[state.scope.connection], mode = observedMode(target, observation);
  const controls = state.scope.details ? [
    // Enrollment is this machine's or a managed container's, never an SSH target's.
    ...service.filter(control => !(isSsh(target) && control.type === "action" && ["enroll", "unenroll"].includes(control.kind))),
    ...(target.update ? [{ type: "action", kind: "update", key: "u", label: labels.update, section: "Maintenance" } as const] : []),
    ...(target.maintenance ? maintenance.filter(control => control.type !== "runtimes" || target.maintenance?.runtimes) : []),
    // A shared environment signs in from its Details. Spec: docs/specs/cli-tui.md#runtimes-in-details-cli-01690-os-2502
  ] : state.scope.profile ? project.filter(control => !(mode === "shared" && control.type === "action" && loginRuntime(control.kind))) : [];
  const unavailable = (control: Control) => {
    if (observation.environmentError && (control.type === "environment" || control.type === "runtimes")) return `${observation.environmentError} · Inspect status [s] before retrying.`;
    if (observation.health !== "connected" && ["stopped", "not-created"].includes(String(observation.environmentStatus?.state)) && (control.type === "runtimes" || (control.type === "environment" && control.environment !== "start" && control.environment !== "delete"))) return "Container is stopped. Start environment [g] first.";
    if (observation.health !== "connected" && ["stopped", "not-created"].includes(String(observation.environmentStatus?.state)) && control.type === "action" && control.kind === "start") return "Start environment [g] to restore the container and service.";
    if ((control.type === "credentials" || control.type === "runtime-access") && !target.credentials) return "Runtime credentials need a shared environment, a managed Docker target or a Linux project environment.";
    // Both read over the connection, and an SSH target would wait for each command.
    if ((control.type === "credentials" || control.type === "runtime-access") && credentialBlock(target, observation)) return credentialBlock(target, observation);
    return control.type === "action" ? browser.unavailable(control.kind, row) : undefined;
  };
  const choice = selectedKey && controls.some(control => control.key === selectedKey) ? controls.findIndex(control => control.key === selectedKey) : selected !== undefined ? Math.min(selected, Math.max(0, controls.length - 1))
    // Untouched, the selection is what helps now: Start while the service is down, else its logs.
    : state.scope.details && unavailable(controls[0]) ? controls.findIndex(control => control.key === "l") : 0;
  const usable = Boolean(controls[choice] && !unavailable(controls[choice]));
  useEffect(() => { onUsable?.(usable); }, [usable]);
  const select = (index: number) => { setSelected(index); if (controls[index]) onSelect?.(controls[index].key); };
  const lines = [...(action?.message ?? "").split("\n"), ...(action?.entries ?? []).map(entry => terminalJson(JSON.stringify(entry)))].flatMap(line => wrapLines(plain(line), width));
  const capacity = Math.max(1, height - 2);
  const start = Math.min(offset, Math.max(0, lines.length - capacity));
  // A control's key, Enter on it, and a click on its row all land here.
  const run = (control: Control) => {
    // Start leaves no selection behind: once it ran, it is the one action that can't help.
    if (control.type === "action" && control.kind === "start") { setSelected(undefined); onSelect?.(""); }
    else select(controls.indexOf(control));
    setOffset(0);
    if (unavailable(control)) return;
    if (control.type === "runtime-access") browser.openRuntimeAccess();
    else if (control.type === "runtimes") browser.showRuntimes(true);
    else if (control.type === "credentials") browser.showCredentials(true);
    else if (control.type === "environment") browser.openEnvironment(control.environment);
    else browser.beginAction(control.kind, row);
  };
  useInput((input, key) => {
    if (key.ctrl || key.meta || key.escape || action?.busy || action?.pending || !active) return;
    if (action?.message && !action.entries && !controls.some(control => control.key === input)) return;
    if (action?.entries) {
      if (input === "n") { setOffset(0); browser.moreOperationalLogs(); return; }
      if (key.home) { setOffset(0); browser.beginAction("logs"); return; }
      const delta = key.pageDown ? capacity : key.pageUp ? -capacity : key.upArrow || input === "k" ? -1 : key.downArrow || input === "j" ? 1 : 0;
      if (delta) setOffset(Math.max(0, Math.min(lines.length - capacity, start + delta)));
      return;
    }
    if (key.upArrow || input === "k") { select(Math.max(0, choice - 1)); return; }
    if (key.downArrow || input === "j") { select(Math.min(controls.length - 1, choice + 1)); return; }
    const control = key.return ? controls[choice] : controls.find(value => value.key === input);
    if (control) run(control);
  });
  // A click works from either pane, so it moves focus here; a pending confirmation keeps the menu inert.
  const click = (control: Control) => () => { if (action?.busy || action?.pending) return; onContent?.(); run(control); };
  if (action && !action.pending && !action.entries) return <ActionDialog inline state={state} browser={browser} width={width} height={height} />;
  if (action?.entries) return <>
    <Text bold color={palette.text}>{plain(target.name)} · Saved service logs</Text>
    <Text color={palette.muted}>↑/↓ PgUp/PgDn · Esc actions · n next · Home first</Text>
    {lines.slice(start, start + capacity).map((line, i) => <Text key={i} color={palette.text}>{line}</Text>)}
  </>;
  const sections = new Set(controls.map(control => control.section)).size;
  const menuLines = (spaced: boolean) => controls.flatMap((control, i) => [
    ...(i === 0 || control.section !== controls[i - 1].section ? [...i && spaced ? [{ text: "", index: -1 }] : [], { text: control.section, index: -1 }] : []),
    { text: `${i === choice ? "›" : " "} [${control.key}] ${control.type === "action" ? actionLabel(control.kind, mode) : control.label}${unavailable(control) ? " · unavailable" : ""}`, index: i },
  ]);
  const focused = controls[choice];
  const reason = focused ? unavailable(focused) : undefined;
  const environment = focused?.type === "environment" ? focused.environment : undefined;
  const hint = reason ?? (environment === "delete" ? "Permanently deletes the container and all saved environment data." : environment === "stop" ? "Stops the container and all projects; volumes remain."
    : environment === "start" ? "Starts or rebuilds the container and starts its service."
    : focused?.type === "runtimes" ? "See installed agent runtime versions, then install or update the ones you check in one batch."
    : focused?.type === "runtime-access" ? "Check Codex and Claude Code accounts, sign in or choose their authentication method."
    : focused?.type === "credentials" ? "Choose each runtime's managed key, unassign it or use native login. Changes apply after reload." : "");
  const hintLines = (hint ? wrapLines(plain(hint), width) : []).slice(0, Math.max(1, Math.floor(height / 3)));
  // A blank line before each later section and the hint, only while everything fits with them.
  const spaced = controls.length + 2 * sections - Number(!hint) + hintLines.length <= height;
  const menu = menuLines(spaced);
  const menuCapacity = Math.max(1, height - hintLines.length - Number(spaced && Boolean(hint)));
  const menuView = scrollWindow(menu.length, menuCapacity, 0, menu.findIndex(line => line.index === choice));
  return <>
    {menuView.above > 0 && <Text color={palette.muted}>↑ {menuView.above} more</Text>}
    {menu.slice(menuView.start, menuView.end).map((line, i) => line.index < 0 ? <Text key={i} wrap="truncate" color={palette.muted}>{line.text || " "}</Text>
      : <Clickable key={i} onClick={click(controls[line.index])} backgroundColor={line.index === choice ? active ? palette.selected : palette.idle : undefined}><Text wrap="truncate" color={line.index === choice ? active ? palette.selectedText : palette.idleText : unavailable(controls[line.index]) ? palette.muted : palette.text}>{line.text}</Text></Clickable>)}
    {menuView.below > 0 && <Text color={palette.muted}>↓ {menuView.below} more</Text>}
    {spaced && hint && <Text> </Text>}
    {hintLines.map((line, i) => <Text key={i} color={reason ? palette.warning : palette.muted}>{line}</Text>)}
  </>;
}
