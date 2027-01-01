import { homedir } from "node:os";
import { spawn } from "node:child_process";
import { verifyUpdate } from "./update.js";
import { CredentialStore } from "../../lib/config/credentials/store.js";
import { mutateCredentials } from "../../lib/config/credentials/resolution.js";
import { exitAfterFlush } from "../../lib/connect-events.js";
import { ServiceStartupError, ServiceUnavailableError, startupFailure } from "./errors.js";
import { readConfig, readRegistrationConfig } from "../../lib/config/toml.js";
import { inspectProjectEnvironment, inspectProjectEnvironmentAsync, isProjectEnvironment } from "../project/launcher.js";
import { pausedDesktop } from "../environment/paths.js";
import { environmentMode } from "../environment/resolution.js";
import { acquireLock, LockHeldError, servicePaths } from "./paths.js";
import { serviceRequest } from "./client.js";
import { isPaused, isolatedSnapshot, sharedRegistrations, sharedServiceSnapshot, threadsAtOnce } from "./resolution.js";
import { configureProject, folderWatch, saveFolderIdentities, saveProjectRegistration, projectRemoval, unregisterProject } from "../project/workflow.js";
import { runService } from "./workflow.js";
import { EnrollmentMonitor, SetupRequestWatcher, renewWorkerKey, runSetupRequest, setupRoot, subscribeEnrollment } from "./enrollments.js";
import { OnDemandProjects } from "./on-demand.js";
import type { ServiceManagement } from "./validators.js";
import { LoadSampler, type LoadWorker, type SharedProject } from "./load/index.js";
import { ignoreWorkingDirectoryInCommandSearch } from "../../lib/paths.js";

// Closing a readiness reader must not own the daemon lifetime.
process.stdout.on("error", () => {});
process.stderr.on("error", () => {});
ignoreWorkingDirectoryInCommandSearch();

const RUNNING = "Service already running. Use convoy service status.";

async function main() {
  const windows = process.platform === "win32";
  if (process.getuid?.() === 0) throw new ServiceStartupError("Run the service as your own account, not root.");
  const paths = servicePaths();
  let release: () => void;
  try { release = acquireLock(paths.lock, "service"); }
  catch (error) { throw error instanceof LockHeldError ? new ServiceStartupError(RUNNING) : error; }
  // A service from an older CLI holds a kernel flock instead of this lock, but its socket still answers. Windows never had one.
  if (!windows && await serviceRequest(paths.socket, { op: "status" }).then(() => true, (error: unknown) => !(error instanceof ServiceUnavailableError))) {
    throw new ServiceStartupError(RUNNING);
  }
  let snapshot, management: ServiceManagement;
  const seen = new Map<string, string>();
  // Both modes heartbeat and run set-up requests; only shared registrations run on the environment key.
  const monitor = new EnrollmentMonitor();
  const shared = environmentMode() === "shared";
  const onDemand = shared ? new OnDemandProjects(monitor.instanceId, () => monitor.accepted()) : undefined;
  const setups = new SetupRequestWatcher(async (url, apiKey, request, scope) => {
    const registered = await runSetupRequest(url, apiKey, request, { scope });
    if (registered) onDemand?.republish(url, request.projectId);
    return registered;
  }, subscribeEnrollment(onDemand && { instanceId: monitor.instanceId, onUpdate: (apiKey, work) => onDemand.setWork(apiKey, work), onError: (apiKey, error) => onDemand.workFailed(apiKey, error) }));
  monitor.onBeat = () => setups.sync(monitor.accepted());
  // What the load sampler measures, replaced at every reconcile that accepts its snapshot: isolated workspaces by account.
  let accounts: LoadWorker[] | undefined;
  let registered: SharedProject[] = [];
  let folder = setupRoot();
  if (shared) {
    let concurrency: number | undefined;
    let paused: ReturnType<typeof pausedDesktop> = null;
    let disconnected = new Set<string>();
    const read = () => {
      const config = readRegistrationConfig();
      concurrency = threadsAtOnce(config);
      const next = sharedServiceSnapshot(config, new CredentialStore().read(), monitor.keys());
      registered = sharedRegistrations(config);
      disconnected = new Set(Object.keys(config.profiles).filter(key => config.profiles[key].disconnected));
      paused = pausedDesktop(homedir());
      return next.filter(entry => !isPaused(entry, paused));
    };
    snapshot = read();
    management = { mode: "shared", snapshot: read, concurrency: () => concurrency,
      folders: folderWatch(homedir(), seen),
      enrollments: () => monitor.status(), onDemand, instanceId: monitor.instanceId,
      workerFailed: () => void setups.reportFailed(),
      revoked: (entry) => monitor.revoked(entry.config.convexUrl),
      paused: (entry) => isPaused(entry, paused),
      disconnected: ({ key }) => disconnected.has(key),
      credentials: async (request, accounted) => mutateCredentials(request, "shared", undefined, accounted),
      register: (registration) => saveProjectRegistration(registration, "shared"), removal: projectRemoval, remove: unregisterProject, configure: configureProject };
  } else {
    if (!isProjectEnvironment()) throw new ServiceStartupError("This environment is isolated, but the project launcher registry is missing. Reinstall the launcher; isolated projects never run unsandboxed.");
    // Workers on environment-minted keys start after their enrollment's first accepted heartbeat and stop when it is
    // deleted or in use elsewhere, as shared ones do; a manual key's never wait.
    const withheld = () => { const released = monitor.released(); return (url: string, environmentKeyId: string, team: boolean) => !released(url, environmentKeyId, team); };
    const isolated = (environment: ReturnType<typeof inspectProjectEnvironment>, isWithheld: ReturnType<typeof withheld>) => {
      const next = isolatedSnapshot(readConfig(), environment, new CredentialStore().read(), isWithheld);
      accounts = next.accounts;
      return next.profiles;
    };
    const environment = inspectProjectEnvironment();
    folder = environment.workspace;
    snapshot = isolated(environment, withheld());
    management = { mode: "isolated",
      snapshot: async () => {
        const isWithheld = withheld();
        return isolated(await inspectProjectEnvironmentAsync(), isWithheld);
      },
      enrollments: () => monitor.status(),
      workerFailed: () => void setups.reportFailed(),
      revoked: (entry) => Boolean(readConfig().profiles[entry.key]?.project_isolation?.environment_key_id) && monitor.revoked(entry.config.convexUrl),
      renew: (entry) => renewWorkerKey(entry, url => monitor.current(url)),
      credentials: async (request, accounted) => mutateCredentials(request, await inspectProjectEnvironmentAsync(), undefined, accounted),
      register: async (registration) => saveProjectRegistration(registration, await inspectProjectEnvironmentAsync()), removal: projectRemoval, remove: unregisterProject, configure: configureProject,
    };
  }
  const service = await runService(paths, snapshot, undefined, undefined, undefined, management);
  setups.failedWorkers = service.failed;
  const sampler = new LoadSampler({ folder, shared: () => registered, workers: () => accounts ?? service.running().map(({ entry: { config }, pid }) => ({ url: config.convexUrl, projectId: config.projectId, pid })) });
  monitor.sampleLoad = () => sampler.sample();
  monitor.start();
  process.stdout.write("ready\n");
  let identities: NodeJS.Timeout | undefined;
  const saveIdentities = () => { if (!saveFolderIdentities(homedir(), seen)) identities = setTimeout(saveIdentities, 60_000).unref(); };
  if (shared) saveIdentities();
  await service.done;
  clearTimeout(identities);
  monitor.stop();
  setups.stop();
  onDemand?.stop();
  await service.close();
  release();
  const update = service.update();
  if (!update) return;

  if (process.argv.includes("--foreground")) { process.exitCode = 75; return; }
  const child = spawn(process.execPath, [...process.execArgv, process.argv[1]], {
    detached: true, stdio: "ignore", windowsHide: true,
  });
  child.on("error", () => {});
  child.unref();
  await verifyUpdate(paths, child.pid);
}
main().catch((error: unknown) => {
  process.stdout.write(JSON.stringify({ error: startupFailure(error) }) + "\n");
  exitAfterFlush(1);
});
