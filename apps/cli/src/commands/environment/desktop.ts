import { lstatSync, mkdirSync, readdirSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ConvexError } from "convex/values";
import { z } from "zod";
import { mutateConfig, readConfig } from "../../lib/config/toml.js";
import { normalizeConvexUrl } from "../../lib/url.js";
import { SettingsSchema, type Profile } from "../../lib/config/types.js";
import { toUserFacingError } from "../../lib/convex-error.js";
import { createConvexHttpClient } from "../../lib/config/convex-client.js";
import { api } from "../../convex/_generated/api.js";
import { publishFile } from "../../lib/paths.js";
import { sharedRuntimeStates } from "../project/launcher.js";
import { addProject, cliProjects, removeProject, desktopProjectProblem, disconnectProject, listDesktopProjects, locateProject, reconnectProject, recreateProject, requestReconnect, setConcurrency } from "../project/workflow.js";
import { ProjectAddError } from "../project/validators.js";
import { serviceRequest } from "../service/client.js";
import { enrollmentSummaries, reconcileEnrollments, unenrollLocal } from "./enroll.js";
import { isAvailable } from "../service/validators.js";
import { foldersInUse, holdRecordLock, servicePaths } from "../service/paths.js";
import { desktopLocation, pausedDesktop, convoyFolder, desktopProfileKey, folderIdentity, isProjectFolder, readLocalEnvironment, updateEnrollment } from "./paths.js";
import { environmentMode } from "./resolution.js";
import { enrollmentSchema, type Enrollment } from "./validators.js";

export async function desktopPreflight(url: string, home = homedir()) {
  if (environmentMode(home) !== "shared") throw new Error("Desktop needs a shared environment.");
  const current = readLocalEnvironment(home)?.enrollments?.find(item => item.url === url);
  if (current && !await isRemoved(current)) {
    throw new Error("This Mac is already connected to this server. Reopen Convoy Desktop and choose Add to this app.");
  }
  return { hostname: hostname().slice(0, 100) };
}

// A suggested name can come from another project member. Only the picker may select existing files.
export function desktopFolder(name: string, picked?: string, home = homedir()) {
  let folder = picked;
  if (folder === undefined) {
    if (!name.trim() || name.startsWith(".") || /[\\/:\p{Cc}]/u.test(name)) throw new Error("Use Change to choose a folder for this project.");
    const parent = convoyFolder(home);
    if (!parent) throw new Error("Use Change to choose a different folder.");
    folder = join(parent, name);
    if (!lstatSync(folder, { throwIfNoEntry: false })) mkdirSync(folder, { mode: 0o700 });
    if (!lstatSync(folder).isDirectory()) throw new Error("Use Change to choose a different folder.");
    if (readdirSync(folder).length) throw new Error("This folder has files. Use Change to select it explicitly or choose another folder.");
  }
  if (!isProjectFolder(folder, home)) throw new Error("Choose a project folder with Change.");
  return folder;
}

const projectSchema = z.object({ id: z.string().min(1), folder: z.string(), /** What `folder` answered; an older Desktop sends none. */ identity: z.string().optional() });
const target = { url: z.string().url(), environmentId: z.string().min(1) };
/** `folder`, `identity` and `previous`, where the workspace runs now, are what the question showed. */
const reconnectSavedSchema = z.object({ op: z.literal("reconnectSaved"), ...target, projectId: z.string().min(1), profileKey: z.string(), folder: z.string(), identity: z.string(), previous: z.string().optional() });
const requestSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("agents") }),
  z.object({ op: z.literal("settings"), ...target }),
  z.object({ op: z.literal("pause"), ...target, paused: z.boolean() }),
  z.object({ op: z.literal("location"), ...target, folder: z.string().min(1) }),
  z.object({ op: z.literal("add"), ...target, project: projectSchema }),
  reconnectSavedSchema,
  z.object({ op: z.literal("change"), profileKey: z.string(), previous: z.string(), folder: z.string().min(1), confirmed: z.string().optional() }),
  z.object({ op: z.literal("signOut"), ...target, confirmed: z.literal(true) }),
  z.object({ op: z.literal("stopRun"), ...target, threadId: z.string(), runId: z.string().min(1) }),
  z.object({ op: z.literal("update"), ...target, name: z.string().optional(), preferredAgent: z.enum(["claude-code", "codex", "cursor", "opencode"]).optional() }),
  z.object({ op: z.literal("check"), url: z.string().url() }),
  z.object({ op: z.literal("folder"), name: z.string(), picked: z.string().optional() }),
  z.object({ op: z.literal("connect"), enrollment: enrollmentSchema.omit({ scope: true }).strict(), project: projectSchema.optional() }),
  z.object({ op: z.literal("resume"), url: z.string().url(), environmentId: z.string() }),
  z.object({ op: z.literal("projects"), url: target.url.optional(), environmentId: target.environmentId.optional() }),
  z.object({ op: z.literal("enrollments") }),
  z.object({ op: z.literal("registered"), ...target, projectId: z.string().min(1) }),
  z.object({ op: z.literal("adopt"), ...target }),
  z.object({ op: z.literal("concurrency"), value: SettingsSchema.shape.concurrency.unwrap() }),
  z.object({ op: z.literal("locate"), profileKey: z.string(), folder: z.string().min(1), confirmed: z.string().optional() }),
  z.object({ op: z.literal("recreate"), profileKey: z.string(), confirmed: z.literal(true) }),
  z.object({ op: z.literal("disconnect"), profileKey: z.string(), confirmed: z.literal(true) }),
  z.object({ op: z.literal("reconnect"), profileKey: z.string() }),
]);

/**
 * Lets the web set up more projects here with one confirmation, once the running service can. Best effort: an older
 * backend has no such call, and Desktop repeats it at each launch. Spec: docs/specs/cli-user-environments.md#managed-setup
 */
async function offerManagedSetup(url: string, apiKey: string, capabilities: string[] | undefined) {
  if (!capabilities?.includes("managed-setup-v1")) return;
  await createConvexHttpClient({ url, apiKey }).mutation(api.cli.environments.enableManagedSetupByKey, { apiKey }).catch(() => {});
}

const readAccount = ({ url, apiKey }: Pick<Enrollment, "url" | "apiKey">) => createConvexHttpClient({ url, apiKey }).query(api.cli.environments.desktopByKey, { apiKey });
const saysRemoved = (error: unknown) => error instanceof ConvexError && toUserFacingError(error) === "Environment not found";

/** Whether the server says so. Such a record stays until another approval replaces it: it keeps its projects off their own keys. */
const isRemoved = (enrollment: Enrollment) => enrollment.scope ? Promise.resolve(false) : readAccount(enrollment).then(() => false, saysRemoved);

/** Desktop takes over what `convoy environment enroll` saved. Spec: docs/specs/desktop-onboarding.md#a-mac-the-cli-connected */
async function adoptEnrollment({ url, environmentId, apiKey }: Enrollment, home: string) {
  if (environmentMode(home) !== "shared") throw new Error("Desktop needs a shared environment.");
  const account = await readAccount({ url, apiKey }).catch((error: unknown) => {
    if (saysRemoved(error)) return null;
    const text = toUserFacingError(error);
    if (text.includes("Could not find public function")) return undefined;
    throw new Error(error instanceof TypeError || error instanceof DOMException ? `Couldn't reach ${new URL(url).host}. Check your connection and try again.` : text);
  });
  if (account === null) return { removed: true };
  if (!account?.appUrl) throw new Error("Update Convoy on this server, then try again.");
  await desktopRequest({ op: "resume", url, environmentId }, home);
  return { url, environmentId, name: account.name, destination: account.appUrl };
}

/** The CLI's registration of a project that Desktop has none for. */
function addedWithCli({ url, environmentId }: Pick<Enrollment, "url" | "environmentId">, projectId: string) {
  const { profiles } = readConfig();
  if (profiles[desktopProfileKey(url, environmentId, projectId)]) return undefined;
  return cliProjects({ url, environmentId }, profiles).find(([, profile]) => profile.project_id === projectId);
}

/** Long enough for an idle connection to notice. */
const STOP_LOOKS = 80, STOP_LOOK_MS = 500;

/**
 * Runs the workspace the user picked in the folder of an older `convoy connect` profile, whose connection leaves first.
 * Of the same project it goes on as another name (`kept`), else it stays disconnected: two projects can't share a
 * folder. Whatever fails, the folder has one owner. Spec: docs/specs/desktop-app.md#saved-on-this-mac
 */
async function reconnectSaved({ url, environmentId, projectId, profileKey, folder, identity, previous }: z.infer<typeof reconnectSavedSchema>, home: string) {
  const changed = () => { throw new Error("The folders changed meanwhile. Check them and try again."); };
  const isOlder = (profile?: Profile) => profile && !profile.project_mode && !profile.project_isolation;
  /** What the question showed, read again. */
  const look = () => {
    const { profiles } = readConfig(), older = profiles[profileKey], desktopKey = desktopProfileKey(url, environmentId, projectId);
    if (!isOlder(older)) throw new Error("This saved folder is no longer on this Mac.");
    const current = profiles[desktopKey] ? [desktopKey, profiles[desktopKey]] as const : addedWithCli({ url, environmentId }, projectId);
    if (desktopFolder("", older.paths[0], home) !== folder || folderIdentity(folder) !== identity || current?.[1].paths[0] !== previous) changed();
    return { older, current };
  };
  const { older: before } = look();
  const isBefore = (profile?: Profile) => isOlder(profile) && profile?.project_id === before.project_id && profile.url === before.url;
  const change = (write: (profile: Profile) => void) => mutateConfig(({ profiles }) => { if (isBefore(profiles[profileKey])) write(profiles[profileKey]); });
  change(profile => { profile.disconnected = true; });
  try {
    for (let looks = 0; foldersInUse(home).some(({ profile }) => profile === profileKey); looks++) {
      if (looks === STOP_LOOKS) throw new Error("A thread is still running in this folder. Connect it once the thread has finished.");
      await delay(STOP_LOOK_MS);
    }
    const { current } = look();
    if (current && previous !== folder && !(await locateProject(current[0], folder, identity, home, previous)).saved) changed();
    const { profileKey: connected } = await desktopRequest({ op: "add", url, environmentId, project: { id: projectId, folder, identity } }, home) as { profileKey: string };
    const kept = before.project_id === projectId && normalizeConvexUrl(before.url) === normalizeConvexUrl(url) && before.paths.length === 1;
    if (kept) change(profile => { delete profile.disconnected; });
    return { profileKey: connected, kept };
  } catch (error) {
    // Refused once the workspace has the folder, and then it stays stopped.
    if (!before.disconnected) await reconnectProject(profileKey, home).catch(() => {});
    throw error;
  }
}

/** One bounded stdin request. The key never appears in argv or the reply. */
export async function desktopRequest(input: unknown, home = homedir()) {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) throw new Error("Invalid Desktop request. Update Convoy Desktop and the CLI.");
  const request = parsed.data;
  // Desktop's user has no terminal, so its errors name no command.
  const onOverlap = (text: string) => (error: unknown) => { throw error instanceof ProjectAddError && error.reason === "workspace-overlap" ? new Error(text) : error; };
  const reconnect = (profileKey: string) => reconnectProject(profileKey, home).catch((error: unknown) => {
    throw desktopProjectProblem(profileKey, undefined, home) ? new Error("This project's folder needs a repair first. Locate or recreate it, then reconnect.") : error;
  }).catch(onOverlap("Another workspace uses this folder now. Choose another one."));
  if (request.op === "agents") return sharedRuntimeStates();
  if (request.op === "change") {
    return locateProject(request.profileKey, request.folder, request.confirmed, home, request.previous).catch(onOverlap("This folder overlaps another workspace's. Choose another one."));
  }
  if (request.op === "enrollments") {
    return environmentMode(home) !== "shared" ? [] : enrollmentSummaries(home).filter(item => !item.scope)
      .map(({ url, environmentId, name }) => ({ url, environmentId, name: name ?? hostname() }));
  }
  if (request.op === "registered") return { folder: addedWithCli(request, request.projectId)?.[1].paths[0] };
  if (request.op === "projects") {
    const { url, environmentId } = request;
    return listDesktopProjects(home, url && environmentId ? { url, environmentId } : undefined);
  }
  if ("environmentId" in request && request.op !== "resume") {
    const { url, environmentId } = request;
    const enrollment = readLocalEnvironment(home)?.enrollments?.find(item => item.url === url && item.environmentId === environmentId && !item.scope);
    if (request.op === "signOut") {
      for (const [key, profile] of Object.entries(readConfig().profiles)) {
        if (profile.project_mode && desktopProfileKey(url, environmentId, profile.project_id) === key) {
          // Gone from here is enough: that another worker restarts later doesn't matter to a computer that leaves.
          await removeProject(key, true, true).catch((error: unknown) => { if (readConfig().profiles[key]) throw error; });
        }
      }
      // Removed in a terminal already: Desktop still has to forget it.
      if (enrollment) await unenrollLocal({ url, id: environmentId }, home);
      return {};
    }
    if (!enrollment) throw new Error("This Mac is no longer enrolled.");
    const { apiKey } = enrollment;
    if (request.op === "adopt") return adoptEnrollment(enrollment, home);
    if (request.op === "location") {
      const folder = request.folder;
      if (!isProjectFolder(folder, home) && folder !== join(home, "Documents", "Convoy")) throw new Error("Choose a writable folder.");
      // Only a display hint for the web confirmation. The service always reads its own file.
      await createConvexHttpClient({ url, apiKey }).mutation(api.cli.environments.updateDesktopByKey, { apiKey, location: folder });
      publishFile(join(home, ".convoy", "desktop-location"), folder);
      return {};
    }
    if (request.op === "pause") {
      const status = await serviceRequest(servicePaths(home).socket, { op: "status" });
      // An older service pauses only Desktop's own projects.
      if (request.paused && !status.capabilities?.includes("desktop-pause-v2")) throw new Error("Restart this Mac to use Pause with the updated service.");
      const save = (paused: ReturnType<typeof pausedDesktop>) => publishFile(join(home, ".convoy", "desktop-paused"), JSON.stringify(paused));
      // The menu and Settings can ask at once, and each may have to put the other's choice back.
      const release = await holdRecordLock(join(home, ".convoy", "desktop-paused"));
      try {
        const before = pausedDesktop(home);
        save(request.paused ? { url, environmentId } : null);
        // Refused, it changed nothing, and the menu and Settings show what is saved.
        await serviceRequest(servicePaths(home).socket, { op: "reconcile" }).catch((error: unknown) => { save(before); throw error; });
      } finally { release(); }
      return {};
    }
    if (request.op === "reconnectSaved") return reconnectSaved(request, home).catch(onOverlap("This folder overlaps another workspace's. Change one of them first."));
    if (request.op === "add") {
      return desktopRequest({ op: "connect", enrollment, project: request.project }, home);
    }
    const client = createConvexHttpClient({ url, apiKey });
    if (request.op === "update") {
      await client.mutation(api.cli.environments.updateDesktopByKey, { apiKey, name: request.name, preferredAgent: request.preferredAgent });
      return {};
    }
    if (request.op === "stopRun") {
      const { runs } = await client.query(api.cli.environments.desktopByKey, { apiKey });
      const run = runs.find((item: { threadId: string; runId?: string }) => item.threadId === request.threadId && item.runId === request.runId);
      if (!run) throw new Error("This run has already ended.");
      await client.mutation(api.cli.threads.runControl.cancelProcessing, { apiKey, threadId: run.threadId, expectedRunId: request.runId });
      return {};
    }
    const [account, projects] = await Promise.all([
      client.query(api.cli.environments.desktopByKey, { apiKey }),
      client.query(api.projects.core.listAccessible, { apiKey }),
    ]);
    return { ...account, location: desktopLocation(home) ?? join(home, "Documents", "Convoy"),
      paused: pausedDesktop(home)?.environmentId === environmentId,
      accessible: projects.filter((project: { isArchived: boolean }) => !project.isArchived).map(({ _id, name, organizationName, organizationSlug, alias }: {
        _id: string; name: string; organizationName: string; organizationSlug: string; alias: string;
      }) => ({
        _id, name, organizationName, organizationSlug, alias, profileKey: desktopProfileKey(url, environmentId, _id),
      })) };
  }
  if (request.op === "check") return desktopPreflight(request.url, home);
  // One project of this computer. Spec: docs/specs/cli-user-environments.md#a-moved-folder
  if (request.op === "concurrency") return { applied: (await setConcurrency(request.value)).applied };
  if (request.op === "locate") return locateProject(request.profileKey, request.folder, request.confirmed, home).catch(onOverlap("This folder overlaps another project's. Choose another one."));
  if (request.op === "recreate") return recreateProject(request.profileKey, home).catch(onOverlap("A new folder would overlap another project's. Locate a folder instead."));
  if (request.op === "disconnect") { await disconnectProject(request.profileKey, home); return {}; }
  if (request.op === "reconnect") { await reconnect(request.profileKey); return {}; }
  if (request.op === "folder") {
    const folder = desktopFolder(request.name, request.picked, home);
    return { folder, identity: folderIdentity(folder) };
  }

  const socket = servicePaths(home).socket;
  const { url, environmentId } = request.op === "connect" ? request.enrollment : request;
  const current = readLocalEnvironment(home)?.enrollments?.find(item => item.url === url);
  if (request.op === "connect") {
    if (!current) await desktopPreflight(url, home);
    const removed = current && current.apiKey !== request.enrollment.apiKey && await isRemoved(current) ? current.apiKey : undefined;
    updateEnrollment(home, "shared", url, saved => {
      if (saved && saved.apiKey !== removed && (saved.scope || saved.environmentId !== environmentId || saved.apiKey !== request.enrollment.apiKey)) {
        throw new Error("Another enrollment is already using this server.");
      }
      return request.enrollment;
    });
  } else if (!current || current.scope || current.environmentId !== environmentId) {
    throw new Error("This Mac is no longer enrolled.");
  }
  await reconcileEnrollments(home);
  if (request.op === "resume") {
    if (current) await offerManagedSetup(url, current.apiKey, (await serviceRequest(socket, { op: "status" })).capabilities);
    return {};
  }
  const project = request.project;
  let profileKey = project && desktopProfileKey(url, environmentId, project.id);
  // The CLI registered it here: it keeps its name and folder, and a disconnected one comes back.
  const existing = project && addedWithCli({ url, environmentId }, project.id);
  if (existing) profileKey = existing[0];
  if (existing?.[1].disconnected) await reconnect(existing[0]);
  let registered = false, offered = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    const status = await serviceRequest(socket, { op: "status" });
    const enrollment = status.enrollments?.find(item => item.url === url && item.environmentId === environmentId);
    if (enrollment?.state === "conflict" || enrollment?.state === "deleted") throw new Error("This enrollment is no longer available.");
    if (enrollment?.state === "online") {
      if (!offered) { offered = true; await offerManagedSetup(url, request.enrollment.apiKey, status.capabilities); }
      if (!project || !profileKey) return {};
      if (!registered && !existing) {
        const folder = desktopFolder("", project.folder, home);
        const problem = desktopProjectProblem(profileKey, undefined, home);
        if (problem) throw new Error(problem.message);
        await addProject(folder, { mode: "shared", url, apiKey: request.enrollment.apiKey, project: project.id, profileKey, nonInteractive: true, ...(project.identity && { folderId: project.identity }) },
          { ok: false, registered: false, applied: false, retrySafe: true, phase: "validation" });
        // Choosing a disconnected project again reconnects it. An older backend has no such call and nothing to reconnect.
        await requestReconnect(request.enrollment, project.id, profileKey).catch((error: unknown) => { if (!String(error).includes("Could not find public function")) throw error; });
        registered = true;
      } else if (status.profiles?.some(p => p.profile === profileKey && isAvailable(p))) return { profileKey, ...(existing && { folder: existing[1].paths[0] }) };
    }
    await delay(500);
  }
  throw new Error("Still waiting for this Mac to come online. Check your connection and retry.");
}
