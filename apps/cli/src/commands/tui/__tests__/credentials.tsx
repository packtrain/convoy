import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import assert from "node:assert/strict";
import { render } from "ink";
import { App } from "../app.js";
import { Browser } from "../workflow.js";
import { plain } from "../formatters.js";
import { gateInput, settle } from "./test-helpers.js";
import { serviceServer } from "../../service/server.js";
import { listenTestService, testServiceKey } from "../../../__tests__/test-service.js";
import { ServiceClient } from "../../service/client.js";
import { REGISTRATION_CHANGED, RemoteServiceUnavailableError } from "../../service/errors.js";
import type { Binding, CredentialMutation, ManagedCredentialStatus } from "../../../lib/config/credentials/validators.js";

const scenario = process.argv[2];
const SECRET = "sk-FIXTURE-SECRET-0123456789";
const directory = await mkdtemp(join(tmpdir(), "tui-credentials-"));
const requests: CredentialMutation[] = [];
const allowed: string[] = [];
const reconciles: unknown[] = [];
// Offline scenarios: `down` refuses the attach as a stopped service does; `readStatus` replaces the next status read.
let down = scenario === "offline", readStatus: (() => Promise<void>) | undefined, client: ServiceClient | undefined;
const loadingFrames: string[] = [];
let frameAtRead = "", statusReads = 0, failStatus = scenario === "status-error";
const reject = scenario === "rejection";
// In-memory stand-in for the environment's credential store and its service.
const entries: Record<string, { region?: string; provider: string; auth?: "iam"; enabled: boolean; revision: number; retained: number[] }> = {
  "work-openai": { provider: "openai", enabled: true, revision: 2, retained: [1, 2] },
  "work-old": { provider: "openai", enabled: true, revision: 1, retained: [1] },
  ...(scenario === "keyless" ? { "team-role": { provider: "bedrock", region: "us-east-1", auth: "iam" as const, enabled: true, revision: 1, retained: [1] } } : {}),
};
const bindings: Record<string, Record<string, Binding>> = { codex: { a: { mode: "managed", name: "work-openai" }, b: { mode: "managed", name: "work-old" } }, "claude-code": {}, cursor: {}, antigravity: {} };
if (scenario === "unknown-mode") { for (const name of Object.keys(entries)) delete entries[name]; bindings.codex = {}; }
const applied = structuredClone(bindings);
const descriptor = (binding?: Binding) => binding && (binding.mode === "managed" ? { mode: entries[binding.name].enabled ? "managed" as const : "disabled" as const, name: binding.name, revision: entries[binding.name].revision } : { mode: binding.mode });
const auth = (source: typeof bindings, profile: string) => {
  const claude = descriptor(source["claude-code"][profile]);
  const codex = descriptor(source.codex[profile]);
  const cursor = descriptor(source.cursor[profile]);
  const antigravity = descriptor(source.antigravity[profile]);
  return claude || cursor || antigravity
    ? { ...(codex ?? { mode: "native" as const }), ...(claude ? { claude } : {}), ...(cursor ? { cursor } : {}), ...(antigravity ? { antigravity } : {}) } : codex;
};
const status = async (): Promise<ManagedCredentialStatus> => {
  // On Windows the read blocks the screen, so what it says has to be drawn before (OS-2981).
  if (scenario === "status-error" && !statusReads) frameAtRead = frame;
  statusReads++;
  // Fails only after the connection is back (OS-2981).
  if (scenario === "status-reconnect" && statusReads === 1) { await settle(700); throw new Error("Service connection lost."); }
  const replaced = readStatus; readStatus = undefined;
  const stored = structuredClone(entries); // What this read saw, however late it answers.
  await replaced?.();
  if (failStatus) { failStatus = false; throw new Error("Permission denied reading credentials-v1.json"); }
  return { service: !down, compatible: scenario !== "shared-stale", configurationError: false,
    entries: Object.entries(stored).map(([name, e]) => ({ name, provider: e.provider, ...(e.region ? { region: e.region } : {}), auth: e.auth ?? "api-key", billing: "API usage", enabled: e.enabled, revision: e.revision, retainedRevisions: e.retained })),
    projects: ["a", "b"].map(profile => ({ identity: identities[profile], profiles: [profile], state: "online", verified: false,
      desired: auth(bindings, profile), applied: auth(applied, profile), pending: JSON.stringify(auth(bindings, profile)) !== JSON.stringify(auth(applied, profile)) })) };
};
const identities: Record<string, string> = { a: "a".repeat(64), b: "b".repeat(64) };
const failed = new Map<string, string>(); // Projects whose connection failed, with the reason.
const pending = new Set<string>(); // Projects whose reload the service hasn't applied.
const snapshot = () => ({ pid: process.pid, stopping: false, profiles: ["a", "b"].map(profile => ({ profile, identity: identities[profile], status: failed.has(profile) ? "failed" as const : "online" as const, ...(failed.has(profile) ? { warning: failed.get(profile) } : {}), attempts: 1, activeRuns: 0, ...(pending.has(profile) ? { pending: true } : {}),
  // Runtime rows in Details (OS-2502).
  ...(scenario.startsWith("details") ? { versions: { codex: "0.142.3", "claude-code": "2.1.4" }, logins: { codex: "signed-in" as const, "claude-code": "signed-out" as const }, desiredAuth: auth(bindings, profile) } : {}) })) });
const serviceKey = testServiceKey();
const control = serviceServer(snapshot, async request => {
  if (request.op === "status") return snapshot();
  if (request.op === "inspect") return { result: { nodeVersion: process.version, profiles: [] } };
  if (request.op === "reconcile" && request.identity !== identities[request.profile!]) throw new Error(REGISTRATION_CHANGED);
  if (request.op === "reconcile") { reconciles.push({ profile: request.profile, interrupt: request.interrupt }); return { registered: true, applied: true }; }
  if (request.op !== "credentials.mutate" || !request.credentials) return { result: { page: [], isDone: true, continueCursor: "" } };
  const change = request.credentials;
  requests.push(change);
  if (reject) throw new Error("Managed credentials require a registered isolated profile.");
  if (scenario === "add-rejected") throw new Error("Managed Anthropic keys require an updated launcher. Follow the VM upgrade instructions.");
  if (change.action === "bind") bindings[change.runtime ?? "codex"][change.profile] = change.binding;
  if (change.action === "add") entries[change.name] = { provider: change.provider ?? change.aws?.provider ?? "openai", region: change.aws?.region, auth: change.aws?.auth, enabled: true, revision: 1, retained: [1] };
  if (change.action === "rotate") { const e = entries[change.name]; e.enabled = true; if (!e.auth) { e.revision = Math.max(...e.retained) + 1; e.retained.push(e.revision); } }
  if (change.action === "rollback") entries[change.name].revision = change.revision;
  if (change.action === "disable") entries[change.name].enabled = false;
  if (change.action === "remove") delete entries[change.name];
  return { registered: true, applied: false };
}, () => {}, serviceKey);
const socket = await listenTestService(control.server, directory, serviceKey);
const connection = { id: "fixture", name: "Fixture", transport: "docker", endpoint: socket, ...(scenario === "unknown-mode" ? {} : { mode: scenario.startsWith("shared") || scenario === "details-shared" ? "shared" as const : "isolated" as const }), open: async (signal: AbortSignal) => { if (scenario === "status-reconnect") await settle(400); if (down) throw new RemoteServiceUnavailableError("Service unavailable."); return client = await ServiceClient.open(socket, signal); }, shell: async () => {},
  ...(scenario === "unsupported" ? {} : { credentials: { status, ...(scenario === "add-iam" ? {} : { allowDomain: async (host: string) => { allowed.push(host); } }) } }) };
if (scenario === "pty") {
  // credentials-terminal.py drives the production render loop in a real PTY.
  const { run } = await import("../render.js");
  gateInput();
  await run([connection]);
  control.server.close();
  assert.deepEqual(requests, [{ action: "bind", profile: "b", identity: "b".repeat(64), binding: { mode: "managed", name: "work-openai" } }, { action: "rotate", name: "work-openai", secret: SECRET }]);
  assert.equal(process.stdin.isRaw, false);
  console.log("PTY_CREDENTIALS_OK");
  process.exit(0);
}
const shells: unknown[][] = [];
// details-shared signs in through a terminal handoff; the others never hand it off.
const browser = scenario === "details-shared"
  ? new Browser([{ ...connection, shell: async (...args: unknown[]) => { shells.push(args.filter(arg => !(arg instanceof AbortSignal))); } }], 0, async operation => operation(new AbortController().signal))
  : new Browser([connection]);
let retries = 0;
const retry = browser.retryNow.bind(browser);
browser.retryNow = () => { retries++; retry(); };
const stdout = Object.assign(new PassThrough(), { columns: scenario === "details-narrow" ? 45 : 110, rows: 34, isTTY: true });
const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
let frame = "", screen = "", leaked = false;
stdout.on("data", chunk => { const text = plain(chunk.toString()); if (text.includes(SECRET.slice(3, 12))) leaked = true; if (text.includes("Loading status…")) loadingFrames.push(text); if (text.trim()) { frame = text; screen = stripVTControlCharacters(chunk.toString()); } });
const instance = render(<App browser={browser} />, { stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream, debug: true, exitOnCtrlC: false, patchConsole: false });
async function key(...values: string[]) { for (const value of values) { stdin.write(value); await settle(60); } }
async function until(text: string) {
  const deadline = Date.now() + 4000;
  while (!frame.includes(text)) { if (Date.now() > deadline) throw new Error(`Missing ${text}\n${frame}`); await settle(20); }
  await settle(50);
}
const [TAB, ENTER, ESC, UP, DOWN, LEFT, RIGHT, DEL] = ["\t", "\r", "\u001b", "\u001b[A", "\u001b[B", "\u001b[D", "\u001b[C", "\u007f"];
try {
  browser.start();
  await settle(300);
  if (scenario === "unsupported") {
    await key("c"); await until("Runtime credentials are unavailable");
    assert(frame.includes("convoy keys"), frame);
    await key(ESC, DOWN, DOWN, "a"); await until("Assign or unassign credentials");
    await key("c"); await until("Runtime credentials need a shared environment, a managed Docker target");
    assert.equal(browser.getSnapshot().credentials, undefined);
  } else if (scenario === "details") {
    // Isolated: one row per runtime and project, LOGIN right of PROJECT; the first row is selected with its actions below it.
    await until("RUNTIME      VERSION  PROJECT  LOGIN       CREDS");
    assert(/Codex {8}0\.142\.3 {2}a {8}signed in {3}key work-openai/.test(screen), screen);
    await key(TAB); await until("[l] Sign in   [c] Assign credential   [x] Unassign");
    await key("x"); await until("[ Unassigned · runtime disabled ▾ ]");
    assert.equal(browser.getSnapshot().scope.profile, "a"); assert.equal(browser.getSnapshot().credentials, "editing");
    await key(TAB, TAB, TAB, TAB, ENTER); await until("Saved 1 change for a.");
    assert.deepEqual(requests, [{ action: "bind", profile: "a", identity: "a".repeat(64), binding: { mode: "disabled" } }]);
  } else if (scenario === "details-narrow") {
    // 43 content columns: the project row's three actions wrap instead of clipping.
    await settle(200); await key(TAB); await until("[l] Sign in");
    assert(frame.includes("[c] Assign credential") && frame.includes("[x] Unassign"), screen);
  } else if (scenario === "details-shared") {
    // Shared: LOGIN is environment-wide, left of PROJECT; Sign in on a row runs once for the environment, confirms, then reloads every project.
    await until("[l] Sign in");
    assert(frame.includes("RUNTIME      VERSION  LOGIN       PROJECT  CREDS"), screen);
    const y = screen.split("\n").findIndex(line => line.includes("[l] Sign in")), x = screen.split("\n")[y].indexOf("[l] Sign in") + 1;
    await key(`\u001b[<0;${x + 1};${y + 1}M\u001b[<0;${x + 1};${y + 1}m`); await until("Sign in to Codex once for every project in Fixture?");
    assert(frame.includes("2 projects reload") && frame.includes("[ Sign in ]"), frame);
    failed.set("b", "Old failure."); control.publish(); await until("! b: Old failure.");
    await key(TAB, ENTER); await until("Signed in to Codex. Reloaded 2 projects in Fixture;");
    // The result stands alone: an older notice or the toolbar would compete with it.
    assert(!frame.includes("[s] Inspect status") && !frame.includes("[w] all notices") && !frame.includes("Old failure."), screen);
    // A failure after it is news, and w opens it.
    failed.set("a", "New failure."); control.publish(); await until("! a: New failure."); assert(frame.includes("[w] all notices") && !frame.includes("Old failure.") && frame.includes("Signed in to Codex."), screen);
    await key("w"); await until("Warning details"); assert(frame.includes("New failure.") && frame.includes("Old failure."), screen); await key(ESC); await until("Signed in to Codex.");
    assert.deepEqual(shells, [["a", "a".repeat(64), "codex"]]);
    assert.deepEqual(reconciles, [{ profile: "a", interrupt: true }, { profile: "b", interrupt: true }]);
    browser.select({ connection: 0, profile: "a", details: false }); browser.showActions(true); await settle(100);
    assert(!frame.includes("Log in to Codex"), "A shared project's Actions leave Sign in to Details");
  } else if (scenario === "status-reconnect") {
    await key("c"); await until("work-openai · OpenAI key · enabled"); assert.equal(statusReads, 2);
  } else if (scenario === "offline") {
    const health = (value: string) => { const at = Date.now() + 4000; return (async () => { while (browser.getSnapshot().observations[0].health !== value) { if (Date.now() > at) throw new Error(`Not ${value}\n${frame}`); await settle(20); } await settle(120); })(); };
    const drop = async () => { down = true; client!.close(); await health("reconnecting"); browser.retryNow(); while (browser.getSnapshot().observations[0].failure !== "stopped") await settle(20); await settle(80); };
    const restore = async () => { down = false; browser.retryNow(); await health("connected"); };
    // The store reads fine without a service, so its answer is old once one runs.
    await key("c"); await until("work-openai · OpenAI key · enabled"); assert.equal(statusReads, 1);
    await key(DOWN); assert(!frame.includes("Enter to assign"), "Enter opens nothing offline: " + screen);
    await restore(); assert.equal(statusReads, 2, "A new connection reads the status again");
    assert(!frame.includes("Start the service"), screen);
    await drop(); await restore(); assert.equal(statusReads, 3, "Each new connection does");
    // An answer from before the reconnect doesn't replace the newer one.
    await drop(); let answer!: () => void;
    readStatus = () => new Promise(resolve => { answer = resolve; });
    await key("f"); await until("Loading status…");
    entries["work-openai"].revision = 7; await restore(); await until("rev 7");
    answer(); await settle(120); assert(frame.includes("rev 7"), "The late answer is dropped: " + screen);
    // A store that can't be read is its own problem, and may be why nothing runs.
    await drop(); readStatus = async () => { throw new Error("Invalid credential store"); };
    await key("f"); await until("✗ Cannot read credential status: Invalid credential store Press f to retry.");
    // A project's editor doesn't open for a change the service would refuse.
    await key("f"); await settle(100);
    browser.select({ connection: 0, profile: "a", details: false }); browser.showActions(true); await settle(100);
    await key("c"); await until("Start the service to change credentials.");
    assert(frame.includes("[c] Assign or unassign credentials · unavailable"), screen); assert.equal(browser.getSnapshot().credentials, undefined);
    browser.showCredentials(true); await settle(80); assert.equal(browser.getSnapshot().credentials, undefined);
    // Its key also works under the resize notice, whose footer offers it.
    browser.select({ connection: 0, details: true }); await key("c"); stdout.rows = 18; stdout.emit("resize"); await until("Resize to 45×12"); await until("[f] refresh");
    { const before = statusReads; await key("f"); await settle(100); assert(statusReads > before, "f reads again: " + screen); }
    stdout.rows = 34; stdout.emit("resize"); browser.select({ connection: 0, profile: "a", details: false }); browser.showActions(true); await settle(100);
    // One already open keeps its draft, and saves once the service is back.
    await restore(); await key("c"); await until("[ work-openai ▾ ]");
    await key(ENTER, DOWN, ENTER); await until("[ work-old ▾ ]");
    await drop(); await until("! Start the service to change credentials.");
    await key(TAB, TAB, TAB, TAB, ENTER); await settle(100);
    assert(frame.includes("[ work-old ▾ ]") && frame.includes("unsaved"), screen); assert.deepEqual(requests, []);
    await restore(); await key(ENTER); await until("Saved 1 change for a.");
    assert.deepEqual(requests, [{ action: "bind", profile: "a", identity: "a".repeat(64), binding: { mode: "managed", name: "work-old" } }]);
    // A draft for the project that was here never lands on another one that took its name.
    await key(ESC); await settle(80); if (!frame.includes("Credentials · a")) await key("c");
    await until("[ work-old ▾ ]"); await key(TAB, TAB, ENTER, UP, ENTER); await until("unsaved");
    await drop(); identities.a = "c".repeat(64); await restore();
    await until("! a: the registration changed, so its unsaved changes were dropped."); assert(!frame.includes("unsaved · "), screen);
    await key(TAB, TAB, TAB, TAB, ENTER); await settle(100); assert.equal(requests.length, 1, "Nothing is saved for the replacement");
    // Nor does an open list's choice, though its row is still on the screen; the keys shown are the new project's.
    await key(TAB, TAB, ENTER); await until("Codex credential");
    identities.a = "d".repeat(64); delete bindings.codex.a; control.publish();
    await until("! a: the registration changed."); assert(!frame.includes("Codex credential"), screen); await until("[ Native login (private shell) ▾ ]");
    await key(ESC); await settle(80); assert.equal(requests.length, 1); if (!frame.includes("Credentials · a")) await key("c");
    await until("[ Native login (private shell) ▾ ]"); assert(!frame.includes("the registration changed"), "Only the editor that was open says so: " + screen);
    // Runtime access reads accounts and credentials, so it waits for the connection too.
    await key(ESC); await drop(); browser.showActions(true); await settle(80);
    await key("t"); await settle(80); assert.equal(browser.getSnapshot().onboarding, undefined, screen);
    assert(frame.includes("[t] Runtime access · unavailable"), screen);
  } else if (scenario === "unknown-mode") {
    // Until something reports the mode, nothing is promised about who shares a login.
    await key("c"); await until("No managed credentials yet."); assert(!/private|this account/.test(frame), screen);
    browser.select({ connection: 0, profile: "a", details: false }); browser.showActions(true); await until("[h] Project shell");
    await key("c"); await until("Credentials · a"); assert(frame.includes("[ Native login ▾ ]"), screen);
  } else {
    // A read that fails before the first connect is repeated once connected.
    if (scenario === "status-error") await until("● connected");
    await key("c");
    if (scenario === "status-error") { await until("✗ Cannot read credential status: Permission denied reading credentials-v1.json");
      assert(frameAtRead.includes("Loading status…"), frameAtRead);
      assert(!loadingFrames.some(text => text.includes("[Enter] open") || text.includes("[↑/↓] select")), "Nothing to open before the first read");
      // A long refusal must leave the panel the rows it needs at 80×24.
      const snapshot = structuredClone(browser.getSnapshot());
      // Pinned: the service's own updates would undo these edits.
      browser.getSnapshot = () => snapshot;
      snapshot.error = `Cannot attach: Permission denied reading credentials-v1.json. ${"Only your account may open it. ".repeat(6)}`;
      snapshot.observations[0].profiles[0].warning = "Codex is not logged in for this project.";
      snapshot.stale = true; snapshot.observations[0].health = "reconnecting";
      stdout.columns = 80; stdout.rows = 24; stdout.emit("resize"); await until("Credentials can't be read until Fixture connects.");
      assert(!frame.includes("Cannot read credential status"), "One reason shows once: " + screen);
      assert(frame.includes("[d] Details has the full message") && !frame.includes("Resize to"), screen);
      // Three lines fit as they are.
      snapshot.error = "Cannot attach: SSH to dev@build-box.example.com failed: Connection refused. Check that the machine is on and that its address is right. Retrying…";
      stdout.emit("resize"); await until("Connection refused.");
      assert(frame.includes("Retrying…") && !frame.includes("[d] Details has"), screen);
      // A two-line error, then an ordinary disconnect, keep the panel too.
      snapshot.error = "Cannot attach: the service did not answer at all in the time it had, before its deadline.";
      stdout.emit("resize"); await until("before its deadline");
      assert(!frame.includes("Resize to"), screen);
      snapshot.error = "Service disconnected. Reconnecting…"; stdout.emit("resize"); await until("Service disconnected.");
      assert(!frame.includes("Resize to"), screen);
      await key("f");
    }
    await until("work-openai · OpenAI key · enabled · 1 assigned");
    const reads = statusReads;
    if (scenario === "status-error") { assert.equal(statusReads, 2); assert.equal(retries, 0, "f rereads status only");
      assert(!frame.includes("[w] all notices"), screen);
      // Without a connection every change would be refused after the user typed it, so no form opens (OS-2981).
      assert(frame.includes("+ Add credential · unavailable") && frame.includes("Credentials can't be changed until Fixture connects."), screen);
      await key(ENTER, "n", DOWN, ENTER, "o"); assert(!frame.includes("[ Review ]") && !frame.includes("Save changes") && !frame.includes("New API key"), screen);
      // An SSH read would wait for the same failure again.
      browser.targets[0].transport = "ssh"; browser.getSnapshot().observations[0].failure = "unreachable"; await key(UP, "f"); assert.equal(statusReads, 2); assert.equal(retries, 1, "f retries the connection here"); stdout.emit("resize"); await settle(80);
      assert(frame.includes("[f] retry") && frame.includes("[f] Retry") && !frame.includes("[f] refresh") && !frame.includes("Loading status…"), screen);
      browser.targets[0].transport = "docker"; browser.getSnapshot().observations[0].failure = "stopped"; await key(DOWN); assert(frame.includes("Start the service to change credentials."), screen);
      await key("w"); await until("Codex is not logged in for this project."); }
    else if (scenario === "mouse") {
      // SGR press and release at the first cell of `text`.
      const click = async (text: string) => {
        const y = screen.split("\n").findIndex(line => line.includes(text));
        if (y < 0) throw new Error(`Missing ${text}\n${screen}`);
        const x = screen.split("\n")[y].indexOf(text) + 1;
        await key(`\u001b[<0;${x + 1};${y + 1}M\u001b[<0;${x + 1};${y + 1}m`);
      };
      await click("work-old · OpenAI key · enabled"); await until("Assignments · work-old");
      assert(!frame.includes("Assign work-old ·"), "The first click on a credential only selects it");
      await click("work-old · OpenAI key · enabled"); await until("Assign work-old");
      await key(ESC); await until("Assignments · work-old");
      await click("[o] Rotate"); await until("Rotate work-old");
      await key(ESC); await until("Assignments · work-old");
      await key(UP, UP); await until("[Enter/n] Add credential");
      const before = statusReads;
      await click("[f] Refresh"); await settle(100);
      assert.equal(statusReads, before + 1, "Clicking [f] Refresh rereads status");
      await click("+ Add credential"); await until("Add credential · Fixture");
      const form = screen.split("\n"), heading = form.findIndex(line => line.includes("Add credential · Fixture"));
      assert.equal(form[heading + 1].slice(form[heading].indexOf("Add credential")).trim(), "", "A blank line follows the form title:\n" + screen);
      await click("[ Review ]"); await until("✗ Name uses letters");
      await click("[ Cancel ]"); await until("work-openai · OpenAI key · enabled");
      assert.equal(requests.length, 0);
      // The editor separates its title and hints from the rows by a blank line.
      await click("work-old · OpenAI key · enabled"); await click("work-old · OpenAI key · enabled"); await until("Assign work-old");
      const lines = screen.split("\n"), hint = lines.findIndex(line => line.includes("Space toggle ·"));
      assert.equal(lines[hint + 1].slice(lines[hint].indexOf("Space toggle ·")).trim(), "", screen);
      // Discard drops the draft and leaves the editor.
      await key(" "); await until("unsaved");
      await click("[ Discard ]"); await until("Assignments · work-old");
      assert.equal(browser.getSnapshot().credentials, "view");
      // A clean editor's second button reads Back and leaves too.
      await click("work-old · OpenAI key · enabled"); await until("Assign work-old");
      await click("[ Save changes ]"); await until("! No changes to save.");
      await click("[ Back ]"); await until("Assignments · work-old");
      // A sidebar click on a dirty draft asks first, then goes where it was clicked.
      await click("work-old · OpenAI key · enabled"); await until("Assign work-old");
      await key(" "); await until("unsaved");
      await click("Actions"); await until("Save assignment changes?");
      await click("[ Discard and continue ]"); await settle(200);
      assert.equal(browser.getSnapshot().actions, true, screen); assert.equal(browser.getSnapshot().credentials, undefined);
      // On a clean editor the sidebar click goes straight there.
      await key("c"); await until("work-old · OpenAI key · enabled"); await key(DOWN, DOWN, ENTER); await until("Assign work-old");
      await click("Actions"); await settle(200);
      assert.equal(browser.getSnapshot().actions, true, screen);
      // So does the Add credential form, asking first when it holds input.
      await key("c"); await until("+ Add credential"); await click("+ Add credential"); await until("Add credential · Fixture");
      await key("x"); await click("Actions"); await until("Discard credential draft?");
      await click("[ Discard ]"); await settle(200);
      assert.equal(browser.getSnapshot().actions, true, screen);
      assert.equal(requests.length, 0);
    }
    else if (scenario === "vanish") {
      await key(DOWN, DOWN, ENTER); await until("Assign work-old");
      delete entries["work-old"]; delete bindings.codex.b; delete applied.codex.b;
      await key("f"); await until("OpenAI key · enabled · 1 assigned · rev 2");
      assert(!frame.includes("work-old"), frame);
      assert.equal(browser.getSnapshot().credentials, "view", "A vanished entry releases the lock");
      await key(ESC); assert.equal(browser.getSnapshot().credentials, "view", "Esc returns to the sidebar and keeps Credentials");
    } else if (scenario === "narrow-forms") {
      await key("n"); await until("Add credential · Fixture");
      // The form's last key hint is whole at 80 columns (OS-2981).
      stdout.columns = 80; stdout.emit("resize"); await settle(60);
      assert(/\[Ctrl\+C\] detach\s*$/m.test(screen), screen);
      stdout.columns = 110; stdout.emit("resize"); await settle(60);
      await key("k", "e", "e", "p"); await until("[ keep");
      stdout.columns = 44; stdout.emit("resize"); await until("Resize to 45");
      stdout.columns = 110; stdout.emit("resize"); await until("[ keep");
      await key(ESC); await until("Discard credential draft?"); await key(RIGHT, ENTER); await until("work-openai · OpenAI key · enabled");
      // A saved entry's keys wrap at 80 columns, and its editor's stay whole (OS-2981).
      await key(DOWN); stdout.columns = 80; stdout.emit("resize"); await settle(60);
      for (const hint of ["[Enter] Assign projects", "[b] Roll back", "[x] Disable", "[Del] Delete", "[n] Add", "[f] Refresh"]) assert(frame.includes(hint), screen);
      await key(ENTER); await until("[ Save changes ]"); assert(frame.includes("Enter activate · Esc back"), screen);
      await key(ESC); stdout.columns = 110; stdout.emit("resize"); await until("[Del] Delete");
      // Too short a panel shows only the resize notice, so its footer names no list key.
      stdout.rows = 18; stdout.emit("resize"); await until("Resize to 45×12"); assert(!frame.includes("[Enter] open") && !frame.includes("[↑/↓] select"), screen);
      stdout.rows = 34; stdout.emit("resize"); await until("[Del] Delete");
      await key("o"); await until("Affected assignments");
      stdin.write(SECRET); await settle(60);
      stdout.columns = 44; stdout.emit("resize"); await until("Resize");
      stdout.columns = 110; stdout.emit("resize"); await until("(masked): ****************");
      assert.equal(requests.length, 0);
    }
    else if (scenario === "assign" || scenario === "leave" || scenario === "rejection" || scenario === "narrow") {
      await key(DOWN, ENTER); await until("Assign work-openai");
      assert(frame.includes("[x] a · Codex") && frame.includes("[ ] b · Codex"), frame);
      await key(DOWN, " "); await until("unsaved · replaces work-old");
      await key("d", "q"); assert.equal(browser.getSnapshot().credentials, "editing", "A dirty draft locks tabs and detach shortcuts");
      if (scenario === "narrow") {
        stdout.columns = 44; stdout.emit("resize"); await until("Resize");
        await key(TAB, ENTER); assert.equal(requests.length, 0, "Hidden controls cannot save");
        stdout.columns = 110; stdout.emit("resize"); await until("unsaved · replaces work-old");
      }
      if (scenario === "leave") {
        await key(ESC); await until("Save assignment changes?");
        await key(ENTER); await until("unsaved · replaces work-old");
        await key(ESC, TAB, ENTER); await until("work-old · OpenAI key · enabled");
        assert.equal(requests.length, 0); assert.equal(browser.getSnapshot().credentials, "view");
      } else {
        await key(TAB, ENTER);
        if (scenario === "rejection") {
          await until("✗ Saved 0 of 1. b (Codex): Managed credentials require");
          assert(frame.includes("unsaved · replaces work-old"), "Draft retained after rejection");
        } else {
          await until("Saved 1 change for b.");
          assert(frame.includes("[ Reload project ]"), frame);
          await key(ENTER); await until("pending reconnect · [u] Reload project");
          assert.deepEqual(requests, [{ action: "bind", profile: "b", identity: "b".repeat(64), binding: { mode: "managed", name: "work-openai" } }]);
          assert.deepEqual(reconciles, [], "Close does not reload");
          assert(statusReads > reads, "Status reread after save");
          await key(ESC); await until("work-openai · OpenAI key · enabled · 2 assigned · rev 2");
        }
      }
    } else if (scenario === "add") {
      await key("n"); await until("Add credential · Fixture");
      await key("w", "o", "r", "k", "-", "m", TAB, RIGHT, TAB); await until("AWS Region (default us-east-1)");
      assert(frame.includes("(●) API key  ( ) Instance role"), frame);
      await key(TAB, TAB); // API key stays the default; Region left empty takes the default.
      stdin.write(SECRET); await settle(60); await key("q");
      await until("Region"); assert(frame.includes("**"), frame);
      await key(TAB, TAB, ENTER); await until("Allows bedrock-mantle.us-east-1.api.aws");
      await key(RIGHT, ENTER); await until("✓ Added work-m.");
      assert(frame.indexOf("✓ Added work-m.") < frame.indexOf("+ Add credential"), "Result leads the panel");
      assert.deepEqual(requests, [{ action: "add", name: "work-m", secret: SECRET + "q", aws: { provider: "mantle", region: "us-east-1" } }]);
      assert.deepEqual(allowed, ["bedrock-mantle.us-east-1.api.aws"]);
      await until("work-m · AWS Bedrock (Mantle)");
      await until("No assignments. Enter to assign projects.");
    } else if (scenario === "add-iam") {
      // A VM target: Instance role drops the API key field and sends no secret (OS-2734).
      await key("n"); await until("Add credential · Fixture");
      await key("w", "o", "r", "k", "-", "r", TAB, RIGHT, RIGHT); await until("(●) AWS Bedrock ");
      assert(frame.includes("Authentication") && frame.includes("(●) API key  ( ) Instance role"), frame);
      await key(TAB, RIGHT); await until("( ) API key  (●) Instance role");
      assert(!frame.includes("API key (masked)"), frame);
      await key(RIGHT); assert(frame.includes("(●) Instance role"), "→ keeps Instance role");
      await key(" "); await until("API key (masked)");
      await key(LEFT); assert(frame.includes("(●) API key"), "← keeps API key");
      await key(RIGHT); await until("(●) Instance role");
      await key(TAB, TAB, TAB, ENTER); await until("Key: none stored");
      assert(frame.includes("Provider: AWS Bedrock · Region us-east-1 · instance role") && frame.includes("Runtimes: Codex and Claude Code · Key: none stored"), frame);
      assert(frame.includes("Every assigned project uses the role attached to this machine.") && frame.includes("If outbound access is restricted"), frame);
      await key(RIGHT, ENTER); await until("✓ Added work-r.");
      assert.deepEqual(requests, [{ action: "add", name: "work-r", aws: { provider: "bedrock", region: "us-east-1", auth: "iam" } }]);
      await until("work-r · AWS Bedrock us-east-1 instance role · enabled · 0 assigned");
    } else if (scenario === "add-iam-docker") {
      // A Docker environment's firewall blocks the metadata address, so Instance role is refused there.
      await key("n"); await until("Add credential · Fixture");
      await key("w", "o", "r", "k", "-", "r", TAB, RIGHT, RIGHT, TAB, RIGHT); await until("✗ Not available in a Docker environment");
      assert(frame.includes("firewall blocks the instance") && frame.includes("Choose API key."), frame);
      assert(frame.indexOf("✗ Not available") < frame.indexOf("AWS Region"), "The error sits under Authentication");
      await key(TAB, TAB, TAB, ENTER); await settle(100);
      assert.equal(frame.split("Not available in a Docker environment").length, 2, "Review does not repeat the error");
      assert(!frame.includes("Add credential to Fixture") && frame.includes("Not available in a Docker environment"), frame);
      await key(UP, UP, UP, LEFT); await until("API key (masked)");
      assert(!frame.includes("Not available in a Docker environment"), "API key clears the error");
      assert.equal(requests.length, 0);
    } else if (scenario === "keyless") {
      // o on a keyless entry: a note while enabled, an Enable confirmation once disabled (OS-2734).
      await key(DOWN, DOWN, DOWN); await until("Assignments · team-role");
      assert(frame.includes("team-role · AWS Bedrock us-east-1 instance role · enabled · 0 assigned"), frame);
      assert(frame.includes("Managed credentials. Stored keys are never shown."), frame);
      assert(!frame.includes("[o] Rotate") && !frame.includes("[b] Roll back"), "An enabled keyless entry offers neither");
      await key("o"); await until("! team-role stores no key, so there is nothing to rotate.");
      await key("x"); await until("Disable team-role");
      assert(frame.includes("No project is assigned.") && !frame.includes("Affected assignments: none") && !frame.includes("After reload their runtime"), frame);
      await key(RIGHT, ENTER); await until("team-role · AWS Bedrock us-east-1 instance role · disabled");
      assert(frame.includes("✓ team-role disabled. No project is assigned."), frame);
      assert(frame.includes("[o] Enable") && !frame.includes("[b] Roll back") && !frame.includes("[x] Disable"), frame);
      await key("x"); await until("team-role is already disabled. Press o to enable it.");
      await key(ENTER, DOWN, " "); await until("team-role is disabled and cannot gain assignments. Press Esc, then o to");
      assert(frame.includes("Assign team-role · disabled · instance role · AWS Bedrock us-east-1"), frame);
      await key(ESC, "o"); await until("Enable team-role");
      assert(frame.includes("No project is assigned.") && !frame.includes("They use it after"), frame);
      await key(ENTER); await until("Assignments · team-role"); // The confirmation defaults to Cancel.
      assert.deepEqual(requests, [{ action: "disable", name: "team-role" }]);
      await key("o"); await until("Enable team-role");
      await key(RIGHT, ENTER); await until("✓ team-role enabled. No project is assigned.");
      await until("team-role · AWS Bedrock us-east-1 instance role · enabled");
      assert.deepEqual(requests, [{ action: "disable", name: "team-role" }, { action: "rotate", name: "team-role" }]);
      assert.deepEqual(entries["team-role"].retained, [1], "Enable adds no revision");
      await key("n"); await until("Add credential · Fixture");
      stdin.write("team-role"); await settle(60); await key(TAB, TAB, TAB, TAB, ENTER);
      await until("team-role already exists and uses the instance role. Choose another name, or");
    } else if (scenario === "add-anthropic") {
      await key("n"); await until("Add credential · Fixture");
      await key("w", "o", "r", "k", "-", "a", TAB, RIGHT, RIGHT, RIGHT, TAB); await until("(●) Anthropic API");
      assert(!frame.includes("AWS Region"), frame);
      stdin.write(SECRET); await settle(60);
      await key(TAB, TAB, ENTER); await until("Runtimes: Claude Code · Key: entered, hidden");
      await key(RIGHT, ENTER); await until("Added work-a.");
      assert.deepEqual(requests, [{ action: "add", name: "work-a", secret: SECRET, provider: "anthropic" }]);
      assert.deepEqual(allowed, []);
      await until("work-a · Anthropic key · enabled · 0 assigned · rev 1");
    } else if (scenario === "cursor") {
      await key("n"); await until("Add credential · Fixture");
      // One chunk carries several keys when keys repeat, so edits must not read a stale render.
      await key("w", "r", "k", "-", "a", "x", "x", DEL + DEL, LEFT, LEFT + LEFT + LEFT, "o"); await until("[ work-a");
      await key(TAB, RIGHT, RIGHT, RIGHT, TAB); await until("(●) Anthropic API");
      stdin.write(SECRET); await settle(60);
      await key(TAB, TAB, ENTER); await until("Name: work-a");
      await key(RIGHT, ENTER); await until("Added work-a.");
      assert.deepEqual(requests, [{ action: "add", name: "work-a", secret: SECRET, provider: "anthropic" }]);
    } else if (scenario === "add-rejected") {
      await key("n"); await until("Add credential · Fixture");
      await key("w", "o", "r", "k", "-", "a", TAB, RIGHT, RIGHT, RIGHT, TAB);
      stdin.write(SECRET); await settle(60);
      await key(TAB, TAB, ENTER, RIGHT, ENTER); await until("updated launcher");
      const at = frame.indexOf("✗ Not added: Managed Anthropic keys require");
      assert(at >= 0 && at < frame.indexOf("Add credential to Fixture"), frame);
      const rows = screen.split("\n"), title = rows.findIndex(line => line.includes("Add credential to Fixture"));
      assert.equal(rows[title - 1].slice(rows[title].indexOf("Add credential to Fixture")).trim(), "", "A blank line separates the error from the dialog text:\n" + screen);
      assert.equal(entries["work-a"], undefined);
    } else if (scenario === "rotate") {
      await key(DOWN, "o"); await until("Affected assignments: a (Codex).");
      stdin.write(SECRET); await settle(60);
      await key(ENTER); await until("Rotated work-openai."); // Enter in the key field submits.
      assert.deepEqual(requests, [{ action: "rotate", name: "work-openai", secret: SECRET }]);
      await until("OpenAI key · enabled · 1 assigned · rev 3");
    } else if (scenario === "disable-rollback") {
      await key(DOWN, "b"); await until("Select retained revision 1 instead of revision 2.");
      await key(RIGHT, ENTER); await until("work-openai selects revision 1.");
      await key("x"); await until("Prevents future grants");
      assert(frame.includes("Affected assignments: a (Codex)."), frame);
      await key(RIGHT, ENTER); await until("work-openai disabled.");
      await until("work-openai · OpenAI key · disabled");
      await key(ENTER, DOWN, " "); await until("work-openai is disabled and cannot gain assignments.");
      assert.deepEqual(requests, [{ action: "rollback", name: "work-openai", revision: 1 }, { action: "disable", name: "work-openai" }]);
    } else if (scenario === "remove") {
      await key(DOWN, DEL); await until("! Unassign work-openai first: a (Codex).");
      delete bindings.codex.b; delete applied.codex.b;
      await key("f", DOWN, DEL); await until("Delete work-old?");
      assert(frame.includes("Deletes every stored revision"), frame);
      await key(RIGHT, ENTER); await until("✓ Deleted work-old.");
      assert(!frame.includes("work-old ·"), frame);
      assert.deepEqual(requests, [{ action: "remove", name: "work-old" }]);
    } else if (scenario === "project") {
      await key(ESC, DOWN, DOWN, "a"); await until("Assign or unassign credentials");
      await key("c"); await until("Credentials · a");
      assert(frame.includes("[ work-openai ▾ ]"), frame);
      await key(LEFT, RIGHT); assert(frame.includes("[ work-openai ▾ ]"), "Arrows no longer cycle values");
      await key(ENTER); await until("↑/↓ select · Enter choose · Esc cancel");
      assert(frame.includes("Codex credential") && frame.includes("> work-openai") && frame.includes("Native login (private shell)") && frame.includes("Unassigned · runtime disabled"), frame);
      await key(ESC); await until("[ work-openai ▾ ]");
      assert.equal(browser.getSnapshot().credentials, "editing", "Esc closes only the dropdown");
      await key(" ", UP, ENTER); await until("[ Native login (private shell) ▾ ]");
      await key(TAB, TAB, TAB, TAB, ENTER); await until("Pause and log in");
      assert(frame.includes("Codex's own login"), frame);
      assert.deepEqual(requests, [{ action: "bind", profile: "a", identity: "a".repeat(64), binding: { mode: "native" } }]);
      await key(ESC); await until("Private project shell");
      assert.equal(browser.getSnapshot().credentials, undefined); assert.equal(browser.getSnapshot().actions, true);
    } else if (scenario === "project-cursor") {
      // Restoring Cursor's native login names the CLI login; the TUI has no Cursor login action (OS-2017).
      entries["work-cursor"] = { provider: "cursor", enabled: true, revision: 1, retained: [1] };
      bindings.cursor.a = applied.cursor.a = { mode: "managed", name: "work-cursor" };
      await key(ESC, DOWN, DOWN, "a"); await until("Assign or unassign credentials");
      await key("c"); await until("[ work-cursor ▾ ]");
      await key(TAB, TAB, ENTER); await until("Cursor credential");
      assert(!frame.includes("> work-openai"), frame);
      await key(UP, ENTER, TAB, TAB, ENTER); await until("Native login: run convoy project login a --runtime cursor in a terminal.");
      assert(!frame.includes("Pause and log in"), frame);
      assert.deepEqual(requests, [{ action: "bind", profile: "a", identity: "a".repeat(64), runtime: "cursor", binding: { mode: "native" } }]);
    } else if (scenario === "add-gemini") {
      await key("n"); await until("Add credential · Fixture");
      await key("w", "o", "r", "k", "-", "g", TAB, RIGHT, RIGHT, RIGHT, RIGHT, RIGHT, TAB); await until("(●) Gemini API");
      assert(!frame.includes("AWS Region"), frame);
      stdin.write(SECRET); await settle(60);
      await key(TAB, TAB, ENTER); await until("Runtimes: Antigravity · Key: entered, hidden");
      await key(RIGHT, ENTER); await until("Added work-g.");
      assert.deepEqual(requests, [{ action: "add", name: "work-g", secret: SECRET, provider: "gemini" }]);
      await until("work-g · Gemini key · enabled · 0 assigned · rev 1");
    } else if (scenario === "project-antigravity") {
      // A Gemini key is offered to the Antigravity row only (OS-2476).
      entries["work-gemini"] = { provider: "gemini", enabled: true, revision: 1, retained: [1] };
      await key(ESC, DOWN, DOWN, "a"); await until("Assign or unassign credentials");
      await key("c"); await until("Credentials · a");
      await key(TAB, TAB, TAB, ENTER); await until("Antigravity credential");
      assert(frame.includes("work-gemini") && !frame.includes("> work-openai"), frame);
      await key(DOWN, ENTER, TAB, ENTER); await until("Saved 1 change for a.");
      assert.deepEqual(requests, [{ action: "bind", profile: "a", identity: "a".repeat(64), runtime: "antigravity", binding: { mode: "managed", name: "work-gemini" } }]);
    } else if (scenario === "shared-stale") {
      assert(frame.includes("This service predates shared-environment credentials. Stop and start it"), frame);
    } else if (scenario === "shared") {
      // A shared account's native login is already its own, so restoring it offers a reload, not a login (OS-2248).
      await key(ESC, DOWN, DOWN, "a"); await until("Assign or unassign credentials");
      assert(frame.includes("[h] Project shell") && !frame.includes("Private"), "A shared project's shell is this account's: " + frame);
      await key("c"); await until("Credentials · a");
      await key(ENTER, UP); await until("Native login (this account)");
      assert(!frame.includes("private shell"), frame);
      await key(ENTER, TAB, TAB, TAB, TAB, ENTER); await until("Saved 1 change for a.");
      assert(frame.includes("[ Reload project ]") && !frame.includes("Pause and log in"), frame);
      assert.deepEqual(requests, [{ action: "bind", profile: "a", identity: "a".repeat(64), binding: { mode: "native" } }]);
    } else if (scenario === "project-saved") {
      await key(ESC, DOWN, DOWN, "a"); await until("Assign or unassign credentials");
      await key("c"); await until("Credentials · a");
      await key(ENTER, DOWN, ENTER, TAB, TAB, TAB, TAB, ENTER); await until("Saved 1 change for a.");
      assert(frame.includes("[ Close ]") && frame.includes("[ Reload project ]") && frame.includes("stops active work in a"), frame);
      await key(ENTER); await until("pending reconnect · [u] Reload project");
      assert.equal(browser.getSnapshot().credentials, "editing", "Close keeps the editor");
      await key(TAB, TAB, ENTER, DOWN, ENTER, TAB, TAB, TAB, TAB, ENTER); await until("Saved 1 change for a.");
      await key(RIGHT, ENTER); await until("✓ Reload requested for a.");
      assert.deepEqual(reconciles, [{ profile: "a", interrupt: true }]);
      assert.deepEqual(requests, [{ action: "bind", profile: "a", identity: "a".repeat(64), binding: { mode: "managed", name: "work-old" } }, { action: "bind", profile: "a", identity: "a".repeat(64), binding: { mode: "disabled" } }]);
      assert.equal(browser.getSnapshot().credentials, "editing", "Reload keeps the editor");
    } else if (scenario === "project-reload") {
      applied.codex.a = { mode: "native" };
      await key(ESC, DOWN, DOWN, "a"); await until("Assign or unassign credentials");
      await key("c"); await until("pending reconnect · [u] Reload project");
      await key(ENTER, UP, ENTER); await until("unsaved · was work-openai");
      await key("u"); await until("! Save or discard the draft before [u] Reload project.");
      assert.equal(browser.getSnapshot().credentials, "editing");
      await key(TAB, TAB, TAB, TAB, TAB, ENTER); await until("Assign or unassign credentials"); // Discard returns to Actions.
      assert.equal(browser.getSnapshot().credentials, undefined);
      await key("c"); await until("pending reconnect · [u] Reload project");
      await key("u"); await until("Reload a?");
      await key(RIGHT, ENTER); await until("✓ Reload requested for a.");
      assert.deepEqual(reconciles, [{ profile: "a", interrupt: true }]);
      // A reload the service hasn't applied, or refused for a replaced project, isn't reported as done (OS-2981).
      await settle(100); pending.add("a"); await key("u"); await until("Reload a?"); await key(RIGHT, ENTER);
      await until("! Not confirmed, still pending: a."); assert(!frame.includes("✓"), screen); await settle(100);
      await key("u"); await until("Reload a?"); identities.a = "c".repeat(64); await key(RIGHT, ENTER);
      await until("! Not reloaded, registration changed: a."); assert(!frame.includes("✓"), screen); assert.equal(reconciles.length, 2);
    } else if (scenario === "environment-reload") {
      applied.codex.a = { mode: "native" };
      await key("f", DOWN); await until("a (Codex): pending reconnect · [u] Reload project");
      await key("u"); await until("Reload a?");
      assert(frame.includes("stops active work in a"), frame);
      await key(ENTER); await until("a (Codex): pending reconnect");
      assert.deepEqual(reconciles, [], "Close does not reload");
      await key("u"); await until("Reload a?");
      await key(RIGHT, ENTER); await until("✓ Reload requested for a.");
      assert.deepEqual(reconciles, [{ profile: "a", interrupt: true }]);
      await key(DOWN, "u"); await until("! No project using work-old has pending credential changes.");
    } else throw new Error(`Unknown scenario ${scenario}`);
  }
  assert(!leaked, "Secret never rendered");
  console.log("Credential renderer checks passed: " + scenario);
} finally {
  instance.unmount(); browser.dispose(); control.server.close();
}
