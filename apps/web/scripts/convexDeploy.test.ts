import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { pendingStops, runTargetFlags, STOPS_PENDING_EXIT } from "./convexDeploy.mjs";

const script = join(__dirname, "convexDeploy.mjs");

const STOP = "s1";
const STOP_MIGRATIONS = ["migrations:a", "migrations:b"];
/** Every test runs the script from a copy next to this manifest, so a new real stop changes nothing here. */
const MANIFEST = [{ id: STOP, commit: "1", migrations: STOP_MIGRATIONS }];
const DEPLOYED = '{ "functions": [{ "identifier": "tasks:get" }] }';
const SELF_HOSTED = { CONVEX_SELF_HOSTED_URL: "http://backend:3210", CONVEX_SELF_HOSTED_ADMIN_KEY: "k" };
const allDone = (names: string[]) => JSON.stringify(names.map((name) => ({ name, isDone: true })));

type Options = {
  env?: Record<string, string>;
  failOn?: string;
  /** A subcommand that never exits. */
  hangOn?: string;
  envLocal?: string;
  runOutput?: string;
  /** `function-spec` output; by default a backend that was never deployed to. */
  spec?: string;
  marker?: string;
  statusOutput?: string;
  manifest?: unknown[];
};

/**
 * Runs a copy of the script in an empty dir against a fake `npx` that logs its args, fails on a
 * `failOn` subcommand, and answers `function-spec`, `env get`, `lib:getStatus` and `convex run`.
 */
function deploy(args: string[], { env = {}, failOn = "nothing", hangOn = "nothing", envLocal, runOutput = '{ "Status": "Migration started." }', spec = '{ "functions": [] }', marker = "", statusOutput = "[]", manifest = MANIFEST }: Options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "convoy-deploy-"));
  mkdirSync(join(dir, "scripts"));
  mkdirSync(join(dir, "convex"));
  const entry = join(dir, "scripts", "convexDeploy.mjs");
  copyFileSync(script, entry);
  writeFileSync(join(dir, "convex", "upgradeStops.json"), JSON.stringify(manifest));
  if (envLocal) writeFileSync(join(dir, ".env.local"), envLocal);
  const outputs = { "run-output": runOutput, spec, marker, status: statusOutput };
  for (const [name, content] of Object.entries(outputs)) writeFileSync(join(dir, name), content);
  writeFileSync(
    join(dir, "npx"),
    `#!/bin/sh
echo "$*" >> "${dir}/npx.log"
case "$2" in ${failOn}) exit 3;; ${hangOn}) exec sleep 30;; esac
case "$*" in
  *function-spec*) cat "${dir}/spec";;
  *"env get"*) cat "${dir}/marker";;
  *lib:getStatus*) cat "${dir}/status";;
  "convex run"*) cat "${dir}/run-output";;
esac
exit 0
`,
  );
  chmodSync(join(dir, "npx"), 0o755);
  // The gate's reads call the bin next to the script directly.
  mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true });
  writeFileSync(join(dir, "node_modules", ".bin", "convex"), `#!/bin/sh\nexec "${dir}/npx" convex "$@"\n`);
  chmodSync(join(dir, "node_modules", ".bin", "convex"), 0o755);
  // Only `env` selects the target and the build metadata, whatever the machine running the tests has set.
  const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^CONVEX_|^CONVOY_/.test(name))) as NodeJS.ProcessEnv;
  const result = spawnSync("node", [entry, ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { ...base, ...env, PATH: `${dir}:${process.env.PATH}` },
  });
  const log = join(dir, "npx.log");
  return { ...result, calls: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [] };
}

describe("convexDeploy", () => {
  test("runs migrations where the deploy went", () => {
    expect(runTargetFlags({})).toEqual(["--prod"]);
    expect(runTargetFlags({ CONVEX_DEPLOY_KEY: "project:team:app|secret" })).toEqual(["--prod"]);
    expect(runTargetFlags({ CONVEX_DEPLOY_KEY: "prod:friendly-wolf-872|secret" })).toEqual([]);
    expect(runTargetFlags({ CONVEX_DEPLOY_KEY: "preview:shy-cat-1|secret" })).toEqual([]);
    expect(runTargetFlags(SELF_HOSTED)).toEqual([]);
    expect(runTargetFlags({ CONVEX_DEPLOY_KEY: "preview:team:app|secret" })).toBeNull();
  });

  // The Convex CLI's precedence: the deploy key (or its CONVEX_DEPLOYMENT_TOKEN alias) wins over a self-hosted URL.
  test("picks the target the way the Convex CLI does", () => {
    expect(runTargetFlags({ CONVEX_DEPLOY_KEY: "<ignore_deploy_key>", CONVEX_DEPLOYMENT: "dev:example" })).toEqual(["--prod"]);
    expect(runTargetFlags({ CONVEX_DEPLOY_KEY: "project:team:app|secret", ...SELF_HOSTED })).toEqual(["--prod"]);
    expect(runTargetFlags({ CONVEX_DEPLOYMENT_TOKEN: "preview:team:app|secret" })).toBeNull();
    expect(runTargetFlags({ CONVEX_DEPLOYMENT_TOKEN: "prod:friendly-wolf-872|secret" })).toEqual([]);
    // Without the admin key the CLI ignores the URL.
    expect(runTargetFlags({ CONVEX_SELF_HOSTED_URL: "http://backend:3210" })).toEqual(["--prod"]);
  });

  test("deploys with the given arguments, then starts migrations without them", () => {
    const r = deploy(["--cmd", "next build", "-y"]);
    expect(r.status).toBe(0);
    expect(r.calls).toEqual([
      "convex function-spec --prod",
      "convex deploy --preview-run migrations:runAll --cmd next build -y",
      `convex env set --prod CONVOY_UPGRADE_STOP ${STOP}`,
      "convex run --prod migrations:runAll",
    ]);
    expect(r.stdout).toContain("npx convex run --prod --component migrations lib:getStatus");
  });

  test("a failed deploy starts no migrations", () => {
    const r = deploy([], { failOn: "deploy" });
    expect(r.status).toBe(3);
    expect(r.calls).toEqual(["convex function-spec --prod", "convex deploy --preview-run migrations:runAll"]);
  });

  test("a dry run starts no migrations", () => {
    const r = deploy(["--dry-run"]);
    expect(r.status).toBe(0);
    expect(r.calls).toEqual(["convex function-spec --prod", "convex deploy --preview-run migrations:runAll --dry-run"]);
  });

  test("fails when migrations cannot start", () => {
    const r = deploy([], { env: SELF_HOSTED, failOn: "run" });
    expect(r.status).toBe(1);
    expect(r.calls.at(-1)).toBe("convex run migrations:runAll");
    expect(r.stderr).toContain("data migrations did not start");
  });

  // The runner runs the first batch inside the call and returns its failure with exit code 0.
  test("fails when the first batch of a migration fails", () => {
    const r = deploy([], { runOutput: '{\n  "Status": "Migration failed: boom",\n  "Name": "migrations:a"\n}' });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("Migration failed: boom");
    expect(r.stderr).toContain("data migrations did not start");
  });

  // Node itself exits on a missing --env-file, so the value is a file that exists.
  test.each([["--env-file", script], [`--env-file=${script}`], ["--url", "x"], ["--admin-key", "x"]])("refuses %s, which only the deploy would follow", (...args) => {
    const r = deploy(args);
    expect(r.status).toBe(1);
    expect(r.calls).toEqual([]);
    expect(r.stderr).toContain("environment variables");
  });

  test("a preview deploy key skips the upgrade gate and leaves migrations to --preview-run", () => {
    const r = deploy([], { env: { CONVEX_DEPLOY_KEY: "preview:team:app|secret" } });
    expect(r.status).toBe(0);
    expect(r.calls).toEqual(["convex deploy --preview-run migrations:runAll"]);
  });

  test("reads the target from .env.local like the Convex CLI does", () => {
    const r = deploy([], { envLocal: "CONVEX_SELF_HOSTED_URL=http://backend:3210\nCONVEX_SELF_HOSTED_ADMIN_KEY=k\n" });
    expect(r.calls.at(-1)).toBe("convex run migrations:runAll");
  });

  test("a backend that passed every stop deploys without moving its marker", () => {
    const r = deploy([], { spec: DEPLOYED, marker: STOP });
    expect(r.status).toBe(0);
    expect(r.calls).toEqual(["convex function-spec --prod", "convex env get --prod CONVOY_UPGRADE_STOP", "convex deploy --preview-run migrations:runAll", "convex run --prod migrations:runAll"]);
  });

  test("a backend without a marker passes a stop whose migrations are done, then gets the marker", () => {
    const r = deploy([], { spec: DEPLOYED, statusOutput: allDone(STOP_MIGRATIONS) });
    expect(r.status).toBe(0);
    expect(r.calls[2]).toBe(`convex run --prod --component migrations lib:getStatus ${JSON.stringify({ names: STOP_MIGRATIONS })}`);
    expect(r.calls).toContain(`convex env set --prod CONVOY_UPGRADE_STOP ${STOP}`);
  });

  test("a backend without a marker and with a stop's migrations unfinished deploys nothing", () => {
    const r = deploy([], { spec: DEPLOYED, statusOutput: allDone(STOP_MIGRATIONS.slice(1)) });
    expect(r.status).toBe(1);
    expect(r.calls.some((call) => call.includes("deploy"))).toBe(false);
    expect(r.stderr).toContain(`has not finished the data migrations of ${STOP}`);
  });

  test("a marker this checkout does not list deploys nothing", () => {
    const r = deploy([], { spec: DEPLOYED, marker: "s9" });
    expect(r.status).toBe(1);
    expect(r.calls.some((call) => call.includes("deploy"))).toBe(false);
    expect(r.stderr).toContain("update the checkout");
  });

  test.each(["function-spec", "env"])("a failed %s call deploys nothing", (failOn) => {
    const r = deploy([], { spec: DEPLOYED, failOn });
    expect(r.status).toBe(1);
    expect(r.calls.some((call) => call.includes("deploy"))).toBe(false);
    expect(r.stderr).toContain("Could not check upgrade stops");
  });

  test("a backend that skipped stops gets them one per line, with their commits, and a distinct exit code", () => {
    const manifest = [
      { id: "s1", commit: "1", migrations: ["m:a"] },
      { id: "s2", commit: "2", migrations: ["m:b"] },
      { id: "s3", commit: "3", migrations: ["m:c"] },
    ];
    const r = deploy([], { spec: DEPLOYED, marker: "s1", manifest });
    expect(r.status).toBe(STOPS_PENDING_EXIT);
    expect(r.stdout).toBe("s2 2\ns3 3\n");
    expect(r.calls.some((call) => call.includes("deploy"))).toBe(false);
  });

  test("a gate call that never returns times out and deploys nothing", () => {
    const r = deploy([], { spec: DEPLOYED, hangOn: "function-spec", env: { CONVOY_UPGRADE_CHECK_TIMEOUT_MS: "300" } });
    expect(r.status).toBe(1);
    expect(r.calls).toEqual(["convex function-spec --prod"]);
    expect(r.stderr).toContain("timed out");
  });

  test("the recovery command targets the deployment the gate checked", () => {
    const r = deploy([], { spec: DEPLOYED, statusOutput: allDone(STOP_MIGRATIONS.slice(1)) });
    expect(r.stderr).toContain("npx convex env set --prod CONVOY_UPGRADE_STOP <stop id>");
  });

  test("build metadata goes onto the backend after the push, before migrations start", () => {
    const env = { CONVOY_BACKEND_BUILD_ID: "abc123", CONVOY_BACKEND_GIT_REF: "main", CONVOY_BACKEND_VERCEL_ENV: "" };
    const r = deploy([], { env, spec: DEPLOYED, marker: STOP });
    expect(r.status).toBe(0);
    expect(r.calls.slice(2)).toEqual([
      "convex deploy --preview-run migrations:runAll",
      "convex env set --prod CONVOY_BACKEND_BUILD_ID abc123",
      "convex env set --prod CONVOY_BACKEND_GIT_REF main",
      "convex run --prod migrations:runAll",
    ]);
  });

  test("a refused deploy leaves the build metadata alone", () => {
    const r = deploy([], { env: { CONVOY_BACKEND_BUILD_ID: "abc123" }, spec: DEPLOYED, marker: "s9" });
    expect(r.status).toBe(1);
    expect(r.calls.some((call) => call.includes("env set"))).toBe(false);
  });

  test("--check-upgrade-stops runs the gate only", () => {
    const r = deploy(["--check-upgrade-stops"], { spec: DEPLOYED, marker: STOP });
    expect(r.status).toBe(0);
    expect(r.calls).toEqual(["convex function-spec --prod", "convex env get --prod CONVOY_UPGRADE_STOP"]);
  });
});

describe("pendingStops", () => {
  const manifest = [
    { id: "a", commit: "1", migrations: ["m:a"] },
    { id: "b", commit: "2", migrations: ["m:b1", "m:b2"] },
    { id: "c", commit: "3", migrations: ["m:c"] },
  ];

  test("lists the stops after the marker whose migrations have not finished", () => {
    expect(pendingStops(manifest, "a", new Set(["m:b1"]))).toEqual({ pending: ["b", "c"] });
    expect(pendingStops(manifest, "a", new Set(["m:b1", "m:b2"]))).toEqual({ pending: ["c"] });
    expect(pendingStops(manifest, "c", new Set())).toEqual({ pending: [] });
  });

  test("done records pass stops past the marker or without one", () => {
    expect(pendingStops(manifest, null, new Set(["m:a", "m:b1", "m:b2", "m:c"]))).toEqual({ pending: [] });
    expect(pendingStops(manifest, "a", new Set(["m:b1", "m:b2", "m:c"]))).toEqual({ pending: [] });
  });

  test("blocks instead of guessing", () => {
    // No marker and missing records: a restore or a newer backend looks the same as an old one.
    expect(pendingStops(manifest, null, new Set(["m:a"]))).toHaveProperty("blocked");
    // A gap: a later stop finished while an earlier one did not.
    expect(pendingStops(manifest, "a", new Set(["m:c"]))).toHaveProperty("blocked");
    expect(pendingStops(manifest, "z", new Set())).toHaveProperty("blocked");
  });
});
