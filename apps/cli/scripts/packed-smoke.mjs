// Installs a packed CLI as a user would, into folders with spaces and a throwaway profile, then signs in
// to a fake backend, reads a project and signs out. Usage: node scripts/packed-smoke.mjs <tarball>.
// Spec: docs/specs/cli-windows.md#native-ci
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const tarball = resolve(process.argv[2] ?? assert.fail("Pass the packed .tgz"));
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const windows = process.platform === "win32";
const root = mkdtempSync(join(tmpdir(), "convoy smoke "));
const prefix = join(root, "install dir"), home = join(root, "home dir"), workspace = join(root, "work dir");
for (const folder of [home, workspace]) mkdirSync(folder);
// The calling shell may be a Convoy agent; its bridge identity must not leak in.
const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CONVOY_")));
const env = { ...inherited, HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"),
  XDG_CONFIG_HOME: join(home, ".config"), TMP: root, TEMP: root, TMPDIR: root, npm_config_cache: join(root, "npm cache"), npm_config_userconfig: join(root, "npmrc") };
const KEY = "convoy-smoke-key";
const PROJECT = { _id: "smoke_project", name: "Smoke", alias: "SMK", organizationId: "smoke_org", organizationName: "Smoke Org" };
// Every HTTP request, WebSocket upgrade and client message counts as contact.
let contacts = 0, authenticatedReads = 0;

// A Convex deployment that answers listAccessible over the sync WebSocket, only for KEY.
const backend = createServer((_request, response) => { contacts++; response.writeHead(404).end(); });
backend.on("upgrade", (request, socket) => {
  contacts++;
  const accept = createHash("sha1").update(request.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  const send = (text, opcode = 1) => {
    const payload = Buffer.from(text), length = payload.length;
    const head = length < 126 ? Buffer.from([0x80 | opcode, length]) : Buffer.from([0x80 | opcode, 126, length >> 8, length & 255]);
    socket.write(Buffer.concat([head, payload]));
  };
  const version = { querySet: 0, identity: 0, ts: "AAAAAAAAAAA=" };
  const transition = (next, modifications) => { send(JSON.stringify({ type: "Transition", startVersion: { ...version }, endVersion: { ...version, ...next }, modifications })); Object.assign(version, next); };
  const answer = ({ queryId, udfPath, args }) => {
    if (udfPath !== "projects/core:listAccessible" || args[0]?.apiKey !== KEY) return { type: "QueryFailed", queryId, errorMessage: "Invalid API key", logLines: [], journal: null };
    authenticatedReads++;
    return { type: "QueryUpdated", queryId, value: [PROJECT], logLines: [], journal: null };
  };
  let buffer = Buffer.alloc(0);
  socket.on("error", () => {});
  socket.on("data", chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      let length = buffer[1] & 127, offset = 2;
      if (length === 126) { if (buffer.length < 4) return; length = buffer.readUInt16BE(2); offset = 4; }
      if (buffer.length < offset + 4 + length) return;
      const mask = buffer.subarray(offset, offset + 4), payload = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length));
      for (let i = 0; i < length; i++) payload[i] ^= mask[i % 4];
      const opcode = buffer[0] & 15;
      buffer = buffer.subarray(offset + 4 + length);
      if (opcode === 8) { socket.end(); return; }
      if (opcode === 9) { send(payload, 10); continue; }
      if (opcode !== 1) continue;
      contacts++;
      const message = JSON.parse(payload.toString());
      if (message.type === "ModifyQuerySet") transition({ querySet: message.newVersion }, message.modifications.filter(m => m.type === "Add").map(answer));
      if (message.type === "Authenticate") transition({ identity: message.baseVersion + 1 }, []);
    }
  });
});
await new Promise(done => backend.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${backend.address().port}`;

// cmd.exe runs the .cmd shims, so arguments are quoted for the spaces. A bare quoted "npm" breaks npm.cmd's
// own %~dp0 lookup, so only a path is quoted. Async, so the backend can answer.
function run(command, args, cwd = home) {
  return new Promise((done, fail) => {
    const line = () => [command.includes("\\") ? `"${command}"` : command, ...args.map(part => `"${part}"`)].join(" ");
    const child = spawn(windows ? line() : command, windows ? [] : args,
      { env, cwd, shell: windows, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", chunk => { out += chunk; });
    child.stderr.on("data", chunk => { err += chunk; });
    // Killing cmd.exe alone would leave the CLI holding the pipes open.
    const timer = setTimeout(() => {
      if (windows) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" }); else child.kill("SIGKILL");
      fail(new Error(`${command} ${args.join(" ")} timed out`));
    }, 600_000);
    child.on("error", fail);
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      if (signal) fail(new Error(`${command} ${args.join(" ")} was killed by ${signal}`));
      else done({ status, out: out.trim(), err: err.trim() });
    });
  });
}

try {
  const install = await run("npm", ["install", "--global", "--prefix", prefix, "--no-audit", "--no-fund", tarball]);
  assert.equal(install.status, 0, install.err);
  rmSync(env.npm_config_cache, { recursive: true, force: true });
  assert.deepEqual(readdirSync(home, { recursive: true }), [], "npm wrote to the profile");
  const convoy = (args, cwd) => run(windows ? join(prefix, "convoy.cmd") : join(prefix, "bin", "convoy"), args, cwd);

  assert.equal((await convoy(["--version"])).out, version);
  if (windows) {
    for (const args of [["run"], ["env", "status", "--env", "demo"], ["attach", "--env", "demo"], ["--isolated", "connect"], ["project", "add", ".", "--mode", "isolated"]]) {
      const refused = await convoy(args);
      assert.equal(refused.status, 1, `convoy ${args.join(" ")} should be refused`);
      assert.match(refused.err, /unsupported on Windows/, refused.err);
    }
  }
  assert.deepEqual(readdirSync(home, { recursive: true }), [], "the CLI wrote to the profile before sign-in");
  const config = join(home, ".config", "convoy", "config.toml");

  if (windows) {
    // A saved sandbox is refused before any request, and the file stays as it was.
    const sealed = [`[profiles.sealed]`, `name = "Sealed"`, `url = ${JSON.stringify(url)}`, `api_key = ${JSON.stringify(KEY)}`,
      `project_id = "${PROJECT._id}"`, `paths = [${JSON.stringify(workspace)}]`, `isolated = true`, ""].join("\n");
    mkdirSync(dirname(config), { recursive: true });
    writeFileSync(config, sealed);
    const resetup = await convoy(["setup", "--url", url, "--api-key", KEY, "--project", PROJECT._id, "--profile-key", "sealed", "--path", workspace, "--force"]);
    assert.equal(resetup.status, 1, resetup.out + resetup.err);
    assert.match(resetup.err, /isolated sandbox is unsupported on Windows/, resetup.err);
    const connect = await convoy(["connect", "--json", "--profile", "sealed"], workspace);
    assert.equal(connect.status, 1, connect.err);
    const failed = connect.out.split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(event => event.status === "failed");
    assert.equal(failed.length, 1, connect.out);
    assert.match(failed[0].message, /isolated sandbox is unsupported on Windows/);
    assert.equal(readFileSync(config, "utf8"), sealed);
    assert.equal(contacts, 0, "a refused command reached the backend");
    rmSync(join(home, ".config"), { recursive: true, force: true });
  }

  // Sign in with a key (the scriptable path), read a project, sign out, and the read fails.
  const setup = await convoy(["setup", "--url", url, "--api-key", KEY, "--project", PROJECT._id, "--profile-key", "smoke", "--path", workspace]);
  assert.equal(setup.status, 0, setup.out + setup.err);
  assert.match(readFileSync(config, "utf8"), /\[profiles\.smoke\]/);
  const read = await convoy(["projects", "list", "--output", "json"], workspace);
  assert.equal(read.status, 0, read.err);
  assert.equal(JSON.parse(read.out)[0].alias, PROJECT.alias);
  assert.equal(authenticatedReads, 2, "setup and the read each sent the key");
  const signOut = await convoy(["config", "delete", "smoke", "--force"]);
  assert.equal(signOut.status, 0, signOut.err);
  assert.doesNotMatch(readFileSync(config, "utf8"), new RegExp(KEY));
  const contactsBefore = contacts;
  const after = await convoy(["projects", "list", "--output", "json"], workspace);
  assert.equal(after.status, 1, "the read still worked after sign-out");
  assert.match(after.err, /No Convex URL configured/, after.err);
  assert.equal(contacts, contactsBefore, "the CLI reached the backend after sign-out");
  assert.ok(existsSync(config));
  console.log(`Packed CLI ${version} passed on ${process.platform} ${process.arch}, Node ${process.version}, in ${root}`);
} finally {
  backend.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
