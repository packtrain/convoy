// Drives a real CLI service with N Desktop projects against a local Convex backend and a stand-in model API.
// No account, secret or remote deployment. desktop-memory-ci.py samples the processes; this file makes the work.
// Spec: docs/specs/desktop-app.md#connected-projects-os-3359
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import net from "node:net";
import tls from "node:tls";
import { dirname, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ConvexClient, ConvexHttpClient } from "convex/browser";
import { anyApi as api } from "convex/server";
import { answerOf, readServiceLog } from "./desktop-memory-verify.mjs";

const [home, results, backendBinary, desktopApp] = process.argv.slice(2, 6);
const [projectCount, cycles, switches, baselineSeconds, settleSeconds, idleTimeout] = process.argv.slice(6).map(Number);
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const label = `managed-${projectCount}`;
const events = join(results, `${label}-events.csv`);
const run = promisify(execFile);
/** A run that takes longer than this was missed. */
const RUN_LIMIT_MS = 180_000;
/** Threads at once on a computer that nobody changed the number of. */
const DEFAULT_LIMIT = 10;
const EMAIL = "memory@example.com", PASSWORD = randomBytes(24).toString("base64url");

writeFileSync(events, "epoch_ms,event,cycle,project,run,value\n");
let cycle = 0;
function record(event, { project = "", run = "", value = "" } = {}) {
  appendFileSync(events, `${Date.now()},${event},${cycle},${project},${run},${value}\n`);
}
const phase = (name) => { console.log(`[${label}] cycle ${cycle}: ${name}`); record("phase", { value: name }); };
async function until(what, check, timeoutMs = 60_000, intervalMs = 100) {
  for (const deadline = Date.now() + timeoutMs; ;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting: ${what}`);
    await wait(intervalMs);
  }
}
async function freePort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await new Promise(done => server.once("listening", done));
  const { port } = server.address();
  await new Promise(done => server.close(done));
  return port;
}

/** Answers Claude Code's one request per run, and counts requests by the run they carry. */
class ModelApi {
  requests = new Map(); held = new Map(); active = 0; maxActive = 0;
  async start() {
    this.server = createServer((request, response) => void this.answer(request, response)).listen(0, "127.0.0.1");
    await new Promise(done => this.server.once("listening", done));
    this.url = `http://127.0.0.1:${this.server.address().port}`;
  }
  async answer(request, response) {
    let body = "";
    for await (const chunk of request) body += chunk;
    const marker = /memory-run-\d+/.exec(body)?.[0];
    if (!request.url.startsWith("/v1/messages") || request.url.includes("count_tokens") || !marker) {
      response.setHeader("content-type", "application/json");
      return response.end('{"input_tokens":1}');
    }
    this.requests.set(marker, (this.requests.get(marker) ?? 0) + 1);
    this.maxActive = Math.max(this.maxActive, ++this.active);
    record("request", { run: marker });
    const send = (type, data) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.once("close", () => { this.active--; this.held.get(marker)?.release(); });
    send("message_start", { message: { id: `msg_${marker}`, type: "message", role: "assistant", model: JSON.parse(body).model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    const hold = this.held.get(marker);
    const ping = setInterval(() => send("ping", {}), 5000);
    await hold?.done;
    clearInterval(ping);
    if (response.destroyed) return;
    send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    send("content_block_delta", { index: 0, delta: { type: "text_delta", text: `answer to ${marker}` } });
    send("content_block_stop", { index: 0 });
    send("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } });
    send("message_stop", {});
    response.end();
  }
  /** This run answers only after `release`. */
  hold(marker) { const { promise, resolve } = Promise.withResolvers(); this.held.set(marker, { done: promise, release: resolve }); }
  release(marker) { this.held.get(marker).release(); }
}

/** HTTPS in front of the backend, which the CLI insists on. Counts the CLI's subscriptions and can cut every connection. */
class Proxy {
  sockets = new Set(); subscriptions = new Set(); down = false; opened = 0;
  async start(target) {
    const key = join(home, "proxy.key"), cert = join(home, "proxy.crt");
    if (!existsSync(cert)) await run("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert]);
    const server = tls.createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (socket) => {
      if (this.down) return socket.destroy();
      const upstream = net.createConnection(target(), "127.0.0.1");
      this.sockets.add(socket);
      socket.once("data", (chunk) => {
        if (/^GET \/api\/\S*sync /.test(chunk.toString("latin1", 0, 200))) { this.subscriptions.add(socket); this.opened++; }
        upstream.write(chunk);
        socket.pipe(upstream);
      });
      upstream.pipe(socket);
      const close = () => { socket.destroy(); upstream.destroy(); this.sockets.delete(socket); this.subscriptions.delete(socket); };
      for (const end of [socket, upstream]) end.on("error", close).on("close", close);
    }).listen(0, "127.0.0.1");
    await new Promise(done => server.once("listening", done));
    return `https://127.0.0.1:${server.address().port}`;
  }
  cut() { this.down = true; for (const socket of this.sockets) socket.destroy(); }
  restore() { this.down = false; }
}

/** The pinned local backend, with this checkout's functions. */
class Backend {
  async start() {
    this.port ??= await freePort(); this.sitePort ??= await freePort();
    this.origin ??= await proxy.start(() => this.port);
    this.secret ??= randomBytes(32).toString("hex");
    this.url = `http://127.0.0.1:${this.port}`;
    const directory = join(home, "backend");
    mkdirSync(directory, { recursive: true });
    this.log = createWriteStream(join(directory, "backend.log"), { flags: "a" });
    await new Promise(done => this.log.once("open", done));
    this.child = spawn(backendBinary, ["--interface", "127.0.0.1", "--port", this.port, "--site-proxy-port", this.sitePort, "--instance-name", "memory", "--instance-secret", this.secret,
      "--local-storage", join(directory, "files"), "--disable-beacon", join(directory, "db.sqlite3")].map(String), { stdio: ["ignore", this.log, this.log], env: { PATH: process.env.PATH } });
    await until("the local backend", () => { assert(this.child.exitCode === null && this.child.signalCode === null, "The local backend exited"); return fetch(`${this.url}/version`).then(answer => answer.ok, () => false); });
  }
  async stop() {
    if (!this.child || this.child.exitCode !== null || this.child.signalCode !== null) return;
    const closed = new Promise(done => this.child.once("close", done));
    this.child.kill("SIGTERM");
    const kill = setTimeout(() => this.child.kill("SIGKILL"), 10_000);
    await closed;
    clearTimeout(kill);
  }
  async deploy() {
    const { stdout } = await run(backendBinary, ["keygen", "admin-key", "--instance-name", "memory", "--instance-secret", this.secret]);
    // Convex prefers any of these three to the self-hosted URL. Empty here, so `.env.local` can't name a real deployment either.
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, CONVEX_SELF_HOSTED_URL: this.url, CONVEX_SELF_HOSTED_ADMIN_KEY: stdout.trim(), CONVEX_DEPLOYMENT: "", CONVEX_DEPLOY_KEY: "", CONVEX_DEPLOYMENT_TOKEN: "" };
    const convex = (...args) => run("npx", ["convex", ...args], { cwd: join(REPO, "apps/web"), env, maxBuffer: 16 * 1024 * 1024 });
    for (const [name, value] of [["AUTH_MODE", "convex"], ["AUTH_EMAIL_VERIFICATION", "off"], ["CLERK_JWT_ISSUER_DOMAIN", "https://convex.invalid"], ["NEXT_PUBLIC_APP_URL", "http://127.0.0.1:9"]]) await convex("env", "set", name, value);
    await convex("deploy", "--yes", "--typecheck", "disable", "--codegen", "disable");
  }
}

const model = new ModelApi(), proxy = new Proxy(), backend = new Backend();
let client, desktop, sequence = 0;
const runs = [];
const env = {
  HOME: home, PATH: `${join(home, "bin")}:${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`, LANG: "en_US.UTF-8", TMPDIR: process.env.TMPDIR ?? "/tmp",
  SHELL: process.platform === "darwin" ? "/bin/zsh" : "/bin/sh",
};
const convoy = (args, input) => new Promise((done, fail) => {
  const child = execFile(join(home, "bin/convoy"), args, { env, cwd: home, timeout: 120_000 }, (error, stdout, stderr) => error ? fail(new Error(`convoy ${args.slice(0, 2).join(" ")}: ${stderr || stdout}`)) : done(stdout));
  child.stdin.end(input);
});

/** The same two frames Desktop's menu sends. */
function serviceStatus() {
  return new Promise((done) => {
    const socket = net.createConnection(join(home, ".convoy/service/control.sock"));
    let output = "";
    socket.setTimeout(5000, () => { socket.destroy(); done(undefined); });
    socket.once("error", () => done(undefined));
    socket.on("connect", () => socket.write('{"v":1,"id":"1","op":"hello"}\n{"v":1,"id":"2","op":"status"}\n'));
    socket.on("data", chunk => {
      output += chunk;
      const line = output.split("\n").slice(0, -1).find(item => item.includes('"id":"2"'));
      if (line) { socket.destroy(); done(JSON.parse(line)); }
    });
  });
}
const allSleeping = async () => { const status = await serviceStatus(); return status?.profiles?.length === projectCount && status.profiles.every(item => item.sleeping) && status; };

function installClis() {
  mkdirSync(join(home, "bin"), { recursive: true });
  const script = (name, line) => { writeFileSync(join(home, "bin", name), `#!/bin/sh\nexec ${line} "$@"\n`); chmodSync(join(home, "bin", name), 0o755); };
  // The service and its workers inherit Node's own flags, so all of them trust the proxy.
  const trust = join(home, "trust.mjs");
  writeFileSync(trust, `import tls from "node:tls"; import { readFileSync } from "node:fs";\ntls.setDefaultCACertificates([...tls.getCACertificates(), readFileSync(${JSON.stringify(join(home, "proxy.crt"))}, "utf8")]);\n`);
  script("convoy", `'${process.execPath}' --import '${trust}' '${join(REPO, "apps/cli/dist/bin/convoy.js")}'`);
  for (const name of ["claude", "opencode"]) if (process.env[`MEMORY_${name.toUpperCase()}`]) script(name, `'${process.env[`MEMORY_${name.toUpperCase()}`]}'`);
  // Desktop finds the CLI through a login shell.
  writeFileSync(join(home, ".zprofile"), `export PATH="${env.PATH}"\n`);
  writeFileSync(join(home, ".profile"), `export PATH="${env.PATH}"\n`);
  mkdirSync(join(home, ".claude"), { recursive: true });
  writeFileSync(join(home, ".claude/settings.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: model.url, ANTHROPIC_AUTH_TOKEN: "stand-in", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1" } }));
}

async function connectProjects() {
  const anonymous = new ConvexHttpClient(backend.url);
  const signedUp = await anonymous.mutation(api.auth.signUpWithoutEmailVerification, { email: EMAIL, password: PASSWORD });
  assert.equal(signedUp.status, "complete");
  client = new ConvexClient(backend.url);
  // An access token lives a minute; signing in again each time would hit the sign-in limit within the hour.
  let { tokens } = signedUp, fresh = true;
  client.setAuth(async () => {
    if (!fresh) ({ tokens } = await anonymous.mutation(api.auth.refreshSession, { refreshToken: tokens.refreshToken }));
    fresh = false;
    return tokens?.accessToken ?? null;
  });
  await client.mutation(api.users.core.onboard, {});
  const organizationId = await client.mutation(api.organizations.core.create, { name: "Memory", slug: "memory" });
  const projects = [];
  for (let index = 0; index < projectCount; index++) {
    const alias = `P${String(index).padStart(2, "0")}`;
    projects.push({ alias, id: await client.mutation(api.projects.core.create, { organizationId: organizationId._id ?? organizationId, name: `Project ${index}`, alias }) });
  }
  // The browser approval Desktop opens.
  const verifier = randomBytes(32).toString("hex");
  const post = async (path, body) => (await fetch(`http://127.0.0.1:${backend.sitePort}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
  const { challengeId } = await post("/api/cli/login/start", { verifierHash: createHash("sha256").update(verifier).digest("hex"), hostname: "memory", purpose: "environment", mode: "shared" });
  await client.mutation(api.cli.login.approve, { challengeId });
  const approved = await post("/api/cli/login/poll", { challengeId, verifier });
  assert.equal(approved.status, "approved");
  // The first project through Desktop's own request, the others through the web app's one-confirmation setup.
  const folder = join(home, "first-project");
  mkdirSync(folder);
  const enrollment = { url: backend.origin, environmentId: approved.environmentId, apiKey: approved.apiKey, name: approved.name ?? "memory" };
  const connected = JSON.parse((await convoy(["environment", "desktop"], JSON.stringify({ op: "connect", enrollment, project: { id: projects[0].id, folder } }))).trim().split("\n").at(-1));
  for (const { id } of projects.slice(1)) await client.mutation(api.cli.setupRequests.createManaged, { environmentId: approved.environmentId, projectId: id });
  for (const project of projects) {
    const [profile] = await until(`project ${project.alias}`, async () => { const profiles = await client.query(api.cli.profiles.listByProject, { projectId: project.id }); return profiles[0]?.isOnline && profiles; }, 300_000, 250);
    Object.assign(project, { profileId: profile._id, pathId: profile.paths[0].id, key: profile.profileKey });
  }
  await until("every project to sleep", allSleeping, 120_000, 500);
  writeFileSync(join(home, ".config/convoy/desktop-enrollment.json"), JSON.stringify({ url: backend.origin, environmentId: enrollment.environmentId, name: enrollment.name, profileKey: connected.profileKey,
    projectId: projects[0].id, folder, agent: "claude-code", destination: "http://127.0.0.1:9/" }), { mode: 0o600 });
  return projects;
}

/** A thread with one message. `hold` keeps its run going until released. */
async function send(project, { hold = false } = {}) {
  const item = { marker: `memory-run-${++sequence}`, project: project.alias, cycle, sentAt: Date.now(), starts: 0, expected: "answered" };
  if (hold) model.hold(item.marker);
  runs.push(item);
  record("sent", { project: item.project, run: item.marker });
  item.threadId = await client.mutation(api.cli.threads.core.create, { profileId: project.profileId, pathId: project.pathId, cliType: "claude-code", content: `Reply to ${item.marker}` });
  watch(item);
  return item;
}
/** Follows a thread until it ended: with every thread open, one change re-runs them all, and on 3 cores one takes over Convex's second. */
function watch(item) {
  item.stop = client.onUpdate(api.cli.threads.core.get, { threadId: item.threadId }, thread => {
    if (!thread || thread.status === item.status) return;
    item.status = thread.status;
    if (thread.status === "streaming") { item.starts++; item.startedAt ??= Date.now(); }
    record(thread.status, { project: item.project, run: item.marker });
    if (["completed", "failed"].includes(thread.status)) setImmediate(() => item.stop());
  }, () => {
    record("query-failed", { project: item.project, run: item.marker });
    item.stop();
    setTimeout(watch, 1000, item);
  });
}
const started = (item) => until(`${item.marker} to start`, () => model.requests.has(item.marker) && item.status === "streaming", RUN_LIMIT_MS);
const settled = (item) => until(`${item.marker} to end`, () => ["completed", "failed"].includes(item.status), RUN_LIMIT_MS).then(() => item);
/** What became of a message: its thread, every reply in it, the starts seen, and the model requests. */
async function outcome({ threadId, marker, starts }) {
  const { status } = await client.query(api.cli.threads.core.get, { threadId });
  const { page, isDone } = await client.query(api.cli.messages.listByThread, { threadId, paginationOpts: { numItems: 20, cursor: null } });
  const replies = page.filter(message => message.role === "assistant"), [reply] = replies, requests = model.requests.get(marker) ?? 0;
  const seen = `${status}, ${starts} starts, ${requests} requests, replies: ${replies.map(item => item.status).join(", ") || "none"}`;
  if (!isDone || replies.length > 1) return `wrong (${seen})`;
  if (starts === 1 && requests === 1 && status === "completed" && reply?.status === "completed") {
    const answer = answerOf(await client.query(api.cli.messageChunks.listNormalizedByMessages, { threadId, messageIds: [reply._id] }));
    return answer === `answer to ${marker}` ? "answered" : `another answer (${answer.slice(0, 200) || "none"})`;
  }
  // Convoy leaves this reply also in a thread that was stopped before it started. A crash has another message.
  if (status !== "failed" || reply?.status !== "failed" || reply.errorMessage !== "Response stopped by user") return `wrong (${seen})`;
  return starts === 1 && requests === 1 ? "canceled" : starts === 0 && requests === 0 ? "never-started" : `wrong (${seen})`;
}

const limit = (value) => convoy(["service", "set", "--concurrency", String(value)]);
const notStarted = (item) => assert(!item.starts && !model.requests.has(item.marker), `${item.marker} started too early`);

/** Every step repeats with 1 and with 50 projects; with one project the same project gets the same messages. */
async function work(projects) {
  const at = (index) => projects[(index + (cycle - 1) * switches) % projects.length];
  phase("alternate");
  for (let index = 0; index < switches; index++) await settled(await send(at(index)));

  phase("burst");
  const burst = [];
  for (let index = 0; index < 6; index++) burst.push(await send(at(index)));
  await Promise.all(burst.map(settled));

  phase("limit");
  await limit(2);
  const both = [await send(at(0), { hold: true }), await send(at(1), { hold: true })];
  await Promise.all(both.map(started));
  const third = await send(at(2), { hold: true });
  await wait(5000);
  notStarted(third);
  await limit("default");
  await started(third);
  // Lower than what runs: nothing stops, and the next waits for all but one of them.
  await limit(1);
  const fourth = await send(at(3));
  for (const item of [third, both[0]]) { model.release(item.marker); await settled(item); }
  await wait(5000);
  notStarted(fourth);
  model.release(both[1].marker);
  await Promise.all([both[1], fourth].map(settled));

  phase("cancel");
  const running = await send(at(0), { hold: true });
  await started(running);
  const queued = await send(at(1));
  queued.expected = "never-started";
  await client.mutation(api.cli.threads.runControl.cancelProcessing, { threadId: queued.threadId });
  running.expected = "canceled";
  await client.mutation(api.cli.threads.runControl.cancelProcessing, { threadId: running.threadId });
  await until("the canceled run to end", () => running.status !== "streaming" && model.active === 0);
  await settled(await send(at(2)));

  phase("project-disconnect");
  const last = at(3), holding = await send(at(0), { hold: true });
  await started(holding);
  const waiting = await send(last);
  await convoy(["project", "disconnect", last.key, "--yes"]);
  model.release(holding.marker);
  await settled(holding);
  await wait(10_000);
  notStarted(waiting);
  // Not its wait while disconnected: the time from the reconnect, in a row of its own.
  phase("reconnect");
  waiting.sentAt = Date.now();
  record("sent", { project: waiting.project, run: waiting.marker });
  await convoy(["project", "reconnect", last.key]);
  await settled(waiting);
  await limit("default");

  phase("connection-loss");
  proxy.cut();
  await wait(20_000);
  proxy.restore();
  await settled(await send(at(1)));
}

/** Every project sleeps: the service keeps its one connection, and no other opens, however short. Measured after `grace` seconds. */
async function idle(name, seconds, grace = 0) {
  const { opened } = proxy, [subscription] = proxy.subscriptions;
  const watch = async (length) => {
    for (const end = Date.now() + length * 1000; ;) {
      record("subscriptions", { value: proxy.subscriptions.size });
      assert(proxy.subscriptions.size === 1 && proxy.subscriptions.has(subscription) && proxy.opened === opened,
        `${proxy.subscriptions.size} connections, ${proxy.opened - opened} of them new, while every project sleeps`);
      if (Date.now() >= end) return;
      await wait(1000);
    }
  };
  await watch(grace);
  phase(name);
  await watch(seconds);
  // Samples have whole seconds: none from the next step may count as idle.
  phase("over");
  await watch(3);
}

async function retire() {
  phase("retiring");
  const from = Date.now();
  // One minute more than the timeout: the service looks every 2 s, and the worker needs a moment to leave.
  await until("the workers to retire", allSleeping, (idleTimeout + 60) * 1000, 1000);
  const seconds = Math.round((Date.now() - from) / 1000);
  record("retired", { value: seconds });
  assert(seconds >= idleTimeout - 30, `The worker left after ${seconds} s, before the idle timeout`);
  await idle("settled", settleSeconds, 10);
}

/** The service's own log, whose worker times go with the fixture's events. */
function serviceLog() {
  const directory = join(home, ".convoy/service"), entries = [];
  for (const name of ["operations.ndjson.1", "operations.ndjson"]) {
    const file = join(directory, name);
    if (existsSync(file)) for (const line of readFileSync(file, "utf8").split("\n").filter(Boolean)) entries.push(JSON.parse(line));
  }
  const log = readServiceLog(entries);
  for (const [ts, name, profile] of log.events) appendFileSync(events, `${ts},${name},,${profile},,\n`);
  return log;
}

async function verify(projects) {
  const problems = [];
  for (const item of runs) {
    item.outcome = await outcome(item);
    if (item.outcome !== item.expected) problems.push(`${item.marker}: ${item.outcome}, not ${item.expected}`);
    if (item.startedAt) record("wake", { project: item.project, run: item.marker, value: item.startedAt - item.sentAt });
  }
  const log = serviceLog();
  if (log.mostRuns > DEFAULT_LIMIT || model.maxActive > DEFAULT_LIMIT) problems.push(`${log.mostRuns} runs at once in the service's log, ${model.maxActive} model requests`);
  // The web app can miss a start that ended at once; the service's log can't, and says which project ran it.
  for (const { alias, key } of projects) {
    const seen = runs.filter(item => item.project === alias && item.startedAt).length;
    if ((log.runs[key] ?? 0) !== seen) problems.push(`${alias}: ${log.runs[key] ?? 0} runs in the service's log, ${seen} seen`);
  }
  const count = (name) => runs.filter(item => item.outcome === name).length;
  const summary = { projects: projectCount, cycles, idleTimeout, sent: runs.length, answered: count("answered"), canceled: count("canceled"), neverStarted: count("never-started"), workerStarts: log.starts, workerFailures: log.failures,
    mostWorkers: log.most, mostRuns: log.mostRuns, problems };
  writeFileSync(join(results, `${label}-runs.json`), JSON.stringify(summary, null, 2) + "\n");
  console.log(JSON.stringify(summary));
  assert.equal(problems.length, 0, problems.join("; "));
}

let failure;
try {
  await model.start();
  installClis();
  await backend.start();
  await backend.deploy();
  const projects = await connectProjects();
  // From here Desktop starts the service, as after a login.
  await convoy(["service", "stop"]);
  if (desktopApp !== "none") {
    desktop = spawn(desktopApp, [], { env, stdio: "ignore" });
    record("desktop", { value: desktop.pid });
  } else await convoy(["service", "start", "--background"]);
  const status = await until("the service to know every project", allSleeping, 180_000, 500);
  record("service", { value: status.pid });
  await idle("baseline", baselineSeconds);
  for (cycle = 1; cycle <= cycles; cycle++) {
    await work(projects);
    if (idleTimeout) await retire();
    assert.equal((await serviceStatus())?.pid, status.pid, "The service restarted");
  }
  assert(!desktop || (desktop.exitCode === null && desktop.signalCode === null), "Desktop exited");
  cycle = cycles;
  phase("verify");
  await verify(projects);
} catch (error) { failure = error; }
record("end");
await convoy(["service", "stop"]).catch(error => { failure ??= error; });
if (desktop && desktop.exitCode === null && desktop.signalCode === null) {
  // It still writes to its home, which goes away next.
  const gone = new Promise(done => desktop.once("exit", done));
  desktop.kill("SIGTERM");
  const kill = setTimeout(() => desktop.kill("SIGKILL"), 10_000);
  await gone;
  clearTimeout(kill);
}
await client?.close();
await backend.stop();
if (failure) console.error(failure);
process.exit(failure ? 1 : 0);
