import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// Runs start.sh in a temp dir against a fake `docker` that logs its args.
// With `deployment`, its variables live in files, and `docker compose run … sh -c` really runs the
// script's `npx convex env` commands on them.
function install(env, deployment) {
  const dir = mkdtempSync(join(tmpdir(), "convoy-start-"));
  copyFileSync(new URL("./start.sh", import.meta.url), join(dir, "start.sh"));
  writeFileSync(join(dir, ".env"), env);
  // docker.fail holds a pattern; a call whose args match it fails. An empty pattern fails every call.
  // The upgrade gate prints docker.gate-out and exits with docker.gate-status (0 when absent).
  writeFileSync(join(dir, "docker"), `#!/bin/sh
echo "$*" >> "${dir}/docker.log"
[ -f "${dir}/docker.fail" ] && echo "$*" | grep -q -- "$(cat "${dir}/docker.fail")" && exit 1
case "$*" in *check-upgrade-stops*) cat "${dir}/docker.gate-out" 2>/dev/null; exit "$(cat "${dir}/docker.gate-status" 2>/dev/null || echo 0)";; esac
case "$*" in *"convex env "*) [ -d "${dir}/deployment" ] || exit 0;; *) exit 0;; esac
shift 2
while :; do case "$1" in -e) export "$2"; shift 2;; -*) shift;; *) shift; break;; esac; done
cd "${dir}" && PATH="${dir}/container:$PATH" exec "$@"
`);
  chmodSync(join(dir, "docker"), 0o755);
  if (deployment) {
    for (const name of ["deployment", "container", "apps/web"]) mkdirSync(join(dir, name), { recursive: true });
    for (const [name, value] of Object.entries(deployment)) writeFileSync(join(dir, "deployment", name), value);
    // `convex env get` of a missing variable prints nothing on stdout and exits with 0.
    writeFileSync(join(dir, "container/npx"), `#!/bin/sh
f="${dir}/deployment/$4"
case "$3" in get) cat "$f" 2>/dev/null || true;; set) printf '%s' "$5" > "$f";; remove) rm -f "$f";; esac
`);
    writeFileSync(join(dir, "container/node"), "#!/bin/sh\n");
    for (const name of ["npx", "node"]) chmodSync(join(dir, "container", name), 0o755);
  }
  const deployed = () => Object.fromEntries(readdirSync(join(dir, "deployment")).map((name) => [name, readFileSync(join(dir, "deployment", name), "utf8")]));
  const run = (input, { dockerFails = false, gate = { status: 0, out: "" } } = {}) => {
    writeFileSync(join(dir, "docker.gate-status"), String(gate.status));
    writeFileSync(join(dir, "docker.gate-out"), gate.out);
    if (dockerFails) writeFileSync(join(dir, "docker.fail"), dockerFails === true ? "" : dockerFails);
    else execFileSync("rm", ["-f", join(dir, "docker.fail")]);
    writeFileSync(join(dir, "docker.log"), "");
    const r = spawnSync("bash", [join(dir, "start.sh")], {
      input, encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, CONVOY_UPGRADE_DIR: join(dir, "upgrade") },
    });
    return { ...r, out: r.stdout + r.stderr, docker: readFileSync(join(dir, "docker.log"), "utf8") };
  };
  return { run, dir, deployed, env: () => readFileSync(join(dir, ".env"), "utf8") };
}

const demoEnv = "INSTANCE_SECRET=x\nCONVEX_SELF_HOSTED_ADMIN_KEY=k\nAUTH_MODE=local-demo\n";

test("a demo install claims the demo user after the deploy", () => {
  const { run } = install(demoEnv);
  const r = run("me@example.com\nhunter22\n\n");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.docker, /auth:claimDemoUser/);
});

test("a run that fails before the claim asks for the demo account again next time", () => {
  const { run, env } = install(demoEnv);
  assert.notEqual(run("me@example.com\nhunter22\n\n", { dockerFails: true }).status, 0);
  const r = run("me@example.com\nhunter22\n");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.out, /Give the demo user/);
  assert.match(r.docker, /auth:claimDemoUser/);
  assert.doesNotMatch(env(), /hunter22/);
});

test("skipping the email stops asking", () => {
  const { run } = install(demoEnv);
  assert.equal(run("\n\n").status, 0);
  const r = run("");
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.out, /Give the demo user/);
  assert.doesNotMatch(r.docker, /claimDemoUser/);
});

test("an install gets a thread context secret once and sets it on the backend", () => {
  const { run, env } = install("INSTANCE_SECRET=x\nCONVEX_SELF_HOSTED_ADMIN_KEY=k\nAUTH_MODE=convex\nAUTH_EMAIL_VERIFICATION=off\n");
  assert.equal(run("").status, 0);
  const secret = env().match(/^THREAD_CONTEXT_SECRET=([0-9a-f]{64})$/m)?.[1];
  assert.ok(secret, env());
  const r = run("");
  assert.equal(r.status, 0, r.stderr);
  assert.match(env(), new RegExp(`^THREAD_CONTEXT_SECRET=${secret}$`, "m"));
  assert.match(r.docker, new RegExp(`-e THREAD_CONTEXT_SECRET=${secret} .*for k in .*THREAD_CONTEXT_SECRET`, "s"));
});

test("the deploy starts data migrations", () => {
  const { run } = install("INSTANCE_SECRET=x\nCONVEX_SELF_HOSTED_ADMIN_KEY=k\nAUTH_MODE=convex\nAUTH_EMAIL_VERIFICATION=off\n");
  const r = run("");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.docker, /node scripts\/convexDeploy\.mjs -y/);
  assert.doesNotMatch(r.docker, /npx convex deploy/);
});

const convexEnv = "INSTANCE_SECRET=x\nCONVEX_SELF_HOSTED_ADMIN_KEY=k\nAUTH_MODE=convex\nAUTH_EMAIL_VERIFICATION=off\n";

test("waits for data migrations once the web app is up", () => {
  const r = install(convexEnv).run("");
  assert.equal(r.status, 0, r.stderr);
  const calls = r.docker.split("\n");
  const web = calls.findIndex((c) => c.startsWith("compose up -d web"));
  const wait = calls.findIndex((c) => c.includes("node scripts/waitForMigrations.mjs"));
  assert.ok(web >= 0 && wait > web, r.docker);
});

test("a failed data migration fails the run", () => {
  const r = install(convexEnv).run("", { dockerFails: "waitForMigrations" });
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.out, /Convoy is running/);
});

test("a failed deploy asks for a report of the missing stop", () => {
  const r = install(convexEnv).run("", { dockerFails: "convexDeploy.mjs -y" });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /manifest is missing a stop/);
});

test("checks upgrade stops in the upgrade image, before the web build and the backend's environment", () => {
  const r = install(convexEnv).run("");
  assert.equal(r.status, 0, r.stderr);
  const calls = r.docker.split("\n");
  const tools = calls.findIndex((c) => c === "compose --profile upgrade build upgrade");
  const gate = calls.findIndex((c) => c.includes("upgrade sh -c node scripts/convexDeploy.mjs --check-upgrade-stops"));
  const web = calls.findIndex((c) => c.startsWith("compose build --build-arg"));
  const envSet = calls.findIndex((c) => c.includes("npx convex env set"));
  assert.ok(tools >= 0 && gate > tools && web > gate && envSet > web, r.docker);
});

test("skipped upgrade stops outside a git checkout print the manual steps in a box and deploy nothing", () => {
  const r = install(convexEnv).run("", { gate: { status: 10, out: "upgrade-stop-a 1111\nupgrade-stop-b 2222\n" } });
  assert.equal(r.status, 10);
  assert.match(r.out, /│ {3}git checkout upgrade-stop-a && \.\/self-hosted\/start\.sh +│\n│ {3}git checkout upgrade-stop-b && /);
  assert.doesNotMatch(r.docker, /convexDeploy\.mjs -y|env set/);
});

test("a failed upgrade check deploys nothing", () => {
  const r = install(convexEnv).run("", { gate: { status: 1, out: "" } });
  assert.equal(r.status, 1);
  assert.match(r.out, /nothing was deployed/);
  assert.doesNotMatch(r.docker, /convexDeploy\.mjs -y/);
});

test("the build ID goes into the image, and to the deploy step, which sets it after the push", () => {
  const r = install(convexEnv).run("");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.docker, /compose build --build-arg NEXT_PUBLIC_APP_BUILD_ID=development web/);
  assert.match(r.docker, /-e CONVOY_BACKEND_BUILD_ID=development .*convexDeploy\.mjs -y$/ms);
});

// A checkout of the install, so the plan can name the revision to come back to.
function gitInstall(setup) {
  const inst = install(convexEnv);
  const git = (...args) => execFileSync("git", ["-C", inst.dir, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "x");
  setup(git);
  return { ...inst, git };
}

test("the plan returns to the branch, quoted for the shell", () => {
  const { run } = gitInstall((git) => git("checkout", "-q", "-b", "feature/a;id"));
  const r = run("", { gate: { status: 10, out: "upgrade-stop-a 1111\n" } });
  assert.match(r.out, /git checkout feature\/a\\;id && \.\/self-hosted\/start\.sh/);
});

test("a detached checkout's plan returns to its commit", () => {
  const { run, git } = gitInstall((g) => g("checkout", "-q", "--detach"));
  const r = run("", { gate: { status: 10, out: "upgrade-stop-a 1111\n" } });
  assert.match(r.out, new RegExp(`git checkout ${git("rev-parse", "HEAD")} && `));
});

const savedKeys = (env) => env().match(/^CONNECTOR_KEYS=(.*)$/m)?.[1];

// Closest: the thread context secret's test, which only reads the logged arguments.
test("an install gets a connector key once, and its JSON survives .env and the backend", () => {
  const { run, env, dir, deployed } = install(convexEnv, {});
  assert.equal(run("").status, 0);
  const keys = deployed().CONNECTOR_KEYS;
  assert.deepEqual(Object.keys(JSON.parse(keys)), ["v1"]);
  assert.equal(Buffer.from(JSON.parse(keys).v1, "base64").length, 32);
  assert.equal(savedKeys(env), keys);
  assert.equal(deployed().COMPOSIO_MODE, undefined);
  const r = run("");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([deployed().CONNECTOR_KEYS, savedKeys(env)], [keys, keys]);
  assert.doesNotMatch(r.out, /CONNECTOR_KEYS/);
  // A backend that lost its variables gets the saved key back.
  execFileSync("rm", [join(dir, "deployment/CONNECTOR_KEYS")]);
  assert.equal(run("").status, 0);
  assert.equal(deployed().CONNECTOR_KEYS, keys);
});

const byHand = '{"v2":"c2Vjb25k+/8=","v1":"Zmlyc3Q="}';

test("a connector key and mode set by hand on the backend stay, and .env takes over the key", () => {
  const { run, env, deployed } = install(convexEnv, { CONNECTOR_KEYS: byHand, COMPOSIO_MODE: "live" });
  const r = run("");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(deployed().CONNECTOR_KEYS, byHand);
  assert.equal(savedKeys(env), byHand);
  assert.equal(deployed().COMPOSIO_MODE, "live");
});

test("a connector key that differs between .env and the backend changes on neither side", () => {
  const { run, env, deployed } = install(`${convexEnv}CONNECTOR_KEYS={"v1":"b3RoZXI="}\n`, { CONNECTOR_KEYS: byHand });
  const r = run("");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(deployed().CONNECTOR_KEYS, byHand);
  assert.equal(savedKeys(env), '{"v1":"b3RoZXI="}');
  assert.match(r.out, /CONNECTOR_KEYS in \.env differs/);
  assert.doesNotMatch(r.out, /b3RoZXI|Zmlyc3Q/);
});

test("a connector key pasted on several lines becomes one line in .env", () => {
  const { run, env, deployed } = install(convexEnv, { CONNECTOR_KEYS: '{\n  "v1": "Zmlyc3Q="\n}\n' });
  for (const r of [run(""), run("")]) {
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.out, /differs/);
  }
  assert.equal(savedKeys(env), '{  "v1": "Zmlyc3Q="}');
  assert.doesNotMatch(env(), /^\s*"v1"/m);
  assert.match(deployed().CONNECTOR_KEYS, /\n/);
});

test("no connector key is made when the backend's can't be read", () => {
  const { run, env, deployed } = install(convexEnv, { CONNECTOR_KEYS: byHand });
  const r = run("", { dockerFails: "env get CONNECTOR_KEYS" });
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.docker, /convexDeploy\.mjs -y/);
  assert.equal(savedKeys(env), undefined);
  assert.equal(deployed().CONNECTOR_KEYS, byHand);
});
