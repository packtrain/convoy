import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// A fake `docker` with a backend behind it. backend.json holds the stops, the marker, the running code,
// which migrations each commit's runAll lists, the done records, and failures to inject.
const fakeDocker = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const dir = path.dirname(process.argv[1]);
const args = process.argv.slice(2);
const image = process.env.CONVOY_UPGRADE_IMAGE ?? "";
fs.appendFileSync(path.join(dir, "docker.log"), JSON.stringify({ args, image }) + "\\n");
const file = path.join(dir, "backend.json");
const s = JSON.parse(fs.readFileSync(file, "utf8"));
const save = () => fs.writeFileSync(file, JSON.stringify(s));
const opt = (flag) => args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []));
const cmd = args.at(-1);
const pending = () => {
  const at = s.stops.findIndex((stop) => stop.id === s.marker);
  return s.stops.slice(at + 1).filter((stop) => !stop.migrations.every((m) => s.done.includes(m)));
};
const exit = (code) => { save(); process.exit(code); };
if (args[0] === "build") {
  const ctx = args.at(-1);
  fs.appendFileSync(path.join(dir, "docker.log"), JSON.stringify({ built: opt("-t")[0], version: fs.readFileSync(path.join(ctx, "version"), "utf8").trim() }) + "\\n");
  exit(0);
}
if (args[0] !== "compose" || !args.includes("run")) exit(0);
if (cmd.includes("--check-upgrade-stops")) {
  process.stdout.write(pending().map((stop) => stop.id + " " + stop.sha + "\\n").join(""));
  exit(pending().length ? 10 : 0);
}
if (cmd.includes("npx convex env list")) {
  console.log("CONVOY_BACKEND_BUILD_ID=" + s.buildId + "\\nCONVOY_UPGRADE_STOP=" + (s.marker ?? ""));
  exit(0);
}
const stopFlag = cmd.match(/waitForMigrations\\.mjs --stop (\\S+)/);
if (stopFlag) {
  const stop = s.stops.find((x) => x.id === stopFlag[1]);
  if (!stop.migrations.every((m) => (s.listed[s.running] ?? []).includes(m))) exit(3);
  if (s.failMigrations.includes(stop.id)) { console.error("Data migration " + stop.migrations[0] + " failed: boom"); exit(1); }
  s.done.push(...stop.migrations);
  exit(0);
}
const markerSet = cmd.match(/env set CONVOY_UPGRADE_STOP (\\S+)/);
if (markerSet) { s.marker = markerSet[1]; exit(0); }
if (cmd.includes("convexDeploy.mjs -y")) {
  if (image.startsWith("convoy-upgrade:")) {
    const stop = s.stops.find((x) => x.id === image.slice("convoy-upgrade:".length));
    s.running = stop.sha;
    s.buildId = opt("-e").find((e) => e.startsWith("CONVOY_BACKEND_BUILD_ID="))?.split("=")[1];
    s.deploys.push(stop.id);
    if (s.failAfterPush === stop.id) { s.failAfterPush = null; console.error("runAll did not start"); exit(1); }
    exit(0);
  }
  // This version's own gate.
  if (pending().length) { console.error("This backend skipped upgrade stops."); exit(10); }
  s.running = "head";
  s.deploys.push("head");
  exit(0);
}
const backup = opt("-v").find((v) => v.endsWith(":/backup"));
if (backup && cmd.includes("tar -czf")) fs.writeFileSync(path.join(backup.slice(0, -":/backup".length), "convex_data.tar.gz"), "tar");
exit(0);
`;

const env = "INSTANCE_SECRET=x\nCONVEX_SELF_HOSTED_ADMIN_KEY=k\nAUTH_MODE=convex\nAUTH_EMAIL_VERIFICATION=off\n";

/**
 * A checkout at `latest` whose history has two stop commits after `installed`, and a backend that ran
 * `installed` with the marker at the stop before them. `backend` overrides the backend's state.
 */
function install(backend = {}) {
  const root = mkdtempSync(join(tmpdir(), "convoy-walk-"));
  const repo = join(root, "repo");
  const bin = join(root, "bin");
  mkdirSync(join(repo, "self-hosted"), { recursive: true });
  mkdirSync(bin);
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", repo, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  copyFileSync(new URL("./start.sh", import.meta.url), join(repo, "self-hosted/start.sh"));
  copyFileSync(new URL("./upgrade.sh", import.meta.url), join(repo, "self-hosted/upgrade.sh"));
  writeFileSync(join(repo, ".gitignore"), "self-hosted/.env\n");
  const sha = {};
  for (const version of ["installed", "s1", "s2", "latest"]) {
    writeFileSync(join(repo, "version"), `${version}\n`);
    git("add", "-A");
    git("commit", "-q", "-m", version);
    sha[version] = git("rev-parse", "HEAD");
  }
  writeFileSync(join(repo, "self-hosted/.env"), env);
  writeFileSync(join(bin, "docker"), fakeDocker, { mode: 0o755 });
  const state = join(bin, "backend.json");
  writeFileSync(state, JSON.stringify({
    stops: [
      { id: "s0", sha: "0".repeat(40), migrations: ["m:z"] },
      { id: "s1", sha: sha.s1, migrations: ["m:a"] },
      { id: "s2", sha: sha.s2, migrations: ["m:b"] },
    ],
    marker: "s0",
    buildId: sha.installed,
    running: sha.installed,
    listed: { [sha.installed]: [], [sha.s1]: ["m:a"], [sha.s2]: ["m:a", "m:b"], head: ["m:b"] },
    done: ["m:z"],
    failMigrations: [],
    failAfterPush: null,
    deploys: [],
    ...(typeof backend === "function" ? backend(sha) : backend),
  }));
  const upgradeDir = join(root, "upgrade");
  const stateDir = join(upgradeDir, "convoy");
  const run = ({ script = "start.sh", vars = { CONVOY_UPGRADE: "yes" } } = {}) => {
    writeFileSync(join(bin, "docker.log"), "");
    const r = spawnSync("bash", [join(repo, "self-hosted", script)], {
      input: "", encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CONVOY_UPGRADE_DIR: upgradeDir, ...vars },
    });
    const log = readFileSync(join(bin, "docker.log"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const calls = log.filter((l) => l.args).map((l) => (l.image ? `[${l.image}] ` : "") + l.args.join(" "));
    return { ...r, out: r.stdout + r.stderr, calls, builds: log.filter((l) => l.built) };
  };
  const backups = () => (existsSync(stateDir) ? readdirSync(stateDir).filter((n) => n.startsWith("backup-")).map((n) => join(stateDir, n)) : []);
  return { run, git, sha, repo, stateDir, backups, backend: () => JSON.parse(readFileSync(state, "utf8")) };
}

const index = (calls, pattern) => calls.findIndex((c) => pattern.test(c));

test("upgrade.sh runs start.sh, which walks two stops: each from its own commit, then this version", () => {
  const { run, git, sha, backend, backups } = install();
  const r = run({ script: "upgrade.sh" });
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(backend().deploys, ["s1", "s2", "head"]);
  assert.equal(backend().marker, "s2");
  assert.deepEqual(r.builds, [{ built: "convoy-upgrade:s1", version: "s1" }, { built: "convoy-upgrade:s2", version: "s2" }]);
  // Each stop's push carries its build ID, so the next stop can check it never goes backwards.
  assert.ok(r.calls.includes(`[convoy-upgrade:s1] compose run --rm --no-deps -T -e CONVOY_BACKEND_BUILD_ID=${sha.s1} upgrade sh -c node scripts/convexDeploy.mjs -y`), r.calls.join("\n"));
  // The checkout never moves.
  assert.equal(git("rev-parse", "HEAD"), sha.latest);
  assert.equal(git("status", "--porcelain"), "");

  const c = r.calls;
  const order = [/^compose build --build-arg/, /^compose stop web$/, /--name convoy-upgrading web node -e/, /^compose stop backend$/,
    /tar -czf/, /^compose up -d --wait backend$/, /\[convoy-upgrade:s1\].*convexDeploy/, /--stop s1/, /env set CONVOY_UPGRADE_STOP s1/,
    /\[convoy-upgrade:s2\].*convexDeploy/, /env set CONVOY_UPGRADE_STOP s2/, /web sh -c .*convexDeploy\.mjs -y/s,
    /^rm -f convoy-upgrading$/, /^compose up -d web$/];
  let from = 0;
  for (const p of order) {
    const i = c.findIndex((call, n) => n >= from && p.test(call));
    assert.ok(i >= 0, `${p} after call ${from}\n${c.join("\n")}`);
    from = i + 1;
  }
  assert.equal(index(c, /^compose start web$/), -1);

  const [dir] = backups();
  assert.ok(existsSync(join(dir, "convex_data.tar.gz")));
  const restore = readFileSync(join(dir, "RESTORE.txt"), "utf8");
  assert.match(restore, new RegExp(`ran commit ${sha.installed}, CONVOY_UPGRADE_STOP=s0`));
  assert.match(restore, /tar -xzf \/backup\/convex_data\.tar\.gz/);
  assert.match(restore, new RegExp(`git -C \\.\\. checkout ${sha.installed} && \\./start\\.sh`));
  assert.match(r.out, new RegExp(`The backend ran commit ${sha.installed}`));
});

test("a crash between a push and the migration run resumes in place, with no second push and the first backup", () => {
  const { run, backend, backups, stateDir } = install({ failAfterPush: "s1" });
  const failed = run();
  assert.notEqual(failed.status, 0);
  assert.deepEqual(backend().deploys, ["s1"]);
  assert.equal(backend().marker, "s0");
  // The old web container comes back, the 503 page goes, and the lock is free.
  assert.ok(index(failed.calls, /^compose start web$/) > index(failed.calls, /^compose stop web$/), failed.calls.join("\n"));
  assert.ok(index(failed.calls, /^rm -f convoy-upgrading$/) >= 0);
  assert.equal(existsSync(join(stateDir, "lock")), false);
  assert.match(readFileSync(join(stateDir, "walk"), "utf8"), /phase=s1: deploying/);

  const resumed = run();
  assert.equal(resumed.status, 0, resumed.out);
  assert.deepEqual(backend().deploys, ["s1", "s2", "head"]);
  assert.match(resumed.out, /Resuming the upgrade that stopped at: s1: deploying/);
  assert.match(resumed.out, /Keeping the backup from the first try/);
  assert.equal(index(resumed.calls, /tar -czf/), -1);
  assert.equal(backups().length, 1);
  assert.equal(existsSync(join(stateDir, "walk")), false);
});

test("running code that already lists a stop's migrations finishes them in place", () => {
  const { run, backend } = install((sha) => ({ listed: { [sha.installed]: ["m:a"], [sha.s2]: ["m:a", "m:b"], head: ["m:b"] } }));
  const r = run();
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(backend().deploys, ["s2", "head"]);
  assert.equal(backend().marker, "s2");
});

test("never deploys a stop older than the deployed code", () => {
  const { run, backend, sha } = install((sha) => ({ buildId: sha.latest, running: sha.latest, listed: { [sha.latest]: [] } }));
  const r = run();
  assert.notEqual(r.status, 0);
  assert.deepEqual(backend().deploys, []);
  assert.match(r.out, new RegExp(`The backend runs ${sha.latest}, newer than s1`));
});

test("a failed migration prints its error and stops the walk", () => {
  const { run, backend } = install({ failMigrations: ["s1"] });
  const r = run();
  assert.notEqual(r.status, 0);
  assert.match(r.out, /Data migration m:a failed: boom/);
  assert.match(r.out, /The data migrations of s1 did not finish/);
  assert.deepEqual(backend().deploys, ["s1"]);
  assert.equal(backend().marker, "s0");
  assert.ok(index(r.calls, /^compose start web$/) >= 0);
});

test("without a terminal or CONVOY_UPGRADE=yes it prints the plan and the manual steps, and changes nothing", () => {
  const { run, backend } = install();
  const r = run({ vars: {} });
  assert.equal(r.status, 10);
  assert.match(r.out, /start\.sh can deploy them now/);
  assert.match(r.out, /The web UI is offline until it finishes\. CLI workers keep running\./);
  assert.match(r.out, /Run with CONVOY_UPGRADE=yes/);
  assert.match(r.out, /git checkout s1 && \.\/self-hosted\/start\.sh/);
  assert.deepEqual(r.builds, []);
  assert.equal(index(r.calls, /stop web|convexDeploy\.mjs -y|env set/), -1);
  assert.deepEqual(backend().deploys, []);
});

test("a stop commit nowhere to be found gets the manual steps before any downtime", () => {
  const { run } = install((sha) => ({
    stops: [{ id: "s0", sha: "0".repeat(40), migrations: ["m:z"] }, { id: "s1", sha: "f".repeat(40), migrations: ["m:a"] }],
    listed: { [sha.installed]: [] },
  }));
  const r = run();
  assert.equal(r.status, 10);
  assert.match(r.out, /Neither this checkout nor origin has the commit of s1/);
  assert.equal(index(r.calls, /stop web/), -1);
});

test("warns when the checkout lacks a stop's commit or apps/web/convex has changes", () => {
  const { run, git, repo } = install();
  git("checkout", "-q", "-b", "fork", "HEAD~3");
  mkdirSync(join(repo, "apps/web/convex"), { recursive: true });
  writeFileSync(join(repo, "apps/web/convex/x.ts"), "");
  const r = run({ vars: {} });
  assert.match(r.out, /This checkout doesn't contain s1/);
  assert.match(r.out, /apps\/web\/convex has uncommitted changes/);
});

test("a second run waits for the one holding the lock", () => {
  const { run, stateDir, backend } = install();
  mkdirSync(join(stateDir, "lock"), { recursive: true });
  writeFileSync(join(stateDir, "lock/pid"), String(process.pid));
  const r = run();
  assert.equal(r.status, 1);
  assert.match(r.out, new RegExp(`Another start\\.sh \\(pid ${process.pid}\\)`));
  assert.deepEqual(backend().deploys, []);
  assert.ok(existsSync(join(stateDir, "lock")), "the other run's lock stays");
});

test("a lock left by a run that died is taken over", () => {
  const { run, stateDir } = install();
  mkdirSync(join(stateDir, "lock"), { recursive: true });
  writeFileSync(join(stateDir, "lock/pid"), "999999");
  assert.equal(run().status, 0);
});

test("an external database is exported with its files, and the restore puts the marker back", () => {
  const inst = install();
  writeFileSync(join(inst.repo, "self-hosted/.env"), `${env}DATABASE_URL=postgres://db\n`);
  const r = inst.run();
  assert.equal(r.status, 0, r.out);
  assert.ok(index(r.calls, /-v .*:\/backup upgrade sh -c npx convex export --include-file-storage --path \/backup\/convex-export\.zip/) >= 0, r.calls.join("\n"));
  assert.equal(index(r.calls, /^compose stop backend$/), -1);
  const restore = readFileSync(join(inst.backups()[0], "RESTORE.txt"), "utf8");
  assert.match(restore, /npx convex import --replace-all -y \/backup\/convex-export\.zip/);
  assert.match(restore, /npx convex env set CONVOY_UPGRADE_STOP s0/);
});
