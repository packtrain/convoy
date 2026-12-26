import { useEffect, useRef, useState } from "react";
import { useLeave, type LeaveRef } from "../mouse.js";
import { Box, Text, useInput } from "ink";
import type { Browser } from "../workflow.js";
import type { BrowseState } from "../validators.js";
import { credentialBlock, observedMode, outdatedCredentials, unreached, type Connection } from "../resolution.js";
import { Caret, Clickable, Dialog, editText } from "../dialog/index.js";
import { masked, palette, plain, unreloaded, wrapLines } from "../formatters.js";
import { codexAwsHost } from "../../../agent/runtimes/codex/auth.js";
import { MANAGED_RUNTIME_LABELS, awsRegionSchema, entryProviderSchema, keyNameSchema, secretSchema, type Binding, type CredentialMutation, type ManagedCredentialStatus, type ManagedRuntime } from "../../../lib/config/credentials/validators.js";
import { assignedRows, bindingRows, choices, draftMutations, entryRuntimes, pendingProfiles, rollbackRevision, rowProjects, sameBinding } from "./workflow.js";
import type { ConfirmedProject } from "../../service/client.js";
import type { BindingRow, Draft, Entry } from "./validators.js";
import { assignmentNames, bindingLabel, delivery, draftNote, entryLine, providerLabel } from "./formatters.js";
import type { Action } from "../actions/validators.js";

/** Each runtime's TUI login action; one without names the CLI login instead. */
const LOGIN_ACTIONS: Record<ManagedRuntime, Action | undefined> = { codex: "login-codex", "claude-code": "login-claude-code", cursor: undefined, antigravity: "login-antigravity" };

const failure = (error: unknown) => plain(error instanceof Error ? error.message : "Operation failed.");
type Tone = "ok" | "error" | "warn" | "busy";
type Notice = { tone: Tone; lines: string[] };
const note = (tone: Tone, ...lines: string[]): Notice => ({ tone, lines });
const MARK: Record<Tone, string> = { ok: "✓ ", error: "✗ ", warn: "! ", busy: "" };
const TONE = { ok: "success", error: "danger", warn: "warning", busy: "accent" } as const;
/** A keyless entry has no key to rotate; o only re-enables it (OS-2734). */
const keyless = (entry: Entry) => entry.auth === "iam";
// The editor ignores o, so its note leads back to the list first.
const reEnable = (entry: Entry, editor = false) => keyless(entry) ? `Press ${editor ? "Esc, then " : ""}o to enable it.` : "Rotate it to re-enable.";
type Popup = { kind: "rotate" | "rollback" | "disable" | "remove" | "enable"; entry: Entry } | { kind: "leave"; then?: () => void } | { kind: "reload"; projects: ConfirmedProject[]; saved?: number; then?: () => void };

/** Environment Credentials tab, or one project's runtime assignments. Spec: docs/specs/cli-tui.md#runtime-credentials-cli-01070 */
export function Credentials({ browser, state, leave, active, onContent, onRead, width, height }: { browser: Browser; state: BrowseState; leave: LeaveRef; active: boolean; onContent(): void; onRead(read: boolean): void; width: number; height: number }) {
  const target = browser.targets[state.scope.connection];
  const observation = state.observations[state.scope.connection], connected = observation.health === "connected";
  const mode = observedMode(target, observation), shared = mode === "shared";
  const block = credentialBlock(target, observation);
  // A read opens its own SSH command, which would wait for the failure the banner already shows.
  const unreadable = Boolean(observation.failure) && unreached(target, observation);
  const project = state.scope.details ? undefined : state.scope.profile;
  const [status, setStatus] = useState<ManagedCredentialStatus>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(Boolean(target.credentials));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Notice>();
  const [selected, setSelected] = useState(0);
  const [editing, setEditing] = useState<string>();
  const [draft, setDraft] = useState<Draft>({});
  const [focus, setFocus] = useState(0);
  // The project editor's dropdown: the row and choices it opened with, so Enter never picks for another project.
  const [open, setOpen] = useState<{ key: string; options: Binding[]; at: number }>();
  const [popup, setPopup] = useState<Popup>();
  const [adding, setAdding] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const [focusRequest] = useState(() => { const request = project ? browser.credentialFocus : undefined; browser.credentialFocus = undefined; return request; });
  const entries = status?.entries ?? [];
  const rows = status ? bindingRows(status, state.observations[state.scope.connection].profiles) : [];
  const entry = entries.find(value => value.name === editing);
  const editorRows = project ? rows.filter(row => row.profile === project) : entry && status ? bindingRows(status, state.observations[state.scope.connection].profiles, entryRuntimes(entry)) : undefined;
  const dirty = draftMutations(editorRows ?? [], draft).length > 0;
  // A row that leaves an open editor belonged to a registration that is gone, so its draft goes with it.
  const editor = project ?? editing, shown = useRef<{ editor?: string; rows: BindingRow[] }>({ rows: [] });
  useEffect(() => {
    const gone = shown.current.editor === editor ? shown.current.rows.filter(old => !editorRows?.some(row => row.key === old.key)) : [];
    shown.current = { editor, rows: editorRows ?? [] };
    if (!gone.length || !editorRows) return;
    setDraft(old => Object.fromEntries(Object.entries(old).filter(([key]) => !gone.some(row => row.key === key)))); setOpen(undefined);
    setMessage(note("warn", `${rowProjects(gone).map(row => row.profile).join(", ")}: the registration changed${gone.some(row => draft[row.key]) ? ", so its unsaved changes were dropped" : ""}.`));
  }, [editor, editorRows?.map(row => row.key).join()]);
  const locked = Boolean(editorRows || popup || adding || busy);
  const small = width < 45 || height < 12;
  const usable = Boolean(status) && !small;
  useEffect(() => { onRead(usable); return () => onRead(false); }, [usable]);
  useEffect(() => { browser.editCredentials(locked); }, [locked]);
  // Opened from a Details runtime row: focus that runtime once its row loads.
  useEffect(() => {
    const at = focusRequest && editorRows ? editorRows.findIndex(row => row.runtime === focusRequest.runtime) : -1;
    if (at < 0) return;
    setFocus(at);
    if (focusRequest?.unassign) setDraft({ [editorRows![at].key]: { mode: "disabled" } });
  }, [Boolean(status)]);
  const reads = useRef(0); // Only the latest read may show its result.
  const load = async (): Promise<ManagedCredentialStatus | undefined> => {
    if (!target.credentials || unreadable) { setLoading(false); return; }
    const read = ++reads.current, current = () => alive.current && read === reads.current;
    setLoading(true);
    try { const value = await target.credentials.status(); if (current()) { setStatus(value); setError(undefined); setSelected(old => Math.min(old, value.entries.length)); } return value; }
    catch (cause) { if (current()) setError(failure(cause)); }
    finally { if (current()) setLoading(false); }
  };
  const refresh = () => { if (unreadable) browser.retryNow(); else void load(); };
  // Reads on open and once per new connection; otherwise only after a change or f. The delay draws "Loading status…" first: on Windows the access checks block the screen.
  useEffect(() => { if (!connected && reads.current) return; const timer = setTimeout(() => void load(), 50); return () => clearTimeout(timer); }, [connected, unreadable]);
  // The status describes the registrations it read, so a replaced one needs a new read.
  const known = useRef(new Map<string, string | undefined>());
  useEffect(() => {
    const changed = observation.profiles.some(p => known.current.has(p.profile) && known.current.get(p.profile) !== p.identity);
    known.current = new Map(observation.profiles.map(p => [p.profile, p.identity]));
    if (changed && connected && reads.current) void load();
  }, [observation.profiles.map(p => `${p.profile}:${p.identity}`).join()]);
  // Unlocks at once, so a sidebar click continuing after close can navigate.
  const close = () => { setDraft({}); setFocus(0); setOpen(undefined); setMessage(undefined); if (project) browser.showCredentials(false); else { setEditing(undefined); browser.editCredentials(false); } };
  useLeave(leave, editorRows && !popup && !adding && !busy ? then => { if (dirty) setPopup({ kind: "leave", then }); else { close(); then(); } } : undefined);
  const save = async (then?: () => void) => {
    const changes = draftMutations(editorRows ?? [], draft);
    if (busy || block) return; // The draft stays; the notice below says what it waits for.
    if (!changes.length) { setMessage(note("warn", "No changes to save.")); return; }
    setBusy(true); setMessage(note("busy", `Saving ${changes.length} assignment change${changes.length === 1 ? "" : "s"}…`));
    let done = 0;
    try {
      for (const { request } of changes) { await browser.mutateCredentials(request); done++; }
      const restored = changes.find(change => change.request.binding.mode === "native")?.row;
      // A shared account's native login is its own, so it only needs a reload. Spec: docs/specs/cli-shared-environments.md#credentials
      const native = shared ? undefined : restored?.runtime;
      const login = native && LOGIN_ACTIONS[native];
      // A project editor hands over to that runtime's login confirmation.
      if (project && login && !browser.unavailable(login)) { browser.showCredentials(false); browser.beginAction(login); return; }
      if (alive.current) {
        setDraft({});
        if (!native) { setPopup({ kind: "reload", projects: rowProjects(changes.map(change => change.row)), saved: done, then }); then = undefined; }
        else setMessage(note("ok", `Saved ${done} change${done === 1 ? "" : "s"}. Rows show service-reported delivery; pending rows apply after [u] Reload project. Running agents were not restarted.`,
          !login ? `Native login: run convoy project login ${restored!.profile} --runtime ${native} in a terminal.`
            : "Native login: select the project, then choose [i] Log in to Codex, [o] Log in to Claude Code or [y] Log in to Antigravity from its Actions."));
      }
    } catch (cause) {
      const row = changes[done].row;
      if (alive.current) setMessage(note("error", `Saved ${done} of ${changes.length}. ${row.profile} (${MANAGED_RUNTIME_LABELS[row.runtime]}): ${failure(cause)}`, "Unsaved rows stay in the draft. Fix the cause, then Save changes again."));
      then = undefined;
    }
    await load();
    if (alive.current) { setBusy(false); then?.(); }
  };
  const operate = async (request: CredentialMutation, done: string) => {
    setPopup(undefined); setBusy(true); setMessage(note("busy", `Working: ${request.action} ${"name" in request ? request.name : ""}…`));
    try { await browser.mutateCredentials(request); if (alive.current) setMessage(note("ok", done)); }
    catch (cause) { if (alive.current) setMessage(note("error", `Not changed: ${failure(cause)}`)); }
    await load();
    if (alive.current) setBusy(false);
  };
  // Enter on a list row: the first opens Add credential, an entry its assignment editor.
  const openRow = (at: number) => {
    if (!connected) return;
    const chosen = entries[at - 1];
    setMessage(undefined);
    if (!chosen) { setAdding(true); return; }
    setEditing(chosen.name); setDraft({}); setFocus(0);
  };
  // Add credential is a button; an entry's first click selects it, a click on the selected entry opens it.
  const clickRow = (at: number) => () => {
    if (busy) return;
    onContent();
    if (at && (at !== selected || !active)) setSelected(at); else openRow(at);
  };
  // A selected key's o, b, x and Del, typed or clicked in the hint line.
  const entryCommand = (command: "o" | "b" | "x" | "delete", chosen: Entry) => {
    if (!connected) return;
    if (command === "o") {
      if (!keyless(chosen)) setPopup({ kind: "rotate", entry: chosen });
      else if (chosen.enabled) setMessage(note("warn", `${chosen.name} stores no key, so there is nothing to rotate.`));
      else setPopup({ kind: "enable", entry: chosen });
    }
    if (command === "b") { if (rollbackRevision(chosen)) setPopup({ kind: "rollback", entry: chosen }); else setMessage(note("warn", `${chosen.name} has no older retained revision.`)); }
    if (command === "x") { if (chosen.enabled) setPopup({ kind: "disable", entry: chosen }); else setMessage(note("warn", `${chosen.name} is already disabled. ${reEnable(chosen)}`)); }
    if (command === "delete") {
      const used = assignedRows(rows, chosen.name);
      if (used.length) setMessage(note("warn", `Unassign ${chosen.name} first: ${assignmentNames(used)}.`)); else setPopup({ kind: "remove", entry: chosen });
    }
  };
  useInput((input, key) => {
    if (popup || adding || busy || (!locked && !active)) return;
    if (open) {
      const { key: row, options, at } = open;
      if (key.escape || key.tab) { setOpen(undefined); return; }
      if (key.ctrl || key.meta || small) return;
      if (key.upArrow || input === "k") setOpen({ ...open, at: Math.max(0, at - 1) });
      if (key.downArrow || input === "j") setOpen({ ...open, at: Math.min(options.length - 1, at + 1) });
      if (key.return) { setDraft(old => ({ ...old, [row]: options[at] })); setOpen(undefined); }
      return;
    }
    if (editorRows && key.escape) { if (dirty) setPopup({ kind: "leave" }); else close(); return; }
    if (key.ctrl || key.meta) return;
    if (input === "f") { refresh(); return; }
    if (small) return;
    if (input === "u") {
      const chosen = entries[selected - 1];
      const profiles = pendingProfiles(editorRows ?? (chosen ? assignedRows(rows, chosen.name) : rows));
      if (dirty) setMessage(note("warn", "Save or discard the draft before [u] Reload project."));
      else if (profiles.length) setPopup({ kind: "reload", projects: profiles });
      else setMessage(note("warn", `No project ${editorRows || !chosen ? "here" : `using ${chosen.name}`} has pending credential changes.`));
      return;
    }
    if (editorRows) {
      const count = editorRows.length + 2;
      if (key.tab || key.upArrow || key.downArrow || input === "j" || input === "k") { setFocus(old => (old + (key.upArrow || input === "k" || key.shift ? count - 1 : 1)) % count); return; }
      if (focus >= editorRows.length) {
        if (key.leftArrow || key.rightArrow) setFocus(editorRows.length + (key.rightArrow ? 1 : 0));
        else if (key.return && focus === editorRows.length) void save();
        else if (key.return) close();
        return;
      }
      if (input !== " " && !key.return) return;
      const row = editorRows[focus];
      const options = choices(row, entries, entry);
      const index = options.findIndex(option => sameBinding(option, draft[row.key] ?? row.saved));
      if (project) { setOpen({ key: row.key, options, at: Math.max(0, index) }); return; }
      if (options.length === 1) { setMessage(note("warn", `${entry!.name} is disabled and cannot gain assignments. ${reEnable(entry!, true)}`)); return; }
      setDraft(old => ({ ...old, [row.key]: options[(index + 1) % options.length] }));
      return;
    }
    if (!status) return;
    if (key.upArrow || input === "k") { setSelected(old => Math.max(0, old - 1)); return; }
    if (key.downArrow || input === "j") { setSelected(old => Math.min(entries.length, old + 1)); return; }
    const chosen = entries[selected - 1];
    if (input === "n") { openRow(0); return; }
    if (key.return) { openRow(selected); return; }
    if (chosen && (input === "o" || input === "b" || input === "x")) entryCommand(input, chosen);
    if (chosen && (key.delete || key.backspace)) entryCommand("delete", chosen);
  });
  if (!target.credentials) return <>{[
    "Runtime credentials are unavailable for this environment.",
    "Managed runtime credentials live in a shared environment, a managed Docker target or a Linux project VM run as its control account.",
    "Provider keys of ordinary profiles on this machine stay in convoy keys and the desktop settings. This TUI does not change them.",
  ].flatMap(line => wrapLines(line, width)).map((line, i) => <Text key={i} color={i ? palette.muted : palette.text}>{line}</Text>)}</>;
  if (adding) return <AddCredential browser={browser} target={target} entries={entries} leave={leave} width={width} height={height}
    onClose={(name, done) => { setAdding(false); browser.editCredentials(false); if (done) { setMessage(note("ok", done)); void load().then(value => { const index = value?.entries.findIndex(item => item.name === name) ?? -1; if (alive.current && index >= 0) setSelected(index + 1); }); } }} />;
  if (popup?.kind === "reload") {
    const names = popup.projects.map(p => p.profile).join(", "), many = popup.projects.length > 1;
    const runs = popup.projects.reduce((sum, { profile }) => sum + (state.observations[state.scope.connection].profiles.find(value => value.profile === profile)?.activeRuns ?? 0), 0);
    const close = () => { setPopup(undefined); popup.then?.(); };
    const reload = async () => {
      close(); setBusy(true); setMessage(note("busy", `Reloading ${names}…`));
      try { const issues = unreloaded(await browser.reloadProjects(popup.projects)); if (alive.current) setMessage(issues.length ? note("warn", ...issues) : note("ok", `Reload requested for ${names}. Rows show applied once ${many ? "each project reconnects" : "it reconnects"}; f refreshes.`)); }
      catch (cause) { if (alive.current) setMessage(note("error", `Not reloaded: ${failure(cause)}`)); }
      await load();
      if (alive.current) setBusy(false);
    };
    return <Dialog width={width} height={height} onCancel={close} buttons={[{ label: "Close", activate: close }, { label: many ? `Reload ${popup.projects.length} projects` : "Reload project", activate: () => void reload() }]} lines={[
      popup.saved ? `Saved ${popup.saved} change${popup.saved === 1 ? "" : "s"} for ${names}.` : `Reload ${names}?`,
      "Running agents keep the previous credentials until their project reloads.",
      `Reload stops active work in ${names} (${runs} observed active runs) and reconnects with the saved credentials. Other projects stay connected.`]} />;
  }
  if (popup?.kind === "leave") return <Dialog width={width} height={height} lines={["Save assignment changes?", `${project ?? entry?.name} has unsaved assignment changes.`]} onCancel={() => setPopup(undefined)}
    buttons={[{ label: "Keep editing", activate: () => setPopup(undefined) }, { label: "Discard and continue", activate: () => { setPopup(undefined); close(); popup.then?.(); } },
      { label: "Save and continue", activate: () => { setPopup(undefined); void save(() => { close(); popup.then?.(); }); } }]} />;
  if (popup) {
    const used = assignedRows(rows, popup.entry.name), affected = assignmentNames(used);
    // A result names the reload it needs, or says nothing is assigned.
    const then = (text: string) => used.length ? ` ${text}: ${affected}.` : " No project is assigned.";
    const assigned = (...lines: string[]) => used.length ? [`Affected assignments: ${affected}.`, ...lines] : ["No project is assigned."];
    const heading = `${target.name} / ${popup.entry.name} · ${providerLabel(popup.entry)}`;
    const cancel = () => setPopup(undefined);
    if (popup.kind === "rotate") return <SecretDialog width={width} height={height} onCancel={cancel} label={`Rotate ${popup.entry.name}`}
      lines={[heading, `Stores a new revision after revision ${popup.entry.revision}${popup.entry.enabled ? "" : " and re-enables this entry"}.`, ...assigned("They receive the new key after [u] Reload project; running agents keep the current key until then."), "Earlier revisions stay available for roll back."]}
      onSubmit={secret => void operate({ action: "rotate", name: popup.entry.name, secret }, `Rotated ${popup.entry.name}.${then("Assigned projects receive the new revision after [u] Reload project")}`)} />;
    const { name } = popup.entry, revision = rollbackRevision(popup.entry);
    const until = keyless(popup.entry) ? "you press o to enable it" : "you rotate the key";
    const confirm = ({
      enable: { lines: [`Enables ${name} again. It stores no key; assigned projects use the role attached to this machine.`, ...assigned("They use it after [u] Reload project.")],
        label: `Enable ${name}`, request: { action: "rotate", name }, done: `${name} enabled.${then("Assigned projects use it after [u] Reload project")}` },
      rollback: { lines: [`Select retained revision ${revision} instead of revision ${popup.entry.revision}. Enabled state is unchanged.`, ...assigned("They use it after [u] Reload project.")],
        label: `Roll back to revision ${revision}`, request: { action: "rollback", name, revision: revision! }, done: `${name} selects revision ${revision}.${then("Assigned projects use it after [u] Reload project")}` },
      disable: { lines: [keyless(popup.entry) ? "Prevents future grants of this entry. Runs that already hold role credentials keep them until they expire." : "Prevents future grants of this key. Keys already delivered are not revoked at the provider.", ...assigned(`After reload their runtime is disabled until ${until} or assign another credential.`)],
        label: `Disable ${name}`, request: { action: "disable", name }, done: `${name} disabled.${then(`After [u] Reload project these runtimes are disabled until ${until} or assign another credential`)}` },
      remove: { lines: [`Delete ${name}?`, "Deletes every stored revision from this environment; this cannot be undone. Keys already delivered are not revoked at the provider."],
        label: `Delete ${name}`, request: { action: "remove", name }, done: `Deleted ${name}.` },
    } satisfies Record<string, { lines: string[]; label: string; request: CredentialMutation; done: string }>)[popup.kind];
    return <Dialog width={width} height={height} onCancel={cancel} lines={[heading, ...confirm.lines]}
      buttons={[{ label: "Cancel", activate: cancel }, { label: confirm.label, activate: () => void operate(confirm.request, confirm.done) }]} />;
  }
  // After the forms, which keep their input through resize and show their own notice.
  if (small) return <Text color={palette.text}>Resize to 45×12 to manage credentials.{dirty ? " Draft retained." : ""}</Text>;
  // Errors first, then the last result; each line keeps its tone's marker and color.
  const notices = [
    // The view's own banner already gives a connection's reason.
    ...(error || unreadable && !status ? [unreadable || !connected && state.error?.includes(error!.replace(/\.$/, "")) ? note("warn", `Credentials can't be read until ${target.name} connects.`)
      : note("error", `Cannot read credential status: ${error} Press f to retry.`)] : []),
    ...(status && !status.compatible ? [note("error", outdatedCredentials(target, shared ? "shared" : undefined))] : []),
    ...(editorRows && block ? [note("warn", block)] : []),
    ...(status?.configurationError ? [note("error", "Service configuration error: running workers kept their previous credentials.")] : []),
    ...(message ? [message] : []),
  ].flatMap(({ tone, lines }) => lines.flatMap((line, i) => wrapLines(plain(line), width - MARK[tone].length)
    .map((text, j) => ({ text: (i || j ? " ".repeat(MARK[tone].length) : MARK[tone]) + text, color: palette[TONE[tone]], bold: tone === "error" }))));
  const noticeBlock = notices.length > 0 && <Box flexDirection="column" marginTop={1}>{notices.map((line, i) => <Text key={i} bold={line.bold} color={line.color}>{line.text}</Text>)}</Box>;
  const hints = (text: string) => <Text wrap="truncate" color={palette.muted}>{text}</Text>;
  const fill = (on: boolean) => on ? { backgroundColor: active || locked ? palette.selected : palette.idle, color: active || locked ? palette.selectedText : palette.idleText } : {};
  if (editorRows) {
    const heading = project ? `Credentials · ${plain(project)}` : `Assign ${plain(entry!.name)}${entry!.enabled ? "" : " · disabled"} · ${keyless(entry!) ? `instance role · ${plain(providerLabel(entry!))}` : `${plain(providerLabel(entry!))} · revision ${entry!.revision}`}`;
    const capacity = Math.max(1, height - 5 - wrapLines(heading, width).length - (notices.length && notices.length + 1));
    const start = Math.max(0, Math.min(focus, editorRows.length - 1) - capacity + 1);
    const title = <Text bold color={palette.text}>{heading}</Text>;
    const row = editorRows.find(row => row.key === open?.key);
    if (open && row) {
      const { options, at } = open, first = Math.max(0, at - capacity + 1);
      return <>
        {title}
        {hints("↑/↓ select · Enter choose · Esc cancel")}
        <Text bold color={palette.text}>{MANAGED_RUNTIME_LABELS[row.runtime]} credential</Text>
        {options.slice(first, first + capacity).map((option, i) => <Text key={i} wrap="truncate" color={first + i === at ? palette.accent : palette.text}>{first + i === at ? "> " : "  "}{plain(bindingLabel(option, entries, mode))}</Text>)}
      </>;
    }
    return <>
      {title}
      {hints(project ? "Enter/Space choose · Tab/↑/↓ focus · Esc back" : "Space toggle · Tab/↑/↓ focus · Enter activate · Esc back")}
      <Box flexDirection="column" marginTop={1}>
      {!editorRows.length && <Text color={palette.muted}>{loading ? "Loading…" : "No registered projects observed. Connect, or add a project first."}</Text>}
      {editorRows.slice(start, start + capacity).map((row, i) => {
        const value = draft[row.key] ?? row.saved;
        const { color, ...rowFill } = fill(start + i === focus);
        const label = project ? `${MANAGED_RUNTIME_LABELS[row.runtime].padEnd(12)} [ ${bindingLabel(value, entries, mode)} ▾ ]` : `[${sameBinding(value, { mode: "managed", name: entry!.name }) ? "x" : " "}] ${plain(row.profile)} · ${MANAGED_RUNTIME_LABELS[row.runtime]}`;
        return <Box key={row.key} {...rowFill}><Text wrap="truncate" color={color ?? palette.text}>{start + i === focus ? ">" : " "} {label}  <Text color={color ?? palette.muted}>{plain(draftNote(row, value))}</Text></Text></Box>;
      })}
      </Box>
      <Box gap={2} marginTop={1}>{(["Save changes", dirty ? "Discard" : "Back"] as const).map((label, i) => <Clickable key={i} onClick={() => { if (busy) return; setFocus(editorRows.length + i); if (i) close(); else void save(); }}>
        <Text bold {...(focus === editorRows.length + i ? fill(true) : { color: dirty ? palette.accent : palette.muted })}>[ {label} ]</Text>
      </Clickable>)}</Box>
      {noticeBlock}
    </>;
  }
  const chosen = entries[selected - 1];
  const assigned = chosen ? assignedRows(rows, chosen.name) : [];
  const details = chosen ? assigned.length ? assigned.map(row => `  ${row.profile} (${MANAGED_RUNTIME_LABELS[row.runtime]}): ${delivery(row)}`) : [`  No assignments.${block ? "" : " Enter to assign projects."}`] : [];
  const commands = (chosen ? ([["[Enter]", "Assign projects", () => openRow(selected)],
    // A keyless entry has nothing to rotate or roll back; o only re-enables it, and its keys still answer with a note.
    ...(!keyless(chosen) ? [["[o]", "Rotate", () => entryCommand("o", chosen)], ["[b]", "Roll back", () => entryCommand("b", chosen)]] : !chosen.enabled ? [["[o]", "Enable", () => entryCommand("o", chosen)]] : []),
    ...(chosen.enabled ? [["[x]", "Disable", () => entryCommand("x", chosen)]] : []), ["[Del]", "Delete", () => entryCommand("delete", chosen)], ["[n]", "Add", () => openRow(0)], ["[f]", "Refresh", () => void load()]] as [string, string, () => void][])
    : [["[Enter/n]", "Add credential", () => openRow(0)], ["[f]", "Refresh", () => void load()]] as const);
  const commandLines = wrapLines(commands.map(([hint, label]) => `${hint} ${label}`.replaceAll(" ", "\u00a0")).join("\u00a0 "), width).length;
  // Header, notices, keys, assignments and key hints are separated by one blank line each.
  const fixed = 4 + commandLines + (chosen ? 2 + Math.min(details.length, 4) : status && !entries.length ? 1 : 0);
  const capacity = Math.max(1, height - fixed - (notices.length && notices.length + 1));
  const start = Math.max(0, selected - capacity + 1);
  return <>
    <Text bold color={palette.text}>Runtime credentials</Text>
    {hints(loading ? "Loading status…" : "Managed credentials. Stored keys are never shown.")}
    {noticeBlock}
    <Box flexDirection="column" marginTop={1}>
      {(status ? [`+ Add credential${connected ? "" : " · unavailable"}`, ...entries.map(value => entryLine(value, assignedRows(rows, value.name).length, width - 2))] : []).slice(start, start + capacity).map((line, i) => {
        const { color, ...rowFill } = fill(start + i === selected);
        return <Clickable key={i} onClick={clickRow(start + i)} {...rowFill}><Text wrap="truncate" color={color ?? (start + i ? palette.text : connected ? palette.accent : palette.muted)}>{start + i === selected ? "›" : " "} {plain(line)}</Text></Clickable>;
      })}
      {status && !entries.length && <Text color={palette.muted}>No managed credentials yet.{shared ? " Projects use this account's own runtime logins." : mode === "isolated" ? " Native login stays in each project's private shell." : ""}</Text>}
    </Box>
    {chosen && <Box flexDirection="column" marginTop={1}>
      <Text bold wrap="truncate" color={palette.text}>Assignments · {plain(chosen.name)}</Text>
      {details.slice(0, 4).map((line, i) => <Text key={i} wrap="truncate" color={palette.text}>{plain(line)}</Text>)}
    </Box>}
    {/* A change needs the service, so without one no form opens for input it would refuse. */}
    {status && !connected && <Box flexDirection="column" marginTop={1}>
      <Text color={palette.warning}>{plain(block)}</Text>
      <Clickable onClick={() => { if (busy) return; onContent(); refresh(); }}>{hints(unreadable ? "[f] Retry" : "[f] Refresh")}</Clickable>
    </Box>}
    {status && connected && <Box marginTop={1} columnGap={2} flexWrap="wrap">{commands.map(([hint, label, run]) => <Clickable key={hint} flexShrink={0} onClick={() => { if (busy) return; onContent(); run(); }}>{hints(`${hint} ${label}`)}</Clickable>)}</Box>}
  </>;
}

function SecretDialog({ lines, label, width, height, onCancel, onSubmit }: { lines: string[]; label: string; width: number; height: number; onCancel(): void; onSubmit(secret: string): void }) {
  const [secret, setSecret] = useState("");
  const [error, setError] = useState<string>();
  const submit = () => { const parsed = secretSchema.safeParse(secret); if (parsed.success) onSubmit(parsed.data); else setError("Enter a single-line API key of at most 4096 characters."); };
  return <Dialog width={width} height={height} onCancel={onCancel} onSubmit={submit} error={error} lines={[...lines, `New API key (masked): ${masked(secret)}▏`, "Enter rotates · Tab to buttons · Esc cancels"]}
    onText={(input, key) => setSecret(old => editText(old, undefined, input, key, 4096)?.value ?? old)}
    buttons={[{ label: "Cancel", activate: onCancel }, { label, activate: submit }]} />;
}

const providers = [
  { label: "OpenAI API", provider: "openai", runtimes: "Codex" },
  { label: "AWS Bedrock (Mantle)", provider: "mantle", runtimes: "Codex and Claude Code" }, { label: "AWS Bedrock", provider: "bedrock", runtimes: "Codex and Claude Code" },
  { label: "Anthropic API", provider: "anthropic", runtimes: "Claude Code" },
  { label: "Cursor account", provider: "cursor", runtimes: "Cursor" },
  { label: "Gemini API", provider: "gemini", runtimes: "Antigravity" },
] as const;
function AddCredential({ browser, target, entries, leave, width, height, onClose }: {
  browser: Browser; target: Connection; entries: Entry[]; leave: LeaveRef; width: number; height: number; onClose(name?: string, done?: string): void;
}) {
  // The cursor lives with the text, so keys that share one stdin chunk each see the last edit.
  const [form, setForm] = useState({ name: "", region: "", secret: "", cursor: undefined as number | undefined });
  const [provider, setProvider] = useState(0);
  const [role, setRole] = useState(false); // Authentication: Instance role instead of API key.
  const [index, setIndex] = useState(0);
  const [step, setStep] = useState<"form" | "review" | "busy">("form");
  const [error, setError] = useState<string>();
  const [discard, setDiscard] = useState(false);
  const leaving = useRef<() => void>(undefined); // The sidebar click to run after Discard.
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const choice = providers[provider].provider;
  const entryProvider = entryProviderSchema.safeParse(choice).data;
  const aws = choice === "mantle" || choice === "bedrock" ? choice : undefined;
  const iam = Boolean(aws && role);
  const fields = !aws ? ["name", "provider", "secret"] as const : iam ? ["name", "provider", "auth", "region"] as const : ["name", "provider", "auth", "region", "secret"] as const;
  const labels = { name: "Name", provider: "Provider", auth: "Authentication", region: "AWS Region (default us-east-1)", secret: "API key (masked)" };
  // A Docker environment's firewall blocks the instance metadata address. Spec: docs/specs/cli-tui.md#runtime-credentials-cli-01070
  const blocked = iam && target.credentials?.allowDomain ? "Not available in a Docker environment: its firewall blocks the instance metadata address. Choose API key." : undefined;
  const region = form.region || "us-east-1";
  const request = (): CredentialMutation | string => {
    if (!keyNameSchema.safeParse(form.name).success) return "Name uses letters, digits, - and _, up to 80 characters.";
    const existing = entries.find(entry => entry.name === form.name);
    if (existing) return keyless(existing) ? `${form.name} already exists and uses the instance role. Choose another name, or select it to assign projects.` : `${form.name} already exists. Rotate it instead.`;
    if (aws && !awsRegionSchema.safeParse(region).success) return "Region must look like us-east-1.";
    if (blocked) return blocked;
    if (iam) return { action: "add", name: form.name, aws: { provider: aws!, region, auth: "iam" } };
    const secret = secretSchema.safeParse(form.secret);
    if (!secret.success) return "Enter a single-line API key of at most 4096 characters.";
    return { action: "add", name: form.name, secret: secret.data, ...(aws ? { aws: { provider: aws, region } } : {}), ...(entryProvider ? { provider: entryProvider } : {}) };
  };
  const close = (then?: () => void) => { leaving.current = then; if (form.name || form.region || form.secret) setDiscard(true); else { onClose(); then?.(); } };
  useLeave(leave, step !== "busy" && !discard ? close : undefined);
  const submit = async () => {
    const value = request();
    if (typeof value === "string") { setError(value); setStep("form"); return; }
    setStep("busy");
    try { await browser.mutateCredentials(value); onClose(form.name, `Added ${form.name}. It has no assignments yet; select it and press Enter to assign projects.`); }
    catch (cause) { if (alive.current) { setError(`Not added: ${failure(cause)}`); setStep("review"); } }
  };
  // Enter on Cancel or Review; a click on either lands here too.
  const press = (at: number) => {
    if (at === fields.length) close();
    else if (at === fields.length + 1) { const value = request(); if (typeof value === "string") setError(value); else { setError(undefined); setStep("review"); } }
  };
  const count = fields.length + 2;
  const minHeight = fields.length * 2 + 7;
  const small = width < 45 || height < minHeight;
  useInput((input, key) => {
    if (discard || step !== "form") return;
    if (key.escape) { close(); return; }
    if (key.ctrl || key.meta || small) return;
    const field = fields[index];
    const choose = key.leftArrow || key.rightArrow || input === " ";
    if (field === "provider" && choose) { setProvider(old => (old + (key.leftArrow ? providers.length - 1 : 1)) % providers.length); setError(undefined); return; }
    // A two-choice radio: ← API key, → Instance role, Space toggles.
    if (field === "auth" && choose) { setRole(old => key.leftArrow ? false : key.rightArrow ? true : !old); setError(undefined); return; }
    if (index >= fields.length && (key.leftArrow || key.rightArrow)) { setIndex(fields.length + (key.rightArrow ? 1 : 0)); return; }
    if (key.tab || key.upArrow || key.downArrow) { setIndex(old => (old + (key.upArrow || key.shift ? count - 1 : 1)) % count); setForm(old => ({ ...old, cursor: undefined })); return; }
    if (key.return) { press(index); return; }
    if (!field || field === "provider" || field === "auth") return;
    setForm(old => { const edit = editText(old[field], field === "secret" ? undefined : old.cursor, input, key, field === "secret" ? 4096 : 80); return edit ? { ...old, [field]: edit.value, cursor: edit.cursor } : old; });
  });
  if (discard) return <Dialog width={width} height={height} lines={["Discard credential draft?", "The entered name and key are cleared."]} onCancel={() => setDiscard(false)}
    buttons={[{ label: "Keep editing", activate: () => setDiscard(false) }, { label: "Discard", activate: () => { onClose(); leaving.current?.(); } }]} />;
  if (step !== "form") {
    const host = aws && codexAwsHost({ provider: aws, region });
    return <Dialog inline key={step} error={step === "review" ? error : undefined} width={width} height={height} onCancel={() => step === "review" && setStep("form")} buttons={step === "busy" ? [] : [{ label: "Back", activate: () => setStep("form") }, { label: "Add credential", activate: () => void submit() }]} lines={step === "busy" ? [`Adding ${form.name} to ${target.name}…`, ...(host && target.credentials?.allowDomain ? [`Allowing ${host} first.`] : [])] : [
      `Add credential to ${target.name}`, `Name: ${form.name}`, `Provider: ${providers[provider].label}${aws ? ` · Region ${region}` : ""}${choice === "cursor" ? " · billed to its Cursor account" : iam ? " · instance role" : " · API key"}`,
      `Runtimes: ${providers[provider].runtimes} · Key: ${iam ? "none stored" : "entered, hidden"}`,
      ...(iam ? ["Every assigned project uses the role attached to this machine."] : []),
      ...(host ? [target.credentials?.allowDomain ? `Allows ${host} in this environment's firewall first.` : `If outbound access is restricted, allow ${host} on this host.`] : []),
      "No project uses it until you assign it.",
    ]} />;
  }
  if (small) return <Text color={palette.text}>Resize to 45×{minHeight}. Esc cancels.</Text>;
  // Every choice when they fit, else only the selected one, so none is cut off unseen.
  const choiceRow = providers.map((value, at) => `${at === provider ? "(●)" : "( )"} ${value.label}`).join("  ");
  const providerRow = choiceRow.length + 2 <= width ? choiceRow : `◂ (●) ${providers[provider].label} ▸  ${provider + 1} of ${providers.length}`;
  return <Box flexDirection="column" width={width} height={height}>
    <Box marginBottom={1}><Text bold color={palette.text}>Add credential · {plain(target.name)}</Text></Box>
    {fields.map((field, i) => {
      const value = field === "secret" ? masked(form.secret) : field === "provider" || field === "auth" ? "" : plain(form[field]);
      return <Box key={field} flexDirection="column">
        <Text color={index === i ? palette.accent : palette.text}>{labels[field]}</Text>
        <Text wrap="truncate" color={palette.text}>{index === i ? ">" : " "} {field === "provider" ? providerRow : field === "auth" ? `${iam ? "( )" : "(●)"} API key  ${iam ? "(●)" : "( )"} Instance role`
          : <Text backgroundColor={index === i ? palette.idle : palette.surface}>[ {index === i ? <Caret value={value} cursor={field === "secret" ? undefined : form.cursor} width={width - 8} /> : value || " "} ]</Text>}</Text>
        {field === "auth" && blocked && <Box paddingLeft={2}><Text bold color={palette.danger}>✗ {blocked}</Text></Box>}
      </Box>;
    })}
    <Box gap={2} marginTop={1}>{(["Cancel", "Review"] as const).map((label, i) => <Clickable key={label} onClick={() => { setIndex(fields.length + i); press(fields.length + i); }}>
      <Text bold color={i && blocked ? palette.muted : index === fields.length + i ? palette.selectedText : palette.accent} backgroundColor={index === fields.length + i ? (i && blocked ? palette.idle : palette.selected) : undefined}>{index === fields.length + i ? ">" : " "} [ {label} ]</Text>
    </Clickable>)}</Box>
    {error && error !== blocked && <Box marginTop={1}><Text bold color={palette.danger}>✗ {error}</Text></Box>}
    <Text color={palette.muted}>Tab/↑/↓ focus · ←/→ choose · Enter activate · Esc close</Text>
  </Box>;
}
