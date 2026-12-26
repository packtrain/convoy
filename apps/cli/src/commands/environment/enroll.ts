import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { z } from "zod";
import { exchangeEnrollmentToken, runBrowserLogin, LoginStartError } from "../../lib/browser-login.js";
import { normalizeConvexUrl } from "../../lib/url.js";
import { createConvexHttpClient } from "../../lib/config/convex-client.js";
import { api } from "../../convex/_generated/api.js";
import type { FunctionReturnType } from "convex/server";
import { promptUrl } from "../setup/prompts.js";
import { ServiceUnavailableError } from "../service/errors.js";
import { ServiceClient, serviceRequest } from "../service/client.js";
import { plain } from "../tui/formatters.js";
import { servicePaths, verifyPrivateRecord } from "../service/paths.js";
import { startService, windowsServiceMode } from "../service/command.js";
import { docker } from "./docker.js";
import { compareVersions } from "../../agent/sdk/versioning/provider-version.js";
import { readLocalEnvironment, updateEnrollment } from "./paths.js";
import { environmentMode } from "./resolution.js";
import { readConfig } from "../../lib/config/toml.js";
import type { ConfigFile } from "../../lib/config/types.js";
import { MAX_ENROLLMENTS, containerName, enrollmentSchema, type Enrollment, type Environment, type EnvironmentMode } from "./validators.js";

/** Spec: docs/specs/cli-user-environments.md#enrollment */
export const enrollCommand = (name?: string) => `convoy environment enroll${name ? ` --env ${name}` : ""}`;

/** What `environment enrollment --json` prints: no keys leave the machine. */
export const enrollmentSummarySchema = z.array(enrollmentSchema.pick({ url: true, environmentId: true, name: true, scope: true }));
export type EnrollmentSummary = z.infer<typeof enrollmentSummarySchema>;

export function enrollmentSummaries(home = homedir()): EnrollmentSummary {
  return (readLocalEnvironment(home)?.enrollments ?? []).map(({ url, environmentId, name, scope }) => ({ url, environmentId, name, scope }));
}

async function approve(url: string | undefined, request: { mode: EnvironmentMode; enrollments: EnrollmentSummary; hostname?: string }) {
  let resolved = normalizeConvexUrl(url || await promptUrl());
  for (;;) {
    // A team environment is the organization's: approving here would replace its key with a personal one.
    const current = request.enrollments.find(item => item.url === resolved);
    if (current?.scope === "team") throw new Error(enrolledAs(current));
    try {
      const result = await runBrowserLogin(resolved, { mode: request.mode, environmentId: current?.environmentId, hostname: request.hostname });
      if (!result.environmentId) throw new Error("This backend cannot enroll environments yet. Update Convoy.");
      return { url: resolved, environmentId: result.environmentId, apiKey: result.apiKey, name: result.environmentName };
    } catch (error) {
      if (!(error instanceof LoginStartError) || url) throw error;
      console.error(`Cannot reach ${resolved}: ${error.message}`);
      resolved = normalizeConvexUrl(await promptUrl(resolved));
    }
  }
}

export const TEAM_NEEDS_ISOLATED = "Team environments need an isolated machine. On Linux, run the isolation installer (install.py); on a Mac, use a managed Docker environment (--env <name>).";
export const ALREADY_ENROLLED = "This machine is already a user environment. Remove it first: convoy environment unenroll";
const enrolledAs = (current: EnrollmentSummary[number], env?: string) => current.scope === "team"
  ? `This machine is already enrolled as team environment ${current.name ?? current.environmentId}.`
  : `${ALREADY_ENROLLED}${env ? ` --env ${env}` : ""}`;

/** Commander gives `--token ""` as an empty string, which must not fall back to browser enrollment. */
export function requireToken(token: string) {
  if (!/^[^.\s]+\.[^.\s]+$/.test(token)) throw new Error("That is not an enrollment token. Copy the command again from Organization settings → Environments.");
}

/** The service re-reads the enrollment file; one older than team records drops every enrollment on reading `scope`. */
async function requireTeamCapableService(home: string) {
  let client: ServiceClient;
  try { client = await ServiceClient.open(servicePaths(home, false).socket); }
  catch (error) { if (error instanceof ServiceUnavailableError) return; throw error; }
  try {
    if (!client.hello?.capabilities?.includes("team-enrollment-v1")) {
      throw new Error(`The running Convoy service (CLI ${client.hello?.version ?? "unknown"}) can't read team environments. Stop it with convoy service stop, then run this command again.`);
    }
  } finally { client.close(); }
}

/** `enroll --token`: a team environment's key, no browser. Spec: docs/specs/cli-team-environments.md#enrolling-the-machine */
async function exchange(url: string | undefined, token: string, machine: { mode: EnvironmentMode; enrollments: EnrollmentSummary; hostname: string; env?: string }) {
  if (machine.mode !== "isolated") throw new Error(TEAM_NEEDS_ISOLATED);
  const resolved = normalizeConvexUrl(url || await promptUrl());
  // Checked before the token is spent: the backend uses it up whether or not the key gets saved here. A team record
  // is decided at save time, where the same environment's new key replaces one New command revoked.
  const current = machine.enrollments.find(item => item.url === resolved);
  if (current && current.scope !== "team") throw new Error(enrolledAs(current, machine.env));
  if (!current && machine.enrollments.length >= MAX_ENROLLMENTS) throw new Error(`This machine is enrolled on ${MAX_ENROLLMENTS} backends, the most it can hold. Unenroll one first: convoy environment unenroll --url <url>`);
  const result = await exchangeEnrollmentToken(resolved, token, { mode: machine.mode, hostname: machine.hostname });
  // The name is the admin's; the operator's terminal shows it.
  const name = result.environmentName === undefined ? undefined : plain(result.environmentName).slice(0, 100);
  return { url: resolved, environmentId: result.environmentId, apiKey: result.apiKey, name, scope: "team" as const };
}

/** Isolated projects on this backend whose worker key an environment key minted: the service renews them from the new key. */
export function renewalNotice(profiles: ConfigFile["profiles"], url: string): string | undefined {
  const count = new Set(Object.values(profiles).filter(profile => profile.project_isolation?.environment_key_id && normalizeConvexUrl(profile.url) === normalizeConvexUrl(url))
    .map(profile => profile.project_isolation?.identity)).size;
  return count === 1 ? "1 isolated project gets a new worker key." : count ? `${count} isolated projects get new worker keys.` : undefined;
}

export async function reconcileEnrollments(home: string) {
  try { await serviceRequest(servicePaths(home, false).socket, { op: "reconcile" }); }
  catch (error) {
    if (!(error instanceof ServiceUnavailableError)) throw error;
    await startService(true, true);
  }
}

/** Saves this backend's enrollment and makes the service pick it up, starting it when stopped. Returns the renewed-keys line. */
export async function receiveEnrollment(enrollment: Enrollment, home = homedir()): Promise<string | undefined> {
  updateEnrollment(home, environmentMode(home), enrollment.url, current => {
    // Re-checked here, inside the container too: another enrollment may have landed while the token was exchanged.
    const replaces = !current || (enrollment.scope === "team" ? current.scope === "team" && current.environmentId === enrollment.environmentId : current.scope !== "team");
    if (!replaces) throw new Error(enrolledAs(current));
    return enrollmentSchema.parse(enrollment);
  });
  await reconcileEnrollments(home);
  // A team key mints no worker keys. The machine is enrolled by now; an unreadable config.toml only drops the notice.
  if (enrollment.scope === "team") return undefined;
  try { return renewalNotice(readConfig().profiles, enrollment.url); } catch { return undefined; }
}

/** Enrolls the machine this runs on; `token` makes it a team environment. */
export async function enrollLocal(options: { url?: string; token?: string }, home = homedir()) {
  // Windows: what enroll writes and starts passes its checks before the browser step. Spec: docs/specs/cli-windows.md#enrollment
  if (process.platform === "win32") {
    windowsServiceMode(home);
    // The folder the key goes in, made now: what it inherits is only known once it exists.
    mkdirSync(join(home, ".convoy"), { recursive: true, mode: 0o700 });
    verifyPrivateRecord(join(home, ".convoy", "environment.json"), home);
    servicePaths(home, false);
  }
  const team = options.token !== undefined;
  if (team) {
    requireToken(options.token!);
    await requireTeamCapableService(home);
  }
  const enrollment = team
    ? await exchange(options.url, options.token!, { mode: environmentMode(home), enrollments: enrollmentSummaries(home), hostname: hostname() })
    : await approve(options.url, { mode: environmentMode(home), enrollments: enrollmentSummaries(home) });
  const renewed = await receiveEnrollment(enrollment, home);
  console.log(`Environment ${enrollment.name ?? enrollment.environmentId} enrolled. The service is running; find it in ${team ? "Organization settings" : "Settings"} → Environments.`);
  if (renewed) console.log(renewed);
}

export type RemoveSend = (url: string, apiKey: string) => Promise<FunctionReturnType<typeof api.cli.environments.removeByKey>>;
const sendRemove: RemoveSend = (url, apiKey) => createConvexHttpClient({ url, apiKey }).mutation(api.cli.environments.removeByKey, { apiKey });

const onlyOne = <T>(items: T[]) => (items.length === 1 ? items[0] : undefined);

/** Deletes this machine's environment on one backend, drops its enrollment, and stops a service left with nothing to run. */
export async function unenrollLocal(options: { url?: string; id?: string }, home = homedir(), remove: RemoveSend = sendRemove) {
  const enrollments = readLocalEnvironment(home)?.enrollments ?? [];
  const url = options.url && normalizeConvexUrl(options.url);
  const enrollment = url ? enrollments.find(item => item.url === url)
    : enrollments.length === 1 ? enrollments[0] : onlyOne(enrollments.filter(item => options.id !== undefined && item.environmentId === options.id));
  if (!enrollment) {
    throw new Error(url || !enrollments.length ? `This machine is not enrolled${url ? ` on ${url}` : ""}.`
      : `Enrolled on ${enrollments.map(item => item.url).join(", ")}. Pick one with --url.`);
  }
  // The web's command names its environment, so it never removes another one this machine holds.
  if (options.id !== undefined && options.id !== enrollment.environmentId) {
    throw new Error(`This machine's enrollment on ${enrollment.url} is environment ${enrollment.environmentId}, not ${options.id}. Nothing was removed.`);
  }
  // Already deleted from the web, or not this key's: either way nothing is left to delete there.
  await remove(enrollment.url, enrollment.apiKey);
  // Only the record just removed: one another enroll saved meanwhile stays, and so does the service it needs.
  updateEnrollment(home, environmentMode(home), enrollment.url, current => current?.apiKey === enrollment.apiKey ? undefined : current);
  const stopped = !readLocalEnvironment(home)?.enrollments?.length && await stopIdleService(home);
  console.log(`Environment ${enrollment.name ?? enrollment.environmentId} unenrolled and deleted.${stopped ? " The service had nothing left to run and stopped." : ""}`);
}

async function stopIdleService(home: string) {
  const socket = servicePaths(home, false).socket;
  try {
    const status = await serviceRequest(socket, { op: "status" });
    if (status.profiles?.length) return false;
    await serviceRequest(socket, { op: "stop" });
    return true;
  } catch (error) {
    if (error instanceof ServiceUnavailableError) return false;
    throw error;
  }
}

/** The first CLI whose isolated service heartbeats, runs set-up requests, re-mints worker keys and clones from the web. */
const ISOLATED_ENROLL_VERSION = "0.198.0";

/** The first published CLI with team enrollment: `main` had none of it at 0.261.0, and 0.262.0–0.262.2 were never published. */
const TEAM_ENROLL_VERSION = "0.262.3";

/** Enrolls a managed container from the host: the host shows the code, the key goes in over stdin. */
export async function enrollManaged(environment: Environment, options: { url?: string; token?: string }) {
  const mode = environment.mode ?? "isolated";
  const team = options.token !== undefined;
  if (team) requireToken(options.token!);
  if (team && mode !== "isolated") throw new Error(TEAM_NEEDS_ISOLATED);
  const minimum = team ? TEAM_ENROLL_VERSION : ISOLATED_ENROLL_VERSION;
  if (mode === "isolated" && compareVersions(environment.version, minimum) < 0) {
    throw new Error(`Environment ${environment.name} runs CLI ${environment.version}; ${team ? "a team" : "an isolated"} environment needs CLI ${minimum} or newer. Update it with convoy environment update --env ${environment.name} --interrupt.`);
  }
  const container = containerName(environment);
  const current = await managedEnrollments(environment);
  const machineHostname = `${hostname()}/${environment.name}`.slice(0, 100);
  const enrollment = team
    ? await exchange(options.url, options.token!, { mode, enrollments: current, hostname: machineHostname, env: environment.name })
    : await approve(options.url, { mode, enrollments: current, hostname: machineHostname });
  // The container prints how many isolated projects get new worker keys.
  const renewed = await docker(["exec", "-i", "--user", "node", container, "convoy", "environment", "enrollment", "--receive"], { input: JSON.stringify(enrollment), timeout: 60_000 });
  console.log(`Environment ${enrollment.name ?? environment.name} enrolled. Find it in ${team ? "Organization settings" : "Settings"} → Environments.`);
  if (renewed) console.log(renewed);
}

/** Runs unenroll inside the managed container, which holds the key. */
export async function unenrollManaged(environment: Environment, options: { url?: string; id?: string }) {
  process.stdout.write(await docker(["exec", "--user", "node", containerName(environment), "convoy", "environment", "unenroll",
    ...(options.url ? ["--url", options.url] : []), ...(options.id !== undefined ? ["--id", options.id] : [])], { timeout: 60_000 }));
}

export async function managedEnrollments(environment: Environment): Promise<EnrollmentSummary> {
  let output: string;
  try { output = await docker(["exec", "--user", "node", containerName(environment), "convoy", "environment", "enrollment", "--json"], { timeout: 25_000 }); }
  catch { throw new Error(`The CLI in ${environment.name} cannot enroll. Update it with convoy environment update --env ${environment.name} --interrupt.`); }
  return enrollmentSummarySchema.parse(JSON.parse(output));
}

/** `run --env` never enrolls; it says how. */
export async function enrollmentHint(environment: Environment) {
  const enrollments = await managedEnrollments(environment).catch(() => undefined);
  if (enrollments && !enrollments.length) {
    console.error(`Environment ${environment.name} is not enrolled. To offer it in every project, run ${enrollCommand(environment.name)}.`);
  }
}
