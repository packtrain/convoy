import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { z } from "zod";
import { runBrowserLogin, LoginStartError } from "../../lib/browser-login.js";
import { normalizeConvexUrl } from "../../lib/url.js";
import { createConvexHttpClient } from "../../lib/config/convex-client.js";
import { api } from "../../convex/_generated/api.js";
import type { FunctionReturnType } from "convex/server";
import { promptUrl } from "../setup/prompts.js";
import { ServiceUnavailableError } from "../service/errors.js";
import { serviceRequest } from "../service/client.js";
import { servicePaths, verifyPrivateRecord } from "../service/paths.js";
import { startService, windowsServiceMode } from "../service/command.js";
import { docker } from "./docker.js";
import { compareVersions } from "../../agent/sdk/versioning/provider-version.js";
import { readLocalEnvironment, updateEnrollment } from "./paths.js";
import { environmentMode } from "./resolution.js";
import { readConfig } from "../../lib/config/toml.js";
import type { ConfigFile } from "../../lib/config/types.js";
import { containerName, enrollmentSchema, type Enrollment, type Environment, type EnvironmentMode } from "./validators.js";

/** Spec: docs/specs/cli-user-environments.md#enrollment */
export const enrollCommand = (name?: string) => `convoy environment enroll${name ? ` --env ${name}` : ""}`;

/** What `environment enrollment --json` prints: no keys leave the machine. */
export const enrollmentSummarySchema = z.array(enrollmentSchema.pick({ url: true, environmentId: true, name: true }));
export type EnrollmentSummary = z.infer<typeof enrollmentSummarySchema>;

export function enrollmentSummaries(home = homedir()): EnrollmentSummary {
  return (readLocalEnvironment(home)?.enrollments ?? []).map(({ url, environmentId, name }) => ({ url, environmentId, name }));
}

async function approve(url: string | undefined, request: { mode: EnvironmentMode; current: (url: string) => string | undefined; hostname?: string }) {
  let resolved = normalizeConvexUrl(url || await promptUrl());
  for (;;) {
    try {
      const result = await runBrowserLogin(resolved, { mode: request.mode, environmentId: request.current(resolved), hostname: request.hostname });
      if (!result.environmentId) throw new Error("This backend cannot enroll environments yet. Update Convoy.");
      return { url: resolved, environmentId: result.environmentId, apiKey: result.apiKey, name: result.environmentName };
    } catch (error) {
      if (!(error instanceof LoginStartError) || url) throw error;
      console.error(`Cannot reach ${resolved}: ${error.message}`);
      resolved = normalizeConvexUrl(await promptUrl(resolved));
    }
  }
}

/** Isolated projects on this backend whose worker key an environment key minted: the service renews them from the new key. */
export function renewalNotice(profiles: ConfigFile["profiles"], url: string): string | undefined {
  const count = new Set(Object.values(profiles).filter(profile => profile.project_isolation?.environment_key_id && normalizeConvexUrl(profile.url) === normalizeConvexUrl(url))
    .map(profile => profile.project_isolation?.identity)).size;
  return count === 1 ? "1 isolated project gets a new worker key." : count ? `${count} isolated projects get new worker keys.` : undefined;
}

/** Saves this backend's enrollment and makes the service pick it up, starting it when stopped. Returns the renewed-keys line. */
export async function receiveEnrollment(enrollment: Enrollment, home = homedir()): Promise<string | undefined> {
  updateEnrollment(home, environmentMode(home), enrollment.url, () => enrollmentSchema.parse(enrollment));
  try { await serviceRequest(servicePaths(home, false).socket, { op: "reconcile" }); }
  catch (error) {
    if (!(error instanceof ServiceUnavailableError)) throw error;
    await startService(true, true);
  }
  // The machine is enrolled by now; an unreadable config.toml only drops the notice.
  try { return renewalNotice(readConfig().profiles, enrollment.url); } catch { return undefined; }
}

/** Enrolls the machine this runs on. */
export async function enrollLocal(options: { url?: string }) {
  const home = homedir();
  // Windows: what enroll writes and starts passes its checks before the browser step. Spec: docs/specs/cli-windows.md#enrollment
  if (process.platform === "win32") {
    // The folder the key goes in, made now: what it inherits is only known once it exists.
    mkdirSync(join(home, ".convoy"), { recursive: true, mode: 0o700 });
    verifyPrivateRecord(join(home, ".convoy", "environment.json"), home);
    windowsServiceMode(home);
    servicePaths(home, false);
  }
  const enrollment = await approve(options.url, {
    mode: environmentMode(home),
    current: url => readLocalEnvironment(home)?.enrollments?.find(item => item.url === url)?.environmentId,
  });
  const renewed = await receiveEnrollment(enrollment, home);
  console.log(`Environment ${enrollment.name ?? enrollment.environmentId} enrolled. The service is running; find it in Settings → Environments.`);
  if (renewed) console.log(renewed);
}

export type RemoveSend = (url: string, apiKey: string) => Promise<FunctionReturnType<typeof api.cli.environments.removeByKey>>;
const sendRemove: RemoveSend = (url, apiKey) => createConvexHttpClient({ url, apiKey }).mutation(api.cli.environments.removeByKey, { apiKey });

/** Deletes this machine's environment on one backend, drops its enrollment, and stops a service left with nothing to run. */
export async function unenrollLocal(options: { url?: string }, home = homedir(), remove: RemoveSend = sendRemove) {
  const enrollments = readLocalEnvironment(home)?.enrollments ?? [];
  const url = options.url && normalizeConvexUrl(options.url);
  const enrollment = url ? enrollments.find(item => item.url === url) : enrollments.length === 1 ? enrollments[0] : undefined;
  if (!enrollment) {
    throw new Error(url || !enrollments.length ? `This machine is not enrolled${url ? ` on ${url}` : ""}.`
      : `Enrolled on ${enrollments.map(item => item.url).join(", ")}. Pick one with --url.`);
  }
  // Already deleted from the web, or not this key's: either way nothing is left to delete there.
  await remove(enrollment.url, enrollment.apiKey);
  updateEnrollment(home, environmentMode(home), enrollment.url, () => undefined);
  const stopped = enrollments.length === 1 && await stopIdleService(home);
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

/** Enrolls a managed container from the host: the host shows the code, the key goes in over stdin. */
export async function enrollManaged(environment: Environment, options: { url?: string }) {
  if ((environment.mode ?? "isolated") === "isolated" && compareVersions(environment.version, ISOLATED_ENROLL_VERSION) < 0) {
    throw new Error(`Environment ${environment.name} runs CLI ${environment.version}; an isolated environment needs CLI ${ISOLATED_ENROLL_VERSION} or newer. Update it with convoy environment update --env ${environment.name} --interrupt.`);
  }
  const container = containerName(environment);
  const current = await managedEnrollments(environment);
  const enrollment = await approve(options.url, {
    mode: environment.mode ?? "isolated",
    current: url => current.find(item => item.url === url)?.environmentId,
    hostname: `${hostname()}/${environment.name}`.slice(0, 100),
  });
  // The container prints how many isolated projects get new worker keys.
  const renewed = await docker(["exec", "-i", "--user", "node", container, "convoy", "environment", "enrollment", "--receive"], { input: JSON.stringify(enrollment), timeout: 60_000 });
  console.log(`Environment ${enrollment.name ?? environment.name} enrolled. Find it in Settings → Environments.`);
  if (renewed) console.log(renewed);
}

/** Runs unenroll inside the managed container, which holds the key. */
export async function unenrollManaged(environment: Environment, options: { url?: string }) {
  process.stdout.write(await docker(["exec", "--user", "node", containerName(environment), "convoy", "environment", "unenroll", ...(options.url ? ["--url", options.url] : [])], { timeout: 60_000 }));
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
