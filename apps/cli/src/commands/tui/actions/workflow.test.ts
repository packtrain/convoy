import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { serviceServer } from "../../service/server.js";
import { ServiceClient } from "../../service/client.js";
import type { EnrollmentStatus, ServiceInspection, ServiceRequest, WorkerState } from "../../service/validators.js";
import { REGISTRATION_CHANGED, RemoteServiceUnavailableError, ServiceCompatibilityError, ServiceReplyLostError, ServiceTransportError, ServiceUnavailableError } from "../../service/errors.js";
import { Browser } from "../workflow.js";
import { confirmationLines } from "./formatters.js";
import { listenTestService, testServiceKey } from "../../../__tests__/test-helpers.js";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.reverse()) await cleanup(); cleanups.length = 0; });
async function fixture(shell = vi.fn(async () => {})) {
  const directory = mkdtempSync(join(tmpdir(), "cv-project-actions-"));
  const projects: WorkerState[] = ["a", "b"].map(profile => ({ profile, identity: profile, status: "online", attempts: 1, activeRuns: 1 }));
  const requests: ServiceRequest[] = [];
  const hooks: { beforeStatus?: () => Promise<void>; afterPause?: () => void; afterReload?: (profile: string) => void; applied?: boolean } = {};
  const inspection: ServiceInspection = { nodeVersion: "v22", profiles: [] };
  // A saved concurrency reaches inspection only when the worker restarts.
  let saved: number | undefined;
  const apply = (profile: string) => { inspection.profiles = [{ profile, projectId: "p", endpoint: "https://example.convex.cloud", concurrency: saved }]; };
  const enrollments: EnrollmentStatus[] = [];
  const snapshot = () => ({ pid: 1, stopping: false, profiles: projects, enrollments });
  const key = testServiceKey();
  const control = serviceServer(snapshot, async request => {
    requests.push(request);
    if (request.op === "status") { await hooks.beforeStatus?.(); return snapshot(); }
    if (request.op === "inspect") return { result: inspection };
    if (request.op === "project.configure") {
      saved = request.concurrency ?? undefined;
      if (request.interrupt) apply(request.profile!);
      return { applied: Boolean(request.interrupt) };
    }
    if (request.op === "reconcile") {
      const project = projects.find(p => p.profile === request.profile)!;
      if (request.identity && project.identity !== request.identity) throw new Error(REGISTRATION_CHANGED);
      hooks.afterReload?.(request.profile!);
      project.paused = Boolean(request.pause); project.status = request.pause ? "stopped" : "online";
      if (!request.pause) apply(request.profile!);
      if (request.pause) hooks.afterPause?.();
      control.publish({ phase: "released" }, request.profile);
      return { applied: hooks.applied ?? true };
    }
    if (request.op === "project.remove") {
      projects.splice(projects.findIndex(p => p.profile === request.profile), 1);
      control.publish({ phase: "released" }, request.profile);
      return { registered: false, applied: true };
    }
    return { result: { page: [{ threadId: "thread", title: "test", lastActivityAt: 1 }], isDone: true, continueCursor: "" } };
  }, () => {}, key);
  const socket = await listenTestService(control.server, directory, key);
  cleanups.push(async () => { control.dispose(); await new Promise<void>(resolve => control.server.close(() => resolve())); rmSync(directory, { recursive: true, force: true }); });
  const connection = { id: "fixture", name: "Fixture", endpoint: socket, transport: "unix", shell, open: (signal: AbortSignal) => ServiceClient.open(socket, signal) };
  const handoff = vi.fn(async (operation: (signal: AbortSignal) => Promise<void>) => operation(new AbortController().signal));
  const browser = new Browser([connection], 0, handoff);
  cleanups.push(() => browser.dispose()); browser.start();
  await vi.waitFor(() => expect(browser.getSnapshot().observations[0].health).toBe("connected"));
  browser.select({ connection: 0, details: false, profile: "a" });
  await vi.waitFor(() => expect(browser.getSnapshot().rows).toHaveLength(1));
  browser.showActions(true);
  return { browser, projects, requests, control, shell, handoff, connection, hooks, inspection, enrollments };
}
async function settle(browser: Browser) { await vi.waitFor(() => expect(browser.getSnapshot().action?.busy).toBe(false)); }

it("confirms targeted pause, shell and reload while leaving another project unchanged", async () => {
  const f = await fixture(); const b = f.browser;
  expect(b.unavailable("shell")).toBeUndefined();
  b.beginAction("pause");
  b.select({ connection: 0, details: false, profile: "b" }); b.showActions(false);
  expect(b.getSnapshot().scope.profile).toBe("a"); expect(b.getSnapshot().actions).toBe(true);
  b.dismissAction(); expect(f.requests.some(r => r.op === "reconcile")).toBe(false);
  b.beginAction("pause"); b.confirmAction(); await settle(b);
  expect(f.requests.find(r => r.op === "reconcile")).toMatchObject({ profile: "a", pause: true, interrupt: true });
  expect(b.getSnapshot().action?.outcome).toBe("done");
  b.beginAction("shell"); expect(f.shell).not.toHaveBeenCalled(); b.confirmAction(); await settle(b);
  expect(f.handoff).toHaveBeenCalledTimes(1); expect(f.shell).toHaveBeenCalledWith("a", "a", expect.any(AbortSignal), undefined);
  expect(b.getSnapshot().action?.message).toContain("Reload project");
  b.beginAction("reload"); b.confirmAction(); await settle(b);
  expect(f.projects[0].paused).toBe(false); expect(f.projects[1]).toMatchObject({ profile: "b", status: "online", activeRuns: 1 });
});

it("saves concurrency after the identity preflight, reloading only on request (OS-2612)", async () => {
  const f = await fixture(); const b = f.browser;
  f.requests.length = 0;
  b.beginAction("concurrency");
  expect(b.getSnapshot().action).toMatchObject({ pending: true, profile: "a", identity: "a" });
  b.confirmAction({ concurrency: 8 }); await settle(b);
  expect(f.requests.map(r => r.op)).toEqual(["status", "project.configure", "status", "inspect"]);
  expect(f.requests[1]).toMatchObject({ profile: "a", concurrency: 8, interrupt: false });
  expect(b.getSnapshot().action?.message).toContain("pending config");
  b.dismissAction();
  b.beginAction("reload"); b.confirmAction(); await settle(b);
  expect(b.getSnapshot().observations[0].inspection?.profiles[0]).toMatchObject({ profile: "a", concurrency: 8 });
  b.dismissAction(); f.requests.length = 0;
  b.beginAction("concurrency"); b.confirmAction({ concurrency: null, interrupt: true }); await settle(b);
  expect(f.requests[1]).toMatchObject({ op: "project.configure", profile: "a", concurrency: null, interrupt: true });
  expect(b.getSnapshot().action?.message).toContain("reloaded");
  expect(b.getSnapshot().observations[0].inspection?.profiles).toEqual([expect.objectContaining({ profile: "a" })]);
  expect(b.getSnapshot().observations[0].inspection?.profiles[0].concurrency).toBeUndefined();
  expect(f.projects[1]).toMatchObject({ profile: "b", status: "online", activeRuns: 1 });
});

it("offers pause and shell together, cancels without work, then verifies pause before launch", async () => {
  const f = await fixture();
  f.browser.beginAction("shell");
  expect(f.browser.getSnapshot().action).toMatchObject({ pending: true, pauseBeforeShell: true });
  f.browser.dismissAction();
  expect(f.requests.some(r => r.op === "reconcile")).toBe(false);
  expect(f.shell).not.toHaveBeenCalled();
  f.requests.length = 0;
  f.browser.beginAction("shell"); f.browser.confirmAction(); await settle(f.browser);
  expect(f.requests.map(r => r.op)).toEqual(["status", "reconcile", "status", "status"]);
  expect(f.shell).toHaveBeenCalledWith("a", "a", expect.any(AbortSignal), undefined);
  expect(f.projects[1].paused).toBeUndefined();
});

it("pauses, runs only the runtime login, then reloads and reports the project online", async () => {
  const f = await fixture();
  f.browser.beginAction("login-codex");
  expect(f.browser.getSnapshot().action).toMatchObject({ pending: true, pauseBeforeShell: true });
  f.browser.confirmAction(); await settle(f.browser);
  expect(f.shell).toHaveBeenCalledWith("a", "a", expect.any(AbortSignal), "codex");
  expect(f.requests.filter(r => r.op === "reconcile")).toMatchObject([{ profile: "a", pause: true, interrupt: true }, { profile: "a", interrupt: true }]);
  expect(f.projects[0].paused).toBe(false);
  expect(f.browser.getSnapshot().action?.message).toBe("Logged in to Codex. a is online.");
});

it("keeps polling a login reload through a runtime notice", async () => {
  const f = await fixture();
  let polls = 0;
  f.hooks.beforeStatus = async () => {
    if (!f.requests.some(r => r.op === "reconcile" && !r.pause)) return;
    Object.assign(f.projects[0], polls++ ? { status: "online" } : { status: "connecting", warning: "Claude Code is not logged in for this project." });
  };
  f.browser.beginAction("login-codex"); f.browser.confirmAction();
  await vi.waitFor(() => expect(f.browser.getSnapshot().action?.busy).toBe(false), { timeout: 3000 });
  expect(f.browser.getSnapshot().action?.message).toBe("Logged in to Codex. a is online.");
});

it("signs in once for a shared environment from Details, then reloads every project (OS-2502)", async () => {
  const f = await fixture();
  Object.assign(f.connection, { mode: "shared" });
  f.browser.select({ connection: 0, details: true });
  f.requests.length = 0;
  f.browser.beginAction("login-codex");
  expect(f.browser.getSnapshot().action).toMatchObject({ pending: true, environment: true });
  expect(f.shell).not.toHaveBeenCalled();
  f.browser.confirmAction(); await settle(f.browser);
  expect(f.shell).toHaveBeenCalledWith("a", "a", expect.any(AbortSignal), "codex");
  expect(f.requests.filter(r => r.op === "reconcile")).toEqual([
    expect.objectContaining({ profile: "a", interrupt: true }), expect.objectContaining({ profile: "b", interrupt: true })]);
  expect(f.requests.some(r => r.pause)).toBe(false);
  expect(f.browser.getSnapshot().action?.message).toBe("Signed in to Codex. Reloaded 2 projects in Fixture; each reconnects with the new login.");
});

it("reloads after a shared Sign in only the projects still registered as confirmed (OS-2502)", async () => {
  const f = await fixture(vi.fn(async () => { f.projects[1].identity = "replacement"; }));
  Object.assign(f.connection, { mode: "shared" });
  f.browser.select({ connection: 0, details: true });
  const reloaded: string[] = []; f.hooks.afterReload = profile => { reloaded.push(profile); };
  f.browser.beginAction("login-codex"); f.browser.confirmAction(); await settle(f.browser);
  expect(reloaded).toEqual(["a"]);
  expect(f.browser.getSnapshot().action?.message).toBe("Signed in to Codex. Reloaded 1 project in Fixture; each reconnects with the new login. Not reloaded, registration changed during sign in: b. Reload it from its Actions.");
});

it.each(["this", "an older"])("never reloads a registration that takes a confirmed name between two reloads, with %s service (OS-2981)", async age => {
  const f = await fixture();
  const { hello } = (f.browser as unknown as { client: ServiceClient }).client;
  if (age === "an older") hello!.capabilities = hello!.capabilities!.filter(name => name !== "project-identity-v1");
  Object.assign(f.connection, { mode: "shared" });
  f.browser.select({ connection: 0, details: true });
  const reloaded: string[] = [];
  f.hooks.afterReload = profile => { reloaded.push(profile); f.projects[1].identity = "replacement"; };
  f.browser.beginAction("login-codex"); f.browser.confirmAction(); await settle(f.browser);
  expect(reloaded).toEqual(["a"]);
  expect(f.browser.getSnapshot().action).toMatchObject({ outcome: undefined, message: expect.stringContaining("Reloaded 1 project in Fixture") });
  expect(f.browser.getSnapshot().action?.message).toContain("Not reloaded, registration changed during sign in: b.");
});

// A login takes minutes, so its reload checks the registration again (OS-2981).
it.each(["this", "an older"])("never reloads a project that took the name during an isolated login, with %s service", async age => {
  const f = await fixture(vi.fn(async () => { f.projects[0].identity = "replacement"; }));
  const { hello } = (f.browser as unknown as { client: ServiceClient }).client;
  if (age === "an older") hello!.capabilities = hello!.capabilities!.filter(name => name !== "project-identity-v1");
  const reloaded: string[] = []; f.hooks.afterReload = profile => { reloaded.push(profile); };
  f.browser.beginAction("login-codex"); f.browser.confirmAction(); await settle(f.browser);
  expect(reloaded).toEqual(["a"]); // The pause before the login.
  expect(f.browser.getSnapshot().action).toMatchObject({ outcome: "failed", message: expect.stringContaining("Project registration changed.") });
});

// A name alone could give the key, or the reload, to a project that took it (OS-2981).
it("binds no key through a service that can't check the project, and reloads only what it still shows as confirmed", async () => {
  const f = await fixture(), { hello } = (f.browser as unknown as { client: ServiceClient }).client, identity = "a";
  Object.assign(f.connection, { transport: "ssh", name: "vm" });
  const sent = (op: string) => f.requests.filter(r => r.op === op).length;
  const bind = { action: "bind", profile: "a", identity, binding: { mode: "native" } } as const, current = [...hello!.capabilities!];
  hello!.capabilities = current.filter(name => name !== "project-identity-v1");
  await expect(f.browser.mutateCredentials(bind)).rejects.toThrow("This service can't check which project a key goes to. Update Convoy on vm, then stop and start its service from environment Actions.");
  expect(await f.browser.reloadProjects([{ profile: "a", identity }])).toEqual({ changed: [], pending: [] });
  f.projects[0].identity = "replacement";
  expect(await f.browser.reloadProjects([{ profile: "a", identity }, { profile: "a", identity: undefined }])).toEqual({ changed: ["a", "a"], pending: [] });
  expect(sent("reconcile")).toBe(1); expect(sent("credentials.mutate")).toBe(0);
  hello!.capabilities = current;
  await expect(f.browser.mutateCredentials({ ...bind, identity: undefined })).rejects.toThrow("Project registration changed.");
  await f.browser.mutateCredentials(bind); expect(sent("credentials.mutate")).toBe(1);
});

it("says which of a shared Sign in's projects still wait for their reload (OS-2981)", async () => {
  const f = await fixture();
  Object.assign(f.connection, { mode: "shared" }); f.hooks.applied = false;
  f.hooks.afterReload = profile => { f.projects.find(p => p.profile === profile)!.pending = profile === "b"; };
  f.browser.select({ connection: 0, details: true });
  f.browser.beginAction("login-codex"); f.browser.confirmAction(); await settle(f.browser);
  expect(f.browser.getSnapshot().action).toMatchObject({ outcome: undefined, message: "Signed in to Codex. Reloaded 1 project in Fixture; each reconnects with the new login. Not confirmed, still pending: b. Inspect service status." });
});

it("asks again when projects changed since a shared Sign in's confirmation, and reloads only those (OS-2981)", async () => {
  const f = await fixture(vi.fn(async () => { f.projects.push({ profile: "d", identity: "d", status: "online", attempts: 1, activeRuns: 1 }); }));
  Object.assign(f.connection, { mode: "shared" });
  f.browser.select({ connection: 0, details: true });
  f.requests.length = 0;
  const text = () => confirmationLines(f.browser.getSnapshot(), "Fixture").join("\n");
  f.browser.beginAction("login-codex"); expect(text()).toContain("Afterwards its 2 projects reload, which stops their active work (2 active runs now).");
  f.projects.push({ profile: "c", identity: "c", status: "online", attempts: 1, activeRuns: 2 });
  f.browser.confirmAction(); await vi.waitFor(() => expect(f.requests.some(r => r.op === "status")).toBe(true));
  await vi.waitFor(() => expect(f.browser.getSnapshot().action).toMatchObject({ pending: true }));
  expect(f.shell).not.toHaveBeenCalled(); expect(f.requests.some(r => r.op === "reconcile")).toBe(false);
  expect(text()).toContain("The projects changed since you were asked."); expect(text()).toContain("its 3 projects reload, which stops their active work (4 active runs now).");
  f.browser.confirmAction(); await settle(f.browser);
  expect(f.requests.filter(r => r.op === "reconcile").map(r => r.profile)).toEqual(["a", "b", "c"]);
  // A run can start during the login, so none now is no promise (OS-2981).
  for (const project of f.projects) project.activeRuns = 0;
  await vi.waitFor(() => expect(f.browser.getSnapshot().observations[0].profiles.every(p => !p.activeRuns)).toBe(true));
  f.browser.dismissAction(); f.browser.beginAction("login-codex"); expect(text()).toContain("projects reload, which stops their active work.");
});

it("leaves a shared environment's Sign in out of project Actions (OS-2502)", async () => {
  const f = await fixture();
  Object.assign(f.connection, { mode: "shared" });
  expect(f.browser.unavailable("login-codex")).toBe("Sign in from environment Details. A login on a shared environment applies to every project.");
});

it("logs in to Antigravity on a shared target with agy's own sign-in (OS-2474)", async () => {
  const f = await fixture();
  Object.assign(f.connection, { mode: "shared" });
  f.browser.select({ connection: 0, details: true });
  f.browser.beginAction("login-antigravity"); f.browser.confirmAction(); await settle(f.browser);
  expect(f.shell).toHaveBeenCalledWith("a", "a", expect.any(AbortSignal), "antigravity");
  expect(f.browser.getSnapshot().action?.message).toMatch(/^Signed in to Antigravity\. Reloaded 2 projects/);
});

it("offers the Antigravity login on isolated targets that detected agy (OS-2475)", async () => {
  const f = await fixture();
  f.projects[0].runtimes = ["codex"];
  f.browser.beginAction("status"); await settle(f.browser);
  expect(f.browser.unavailable("login-antigravity")).toBe("Antigravity was not detected on this target when a last started. Install it root-owned, for example under /usr/local/bin, then [u] Reload project.");
  f.projects[0].runtimes = ["codex", "antigravity"];
  f.browser.beginAction("status"); await settle(f.browser);
  expect(f.browser.unavailable("login-antigravity")).toBeUndefined();
});

it("calls a shell private only in an environment known to be isolated (OS-2981)", async () => {
  const f = await fixture(), text = () => confirmationLines(f.browser.getSnapshot(), "Fixture").join("\n");
  f.browser.beginAction("shell"); expect(text()).toContain("before entering its shell"); expect(text()).not.toContain("private");
  f.browser.confirmAction(); await settle(f.browser); expect(f.browser.getSnapshot().action?.message).not.toMatch(/private/i);
  Object.assign(f.connection, { mode: "isolated" }); f.browser.dismissAction();
  f.browser.beginAction("shell"); expect(f.browser.getSnapshot().action).toMatchObject({ pending: true });
  f.browser.confirmAction(); await settle(f.browser); expect(f.browser.getSnapshot().action?.message).toContain("private HOME");
});

it("opens a shared project's shell without pausing it (OS-2248)", async () => {
  const f = await fixture();
  Object.assign(f.connection, { mode: "shared" });
  f.browser.beginAction("shell"); await settle(f.browser);
  expect(f.shell).toHaveBeenCalledWith("a", "a", expect.any(AbortSignal), undefined);
  expect(f.requests.some(r => r.op === "reconcile")).toBe(false);
  expect(f.browser.getSnapshot().action?.message).toBe("Shell exited. Logins made there apply to every project in this environment.");
  f.browser.beginAction("pause"); f.browser.confirmAction(); await settle(f.browser);
  expect(f.browser.getSnapshot().action?.message).toContain("Project shell is available.");
});

it("checks the selected project on its target without a confirmation or service request", async () => {
  const f = await fixture();
  expect(f.browser.unavailable("check")).toMatch(/^Project check needs/);
  const check = vi.fn(async (profile: string) => ({ profile, checks: [
    { id: "sandbox", status: "pass" as const, label: "Sandbox boundary" },
    { id: "codex-login", status: "fail" as const, label: "Codex logged in", fix: "Run project login a --runtime codex." }] }));
  Object.assign(f.connection, { check });
  f.requests.length = 0;
  f.browser.beginAction("check"); await settle(f.browser);
  expect(check).toHaveBeenCalledWith("a");
  expect(f.requests).toEqual([]);
  expect(f.browser.getSnapshot().action?.message).toBe("Project a\n✓ Sandbox boundary\n✗ Codex logged in. Run project login a --runtime codex.");
});

it("unenrolls from the backend picked in its confirmation, through the terminal", async () => {
  const f = await fixture();
  f.browser.select({ connection: 0, details: true });
  expect(f.browser.unavailable("unenroll")).toBe("Unenroll runs on this machine or a managed Docker target.");
  const unenroll = vi.fn(async () => {});
  Object.assign(f.connection, { unenroll });
  expect(f.browser.unavailable("unenroll")).toBe("Not enrolled on any backend.");
  f.enrollments.push({ url: "https://a.convex.cloud", environmentId: "e1", state: "online" }, { url: "https://b.convex.cloud", environmentId: "e2", state: "online" });
  f.browser.beginAction("status"); await settle(f.browser);
  f.browser.beginAction("unenroll");
  expect(f.browser.getSnapshot().action).toMatchObject({ kind: "unenroll", pending: true });
  expect(unenroll).not.toHaveBeenCalled();
  f.browser.confirmAction({ url: "https://b.convex.cloud" }); await settle(f.browser);
  expect(f.handoff).toHaveBeenCalledOnce();
  expect(unenroll).toHaveBeenCalledWith("https://b.convex.cloud", expect.any(AbortSignal));
  expect(f.browser.getSnapshot().action?.message).toBe("Unenrolled from b.convex.cloud: the environment is deleted there. Other backends are unchanged.");
});

it("offers only the logins of runtimes the worker reported", async () => {
  const f = await fixture();
  f.projects[0].runtimes = ["codex"];
  f.browser.beginAction("status"); await settle(f.browser);
  expect(f.browser.unavailable("login-claude-code")).toMatch(/^Claude Code was not detected on this target/);
  expect(f.browser.unavailable("login-codex")).toBeUndefined();
});

it.each(["resumed", "replaced", "rejected"])("does not enter shell when pause is %s", async outcome => {
  const f = await fixture();
  f.hooks.afterPause = () => {
    if (outcome === "resumed") f.projects[0].paused = false;
    if (outcome === "replaced") f.projects[0].identity = "replacement";
    if (outcome === "rejected") throw new Error("Pause rejected");
  };
  f.browser.beginAction("shell");
  expect(f.browser.getSnapshot().action?.pending).toBe(true);
  f.browser.confirmAction(); await settle(f.browser);
  expect(f.requests.some(r => r.op === "reconcile")).toBe(true);
  expect(f.shell).not.toHaveBeenCalled();
  expect(f.browser.getSnapshot().action?.message).toMatch(/paused|registration changed|Service operation failed/);
});

it("does not open a shell or retry when the pause reply is lost", async () => {
  const f = await fixture();
  f.hooks.afterPause = () => f.control.dispose();
  f.browser.beginAction("shell"); f.browser.confirmAction(); await settle(f.browser);
  expect(f.browser.getSnapshot().action?.message).toContain("Outcome unknown");
  expect(f.requests.filter(r => r.op === "reconcile")).toHaveLength(1);
  expect(f.shell).not.toHaveBeenCalled();
});

it("requires new pause consent when an already-paused project resumes", async () => {
  const f = await fixture();
  f.browser.beginAction("pause"); f.browser.confirmAction(); await settle(f.browser);
  f.requests.length = 0;
  f.browser.beginAction("shell");
  expect(f.browser.getSnapshot().action?.pauseBeforeShell).toBe(false);
  f.projects[0].paused = false;
  f.browser.confirmAction(); await settle(f.browser);
  expect(f.browser.getSnapshot().action?.message).toContain("Confirm pause");
  expect(f.requests.some(r => r.op === "reconcile")).toBe(false);
  expect(f.shell).not.toHaveBeenCalled();
});

it("invalidates removed-target history and sidebar only after explicit confirmation", async () => {
  const f = await fixture(); const b = f.browser;
  b.beginAction("remove"); b.dismissAction(); expect(f.projects).toHaveLength(2);
  b.beginAction("remove"); b.confirmAction(); await settle(b);
  expect(b.getSnapshot().observations[0].profiles.map(p => p.profile)).toEqual(["b"]);
  expect(b.getSnapshot()).toMatchObject({ scope: { connection: 0, details: true }, rows: [], actions: true });
  expect(b.getSnapshot().scope.profile).toBeUndefined(); expect(b.getSnapshot().history).toBeUndefined();
  expect(b.getSnapshot().action?.message).toContain("Private files retained");
});

it("rejects a concurrently replaced registration before sending a mutation", async () => {
  const f = await fixture(); f.browser.beginAction("remove"); f.projects[0].identity = "replacement";
  f.browser.confirmAction(); await settle(f.browser);
  expect(f.browser.getSnapshot().action?.message).toContain("registration changed");
  expect(f.requests.some(r => r.op === "project.remove")).toBe(false);
});

it("rejects project confirmations across a service reconnect", async () => {
  const f = await fixture(); f.browser.beginAction("pause"); f.control.dispose();
  await vi.waitFor(() => expect(f.browser.getSnapshot().observations[0].health).toBe("reconnecting"));
  f.browser.retryNow(); await vi.waitFor(() => expect(f.browser.getSnapshot().observations[0].health).toBe("connected"));
  f.browser.confirmAction();
  expect(f.browser.getSnapshot().action?.message).toContain("Service changed");
  expect(f.requests.some(r => r.op === "reconcile")).toBe(false);
});

it("keeps context and reload guidance after a failed shell", async () => {
  const f = await fixture(vi.fn(async () => { throw new Error("Project shell exited with status 7."); }));
  f.browser.beginAction("pause"); f.browser.confirmAction(); await settle(f.browser);
  f.browser.beginAction("shell"); f.browser.confirmAction(); await settle(f.browser);
  expect(f.browser.getSnapshot()).toMatchObject({ scope: { profile: "a" }, actions: true });
  expect(f.browser.getSnapshot().action?.message).toContain("status 7");
  expect(f.browser.getSnapshot().action?.message).toContain("Reload project");
});

it("does not mutate after detach while checking project status", async () => {
  const f = await fixture();
  let release!: () => void;
  f.hooks.beforeStatus = () => new Promise(resolve => { release = resolve; });
  f.browser.beginAction("pause"); f.browser.confirmAction();
  await vi.waitFor(() => expect(release).toBeTypeOf("function"));
  f.browser.dispose(); release();
  await vi.waitFor(() => expect(f.browser.getSnapshot().action).toBeUndefined());
  expect(f.requests.some(r => r.op === "reconcile")).toBe(false);
});

it("reports a failed preflight as no action sent", async () => {
  const f = await fixture();
  f.hooks.beforeStatus = async () => { f.control.dispose(); };
  f.browser.beginAction("pause"); f.browser.confirmAction(); await settle(f.browser);
  expect(f.browser.getSnapshot().action?.message).toContain("No project action was sent");
  expect(f.browser.getSnapshot().action?.message).not.toMatch(/outcome.*unknown/i);
  expect(f.requests.some(r => r.op === "reconcile")).toBe(false);
});

it.each([false, true])("keeps shell outcome known and refreshes the current client after reconnect, failed=%s", async failed => {
  let finish!: () => void;
  const f = await fixture(vi.fn(() => new Promise<void>((resolve, reject) => { finish = () => failed ? reject(new Error("Project shell exited with status 7.")) : resolve(); })));
  f.browser.beginAction("pause"); f.browser.confirmAction(); await settle(f.browser);
  f.browser.beginAction("shell"); f.browser.confirmAction();
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  f.control.dispose();
  await vi.waitFor(() => expect(f.browser.getSnapshot().observations[0].health).toBe("reconnecting"));
  f.browser.retryNow();
  await vi.waitFor(() => expect(f.browser.getSnapshot().observations[0].health).toBe("connected"));
  finish(); await settle(f.browser);
  const message = f.browser.getSnapshot().action?.message;
  expect(message).not.toContain("Outcome unknown");
  expect(message).not.toContain("Status refresh failed");
  expect(message).toContain(failed ? "Terminal restored" : "Shell exited");
});

it("targets newly registered project login without leaving onboarding", async () => {
  const f = await fixture();
  f.browser.openOnboarding();
  f.projects[1].runtimes = ["codex", "claude-code"];
  expect(await f.browser.prepareOnboardingAccess("b")).toMatchObject({ profile: "b", runtimes: ["codex", "claude-code"] });
  expect(f.browser.getSnapshot().onboarding).toBe(true);
  f.browser.beginAction("login-codex");
  f.browser.confirmAction(); await settle(f.browser);
  expect(f.shell).toHaveBeenCalledWith("b", "b", expect.any(AbortSignal), "codex");
  expect(f.browser.getSnapshot().onboarding).toBe(true);
  expect(f.projects[0].paused).toBeUndefined();
});

// Start's own checks block the screen on Windows, so the busy view has to draw before them (OS-2981).
it("draws the busy view before a start runs", async () => {
  const start = vi.fn(async () => {});
  const browser = new Browser([{ id: "local", name: "Local", transport: "pipe", endpoint: "local", start, open: async () => { throw new Error("offline"); } }]);
  cleanups.push(() => browser.dispose());
  browser.beginAction("start"); browser.confirmAction();
  await new Promise(resolve => setImmediate(resolve));
  expect(browser.getSnapshot().action?.busy).toBe(true); expect(start).not.toHaveBeenCalled();
  await settle(browser); expect(start).toHaveBeenCalledOnce();
  // Quitting right after the confirmation still starts it, and leaves the result for the shell.
  browser.dismissAction(); browser.beginAction("start"); browser.confirmAction();
  const starting = browser.starting; browser.dispose();
  expect(await starting).toBe("Service started."); expect(start).toHaveBeenCalledTimes(2);
});

it("offers no start or saved logs on an SSH target that can't be reached", async () => {
  let failure: Error = new ServiceTransportError("SSH to vm failed.");
  const browser = new Browser([{ id: "vm", name: "vm", transport: "ssh", endpoint: "ssh vm", start: async () => {}, savedLogs: async () => ({ entries: [], cursor: 0, gap: false }), open: async () => { throw failure; } }]);
  cleanups.push(() => browser.dispose()); browser.start();
  await vi.waitFor(() => expect(browser.getSnapshot().observations[0].failure).toBe("unreachable"));
  for (const kind of ["start", "logs"] as const) expect(browser.unavailable(kind)).toBe("vm isn't connected. Fix the connection first.");
  failure = new RemoteServiceUnavailableError("Service unavailable."); browser.retryNow();
  await vi.waitFor(() => expect(browser.getSnapshot().observations[0].failure).toBe("stopped"));
  for (const kind of ["start", "logs"] as const) expect(browser.unavailable(kind)).toBeUndefined();
  expect(browser.unavailable("stop")).toBe("The service isn't running.");
  // Reading logs changes nothing, so a lost reply is a plain failure.
  browser.targets[0].savedLogs = async () => { throw new ServiceReplyLostError("Remote vm did not answer within 30 seconds."); };
  browser.beginAction("logs"); await settle(browser);
  expect(browser.getSnapshot().action).toMatchObject({ message: "Remote vm did not answer within 30 seconds.", outcome: "failed" });
});

it("offers an SSH target's start and saved logs only once this connection found its service stopped (OS-2981)", async () => {
  const f = await fixture(), reason = "vm isn't connected yet.";
  let open: () => Promise<ServiceClient> = () => new Promise(() => {}), client!: ServiceClient;
  const vm = { id: "vm", name: "vm", transport: "ssh", endpoint: "ssh vm", start: async () => {}, savedLogs: async () => ({ entries: [], cursor: 0, gap: false }), open: () => open() };
  const other = { id: "other", name: "other", transport: "unix", endpoint: "other", open: async () => { throw new Error("offline"); } };
  const browser = new Browser([vm, other]); cleanups.push(() => browser.dispose());
  const offered = (value?: string) => { for (const kind of ["start", "logs"] as const) expect(browser.unavailable(kind)).toBe(value); };
  const stopped = async () => { throw new RemoteServiceUnavailableError("Service unavailable."); };
  browser.start(); offered(reason);
  // An incompatible service is still running, so a second one can't start; its logs read fine.
  open = async () => { throw new ServiceCompatibilityError("Incompatible running service."); }; browser.retryNow();
  await vi.waitFor(() => expect(browser.getSnapshot().observations[0].health).toBe("incompatible"));
  expect(browser.unavailable("start")).toBe("The running service is incompatible. Stop it with its own CLI, then press f."); expect(browser.unavailable("logs")).toBeUndefined();
  open = stopped; browser.retryNow(); await vi.waitFor(() => expect(browser.getSnapshot().observations[0].failure).toBe("stopped")); offered();
  // Another environment in between: what was seen before is old.
  open = () => new Promise(() => {});
  browser.select({ connection: 1, details: true }); browser.select({ connection: 0, details: true }); offered(reason);
  // A lost connection says nothing about the service either.
  open = async () => client = await f.connection.open(new AbortController().signal);
  // Confirmed after the service came back by itself: nothing starts.
  browser.retryNow(); await vi.waitFor(() => expect(browser.getSnapshot().observations[0].failure).toBeUndefined());
  await vi.waitFor(() => expect(browser.getSnapshot().observations[0].health).toBe("connected"));
  expect(browser.unavailable("start")).toBe("Service already running.");
  client.close(); await vi.waitFor(() => expect(browser.getSnapshot().observations[0].health).toBe("reconnecting")); offered(reason);
  // A service that answered isn't stopped, though its view is still loading.
  open = stopped; browser.retryNow(); await vi.waitFor(() => expect(browser.getSnapshot().observations[0].failure).toBe("stopped"));
  open = async () => { const opened = await f.connection.open(new AbortController().signal); opened.subscribe = () => new Promise(() => {}); return opened; };
  browser.retryNow(); await vi.waitFor(() => expect(browser.unavailable("start")).toBe(reason));
});

// The busy view draws first, and the service can answer in that moment (OS-2981).
it("starts nothing when the service comes back just before the start is sent", async () => {
  const f = await fixture(), start = vi.fn(async () => {}); let up = false;
  const browser = new Browser([{ ...f.connection, start, open: signal => up ? f.connection.open(signal) : Promise.reject(new ServiceUnavailableError("Service unavailable.")) }]);
  cleanups.push(() => browser.dispose()); browser.start();
  await vi.waitFor(() => expect(browser.getSnapshot().observations[0].failure).toBe("stopped"));
  browser.beginAction("start"); browser.confirmAction(); expect(browser.getSnapshot().action?.busy).toBe(true);
  up = true; browser.retryNow(); await settle(browser);
  expect(start).not.toHaveBeenCalled(); expect(browser.getSnapshot().action).toMatchObject({ message: "Service already running.", outcome: "failed" });
});

// A Windows job that keeps the service: said in the result, since the TUI holds the console (OS-2785).
it("shows what a service start warned about", async () => {
  const start = vi.fn<() => Promise<string>>().mockResolvedValueOnce("The service stops when the terminal closes.").mockResolvedValueOnce("").mockRejectedValueOnce(new Error("Service start failed."));
  const browser = new Browser([{ id: "local", name: "Local", transport: "pipe", endpoint: "local", start, open: async () => { throw new Error("offline"); } }]);
  cleanups.push(() => browser.dispose());
  browser.beginAction("start"); browser.confirmAction(); await settle(browser);
  expect(browser.getSnapshot().action).toMatchObject({ message: "Service started. The service stops when the terminal closes.", outcome: undefined });
  // The error it answered goes with the result, so one that follows is a new one.
  await vi.waitFor(() => expect(browser.getSnapshot().error).toBeTruthy());
  let error: string | undefined = "none seen"; const stop = browser.subscribe(() => { if (error === "none seen" && browser.getSnapshot().action?.outcome) error = browser.getSnapshot().error; });
  browser.dismissAction(); browser.beginAction("start"); browser.confirmAction(); await settle(browser); stop();
  expect(browser.getSnapshot().action).toMatchObject({ message: "Service started.", outcome: "done" }); expect(error).toBeUndefined();
  browser.dismissAction(); browser.beginAction("start"); browser.confirmAction(); await settle(browser);
  expect(browser.getSnapshot().action).toMatchObject({ message: "Service start failed.", outcome: "failed" });
  expect(browser.starting).toBeUndefined();
  // A lost reply may have left a running service, so it isn't marked as failed.
  start.mockRejectedValueOnce(new ServiceReplyLostError("Remote vm did not answer within 60 seconds."));
  browser.dismissAction(); browser.beginAction("start"); browser.confirmAction(); const lost = browser.starting; await settle(browser);
  const message = "Outcome unknown. Inspect status before retrying. Remote vm did not answer within 60 seconds.";
  expect(browser.getSnapshot().action).toMatchObject({ message, outcome: undefined }); expect(await lost).toBe(message);
});

it.each([
  ["warning", (resolve: (warning: string) => void) => resolve("The service stops when the terminal closes."), "Service started. The service stops when the terminal closes."],
  ["failure", (_resolve: (warning: string) => void, reject: (error: Error) => void) => reject(new Error("Service start failed.")), "Service start failed."],
  ["success", (resolve: (warning: string) => void) => resolve(""), "Service started."],
])("keeps a start's %s for the shell after a detach", async (_name, finish, line) => {
  let settle!: () => void;
  const start = vi.fn(() => new Promise<string>((resolve, reject) => { settle = () => finish(resolve, reject); }));
  const target = { id: "local", name: "Local", transport: "pipe", endpoint: "local", start, open: async () => { throw new Error("offline"); } };
  const browser = new Browser([target]);
  browser.beginAction("start"); browser.confirmAction();
  await vi.waitFor(() => expect(start).toHaveBeenCalled());
  browser.dispose(); settle();
  // Also when it settles before the renderer has restored the shell.
  await new Promise(resolve => setImmediate(resolve));
  expect(await browser.starting).toBe(line);
  // A detach before the start runs.
  start.mockImplementation(() => new Promise<string>((resolve, reject) => finish(resolve, reject)));
  const early = new Browser([target]);
  early.beginAction("start"); early.confirmAction(); early.dispose();
  expect(await early.starting).toBe(line);
});
