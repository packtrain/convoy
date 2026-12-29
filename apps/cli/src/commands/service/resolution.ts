import { authDescriptor, assertCredentialNames, launchCapabilities, launchPayload } from "../../lib/config/credentials/resolution.js";
import type { CredentialData } from "../../lib/config/credentials/validators.js";
import { ServiceStartupError } from "./errors.js";
import { requireHonoredOnWindows } from "../../lib/config/toml.js";
import { normalizeConvexUrl } from "../../lib/url.js";
import { resolve, dirname, isAbsolute } from "node:path";
import type { ConfigFile } from "../../lib/config/types.js";
import { isDesktopProfileKey, type pausedDesktop } from "../environment/paths.js";
import type { ServiceProfile } from "./validators.js";
import { DEFAULT_MAX_CONCURRENT_CHATS } from "../../agent/app/runtime-config.js";
import type { LoadWorker, SharedProject } from "./load/index.js";
import type { Profile } from "../../lib/config/types.js";
import { executionIdentityOf, isUnsourcedTeamRegistration, projectIdentity, profileKeySchema, type ProjectEnvironment } from "../project/validators.js";

const displayName = (profile: Profile) => [...profile.name.trim()].slice(0, 50).join("");

/** `withheld`: an environment-minted registration whose enrollment has no accepted heartbeat, or another key, stays stopped. */
export function serviceSnapshot(config: ConfigFile, environment: ProjectEnvironment, credentials?: CredentialData, withheld?: (url: string, environmentKeyId: string, team: boolean) => boolean): ServiceProfile[] {
  if (credentials) assertCredentialNames(credentials,config.keys);
  const seen = new Set<string>();
  return Object.entries(config.profiles).sort(([a], [b]) => a.localeCompare(b)).flatMap(([key, profile]) => {
    if (profile.project_mode) throw new ServiceStartupError("This environment is isolated and cannot run shared registrations. Remove them with convoy project remove.");
    const isolation = profile.project_isolation;
    if (!isolation) return [];
    const registration = environment.registrations.find((item) => item.identity === isolation.identity);
    if (!profileKeySchema.safeParse(key).success || !registration || registration.status === "pending" || registration.status === "removed" ||
        profile.paths.length !== 1 || profile.paths[0] !== registration.path ||
        resolve(registration.path) !== registration.path || dirname(registration.path) !== environment.workspace ||
        projectIdentity(profile.url, isolation.organization_id, profile.project_id, executionIdentityOf(isolation)) !== isolation.identity || profile.provider_key || profile.codex_provider_key || Buffer.byteLength(JSON.stringify(profile)) > 32768) {
      throw new ServiceStartupError("Invalid service registration snapshot. Check project list and re-register mismatched profiles.");
    }
    if (seen.has(isolation.identity) || isUnsourcedTeamRegistration(isolation) || (isolation.environment_key_id && withheld?.(profile.url, isolation.environment_key_id, isolation.execution_identity !== undefined))) return [];
    if (seen.size >= 128) throw new ServiceStartupError("Service supports at most 128 project identities per environment.");
    seen.add(isolation.identity);
    const auth = credentials ? authDescriptor(credentials,isolation.identity) : undefined;
    const capabilities = credentials ? launchCapabilities(launchPayload(credentials, auth)) : [];
    if (capabilities.some((capability) => !environment.capabilities?.includes(capability))) throw new ServiceStartupError("Managed credentials require an updated project launcher. Reinstall the launcher before starting.");
    return [{ key, displayName: displayName(profile), identity: isolation.identity, ...(auth ? {auth} : {}), config: {
      convexUrl: profile.url, apiKey: profile.api_key, projectId: profile.project_id,
      organizationId: isolation.organization_id, profileKey: key, ...(isolation.execution_identity && { executionIdentity: executionIdentityOf(isolation) }),
      concurrency: profile.concurrency, partialStreaming: profile.streaming,
      isolated: profile.isolated, jsonEvents: true,
    } }];
  });
}

/** Whether Convoy Desktop is set up here, also when all its projects are disconnected. */
export const hasDesktopProject = (config: ConfigFile) => Object.keys(config.profiles).some(isDesktopProfileKey);

/** Threads at once across all projects; undefined without Convoy Desktop, where each worker has its own limit. */
export const threadsAtOnce = (config: ConfigFile) => hasDesktopProject(config) ? config.settings?.concurrency ?? DEFAULT_MAX_CONCURRENT_CHATS : undefined;

/**
 * The snapshot, and every registered workspace's account for its load: a private shell uses the machine while its worker
 * waits. Both or neither, so a refused edit can't move an account to another project.
 */
export function isolatedSnapshot(config: ConfigFile, environment: ProjectEnvironment, credentials?: CredentialData, withheld?: Parameters<typeof serviceSnapshot>[3]): { profiles: ServiceProfile[]; accounts: LoadWorker[] } {
  const profiles = serviceSnapshot(config, environment, credentials, withheld);
  const uids = new Map(environment.registrations.map(({ identity, uid }) => [identity, uid]));
  return { profiles, accounts: Object.values(config.profiles).flatMap(({ url, project_id: projectId, project_isolation: isolation }) => {
    const uid = isolation && uids.get(isolation.identity);
    return uid === undefined ? [] : [{ url, projectId, uid }];
  }) };
}

/** Whether Desktop's Pause covers this project: every one on the paused server, also one added with the CLI. Spec: docs/specs/desktop-app.md#pause */
export const isPaused = ({ config }: ServiceProfile, paused: ReturnType<typeof pausedDesktop>) =>
  paused !== null && normalizeConvexUrl(config.convexUrl) === normalizeConvexUrl(paused.url);

/** Every shared registration, for the machine's load: one whose worker waits still has its folder and leftovers there. */
export function sharedRegistrations(config: ConfigFile): SharedProject[] {
  return Object.values(config.profiles).flatMap(({ url, project_id: projectId, project_mode: mode, paths: [folder] }) => mode ? [{ url, projectId, folder }] : []);
}

/** Shared mode: registrations the service runs as this account. Spec: docs/specs/cli-shared-environments.md#execution */
/** `keys`: backend URL → environment key; null keeps that backend's registrations stopped. */
export function sharedServiceSnapshot(config: ConfigFile, credentials?: CredentialData, keys = new Map<string, string | null>()): ServiceProfile[] {
  if (credentials) assertCredentialNames(credentials, config.keys);
  if (Object.values(config.profiles).some(profile => profile.project_isolation)) {
    throw new ServiceStartupError("This environment is shared, but config.toml holds isolated registrations. They need the project launcher; it never runs them unsandboxed. Remove them with convoy project remove.");
  }
  const seen = new Map<string, string>();
  // Convoy Desktop's registration decides for every name of its project, also when it is disconnected.
  const rank = ([key, profile]: [string, Profile]) => isDesktopProfileKey(key) ? Number(Boolean(profile.disconnected)) : 2;
  const disconnected = new Set<string>();
  // Convoy Desktop is set up here, so the service limits all runs together. Spec: docs/specs/cli-user-environments.md#threads-at-once
  const runPermits = hasDesktopProject(config);
  return Object.entries(config.profiles).sort((a, b) => rank(a) - rank(b) || a[0].localeCompare(b[0])).flatMap(([key, profile]) => {
    if (!profile.project_mode) return [];
    if (profile.disconnected) {
      disconnected.add(projectIdentity(profile.url, profile.project_organization ?? "", profile.project_id));
      return [];
    }
    // Windows can't honor a saved sandbox, so add and reconcile never launch one. Spec: docs/specs/cli-windows.md#enrollment
    try { requireHonoredOnWindows(profile); } catch (error) { throw new ServiceStartupError((error as Error).message); }
    const organization = profile.project_organization;
    const path = profile.paths[0];
    if (!profileKeySchema.safeParse(key).success || !organization || profile.paths.length !== 1 || !isAbsolute(path) || resolve(path) !== path ||
        profile.provider_key || profile.codex_provider_key || Buffer.byteLength(JSON.stringify(profile)) > 32768) {
      throw new ServiceStartupError("Invalid service registration snapshot. Check project list and re-register mismatched profiles.");
    }
    const enrolled = keys.get(normalizeConvexUrl(profile.url));
    if (enrolled === null) return [];
    const identity = projectIdentity(profile.url, organization, profile.project_id);
    if (disconnected.has(identity) && !seen.has(identity) && !isDesktopProfileKey(key)) return [];
    if (seen.has(identity)) {
      if (seen.get(identity) !== path) throw new ServiceStartupError("Invalid service registration snapshot. Aliases of one project must use the same folder; re-register the mismatched profile.");
      return [];
    }
    if (seen.size >= 128) throw new ServiceStartupError("Service supports at most 128 project identities per environment.");
    seen.set(identity, path);
    const auth = credentials ? authDescriptor(credentials, identity) : undefined;
    return [{ key, displayName: displayName(profile), identity, path, ...(auth ? { auth } : {}), config: {
      convexUrl: profile.url, apiKey: enrolled ?? profile.api_key, projectId: profile.project_id,
      organizationId: organization, profileKey: key,
      concurrency: profile.concurrency, partialStreaming: profile.streaming,
      isolated: profile.isolated, jsonEvents: true, mode: "shared" as const, ...(runPermits && { runPermits }),
    } }];
  });
}
