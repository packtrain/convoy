import { lstatSync, mkdirSync, readdirSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { readConfig } from "../../lib/config/toml.js";
import { SettingsSchema } from "../../lib/config/types.js";
import { normalizeConvexUrl } from "../../lib/url.js";
import { createConvexHttpClient } from "../../lib/config/convex-client.js";
import { api } from "../../convex/_generated/api.js";
import { publishFile } from "../../lib/paths.js";
import { sharedRuntimeStates } from "../project/launcher.js";
import { addProject, removeProject, desktopProjectProblem, disconnectProject, listDesktopProjects, locateProject, reconnectProject, recreateProject, requestReconnect, setConcurrency } from "../project/workflow.js";
import { ProjectAddError } from "../project/validators.js";
import { serviceRequest } from "../service/client.js";
import { reconcileEnrollments, unenrollLocal } from "./enroll.js";
import { isAvailable } from "../service/validators.js";
import { servicePaths } from "../service/paths.js";
import { desktopLocation, pausedDesktop, convoyFolder, desktopProfileKey, folderIdentity, isProjectFolder, readLocalEnvironment, updateEnrollment } from "./paths.js";
import { environmentMode } from "./resolution.js";
import { enrollmentSchema } from "./validators.js";

export function desktopPreflight(url: string, home = homedir()) {
  if (environmentMode(home) !== "shared") throw new Error("Desktop needs a shared environment.");
  if (readLocalEnvironment(home)?.enrollments?.some(item => item.url === url)) {
    throw new Error("This Mac is already enrolled on this server through the CLI.");
  }
  if (Object.values(readConfig().profiles).some(p => p.project_mode && normalizeConvexUrl(p.url) === url)) {
    throw new Error("This server already has CLI service projects. Desktop left them unchanged.");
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
const requestSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("agents") }),
  z.object({ op: z.literal("settings"), ...target }),
  z.object({ op: z.literal("pause"), ...target, paused: z.boolean() }),
  z.object({ op: z.literal("location"), ...target, folder: z.string().min(1) }),
  z.object({ op: z.literal("add"), ...target, project: projectSchema }),
  z.object({ op: z.literal("change"), profileKey: z.string(), previous: z.string(), folder: z.string().min(1), confirmed: z.string().optional() }),
  z.object({ op: z.literal("signOut"), ...target, confirmed: z.literal(true) }),
  z.object({ op: z.literal("stopRun"), ...target, threadId: z.string(), runId: z.string().min(1) }),
  z.object({ op: z.literal("update"), ...target, name: z.string().optional(), preferredAgent: z.enum(["claude-code", "codex", "cursor", "opencode"]).optional() }),
  z.object({ op: z.literal("check"), url: z.string().url() }),
  z.object({ op: z.literal("folder"), name: z.string(), picked: z.string().optional() }),
  z.object({ op: z.literal("connect"), enrollment: enrollmentSchema.omit({ scope: true }).strict(), project: projectSchema.optional() }),
  z.object({ op: z.literal("resume"), url: z.string().url(), environmentId: z.string() }),
  z.object({ op: z.literal("projects") }),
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

/** One bounded stdin request. The key never appears in argv or the reply. */
export async function desktopRequest(input: unknown, home = homedir()) {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) throw new Error("Invalid Desktop request. Update Convoy Desktop and the CLI.");
  const request = parsed.data;
  if (request.op === "agents") return sharedRuntimeStates();
  if (request.op === "change") {
    return locateProject(request.profileKey, request.folder, request.confirmed, home, request.previous);
  }
  if ("environmentId" in request && request.op !== "resume") {
    const { url, environmentId } = request;
    const enrollment = readLocalEnvironment(home)?.enrollments?.find(item => item.url === url && item.environmentId === environmentId && !item.scope);
    if (!enrollment) throw new Error("This Mac is no longer enrolled.");
    const { apiKey } = enrollment;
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
      if (!status.capabilities?.includes("desktop-pause-v1")) throw new Error("Restart this Mac to use Pause with the updated service.");
      publishFile(join(home, ".convoy", "desktop-paused"), request.paused ? JSON.stringify({ url, environmentId }) : "null");
      await serviceRequest(servicePaths(home).socket, { op: "reconcile" });
      return {};
    }
    if (request.op === "signOut") {
      for (const [key, profile] of Object.entries(readConfig().profiles)) {
        if (profile.project_mode && desktopProfileKey(url, environmentId, profile.project_id) === key) await removeProject(key, true, true);
      }
      await unenrollLocal({ url, id: environmentId }, home);
      return {};
    }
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
  if (request.op === "projects") return listDesktopProjects(home);
  if (request.op === "concurrency") return { applied: (await setConcurrency(request.value)).applied };
  // Desktop's user has no terminal, so its errors name no command.
  const onOverlap = (text: string) => (error: unknown) => { throw error instanceof ProjectAddError && error.reason === "workspace-overlap" ? new Error(text) : error; };
  if (request.op === "locate") return locateProject(request.profileKey, request.folder, request.confirmed, home).catch(onOverlap("This folder overlaps another project's. Choose another one."));
  if (request.op === "recreate") return recreateProject(request.profileKey, home).catch(onOverlap("A new folder would overlap another project's. Locate a folder instead."));
  if (request.op === "disconnect") { await disconnectProject(request.profileKey, home); return {}; }
  if (request.op === "reconnect") {
    await reconnectProject(request.profileKey, home).catch((error: unknown) => {
      throw desktopProjectProblem(request.profileKey, undefined, home) ? new Error("This project's folder needs a repair first. Locate or recreate it, then reconnect.") : error;
    });
    return {};
  }
  if (request.op === "folder") {
    const folder = desktopFolder(request.name, request.picked, home);
    return { folder, identity: folderIdentity(folder) };
  }

  const socket = servicePaths(home).socket;
  const { url, environmentId } = request.op === "connect" ? request.enrollment : request;
  const current = readLocalEnvironment(home)?.enrollments?.find(item => item.url === url);
  if (request.op === "connect") {
    if (!current) desktopPreflight(url, home);
    updateEnrollment(home, "shared", url, saved => {
      if (saved && (saved.scope || saved.environmentId !== environmentId || saved.apiKey !== request.enrollment.apiKey)) {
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
  const profileKey = project && desktopProfileKey(url, environmentId, project.id);
  let registered = false, offered = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    const status = await serviceRequest(socket, { op: "status" });
    const enrollment = status.enrollments?.find(item => item.url === url && item.environmentId === environmentId);
    if (enrollment?.state === "conflict" || enrollment?.state === "deleted") throw new Error("This enrollment is no longer available.");
    if (enrollment?.state === "online") {
      if (!offered) { offered = true; await offerManagedSetup(url, request.enrollment.apiKey, status.capabilities); }
      if (!project || !profileKey) return {};
      if (!registered) {
        const folder = desktopFolder("", project.folder, home);
        const problem = desktopProjectProblem(profileKey, undefined, home);
        if (problem) throw new Error(problem.message);
        await addProject(folder, { mode: "shared", url, apiKey: request.enrollment.apiKey, project: project.id, profileKey, nonInteractive: true, ...(project.identity && { folderId: project.identity }) },
          { ok: false, registered: false, applied: false, retrySafe: true, phase: "validation" });
        // Choosing a disconnected project again reconnects it. An older backend has no such call and nothing to reconnect.
        await requestReconnect(request.enrollment, project.id, profileKey).catch((error: unknown) => { if (!String(error).includes("Could not find public function")) throw error; });
        registered = true;
      } else if (status.profiles?.some(p => p.profile === profileKey && isAvailable(p))) return { profileKey };
    }
    await delay(500);
  }
  throw new Error("Still waiting for this Mac to come online. Check your connection and retry.");
}
