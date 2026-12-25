import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ spawn: undefined as undefined | (() => unknown), ssh: undefined as undefined | string[], stdio: undefined as unknown }));
vi.mock("node:child_process", async original => {
  const actual = await original<typeof import("node:child_process")>();
  // `ssh` is only ever a test's fake, also after teardown: no test may reach a real host.
  const spawn = (command: string, args: string[], options: { stdio?: import("node:child_process").StdioOptions }) => {
    mocks.stdio = options.stdio;
    if (mocks.spawn) return mocks.spawn();
    if (command !== "ssh") return actual.spawn(command, args, options);
    if (!mocks.ssh) throw new Error("ssh ran without a fake");
    return actual.spawn(mocks.ssh[0], [...mocks.ssh.slice(1), ...args], options);
  };
  return { ...actual, spawn };
});
import { ServiceClient } from "../service/client.js";
import { ServiceReplyLostError, ServiceTransportError } from "../service/errors.js";
import { serviceServer } from "../service/server.js";
import { servicePaths } from "../service/paths.js";
import { CAPABILITIES } from "../service/server.js";
import { remoteVersion, sshArgs, sshBridge, sshForward, sshRun } from "./ssh.js";
import { remoteTarget } from "./workflow.js";
import { stubPlatform, testSocketPath } from "../../__tests__/test-helpers.js";

const cli = resolve("bin/convoy.ts"), windows = process.platform === "win32";
const helpers = pathToFileURL(resolve("src/commands/remote/__tests__/fake-ssh.mjs")).href;
const LINUX_SHELL = "runs the target's own sh script, which only Linux targets run";
let directory: string, home: string;
/** `ssh` runs `body` in Node, with fake-ssh.mjs's helpers. */
const fakeSsh = (body: string) => {
  const file = join(directory, "ssh.mjs");
  writeFileSync(file, `import { fail, input, last, remote, say } from "${helpers}";\n${body}\n`);
  mocks.ssh = [process.execPath, file];
};
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "cv-ssh-"));
  mkdirSync(join(directory, "my bin"));
  home = join(directory, "home"); mkdirSync(home, { mode: 0o700 });
  writeFileSync(join(directory, "my bin", "convoy"), `#!/bin/sh\nexec "${process.execPath}" --import tsx "${cli}" "$@"\n`, { mode: 0o755 });
  writeFileSync(join(directory, "login-shell"), `#!/bin/sh\nexec /bin/sh -c "$2"\n`, { mode: 0o755 });
  for (const [name, value] of Object.entries({ DIRECTORY: directory, HOME: home })) vi.stubEnv(`FAKE_SSH_${name}`, value);
});
afterEach(() => { mocks.spawn = mocks.ssh = undefined; rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });
const remote = () => ({ name: "vm", host: "dev@vm", command: join(directory, "my bin", "convoy") });
const sent = () => readFileSync(join(directory, "args"), "utf8");
// A service behind the fake ssh; the remote setup command only records its stdin.
async function withService(run: (listening: () => boolean) => Promise<void>) {
  const control = serviceServer(() => ({ profiles: [], pid: 1 }), async () => ({}), () => {});
  const socket = windows ? testSocketPath(home) : servicePaths(home).socket;
  vi.stubEnv("FAKE_SSH_SERVICE", socket);
  await new Promise<void>(done => control.server.listen(socket, done));
  try { await run(() => control.server.listening); } finally { control.dispose(); await new Promise<void>(done => control.server.close(() => done())); }
}
const setupSsh = (result: string) => fakeSsh(`if (/project.*setup/.test(last)) { input("stdin"); say("convoy-bridge-ready-1"); say("noise"); say('${result}'); } else remote();`);
const guided = { url: "https://demo.convex.cloud", apiKey: "secret-key", profileKey: "a", profileName: "A", project: "p" };

it("quotes the remote command, runs it through the login shell and keeps forwarding and prompts disabled", () => {
  const args = sshArgs({ name: "vm", host: "vm", container: "box", command: "/opt/my convoy" }, ["project", "add", "/srv/it's here"]);
  const common = ["-T", "-o", "BatchMode=yes", "-o", "ForwardAgent=no", "-o", "ForwardX11=no", "-o", "ClearAllForwardings=yes",
    "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3"];
  // OS-2987: Windows' OpenSSH can't share a connection, so a ControlMaster in the account's config must not count.
  const shared = ["-o", "ControlMaster=no", "-o", "ControlPath=none"];
  expect(args.slice(0, -1)).toEqual([...common, ...windows ? shared : [], "--", "vm"]);
  // The remote account's shell gets the command as one -lc argument, so its profile's PATH applies.
  if (!windows) {
    const login = join(directory, "login-shell");
    writeFileSync(login, `#!/bin/sh\nprintf '%s\\n' "$@"\n`); chmodSync(login, 0o755);
    expect(execFileSync("/bin/sh", ["-c", args.at(-1)!], { env: { SHELL: login }, encoding: "utf8" }))
      .toBe("-lc\nexec 'docker' 'exec' '-i' 'box' '/opt/my convoy' 'project' 'add' '/srv/it'\\''s here'\n");
  }
  expect(sshArgs({ name: "vm", host: "vm" }, ["attach"], { tty: true }).slice(0, 1)).toEqual(["-t"]);
  stubPlatform("win32");
  const client = sshArgs({ name: "vm", host: "vm", container: "box", command: "/opt/my convoy" }, ["project", "add", "/srv/it's here"]);
  // The target is Linux whatever runs ssh: same command, POSIX quoting.
  expect(client).toEqual([...common, ...shared, "--", "vm", args.at(-1)]);
});

it("negotiates through startup noise and detaches without stopping the service", async () => {
  fakeSsh(`say("Welcome to the VM"); process.stdout.write("no newline"); remote();`);
  await withService(async listening => {
    const client = await ServiceClient.open(sshBridge(remote()));
    expect(client.hello?.capabilities).toContain("attach-v1");
    client.close(); await client.closed;
    expect(listening()).toBe(true);
  });
}, 20_000);

const TAILSCALE_HINT = "dev@100.64.0.7 is a Tailscale address. Tailscale may be off or logged out on this machine or the target.";
it.each([
  ["a host-key failure", 'fail("Host key verification failed.");', "SSH to dev@vm failed: Host key verification failed."],
  // OS-2987: BatchMode turns a missing key into this, instead of a password prompt nobody can answer.
  ["a login that would need a prompt", 'fail("dev@vm: Permission denied (publickey,password).");', "SSH to dev@vm failed: dev@vm: Permission denied (publickey,password). Check that ssh dev@vm works without prompts."],
  ["a missing executable", 'fail("missing-convoy: not found", 127);', "Convoy CLI not found on vm"],
  ["a refused connection, as Windows' ssh words it", 'fail("banner exchange: Connection to UNKNOWN port -1: Connection refused");', "SSH to dev@vm failed: Connection refused. Check that the machine is on and that its address and SSH port are right."],
  ["a timeout, without ssh's own preamble", 'fail("ssh: connect to host 192.0.2.10 port 22: Connection timed out");', "SSH to dev@vm failed: Connection timed out. Check that the machine is on and that its address and SSH port are right."],
  ["a stopped service", "remote();", "Service unavailable. Start it with convoy service start -b --remote vm."],
  ["an unreachable tailnet host with a Tailscale hint (OS-2786)", 'fail("ssh: connect to host 100.64.0.7 port 22: Operation timed out");', TAILSCALE_HINT, "dev@100.64.0.7"],
  ["an unresolved MagicDNS name with a Tailscale hint (OS-2786)", 'fail("ssh: Could not resolve hostname box.tail1234.ts.net: Name or service not known");',
    "box.tail1234.ts.net is a Tailscale address. Tailscale may be off", "box.tail1234.ts.net"],
])("reports %s", async (_name, body, message, host?: string) => {
  fakeSsh(body);
  const opened = ServiceClient.open(sshBridge({ ...remote(), ...(host && { host }) }));
  await expect(opened).rejects.toThrow(message);
  await expect(opened).rejects.not.toThrow("Request ID");
}, 20_000);

// OS-2987: Windows' ssh.exe hangs on Node's default pipes: before it connects on stdin, before it exits on stdout, and on stderr once the connection drops.
it("gives ssh overlapped pipes, and a Windows command its terminal or relayed pipes", async () => {
  fakeSsh(`process.stdin.on("data", data => say("got " + data)).on("end", () => process.exit(4));`);
  sshBridge(remote()).on("error", () => {}).destroy();
  expect(mocks.stdio).toEqual(["overlapped", "overlapped", "overlapped"]);
  await expect(remoteTarget(remote()).start()).rejects.toThrow("exited with status 4");
  expect(mocks.stdio).toEqual(["overlapped", "overlapped", "overlapped"]);
  stubPlatform("win32");
  const stdin = Object.assign(new PassThrough(), { isTTY: false }), written: string[] = [];
  vi.spyOn(process, "stdin", "get").mockReturnValue(stdin as unknown as typeof process.stdin);
  vi.spyOn(process.stdout, "write").mockImplementation(chunk => { written.push(String(chunk)); return true; });
  stdin.end("typed");
  try {
    await expect(sshForward(remote(), ["project", "list"])).resolves.toBe(4);
    expect(written.join("")).toBe("got typed\n");
    expect(mocks.stdio).toEqual(["overlapped", "overlapped", "overlapped"]);
    // An open stdin must not hold the command once ssh has exited.
    const open = Object.assign(new PassThrough(), { isTTY: false });
    vi.spyOn(process, "stdin", "get").mockReturnValue(open as unknown as typeof process.stdin);
    fakeSsh("process.exit(0);");
    await expect(sshForward(remote(), ["project", "list"])).resolves.toBe(0);
    expect(open.isPaused()).toBe(true);
    expect(open.listenerCount("data")).toBe(0);
  } finally { vi.restoreAllMocks(); }
});

// The test above has a reader for everything; with `| head`, POSIX ssh meets the broken pipe itself (OS-2987).
it.each([["a short answer", "say('one'); setTimeout(() => process.exit(0), 200);"], ["output that never ends", "setInterval(() => say('x'.repeat(4096)), 1);"]])(
  "ends a relayed Windows command as failed when its reader closes early: %s", async (_name, script) => {
    fakeSsh(script);
    stubPlatform("win32");
    const stdin = Object.assign(new PassThrough(), { isTTY: false });
    const stdout = new Writable({ write: (_chunk, _encoding, done) => done(Object.assign(new Error("write EPIPE"), { code: "EPIPE" })) }).on("error", () => {});
    vi.spyOn(process, "stdin", "get").mockReturnValue(stdin as unknown as typeof process.stdin);
    vi.spyOn(process, "stdout", "get").mockReturnValue(stdout as unknown as typeof process.stdout);
    try { await expect(sshForward(remote(), ["service", "logs", "--follow"])).resolves.toBe(1); }
    finally { vi.restoreAllMocks(); }
    expect(stdout.listenerCount("error")).toBe(1);
  }, 10_000);

// The test above fails a write; these streams stop without one (OS-2987).
it.each(["stdout closes", "stdin fails"])("ends a relayed Windows command as failed when %s", async (which) => {
  fakeSsh("setInterval(() => say('x'.repeat(4096)), 1);");
  stubPlatform("win32");
  const stdin = Object.assign(new PassThrough(), { isTTY: false });
  const stdout: Writable = new Writable({ write: (_chunk, _encoding, done) => {
    if (which === "stdout closes") stdout.destroy(); else stdin.destroy(new Error("read EIO"));
    done();
  } });
  vi.spyOn(process, "stdin", "get").mockReturnValue(stdin as unknown as typeof process.stdin);
  vi.spyOn(process, "stdout", "get").mockReturnValue(stdout as unknown as typeof process.stdout);
  try { await expect(sshForward(remote(), ["service", "logs", "--follow"])).resolves.toBe(1); }
  finally { vi.restoreAllMocks(); }
}, 10_000);

it("gives a Windows command each terminal it has, and relays only the rest (OS-2987)", async () => {
  stubPlatform("win32");
  const terminal = (isTTY: boolean) => Object.assign(new PassThrough(), { isTTY });
  try {
    for (const [stdin, stdout, stdio] of [[true, true, ["inherit", "inherit"]], [true, false, ["inherit", "overlapped"]]] as const) {
      fakeSsh("process.exit(0);");
      vi.spyOn(process, "stdin", "get").mockReturnValue(terminal(stdin) as unknown as typeof process.stdin);
      vi.spyOn(process, "stdout", "get").mockReturnValue(terminal(stdout) as unknown as typeof process.stdout);
      vi.spyOn(process, "stderr", "get").mockReturnValue(terminal(true) as unknown as typeof process.stderr);
      const status = sshForward(remote(), ["project", "list"]);
      expect(mocks.stdio).toEqual([...stdio, "inherit"]);
      await expect(status).resolves.toBe(0);
    }
  } finally { vi.restoreAllMocks(); }
});

it("says that this machine has no ssh, from the bridge, a captured command and a terminal command (OS-2987)", async () => {
  mocks.ssh = [join(directory, "no-ssh")];
  const missing = "Cannot run ssh. Install an OpenSSH client on this host.";
  await expect(ServiceClient.open(sshBridge(remote()))).rejects.toThrow(missing);
  await expect(remoteVersion(remote())).rejects.toThrow(missing);
  await expect(sshForward(remote(), ["service", "logs"])).rejects.toThrow(missing);
});

// OS-2987: the target may have done the work, but only its own exit status says so.
it("never takes a lost connection for success, even after a success line", async () => {
  const lost = "client_loop: send disconnect: Connection reset";
  fakeSsh(`if (/service.*bridge/.test(last)) remote(); else { say("convoy-bridge-ready-1"); say('{"ok":true,"registered":true,"applied":true,"retrySafe":false,"phase":"complete"}'); fail("${lost}"); }`);
  await expect(remoteTarget(remote()).start()).rejects.toThrow(`SSH to dev@vm failed: ${lost}.`);
  await withService(async () => { await expect(remoteTarget(remote()).addProject("repo", guided)).rejects.toThrow(lost); });
  await expect(remoteTarget(remote()).shell("a", "id-a")).rejects.toThrow("Project shell exited with status 255.");
}, 20_000);

it("reports a request whose connection drops before the answer, with its request ID (OS-2987)", async () => {
  const hello = { v: 1, ok: true, epoch: "00000000-0000-4000-8000-000000000000", capabilities: ["attach-v1"] };
  fakeSsh(`say("convoy-bridge-ready-1");
let seen = 0;
process.stdin.on("data", data => { if (seen++) fail("Connection to vm closed by remote host."); else say(JSON.stringify({ ...${JSON.stringify(hello)}, id: JSON.parse(data).id })); });`);
  const client = await ServiceClient.open(sshBridge(remote()));
  await expect(client.request({ op: "stop" }, "request-1")).rejects.toThrow(/Connection to vm closed by remote host\..*Request ID: request-1/);
});

it("tells a start whose reply was lost from one that never reached the target (OS-2981)", async () => {
  const lost = "Connection to vm closed by remote host.";
  fakeSsh(`say("convoy-bridge-ready-1"); fail("${lost}");`);
  await expect(remoteTarget(remote()).start()).rejects.toBeInstanceOf(ServiceReplyLostError);
  // However the connection ended, once the command had begun.
  fakeSsh(`say("convoy-bridge-ready-1"); process.stdout.write("x".repeat(1100000)); setInterval(() => {}, 1000);`);
  await expect(remoteTarget(remote()).start()).rejects.toBeInstanceOf(ServiceReplyLostError);
  if (!windows) {
    fakeSsh(`process.stdout.write("convoy-bridge-ready-1\\n", () => process.kill(process.pid, "SIGKILL"));`);
    await expect(remoteTarget(remote()).start()).rejects.toBeInstanceOf(ServiceReplyLostError);
  }
  fakeSsh(`fail("Permission denied (publickey).");`);
  const refused = await remoteTarget(remote()).start().catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(ServiceTransportError); expect(refused).not.toBeInstanceOf(ServiceReplyLostError);
});

it("starts the remote service in the background and reports its refusal", async (context) => {
  context.skip(windows, "the target's refusal of an isolated record without a launcher; the lost-connection test starts one here");
  // An isolated record without the launcher registry makes the remote refuse.
  mkdirSync(join(home, ".convoy"), { mode: 0o700 });
  writeFileSync(join(home, ".convoy/environment.json"), JSON.stringify({ schema: 1, mode: "isolated" }), { mode: 0o600 });
  fakeSsh(`say("noise"); remote();`);
  await expect(remoteTarget(remote()).start()).rejects.toThrow("launcher registry");
  expect(sent()).toContain("'service' 'start' '-b'");
}, 20_000);

it("reads saved operational logs from the remote while its service is stopped", async () => {
  mkdirSync(join(home, ".convoy/service"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, ".convoy/service/operations.ndjson"), JSON.stringify({ seq: 1, ts: 1, profile: "a", message: "stopped" }) + "\n", { mode: 0o600 });
  fakeSsh(`say("noise"); remote();`);
  const page = await remoteTarget(remote()).savedLogs(0, "a");
  expect(page).toEqual({ entries: [{ seq: 1, ts: 1, profile: "a", message: "stopped" }], cursor: 1, gap: false });
}, 20_000);

it("opens the confirmed project shell and reports its exit status", async () => {
  fakeSsh("process.exit(3);");
  await expect(remoteTarget(remote()).shell("a", "id-a", new AbortController().signal)).rejects.toThrow("Project shell exited with status 3.");
  expect(sent()).toContain("'project' 'shell' 'a' '--expected-identity' 'id-a'");
});

it("forwards a runtime login to the remote project shell", async () => {
  fakeSsh("process.exit(0);");
  await remoteTarget(remote()).shell("a", "id-a", new AbortController().signal, "codex");
  expect(sent()).toContain("'project' 'shell' 'a' '--expected-identity' 'id-a' '--login' 'codex'");
});

it("registers a guided project with the API key on stdin only", async () => {
  setupSsh('{"ok":true,"registered":true,"applied":true,"retrySafe":false,"phase":"complete"}');
  await withService(async () => {
    const target = remoteTarget(remote());
    await expect(target.checkProject()).resolves.toBe(true);
    await expect(target.addProject("repo", guided)).resolves.toMatchObject({ ok: true, phase: "complete" });
  });
  expect(JSON.parse(readFileSync(join(directory, "stdin"), "utf8"))).toEqual({ guided: true, directory: "repo", options: guided });
  expect(sent()).toContain("'project' 'setup'");
  expect(sent()).not.toContain("secret-key");
}, 20_000);

it("sends nothing to a service without guided setup support", async () => {
  setupSsh("{}");
  const index = CAPABILITIES.indexOf("project-setup-v1");
  expect(index).toBeGreaterThanOrEqual(0);
  CAPABILITIES.splice(index, 1);
  try {
    await withService(async () => {
      const target = remoteTarget(remote());
      await expect(target.checkProject()).resolves.toBe(false);
      await expect(target.addProject("repo", guided)).resolves.toMatchObject({ ok: false, reason: "target-incompatible", retrySafe: true });
    });
  } finally { CAPABILITIES.splice(index, 0, "project-setup-v1"); }
  expect(sent()).not.toContain("'project' 'setup'");
}, 20_000);

it("reports a stopped remote service before registration starts", async () => {
  setupSsh("{}");
  const target = remoteTarget(remote());
  await expect(target.checkProject()).rejects.toThrow("Service unavailable");
  await expect(target.addProject("repo", guided)).resolves.toMatchObject({ ok: false, reason: "environment-unavailable" });
  expect(sent()).not.toContain("'project' 'setup'");
}, 20_000);

it("reads managed credential status over SSH", async () => {
  fakeSsh(`say("convoy-bridge-ready-1"); say('{"service":true,"compatible":true,"configurationError":false,"entries":[],"projects":[]}');`);
  await expect(remoteTarget(remote()).credentials.status()).resolves.toMatchObject({ service: true, entries: [] });
  expect(sent()).toContain("'keys' 'status' '--json'");
});

it("adds no Tailscale hint to a tailnet host-key failure (OS-2786)", async () => {
  fakeSsh('fail("Host key verification failed.");');
  await expect(remoteVersion({ ...remote(), host: "dev@100.64.0.7" })).rejects.toThrow(/^SSH to dev@100.64.0.7 failed: Host key verification failed. Check that ssh dev@100.64.0.7 works without prompts.$/);
});

it("reports a remote that never answers the version check", async () => {
  fakeSsh("setTimeout(() => {}, 5000);");
  await expect(remoteVersion(remote(), 2000)).rejects.toThrow("Remote vm did not answer within 2 seconds.");
});

it("reads the installed version for remote checks", async () => {
  fakeSsh(`say("noise"); remote();`);
  await expect(remoteVersion(remote())).resolves.toEqual({ version: expect.stringMatching(/^\d+\.\d+\.\d+/) });
}, 20_000);

it("finds the CLI at an install path when it is not on the SSH PATH", async (context) => {
  context.skip(windows, LINUX_SHELL);
  fakeSsh(`say("noise"); remote({ PATH: "/usr/bin:/bin" });`);
  const found = join(directory, "my bin", "convoy");
  await expect(remoteVersion({ name: "vm", host: "vm" }, 20_000, [join(directory, "missing"), found]))
    .resolves.toEqual({ version: expect.stringMatching(/^\d+\.\d+\.\d+/), command: found });
}, 30_000);

it("keeps an explicit command that is missing", async () => {
  fakeSsh(`remote({ PATH: "/usr/bin:/bin" });`);
  const found = join(directory, "my bin", "convoy");
  await expect(remoteVersion({ name: "vm", host: "vm", command: join(directory, "missing") }, 20_000, [found])).rejects.toThrow("Convoy CLI not found on vm");
  expect(sent()).not.toContain(found);
});

it("reads Windows' unsigned -1 as ssh's own failure (OS-2987)", async () => {
  const child = () => Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
  const bridge = child(); mocks.spawn = () => bridge;
  const failed = new Promise<Error>(resolve => sshBridge(remote()).once("error", resolve));
  bridge.stderr.write("Connection to vm closed by remote host."); await new Promise(setImmediate);
  bridge.emit("close", 4294967295);
  expect((await failed).message).toBe("SSH to dev@vm failed: Connection to vm closed by remote host. Check that ssh dev@vm works without prompts.");
  const forward = child(); mocks.spawn = () => forward;
  vi.spyOn(process, "stdin", "get").mockReturnValue(new PassThrough() as unknown as typeof process.stdin);
  const status = sshForward(remote(), ["service", "logs"]);
  forward.emit("close", 4294967295);
  await expect(status).resolves.toBe(255);
  vi.restoreAllMocks();
});

const fakeChild = () => Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(), exitCode: null });

it.each(["stdout", "stderr"] as const)("turns an ssh %s failure into an error instead of crashing", async (output) => {
  const bridge = fakeChild(); mocks.spawn = () => bridge;
  // Attach retries anything but a transport error, so the client must see one, with the cause.
  const opened = ServiceClient.open(sshBridge(remote()));
  bridge[output].emit("error", new Error("read failed"));
  const failed: Error = await opened.then(() => { throw new Error("opened"); }, (error: Error) => error);
  expect(failed).toBeInstanceOf(ServiceTransportError);
  expect(failed.message).toBe("SSH to dev@vm failed: read failed.");
  // A captured command that lost output must not pass on a later exit 0 (OS-2987).
  const captured = fakeChild(); mocks.spawn = () => captured;
  const version = remoteVersion(remote());
  captured.stdout.write("convoy-bridge-ready-1\n1.2.3\n"); await new Promise(setImmediate);
  captured[output].emit("error", new Error("read failed"));
  expect(captured.kill).toHaveBeenCalled();
  captured.emit("close", 0);
  await expect(version).rejects.toThrow("SSH to dev@vm failed: read failed");
});

it("keeps a character split across two reads of a captured command (OS-2987)", async () => {
  const child = fakeChild(); mocks.spawn = () => child;
  const output = sshRun(remote(), ["service", "logs"]), bytes = Buffer.from("convoy-bridge-ready-1\ncafé\n");
  for (const part of [bytes.subarray(0, -2), bytes.subarray(-2)]) { child.stdout.write(part); await new Promise(setImmediate); }
  child.emit("close", 0);
  await expect(output).resolves.toBe("café");
});

// Bytes, not characters: 360,000 of the second are over 1 MiB.
it.each([["x", 1024 * 1024], ["€", 360_000]])("fails a captured command that sends too much, even if it already exited 0: %s (OS-2987)", async (character, count) => {
  const child = fakeChild(); mocks.spawn = () => child;
  const output = sshRun(remote(), ["service", "logs"]);
  child.stdout.write("convoy-bridge-ready-1\n" + character.repeat(count)); await new Promise(setImmediate);
  child.emit("close", 0);
  await expect(output).rejects.toThrow("Remote vm sent more than Convoy reads at once.");
});

it("fails a relayed command whose ssh output closes before its end, and only then (OS-2987)", async () => {
  stubPlatform("win32");
  vi.spyOn(process, "stdin", "get").mockImplementation(() => new PassThrough() as unknown as typeof process.stdin);
  vi.spyOn(process, "stdout", "get").mockReturnValue(new PassThrough().resume() as unknown as typeof process.stdout);
  vi.spyOn(process, "stderr", "get").mockReturnValue(new PassThrough().resume() as unknown as typeof process.stderr);
  try {
    for (const [close, status] of [["destroy", 1], ["end", 0]] as const) for (const output of ["stdout", "stderr"] as const) {
      const child = fakeChild(); mocks.spawn = () => child;
      const forwarded = sshForward(remote(), ["project", "list"]);
      child[output][close](); await new Promise(resolve => setTimeout(resolve, 10));
      child.emit("close", 0);
      await expect(forwarded).resolves.toBe(status);
    }
  } finally { vi.restoreAllMocks(); }
});

it("ends a relayed command whose input can't be written, but not one that stopped reading it (OS-2987)", async () => {
  stubPlatform("win32");
  vi.spyOn(process, "stdin", "get").mockImplementation(() => new PassThrough() as unknown as typeof process.stdin);
  try {
    for (const [code, status] of [["EIO", 1], ["EPIPE", 0], ["EOF", 0]] as const) {
      const child = fakeChild(); mocks.spawn = () => child;
      const forwarded = sshForward(remote(), ["keys", "add"]);
      child.stdin.emit("error", Object.assign(new Error(`write ${code}`), { code }));
      expect(child.kill).toHaveBeenCalledTimes(status);
      child.emit("close", 0);
      await expect(forwarded).resolves.toBe(status);
    }
  } finally { vi.restoreAllMocks(); }
});

it("reads native account status on the remote with the confirmed project identity", async () => {
  const result = { codex: { status: "signed-in", method: "ChatGPT" }, "claude-code": { status: "signed-out" } };
  fakeSsh(`say("convoy-bridge-ready-1"); say('${JSON.stringify(result)}');`);
  expect(await remoteTarget(remote()).account("a", "id-a")).toEqual(result);
  expect(sent()).toContain("'project' 'account' 'a' '--expected-identity' 'id-a'");
});
