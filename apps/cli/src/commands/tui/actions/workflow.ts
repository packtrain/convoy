import { REGISTRATION_CHANGED, ServiceRejectedError, ServiceReplyLostError } from "../../service/errors.js";
import type { ServiceClient } from "../../service/client.js";
import { serviceInspectionSchema, type LogEntry, type ServiceInspection, type ServiceResponse } from "../../service/validators.js";
import { observedMode, unreached, type Connection } from "../resolution.js";
import type { BrowseState, Row } from "../validators.js";
import { loginRuntime, type Action, type ActionState } from "./validators.js";
import { loginRuntimeLabels, type LoginRuntime } from "../../project/validators.js";
import { checkLines } from "../../project/formatters.js";

const failureText = (error: unknown) => `${error instanceof ServiceReplyLostError ? "Outcome unknown. Inspect status before retrying. " : ""}${error instanceof Error ? error.message : "Operation failed."}`;
const PROJECT = ["pause", "reload", "shell", "login-codex", "login-claude-code", "login-antigravity", "remove", "concurrency"];

interface Host {
  targets: Connection[];
  state(): BrowseState;
  client(): ServiceClient | undefined;
  generation(): number;
  revision(): number;
  disposed(): boolean;
  set(patch: Partial<BrowseState>): void;
  event(event: ServiceResponse): void;
  connect(): Promise<void>;
  reconcileSelection(): void;
  inspected(inspection: ServiceInspection): void;
  shell(operation: (signal: AbortSignal) => Promise<void>): Promise<void>;
}

// Pending/busy locks navigation. Revision/disposal invalidate results; reconnects invalidate confirmations.
export class ActionWorkflow {
  private actionClient?: ServiceClient;
  /** A start in progress; resolves to its warning or failure. Kept through a detach, for the shell to print. */
  starting?: Promise<string>;
  constructor(private host: Host) {}
  get locked() { return Boolean(this.host.state().action?.pending || this.host.state().action?.busy); }
  dispose() { this.actionClient = undefined; }
  unavailable(kind: Action, row?: Row): string | undefined {
    const state = this.host.state();
    const target = this.host.targets[state.scope.connection];
    const client = this.host.client();
    const live = client && !client.isClosed && state.observations[state.scope.connection].health === "connected";
    if (kind === "update") return target.update ? undefined : "Only available on Local.";
    const observation = state.observations[state.scope.connection], shared = observedMode(target, observation) === "shared";
    // These open their own SSH command, which fails the same way the connection does.
    if (["start", "logs", "check"].includes(kind) && !live && unreached(target, observation)) return observation.failure ? `${target.name} isn't connected. Fix the connection first.` : `${target.name} isn't connected yet.`;
    if (kind === "start" && (observation.health === "connected" || (client && !client.isClosed))) return "Service already running.";
    if (kind === "start" && observation.health === "incompatible") return "The running service is incompatible. Stop it with its own CLI, then press f.";
    if (kind === "start") return target.start ? undefined : target.startUnavailable ?? "Start is unavailable on this transport.";
    if (kind === "enroll") return target.enroll ? undefined : "Enroll runs on this machine or a managed Docker target.";
    if (kind === "unenroll") {
      if (!target.unenroll) return "Unenroll runs on this machine or a managed Docker target.";
      return state.observations[state.scope.connection].snapshot?.enrollments?.length ? undefined : "Not enrolled on any backend.";
    }
    if (kind === "logs") return live || target.savedLogs ? undefined : "Saved logs are unavailable on this transport.";
    // Read-only and service-independent: it diagnoses a project whose service is down too.
    if (kind === "check") {
      if (state.scope.details || !state.scope.profile) return "Select one registered project first.";
      return target.check ? undefined : "Project check needs a shared environment, a configured Linux project environment, a managed Docker target or an SSH remote.";
    }
    if (!live && observation.failure === "stopped") return "The service isn't running.";
    if (!live) return "Service disconnected. Reconnect before using this control.";
    const login = loginRuntime(kind), observed = state.observations[state.scope.connection].profiles;
    // A shared environment's login is its own: Details runs it once, then reloads every project. Spec: docs/specs/cli-tui.md#runtimes-in-details-cli-01690-os-2502
    if (login && shared) {
      if (!state.scope.details) return "Sign in from environment Details. A login on a shared environment applies to every project.";
      if (!observed.length) return "Add a project first. Sign in runs through this environment's service.";
      if (!client?.hello?.capabilities?.includes("host-cli-v1")) return "Update the service for project maintenance.";
      if (!target.shell) return "Sign in needs a shared environment this TUI can open a terminal in.";
      if (observed.some(p => p.runtimes) && !observed.some(p => p.runtimes?.includes(login))) return `${loginRuntimeLabels[login]} was not detected in this environment. Install it for this account, then reload the projects.`;
      return;
    }
    if (PROJECT.includes(kind)) {
      if (state.scope.details || !state.scope.profile) return "Select one registered project first.";
      const project = state.observations[state.scope.connection].profiles.find(p => p.profile === state.scope.profile);
      if (!project) return "Project is no longer registered. Select another project.";
      if (!client?.hello?.capabilities?.includes("host-cli-v1")) return "Update the service for project maintenance.";
      if (kind === "concurrency" && !client.hello.capabilities.includes("project-configure-v1")) return "Update the service to change concurrency.";
      if ((kind === "shell" || loginRuntime(kind)) && !target.shell) return "A project shell requires a configured Linux project environment or managed Docker target.";
      if (login && project.runtimes && !project.runtimes.includes(login)) {
        return `${loginRuntimeLabels[login]} was not detected on this target when ${project.profile} last started. Install it ${shared ? "for this account" : "root-owned, for example under /usr/local/bin"}, then [u] Reload project.`;
      }
    }
    if (kind === "cancel") {
      if (this.host.state().stale) return "Run selection is stale. Return to Runs and refresh.";
      if (!row?.run?.runId || row.run.status !== "streaming") return "Select an active execution in Runs history first.";
      if (!this.host.state().rows.some(value => value.profile === row.profile && value.run?.messageId === row.run?.messageId && value.run?.runId === row.run?.runId)) return "Selected execution is no longer on this page.";
    }
  }
  beginAction(kind: Action, row?: Row) {
    if (this.locked) return;
    const reason = this.unavailable(kind, row);
    if (reason) { this.host.set({ action: { kind, message: reason } }); return; }
    this.actionClient = this.host.client();
    const state = this.host.state();
    if (kind === "update") {
      const target = this.host.targets[state.scope.connection];
      this.host.set({ action: { kind, busy: true } });
      void target.latest!().then(release => this.host.set({ action: { kind, release, pending: true } }),
        () => this.host.set({ action: { kind, message: "Cannot read the latest release from npm. Check your connection and retry." } }));
      return;
    }
    // A shared shell interrupts nothing, so it needs no pause or confirmation. Spec: docs/specs/cli-shared-environments.md#runtimes-and-logins
    const terminal = kind === "shell" || Boolean(loginRuntime(kind)), shared = terminal && observedMode(this.host.targets[state.scope.connection], state.observations[state.scope.connection]) === "shared";
    // A shared Sign in runs its terminal through any registered project, then reloads them all, so it confirms.
    const environment = shared && Boolean(loginRuntime(kind)), profiles = state.observations[state.scope.connection].profiles;
    const project = environment ? profiles[0] : profiles.find(p => p.profile === state.scope.profile);
    this.host.set({ action: { kind, row, profile: environment ? project?.profile : state.scope.profile, identity: project?.identity, environment: environment || undefined, projects: environment ? profiles.map(({ profile, identity }) => ({ profile, identity })) : undefined,
      pauseBeforeShell: terminal && !shared && !project?.paused, pending: environment || (!shared && !["status", "logs", "check", "enroll"].includes(kind)) } });
    if (!this.host.state().action?.pending) void this.executeAction();
  }
  dismissAction() {
    if (this.host.state().action?.busy) return;
    this.actionClient = undefined;
    this.host.set({ action: undefined });
    this.host.reconcileSelection();
  }
  confirmAction(choice?: Pick<ActionState, "concurrency" | "interrupt" | "url">) {
    const action = this.host.state().action;
    if (!action?.pending) return;
    if (choice) this.host.set({ action: { ...action, ...choice } });
    void this.executeAction();
  }
  moreOperationalLogs() {
    const action = this.host.state().action;
    if (!this.locked && action?.kind === "logs" && action.cursor !== undefined) void this.executeAction(action.cursor);
  }
  private async executeAction(after = 0) {
    const action = this.host.state().action;
    if (!action) return;
    const kind = action.kind;
    const client = kind === "status" || kind === "logs" ? this.host.client() : this.actionClient;
    const target = this.host.targets[this.host.state().scope.connection];
    const generation = this.host.generation();
    const revision = this.host.revision();
    const reason = this.unavailable(kind, action.row);
    if (reason || (["cancel", "stop", ...PROJECT].includes(kind) && client !== this.host.client())) {
      this.host.set({ action: { ...action, pending: false, message: reason ?? "Service changed since confirmation. Inspect status and confirm again." } });
      this.host.reconcileSelection(); return;
    }
    this.host.set({ action: { ...action, pending: false, busy: true, message: undefined } });
    let sent = false, preflightCompleted = false, shellStarted = false;
    const login = loginRuntime(kind), mode = observedMode(target, this.host.state().observations[this.host.state().scope.connection]), shared = mode === "shared";
    try {
      let message: string, outcome: ActionState["outcome"];
      let entries: LogEntry[] | undefined;
      let cursor: number | undefined;
      if (PROJECT.includes(kind)) {
        const status = await client!.request({ op: "status" });
        this.host.event(status);
        preflightCompleted = true;
        const registered = (projects: { profile: string; identity?: string }[] = []) => projects.map(p => `${p.profile}\n${p.identity}`).sort().join("\n");
        if (action.projects && registered(action.projects) !== registered(status.profiles)) {
          if (this.host.disposed() || revision !== this.host.revision()) return;
          // The answer covered other projects, so ask about these.
          this.host.set({ action: undefined }); this.beginAction(kind);
          const again = this.host.state().action;
          if (again?.pending) this.host.set({ action: { ...again, changed: true } });
          return;
        }
        const project = status.profiles?.find(p => p.profile === action.profile);
        if (!project || project.identity !== action.identity) throw new Error(REGISTRATION_CHANGED);
        if (kind === "shell" || login) {
          if (!project.paused && !shared) {
            if (!action.pauseBeforeShell) throw new Error("Project resumed. Confirm pause and shell entry again.");
            const confirmed = await client!.confirmed(project);
            sent = true;
            await client!.request({ op: "reconcile", interrupt: true, pause: true, ...confirmed });
            const pausedStatus = await client!.request({ op: "status" });
            this.host.event(pausedStatus);
            const paused = pausedStatus.profiles?.find(p => p.profile === action.profile);
            if (!paused || paused.identity !== action.identity) throw new Error("Project registration changed. Shell was not opened. Inspect status.");
            if (!paused.paused) throw new Error("Project is not paused. Shell was not opened. Inspect status and retry.");
          }
          if (this.host.disposed() || revision !== this.host.revision()) return;
          if (client !== this.host.client() || client?.isClosed) throw new Error("Service changed. Shell was not opened. Inspect status and retry.");
          sent = false;
          shellStarted = true;
          await this.host.shell(signal => target.shell!(action.profile!, action.identity, signal, login));
          if (shared && login) {
            sent = true;
            // The login can take minutes; reload only the registrations that were confirmed and still stand.
            const confirmed = action.projects ?? [], { changed, pending } = await client!.reload(confirmed);
            const reloaded = confirmed.length - changed.length - pending.length;
            message = `Signed in to ${loginRuntimeLabels[login]}. Reloaded ${reloaded} project${reloaded === 1 ? "" : "s"} in ${target.name}; each reconnects with the new login.`
              + (pending.length ? ` Not confirmed, still pending: ${pending.join(", ")}. Inspect service status.` : "")
              + (changed.length ? ` Not reloaded, registration changed during sign in: ${changed.join(", ")}. Reload it from its Actions.` : "");
            if (!changed.length && !pending.length) outcome = "done";
          } else if (shared) message = "Shell exited. Logins made there apply to every project in this environment.";
          else if (login) {
            sent = true;
            if ((await client!.reload([project])).changed.length) throw new ServiceRejectedError(REGISTRATION_CHANGED);
            message = await this.online(client!, action.profile!, login);
          } else message = `Shell exited. ${mode === "isolated" ? "Native runtime login stays in this project's private HOME. " : ""}Use [u] Reload project to resume its connection and load changes; other projects remain connected.`;
        } else {
          const named = await client!.confirmed(project);
          sent = true;
          const response = await client!.request(kind === "remove"
            ? { op: "project.remove", ...named, interrupt: true }
            : kind === "concurrency" ? { op: "project.configure", ...named, concurrency: action.concurrency ?? null, interrupt: Boolean(action.interrupt) }
              : { op: "reconcile", ...named, interrupt: true, ...(kind === "pause" ? { pause: true } : {}) });
          message = kind === "pause" ? `Project paused for all clients. ${mode === "isolated" ? "Private" : "Project"} shell is available. Reload resumes the connection; service restart also resumes it.`
            : kind === "remove" ? "Local registration removed. Private files retained; remote project unchanged."
              : kind === "concurrency" ? action.interrupt ? "Concurrency saved. The project reloaded with it; its connection resumes for all clients."
                : response.applied ? "Concurrency saved and applied." : "Concurrency saved. Active runs keep the old limit; the project shows pending config until [u] Reload project."
                : "Project reload requested. Its connection resumes for all clients.";
          if (response.applied !== false) outcome = "done";
          if (response.applied === false && !(kind === "concurrency" && !action.interrupt)) message += " Some registration changes remain pending. Inspect service status.";
        }
        if (!await this.refreshStatus()) { message += " Status refresh failed. Inspect status before another action."; outcome = undefined; }
        // Inspect reports each worker's applied settings; a restart may have changed them.
        if (kind === "reload" || kind === "concurrency" || login) await this.refreshInspection();
      } else if (kind === "check") {
        message = checkLines(await target.check!(action.profile!)).join("\n");
      } else if (kind === "update") {
        message = await target.update!(action.release!);
      } else if (kind === "enroll") {
        // The enroll command shows the device code and waits for approval in the terminal.
        await this.host.shell(signal => target.enroll!(signal));
        message = "Enroll finished. The service picks up the environment key within a few seconds.";
      } else if (kind === "unenroll") {
        await this.host.shell(signal => target.unenroll!(action.url!, signal));
        message = `Unenrolled from ${new URL(action.url!).host}: the environment is deleted there. Other backends are unchanged.`;
      } else if (kind === "start") {
        // A frame for the busy view first: on Windows, start's own checks block the screen.
        const started = new Promise(resolve => setTimeout(resolve, 50)).then(() => {
          // The service can come back in that moment; after a detach nothing watches it any more.
          const reason = this.host.disposed() ? undefined : this.unavailable(kind);
          if (reason) throw new Error(reason);
          return target.start!();
        });
        this.starting = started.then(warning => `Service started.${warning ? ` ${warning}` : ""}`, failureText);
        if (!await started) outcome = "done";
        message = await this.starting;
      } else if (kind === "logs") {
        const profile = this.host.state().scope.details ? undefined : this.host.state().scope.profile;
        const response = client && !client.isClosed
          ? await client.request({ op: "logs", after, profile })
          : await target.savedLogs!(after, profile);
        entries = response.entries ?? []; cursor = response.cursor;
        message = `${response.gap ? "Retention gap. " : ""}Saved operational JSON, not following. ${entries.length} entries. n next, Home first.`;
      } else if (kind === "status") {
        const response = await client!.request({ op: "status" });
        this.host.event(response);
        message = `Service ${response.pid} ${response.stopping ? "stopping" : "running"}. ${response.profiles?.length ?? 0} project connections.`;
      } else if (kind === "stop") {
        sent = true;
        await client!.request({ op: "stop" });
        message = "Service stopped for all clients. Saved logs and start remain available.";
        outcome = "done";
      } else {
        const row = action.row!;
        sent = true;
        await client!.request({ op: "runs.cancel", profile: row.profile, threadId: row.thread.threadId, runId: row.run!.runId });
        message = `Cancellation accepted for run ${row.run!.runId}. Return to Runs to refresh.`;
      }
      if (!this.host.disposed() && revision === this.host.revision()) this.host.set({ action: { ...action, pending: false, busy: false, message, outcome, entries, cursor },
        // The connection error it answered; one that follows is a new one.
        ...(kind === "start" ? { error: undefined } : {}) });
      if ((kind === "start" || kind === "update") && !this.host.disposed()) void this.host.connect();
    } catch (error) {
      if (this.host.disposed() || revision !== this.host.revision()) return;
      const lost = kind === "start" && error instanceof ServiceReplyLostError;
      const uncertain = lost || sent && !(error instanceof ServiceRejectedError) && (client?.isClosed || generation !== this.host.generation());
      const detail = error instanceof Error ? error.message : "Operation failed.";
      let message = detail;
      if (lost) message = failureText(error);
      else if (uncertain) message = `Outcome unknown. Inspect status before retrying. ${detail}`;
      else if (PROJECT.includes(kind) && !preflightCompleted) {
        message = `No project action was sent. ${error instanceof ServiceRejectedError ? detail : "Status check failed. Reconnect and inspect status before retrying."}`;
      } else if (kind === "shell" || login) {
        message = `${detail} ${shellStarted ? "Terminal restored." : "Shell was not opened."} ${shared ? "Retry" : "Pause if needed, then retry"} ${login ? "the login" : "the shell"}${shared ? "." : " or use [u] Reload project to resume."}`;
        if (shellStarted && !await this.refreshStatus()) message += " Status refresh failed. Inspect status before another action.";
      }
      this.host.set({ action: { ...action, pending: false, busy: false, message, outcome: uncertain ? undefined : "failed" } });
    } finally {
      if (!this.host.disposed()) this.starting = undefined;
      this.host.reconcileSelection();
    }
  }
  /** After a login reload, poll until the project is online or reports why not. */
  private async online(client: ServiceClient, profile: string, login: LoginRuntime) {
    const label = loginRuntimeLabels[login];
    for (let attempt = 0; attempt < 60 && !this.host.disposed(); attempt++) {
      const status = await client.request({ op: "status" });
      this.host.event(status);
      const project = status.profiles?.find(p => p.profile === profile);
      if (project?.status === "online") return `Logged in to ${label}. ${profile} is online.`;
      if (!project || (project.warning && project.status !== "connecting") || ["failed", "blocked"].includes(project.status)) {
        return `Logged in to ${label}, but ${profile} is ${project?.status ?? "not registered"}${project?.warning ? `: ${project.warning}` : "."}`;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    return `Logged in to ${label}. ${profile} is still starting; watch its status.`;
  }
  private async refreshInspection() {
    const client = this.host.client();
    if (!client || client.isClosed || this.host.disposed() || !client.hello?.capabilities?.includes("inspect-v1")) return;
    try { this.host.inspected(serviceInspectionSchema.parse((await client.request({ op: "inspect" })).result)); }
    catch { /* Optional metadata; Details keeps the last inspection. */ }
  }
  private async refreshStatus() {
    const client = this.host.client();
    if (!client || client.isClosed || this.host.disposed()) return false;
    try { this.host.event(await client.request({ op: "status" })); return true; }
    catch { return false; }
  }
}
