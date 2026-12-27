import type { ChildProcess } from "node:child_process";
import { saveUpdate } from "./update.js";
import { getCliVersion, installedVersion } from "../../lib/version.js";
import { REGISTRATION_CHANGED, ServiceOperationError, ServiceStartupError } from "./errors.js";
import { chmodSync, existsSync, unlinkSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { killWindowsTree } from "../../agent/sdk/runtime/process-group.js";
import { readPipeEndpoint, writePipeEndpoint } from "./paths.js";
import { restrictWindowsPipe } from "../../lib/paths.js";
import { CAPABILITIES, serviceServer } from "./server.js";
import { serviceRuns } from "./runs.js";
import { authResultSchema, descriptorEntryNames } from "../../lib/config/credentials/validators.js";
import { launchAuth } from "../../lib/config/credentials/resolution.js";
import { spawnProjectLauncher, spawnSharedWorker, type Detection } from "../project/launcher.js";
import { ServiceLogs } from "./logs.js";
import { failureWarning, runtimeNotice } from "../project/formatters.js";
import { loginRuntimeSchema } from "../project/validators.js";
import { memoryMessage } from "../../lib/connect-events.js";
import { memoryPressureSchema, FRAME_LIMIT, runtimeLoginsSchema, runtimeVersionsSchema, statusSchema, toServiceInspection, type WorkerState, type ServiceProfile, type ServiceManagement, type ServiceRequest } from "./validators.js";

type Snapshot = ServiceProfile[];
const WAKE_RETRY_MS = 60_000;
const RUNTIMES: readonly string[] = loginRuntimeSchema.options;

export async function runService(
  paths: { directory: string; socket: string }, snapshot: Snapshot,
  launch = (entry: Snapshot[number]) => entry.config.mode === "shared" ? spawnSharedWorker({ ...entry, config: { ...entry.config, ...launchAuth(entry.identity, entry.auth), serviceInstanceId: management?.instanceId } })
    : spawnProjectLauncher(entry.identity, { ...entry.config, ...launchAuth(entry.identity, entry.auth) }, "pipe", true),
  retryMs = 1000,
  shutdownMs = 35000,
  management?: ServiceManagement,
  idleMs = 15 * 60_000,
) {
  const logs = new ServiceLogs(paths.directory);
  type Worker = { drainReady?: boolean; entry: ServiceProfile; state: WorkerState; child?: ChildProcess; timer?: ReturnType<typeof setTimeout>; disabled: boolean; runs: Set<string>; notice?: string;
    /** Convoy rejected its key; `renewAfter` backs off a failed renewal. */
    rejected?: boolean; renewing?: boolean; renewAfter?: number;
    /** On-demand workers: when the last work ended, whether it was told to finish and exit, and when a failed one may start again. */
    idleSince?: number; retiring?: boolean; wakeAfter?: number; startedAs?: string;
    /** The detection its sleeping state shows. */
    detection?: Detection };
  const workers = new Map<string, Worker>();
  let configurationError = false;
  let queue = Promise.resolve();
  const serialize = <T>(action: () => Promise<T>): Promise<T> => {
    const result = queue.then(action);
    queue = result.then(() => {}, () => {});
    return result;
  };
  const states = () => [...workers.values()].map((worker) => worker.state);
  const warn = (state: WorkerState, message: string, log = true) => { state.warning = message.slice(0, 256); if (log) logs.add(state.profile, message); };
  const createWorker = (entry: ServiceProfile): Worker => ({ entry, state: {
    auth: entry.auth, desiredAuth: entry.auth,
    profile: entry.key, displayName: entry.displayName, identity: entry.identity, status: "connecting", attempts: 0, activeRuns: 0,
  }, disabled: false, runs: new Set() });
  const children = new Set<ChildProcess>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let stopping = false;
  let update: { version: string; profiles: string[]; epoch: string } | undefined;
  function drained() {
    if (update && !children.size) setImmediate(() => finish?.());
  }
  let finish: (() => void) | undefined;
  const done = new Promise<void>((resolve) => { finish = resolve; });
  let stopPromise: Promise<void> | undefined;

  /** Outside the queue, one at a time per worker, so a slow mint never blocks other commands. */
  function renewRejected() {
    if (!management?.renew || stopping) return;
    for (const worker of workers.values()) {
      if (!worker.rejected || worker.renewing || Date.now() < (worker.renewAfter ?? 0)) continue;
      worker.renewing = true;
      void management.renew(worker.entry).then(line => {
        if (line) { worker.rejected = false; logs.add(worker.state.profile, line); }
      }, (error: unknown) => {
        worker.renewAfter = Date.now() + retryMs * 30;
        warn(worker.state, `Could not renew this project's worker key: ${error instanceof Error ? error.message : String(error)}. Retrying in 30 seconds.`);
      }).finally(() => { worker.renewing = false; });
    }
  }

  const onDemand = management?.onDemand;
  const known = (value: unknown): string[] => Array.isArray(value) ? value.filter((name: unknown) => RUNTIMES.includes(name as string)) : [];

  /** From a worker's status event, or a sleeping project's detection. Text is never retained: known reasons get service-owned guidance. */
  function applyRuntimes(worker: Worker, event: { runtimes?: unknown; versions?: unknown; logins?: unknown; untrusted?: unknown; loggedOut?: unknown }, starting: boolean) {
    const { state } = worker;
    if (Array.isArray(event.runtimes)) state.runtimes = known(event.runtimes) as WorkerState["runtimes"];
    const versions = runtimeVersionsSchema.safeParse(event.versions), logins = runtimeLoginsSchema.safeParse(event.logins);
    if (versions.success) state.versions = versions.data;
    if (logins.success) state.logins = logins.data;
    if (starting && Array.isArray(event.runtimes)) {
      worker.notice = runtimeNotice(known(event.untrusted), known(event.loggedOut), state.profile, worker.entry.config.mode === "shared")?.slice(0, 256);
      if (worker.notice) warn(state, worker.notice);
    }
  }

  /**
   * The one place that decides whether a worker starts, always in the queue: at startup, reconcile, retry, exit and
   * when work arrives. An on-demand one starts for work, or after a crash. Spec: docs/specs/cli-user-environments.md#on-demand-projects
   */
  function admit(worker: Worker, retry = false) {
    const { state } = worker;
    if (stopping || update || worker.child || worker.timer || worker.disabled || state.paused || state.status === "blocked") return;
    // Its registration changed: the next reconcile replaces it, and that one starts.
    if (state.pending) return;
    const mode = onDemand?.state(worker.entry);
    if (retry || (mode === undefined ? state.attempts === 0 || state.sleeping : mode === "ready" && onDemand!.hasWork(worker.entry) && Date.now() >= (worker.wakeAfter ?? 0))) {
      start(worker);
    } else if (mode === "ready" && state.status !== "failed") {
      if (!state.sleeping) {
        state.status = "stopped"; state.sleeping = true;
        logs.add(state.profile, "sleeping until work arrives");
        if (worker.notice) state.warning = worker.notice;
      }
      const detection = onDemand!.detected(worker.entry);
      if (!detection || detection === worker.detection) return;
      worker.detection = detection;
      delete state.warning;
      applyRuntimes(worker, { runtimes: Object.keys(detection.logins), logins: detection.logins, loggedOut: detection.loggedOut,
        versions: Object.fromEntries(detection.availableClis.map(cli => [cli.type, cli.version])) }, true);
    }
  }

  /**
   * A worker that registered under a name since removed never hears of the Desktop project's work, so it leaves at once.
   * After `idleMs` with no run and no waiting work, the worker finishes what it holds and exits.
   */
  function retireIdle(worker: Worker) {
    const { child, state } = worker;
    const mode = onDemand?.state(worker.entry);
    if (!child || worker.retiring || update || !mode) return;
    if (worker.startedAs !== worker.entry.config.profileKey) {
      worker.retiring = true;
      logs.add(state.profile, "registration changed; disconnecting");
      child.stdin?.write("D");
      return;
    }
    if (mode !== "ready") return;
    if (state.status !== "online" || state.activeRuns || onDemand!.hasWork(worker.entry)) { worker.idleSince = undefined; return; }
    worker.idleSince ??= Date.now();
    if (Date.now() - worker.idleSince < idleMs) return;
    worker.retiring = true;
    logs.add(state.profile, "idle; disconnecting");
    child.stdin?.write("D");
  }

  function start(worker: Worker) {
    if (stopping || update || worker.disabled) return;
    const state = worker.state;
    state.attempts++;
    delete state.exitCode; delete state.warning; delete worker.notice; delete state.sleeping;
    // What the worker reports is newer than this detection; only a later one replaces it.
    worker.detection = onDemand?.detected(worker.entry); worker.startedAs = worker.entry.config.profileKey;
    worker.idleSince = undefined; worker.retiring = false;
    state.status = "connecting";
    logs.add(state.profile, "connecting");
    let child: ChildProcess;
    try { child = launch(worker.entry); } catch { state.status = "failed"; worker.wakeAfter = Date.now() + WAKE_RETRY_MS; warn(state, "Project launch failed. Check configuration and launcher setup, then reload."); return; }
    delete state.cliVersion;
    worker.drainReady = worker.entry.config.mode === "shared";
    worker.child = child;
    children.add(child);
    let buffer = "";
    let discarding = false;
    child.stdout?.on("data", (chunk: Buffer) => {
      for (const piece of chunk.toString("utf8").split(/(?<=\n)/)) {
        if (!discarding) buffer += piece;
        if (Buffer.byteLength(buffer) > FRAME_LIMIT) { buffer = ""; discarding = true; }
        if (!piece.endsWith("\n")) continue;
        if (!discarding) {
          try {
            const event = JSON.parse(buffer);
            if (event.v === 1 && event.event === "worker-ready" && typeof event.version === "string" && /^\d+\.\d+\.\d+[a-zA-Z0-9.+-]*$/.test(event.version) && event.version.length <= 80) state.cliVersion = event.version;
            if (event.v === 1 && event.event === "drain-ready") worker.drainReady = true;
            if (event.v === 1 && event.event === "status") {
              const status = statusSchema.safeParse(event.status);
              if (status.success && state.status !== status.data) {
                state.status = status.data;
                logs.add(state.profile, status.data);
                if (status.data === "online" && !worker.notice) delete state.warning;
              }
              applyRuntimes(worker, event, event.status === "connecting");
              const failure = event.status === "failed" ? failureWarning({ reason: event.reason, holder: event.holder,
                runtimes: known(event.runtimes), untrusted: known(event.untrusted) }, state.profile) : undefined;
              if (failure) warn(state, failure);
              if (event.status === "failed" && event.reason === "auth-rejected") { worker.rejected = true; renewRejected(); }
            } else if (event.v === 1 && event.event === "memory") {
              const pressure = memoryPressureSchema.nullable().safeParse(event.pressure);
              if (pressure.success && pressure.data !== (state.memoryPressure ?? null)) {
                state.memoryPressure = pressure.data ?? undefined;
                logs.add(state.profile, memoryMessage(pressure.data));
              }
            } else if (event.v === 1 && event.event === "auth" && event.runtime === "codex") {
              const result = authResultSchema.safeParse({result:event.result,at:Date.now()});
              if (result.success) state.authResult = result.data;
            } else if (event.v === 1 && event.event === "thread" &&
                ["claimed", "streaming", "completed", "failed", "released"].includes(event.phase)) {
              if (typeof event.threadId === "string" && event.threadId.length <= 256) {
                if (["claimed", "streaming"].includes(event.phase)) { if (worker.runs.size < 50) worker.runs.add(event.threadId); }
                else worker.runs.delete(event.threadId);
                state.activeRuns = worker.runs.size;
                worker.idleSince = undefined;
                control.publish({ threadId: event.threadId, phase: event.phase, ...(typeof event.runId === "string" && event.runId.length <= 256 ? { runId: event.runId } : {}) }, state.profile);
              }
              logs.add(state.profile, `run ${event.phase}`);
            }
          } catch { /* Non-protocol output never enters retained logs. */ }
        }
        buffer = ""; discarding = false;
      }
    });
    // Drain diagnostics without retaining arbitrary credential-bearing output.
    child.stderr?.resume();
    let ended = false;
    const exited = (code: number | null) => {
      if (ended) return;
      ended = true;
      children.delete(child);
      drained();
      worker.child = undefined;
      worker.runs.clear(); state.activeRuns = 0;
      delete state.memoryPressure;
      state.exitCode = code ?? 1;
      state.status = stopping || worker.disabled || code === 0 ? "stopped" : code === 3 ? "blocked" : "failed";
      if (state.status === "stopped") delete state.warning;
      if (worker.retiring) state.attempts = 0;
      if (code === 3) warn(state, "Session taken over by another connection. Reload the project to reconnect.", false);
      logs.add(state.profile, code === 3 ? "kicked; restart explicitly to reconnect" :
        `worker exited ${code ?? "by signal"}; ${state.status}`);
      if (!update && !stopping && !worker.disabled && !state.pending && code === 1 && state.attempts <= 3) {
        state.status = "retrying";
        const delay = retryMs * 2 ** (state.attempts - 1);
        logs.add(state.profile, `retry in ${delay}ms`);
        const timer = setTimeout(() => { timers.delete(timer); worker.timer = undefined; void serialize(async () => admit(worker, true)); }, delay);
        worker.timer = timer;
        timers.add(timer);
      } else if (!stopping && !worker.disabled && code !== 0) {
        logs.add(state.profile, "check project list, runtime acceptance and credentials; stop service then use connect --profile for diagnostics");
        if (!state.warning || state.warning === worker.notice) warn(state, `Connection failed after retries. Run project check ${state.profile}, or run connect --profile ${state.profile} with the service stopped for details.`, false);
        // Its work still waits: a session that a crash left behind blocks a new one for up to a minute.
        worker.wakeAfter = Date.now() + WAKE_RETRY_MS;
      }
      // Work that came in while it was finishing starts it again.
      void serialize(async () => admit(worker));
    };
    child.once("error", () => exited(1));
    child.once("close", exited);
  }

  async function halt(worker: Worker) {
    worker.disabled = true;
    if (worker.timer) { clearTimeout(worker.timer); timers.delete(worker.timer); worker.timer = undefined; }
    const child = worker.child;
    if (!child) return;
    await endWorker(child, "Project cleanup could not be confirmed.");
  }

  /**
   * Stdin EOF, then on POSIX TERM at 90% of the deadline and KILL at it. Windows has no TERM, and a kill leaves the
   * worker's children, so its one forced step ends the tree at 75%, and the worker counts as ended only when both it
   * closed and the tree kill succeeded. The deadline gives that helper 10 s, 36.25 s in all at the default, which the
   * client's and the foreground wrapper's 40 s outlast. Spec: docs/specs/cli-windows.md#stop
   */
  function endWorker(child: ChildProcess, failure: string): Promise<void> {
    const windows = process.platform === "win32";
    return new Promise<void>((resolve, reject) => {
      let tree: Promise<void> | undefined;
      const settle = (error?: Error) => { clearTimeout(terminate); clearTimeout(kill); clearTimeout(deadline); if (error) reject(error); else resolve(); };
      const terminate = setTimeout(() => {
        if (!windows) { child.kill("SIGTERM"); return; }
        // Exited, with a child still holding its output: its PID may be another process's now. Only close ends the wait.
        if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
        // 3: the worker ended on its own while the helper compiled.
        tree = killWindowsTree(child.pid, Date.now()).catch((error: { code?: unknown }) => { if (error.code !== 3) throw error; });
        tree.catch(() => settle(new Error(failure)));
      }, shutdownMs * (windows ? 0.75 : 0.9));
      const kill = setTimeout(() => { if (!windows) child.kill("SIGKILL"); }, shutdownMs);
      const deadline = setTimeout(() => settle(new Error(failure)), windows ? Math.max(shutdownMs + 1000, shutdownMs * 0.75 + 10000) : shutdownMs + 1000);
      child.once("close", () => {
        clearTimeout(terminate); clearTimeout(kill);
        void (tree ?? Promise.resolve()).then(() => settle(), () => settle(new Error(failure)));
      });
      child.stdin?.end();
    });
  }

  async function stopRevoked() {
    for (const [identity, worker] of workers) {
      let revoked;
      try { revoked = management?.revoked?.(worker.entry); } catch { continue; }
      if (revoked) { await halt(worker); workers.delete(identity); }
    }
  }

  async function reconcile(interrupts?: (worker: Worker) => boolean) {
    if (update) { await stopRevoked(); return false; }
    if (!management || stopping) throw new Error("Service is stopping or does not support live registration.");
    renewRejected();
    let desired: Snapshot;
    try { desired = await management.snapshot(); }
    catch (error) {
      // Only a curated reason, such as an unsafe config.toml on Windows: other errors may quote the file.
      if (!configurationError) logs.add("service", `Invalid configuration; keeping last valid workers.${error instanceof ServiceStartupError ? ` ${error.message}` : ""}`);
      configurationError = true;
      // A confirmed revocation still stops its workers. A check that needs the failed config keeps its worker, as before.
      await stopRevoked();
      throw new Error("Invalid configuration; existing connections were retained. Repair config and retry.");
    }
    if (stopping) throw new Error("Service is stopping.");
    configurationError = false;
    for (const [identity, worker] of workers) {
      const next = desired.find((entry) => entry.identity === identity);
      worker.state.desiredAuth = next?.auth;
      const interrupted = interrupts?.(worker);
      // Also while its change waits: its old name may belong to another project by now.
      if (next) { worker.entry = { ...worker.entry, key: next.key }; worker.state.profile = next.key; worker.state.displayName = next.displayName; }
      const sameConfig = next && JSON.stringify(next.auth) === JSON.stringify(worker.entry.auth) && next.path === worker.entry.path &&
        JSON.stringify({ ...next.config, profileKey: undefined }) === JSON.stringify({ ...worker.entry.config, profileKey: undefined });
      if ((sameConfig || (worker.state.paused && next)) && !interrupted) {
        worker.entry = next; worker.state.pending = false;
        if (worker.state.paused) worker.state.auth = undefined;
        continue;
      }
      // A key-only change (enroll adopting the registration) restarts the worker once it is idle.
      const idleKeyChange = next && !worker.state.activeRuns && JSON.stringify(next.auth) === JSON.stringify(worker.entry.auth) && next.path === worker.entry.path &&
        JSON.stringify({ ...next.config, profileKey: undefined, apiKey: undefined }) === JSON.stringify({ ...worker.entry.config, profileKey: undefined, apiKey: undefined });
      if (worker.child && !interrupted && !management.revoked?.(worker.entry) && !idleKeyChange) { worker.state.pending = true; continue; }
      await halt(worker); workers.delete(identity);
    }
    for (const entry of desired) {
      if (workers.has(entry.identity) || workers.size >= 128) continue;
      workers.set(entry.identity, createWorker(entry));
    }
    // A paused project, or one another connection took over, must not read as available.
    // The worker's own registration, not a changed one that waits for it to be idle.
    onDemand?.sync(desired.flatMap(({ identity }) => { const worker = workers.get(identity); return worker && !worker.state.paused && worker.state.status !== "blocked" ? [worker.entry] : []; }));
    for (const worker of workers.values()) { retireIdle(worker); admit(worker); }
    return desired.every((entry) => workers.has(entry.identity)) && !states().some((state) => state.pending);
  }

  async function mutate(request: ServiceRequest) {
    if (request.op === "update" && !stopping) {
      if (update) return { pendingVersion: update.version };
      if (!request.version || request.version !== installedVersion()) throw new ServiceOperationError("The service uses a different CLI installation. Check its package before restarting.");
      if ([...workers.values()].some(w => w.child && (!w.drainReady || !w.state.cliVersion))) throw new ServiceOperationError("The worker or launcher is starting or needs an update. Retry after startup or restart manually once idle.");
      const online = states().filter(s => s.status === "online").map(s => s.profile);
      const next = { epoch: request.epoch!, version: request.version, profiles: [...new Set([...(request.online ?? []), ...online])] };
      saveUpdate(paths.directory, next);
      update = next;
      logs.add("service", "CLI update pending. Waiting for workers to finish.");
      for (const child of children) child.stdin?.write("D");
      drained();
      return { pendingVersion: update.version };
    }
    if (update) throw new ServiceOperationError("CLI update pending. Wait for the service to restart.");
    if (!management || stopping) throw new Error("Service is stopping or does not support live registration.");
    // The confirmed worker itself, since two can answer to one name while a removed registration still runs.
    const selected = (worker: Worker) => worker.state.profile === request.profile && (!request.identity || worker.state.identity === request.identity);
    const worker = [...workers.values()].find(selected);
    if (request.identity && !worker) throw new Error(REGISTRATION_CHANGED);
    if (request.op === "credentials.mutate") {
      if (!request.credentials || !management.credentials) throw new Error("Missing managed credential capability.");
      const change = request.credentials;
      // Direct workers report nothing, so only this service's live children can be vouched for.
      const accounted = change.action === "remove" ? [...workers].filter(([, worker]) => worker.child &&
        !descriptorEntryNames(worker.entry.auth).includes(change.name)).map(([identity]) => identity) : [];
      await management.credentials(change, accounted);
      try { return { registered: true, applied: await reconcile() }; } catch { return { registered: true, applied: false }; }
    }
    if (request.op === "project.add") {
      if (!request.registration || !management.register) throw new Error("Missing registration.");
      await management.register(request.registration);
      try { return { registered: true, applied: await reconcile() }; }
      catch { return { registered: true, applied: false }; }
    }
    if (request.op === "project.remove") {
      if (!request.profile || !management.removal || !management.remove) throw new Error("Missing project profile.");
      const target = management.removal(request.profile);
      if (request.identity && request.identity !== target.identity) throw new Error(REGISTRATION_CHANGED);
      const running = workers.get(target.identity);
      if (target.last && running) {
        if (running.child && !request.interrupt) throw new Error(
          `Project connection is running with ${running.state.activeRuns ?? 0} observed active runs. Use --interrupt to stop it before removal.`);
        await halt(running);
      }
      management.remove(request.profile, target.identity);
      if (target.last) workers.delete(target.identity);
      try { return { registered: false, applied: await reconcile() }; }
      catch { return { registered: false, applied: false }; }
    }
    if (request.op === "project.configure") {
      if (!request.profile || request.concurrency === undefined || !management.configure) throw new Error("Missing concurrency or project profile.");
      // An alias shares its worker, which reads the first key's settings; only that key may change them.
      if (!worker) throw new Error("Unknown service profile. Use the project key that service status lists.");
      await management.configure(request.profile, request.concurrency, request.identity);
      return { applied: await reconcile(request.interrupt ? selected : undefined) };
    }
    if (request.profile && request.interrupt && !worker) {
      throw new Error("No isolated service connection with that profile key. Inspect service status.");
    }
    if (request.pause) {
      if (!request.profile || !request.interrupt) throw new Error("Missing --profile or --interrupt for pause.");
      if (!worker) throw new Error("No isolated service connection with that profile key. Inspect service status.");
      await halt(worker);
      worker.state.status = "stopped"; worker.state.paused = true; delete worker.state.sleeping;
      return { applied: true };
    }
    if (request.interrupt && !request.profile) throw new Error("Missing --profile for targeted interruption.");
    return { applied: await reconcile(request.interrupt ? selected : undefined) };
  }

  // Windows: a new pipe name and key each start, published in the private record at `paths.socket`. Spec: docs/specs/cli-windows.md#service-control
  const endpoint = process.platform === "win32"
    ? { pipe: `\\\\.\\pipe\\convoy-service-${randomBytes(16).toString("hex")}`, key: randomBytes(32).toString("hex") } : undefined;
  const status = () => ({ pid: process.pid, stopping, pendingVersion: update?.version, profiles: states(), configurationError, mode: management?.mode, enrollments: management?.enrollments?.() });
  const control = serviceServer(
    status,
    async request => {
      if (request.op === "inspect") return { result: toServiceInspection([...workers.values()].map(worker => worker.entry), management?.mode) };
      if (request.op === "status") return { ...status(), version: getCliVersion(), capabilities: CAPABILITIES };
      if (request.op === "logs") return logs.read(request.after, request.profile);
      if (request.op === "stop") { await stop(); return {}; }
      if (request.op.startsWith("runs.")) {
        const read = async () => {
          const entry = [...workers.values()].find(worker => worker.entry.key === request.profile)?.entry;
          if (!entry) throw new Error("Unknown service profile. Inspect service status.");
          if (request.op === "runs.cancel" && stopping) throw new Error("Service is stopping.");
          return { result: await serviceRuns(entry, request) };
        };
        return request.op === "runs.cancel" ? serialize(read) : read();
      }
      return serialize(() => mutate(request));
    }, () => finish?.(),
    endpoint && Buffer.from(endpoint.key, "hex"),
  );
  const server = control.server;

  function stop(explicit = true): Promise<void> {
    if (explicit && update) {
      const canceled = update;
      update = undefined;
      saveUpdate(paths.directory, { ...canceled, finished: true, error: "Restart canceled by service stop." });
    }
    if (stopPromise) return stopPromise;
    stopping = true;
    stopPromise = (async () => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      await Promise.all([...children].map((child) => endWorker(child, "Worker cleanup could not be confirmed before the shutdown deadline.")));
      await queue;
      for (const state of states()) state.status = "stopped";
      logs.add("service", "stopped; project data retained");
    })();
    return stopPromise;
  }
  const signal = () => { void stop().then(() => finish?.(), () => finish?.()); };
  // Only this service's record or socket: a later owner may have replaced either.
  const removeEndpoint = () => {
    if (!endpoint) { if (existsSync(paths.socket)) unlinkSync(paths.socket); return; }
    try { if (readPipeEndpoint(paths.socket)?.pipe === endpoint.pipe) unlinkSync(paths.socket); } catch { /* left for the next start to replace */ }
  };
  try {
    if (!endpoint && existsSync(paths.socket)) unlinkSync(paths.socket);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      if (endpoint) server.listen(endpoint.pipe, resolve);
      else server.listen(paths.socket, () => { chmodSync(paths.socket, 0o600); resolve(); });
    });
    if (endpoint) {
      // Before the record exists no client looks for the pipe; after it, no other account can open it.
      await restrictWindowsPipe(endpoint.pipe.slice("\\\\.\\pipe\\".length));
      writePipeEndpoint(paths.socket, endpoint);
    }
    for (const name of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(name, signal);
    logs.add("service", "ready; live registration available");
    snapshot.forEach((entry) => { const worker = createWorker(entry); workers.set(entry.identity, worker); admit(worker); });
    if (onDemand) onDemand.onChange = () => { void serialize(async () => { for (const worker of workers.values()) { if (onDemand.hasWork(worker.entry)) worker.idleSince = undefined; admit(worker); } }); };
    let polling = false;
    const poll = management ? setInterval(() => {
      if (stopping || polling) return;
      polling = true;
      void serialize(() => reconcile()).catch(() => {}).finally(() => { polling = false; });
    }, 2000) : undefined;
    void done.then(() => { if (poll) clearInterval(poll); });
    return { done, update: () => update, stop: async () => { await stop(); finish?.(); }, close: async () => {
      if (poll) clearInterval(poll);
      let failure: unknown;
      try { await stop(false); } catch (error) { failure = error; }
      for (const name of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.off(name, signal);
      control.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      removeEndpoint();
      if (failure) throw failure;
    } };
  } catch (error) {
    await stop();
    control.dispose();
    server.close();
    if (endpoint) removeEndpoint();
    throw error;
  }
}
