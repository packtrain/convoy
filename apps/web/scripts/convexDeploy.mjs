#!/usr/bin/env node
// Checks upgrade stops, pushes the backend, then starts pending data migrations on the same deployment.
// Arguments go to `convex deploy` only. See docs/specs/automatic-migrations.md.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const RUN_ALL = "migrations:runAll";
const MARKER = "CONVOY_UPGRADE_STOP";
/** Exit code when the backend must deploy upgrade stops first; stdout lists them as `<id> <commit>` lines. */
export const STOPS_PENDING_EXIT = 10;
const ONLY_GATE = "--check-upgrade-stops";
/** Copied from the script's environment onto the deployment after a push; `appVersion/core:get` reads them. */
const BUILD_METADATA = ["CONVOY_BACKEND_BUILD_ID", "CONVOY_BACKEND_GIT_REF", "CONVOY_BACKEND_VERCEL_ENV"];

/**
 * Flags that point `convex run` at the deployment `convex deploy` pushes to, with the Convex CLI's precedence.
 * Null for a preview deploy key: it names no deployment, so `--preview-run` is the only way in.
 */
export function runTargetFlags(env) {
  let key = env.CONVEX_DEPLOY_KEY || env.CONVEX_DEPLOYMENT_TOKEN || "";
  if (key === "<ignore_deploy_key>") key = "";
  const [prefix, secret] = key.split("|");
  if (secret !== undefined && /^preview:[^:]*:[^:]*$/.test(prefix)) return null;
  if (key) return key.startsWith("project:") ? ["--prod"] : [];
  // A self-hosted URL counts only with its admin key. Otherwise deploy means prod.
  return env.CONVEX_SELF_HOSTED_URL && env.CONVEX_SELF_HOSTED_ADMIN_KEY ? [] : ["--prod"];
}

/**
 * Runs `migrations:runAll` and reports whether it started. The runner runs the first batch
 * inside the call and returns a failure as a status, with exit code 0.
 */
export function startMigrations(flags, spawnOptions = {}) {
  const run = spawnSync("npx", ["convex", "run", ...flags, RUN_ALL], {
    stdio: ["inherit", "pipe", "inherit"],
    encoding: "utf8",
    ...spawnOptions,
  });
  process.stdout.write(run.stdout ?? "");
  return run.status === 0 && !/"Status": "Migration failed/.test(run.stdout);
}

/**
 * Which manifest stops a backend still has to deploy, given its marker and the migrations with a
 * done record. Returns `{ pending }` or `{ blocked }` with the reason (docs/specs/automatic-migrations.md#the-gate).
 */
export function pendingStops(manifest, marker, done, flags = []) {
  const at = marker ? manifest.findIndex((stop) => stop.id === marker) : -1;
  if (marker && at < 0) {
    return { blocked: `The backend is at ${marker}, which this checkout does not list. It runs newer code: update the checkout.` };
  }
  const rest = manifest.slice(at + 1);
  const passed = rest.map((stop) => stop.migrations.every((name) => done.has(name)));
  const first = passed.indexOf(false);
  if (first < 0) return { pending: [] };
  const pending = rest.slice(first).map((stop) => stop.id);
  if (passed.includes(true, first)) {
    return { blocked: `The migrations of ${pending[0]} have not finished, but those of a later stop have. Check them with lib:getStatus before deploying.` };
  }
  if (!marker) {
    return {
      blocked: [
        `This backend has no ${MARKER} marker and has not finished the data migrations of ${pending.join(", ")}.`,
        `If it runs code from before ${pending[0]}, deploy each of these stops first, in order.`,
        `If it runs newer code and you know it passed a stop, for example from a backup taken after it, set the marker:`,
        `  ${["npx convex env set", ...flags, MARKER, "<stop id>"].join(" ")}`,
        "See https://docs.convoy.build/docs/operations/upgrading#upgrade-stops",
      ].join("\n"),
    };
  }
  return { pending };
}

/** The CLI's own bin, which `exec`s node: a timeout kills the CLI, while `npx` would leave it running. */
const CONVEX_BIN = fileURLToPath(new URL("../node_modules/.bin/convex", import.meta.url));

/** Runs a `convex` subcommand against the deploy target and returns its stdout; throws when it fails. */
function convex(args) {
  // The CLI retries an unreachable backend forever. The function spec of this app is several MB.
  const timeout = Number(process.env.CONVOY_UPGRADE_CHECK_TIMEOUT_MS) || 120_000;
  const run = spawnSync(CONVEX_BIN, args, { stdio: ["inherit", "pipe", "pipe"], encoding: "utf8", maxBuffer: 2 ** 28, timeout });
  const command = `convex ${args.join(" ")}`;
  if (run.error?.code === "ETIMEDOUT") throw new Error(`${run.stderr ?? ""}${command} timed out after ${timeout / 1000}s.`);
  // Shown only on failure: `env get` reports a variable that isn't set as an error, with exit code 0.
  if (run.status !== 0) throw new Error(`${run.stderr ?? ""}${command} failed.`);
  return run.stdout;
}

/** The upgrade gate. Returns the marker the deploy should set (null for none), or exits. */
function checkUpgradeStops(flags) {
  const manifest = JSON.parse(readFileSync(new URL("../convex/upgradeStops.json", import.meta.url), "utf8"));
  const latest = manifest.at(-1)?.id ?? null;
  try {
    // A backend with no functions has never been deployed to, so it holds no old data.
    if (JSON.parse(convex(["function-spec", ...flags])).functions.length === 0) return latest;
    // `env get` prints nothing for a variable that isn't set, and Convex rejects empty values.
    const marker = convex(["env", "get", ...flags, MARKER]).trim() || null;
    const at = marker ? manifest.findIndex((stop) => stop.id === marker) : -1;
    const names = manifest.slice(at + 1).flatMap((stop) => stop.migrations);
    const statuses = names.length === 0 ? [] : JSON.parse(convex(["run", ...flags, "--component", "migrations", "lib:getStatus", JSON.stringify({ names })]));
    const result = pendingStops(manifest, marker, new Set(statuses.filter((s) => s.isDone).map((s) => s.name)), flags);
    if (result.blocked) {
      console.error(result.blocked);
      process.exit(1);
    }
    if (result.pending.length > 0) {
      console.error("This backend skipped upgrade stops. Deploy each one, in order, before this commit:");
      console.log(result.pending.map((id) => `${id} ${manifest.find((stop) => stop.id === id).commit}`).join("\n"));
      process.exit(STOPS_PENDING_EXIT);
    }
    return latest === marker ? null : latest;
  } catch (error) {
    console.error(`${error.message} Could not check upgrade stops, so nothing was deployed.`);
    process.exit(1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  // Only the deploy would follow these, and migrations would run somewhere else.
  const selector = args.find((arg) => /^--(env-file|url|admin-key)(=|$)/.test(arg));
  if (selector) {
    console.error(`${selector} is not supported. Choose the deployment with environment variables.`);
    process.exit(1);
  }
  // The Convex CLI reads its target from these files too; neither overrides the real environment.
  for (const file of [".env.local", ".env"]) {
    if (existsSync(file)) process.loadEnvFile(file);
  }
  const flags = runTargetFlags(process.env);
  // A preview starts empty, so it has no stops to deploy.
  const marker = flags === null ? null : checkUpgradeStops(flags);
  if (args.includes(ONLY_GATE)) process.exit(0);
  const deployed = spawnSync("npx", ["convex", "deploy", "--preview-run", RUN_ALL, ...args], { stdio: "inherit" }).status ?? 1;
  // A dry run pushed nothing, so there is nothing to migrate.
  if (deployed !== 0 || args.includes("--dry-run")) process.exit(deployed);

  // Written only now, so a refused deploy leaves the backend describing the code it runs.
  // The gate found every stop passed, so the marker moves to the last one.
  const written = { ...Object.fromEntries(BUILD_METADATA.map((name) => [name, process.env[name]])), [MARKER]: marker };
  for (const [name, value] of Object.entries(written)) {
    // Convex rejects empty values. A preview's CLI finds the deployment from the branch.
    if (value && spawnSync("npx", ["convex", "env", "set", ...(flags ?? []), name, value], { stdio: "inherit" }).status !== 0) {
      console.error(`The backend is deployed, but ${name} could not be set. Set it to ${value} by hand.`);
      process.exit(1);
    }
  }
  if (flags === null) {
    console.log("Preview deployment: data migrations start only when the preview is created.");
    process.exit(0);
  }
  if (!startMigrations(flags)) {
    console.error("The backend is deployed, but data migrations did not start. Fix the error above and deploy again.");
    process.exit(1);
  }
  console.log("Data migrations run in the background. Check them with:");
  console.log(`  ${["npx convex run", ...flags, "--component migrations lib:getStatus"].join(" ")}`);
}
