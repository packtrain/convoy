import { createHash } from "node:crypto";
import { accessSync, constants, lstatSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { readConfig } from "../../lib/config/toml.js";
import { normalizeConvexUrl } from "../../lib/url.js";
import { addProject } from "../project/workflow.js";
import { serviceRequest } from "../service/client.js";
import { reconcileEnrollments } from "./enroll.js";
import { servicePaths } from "../service/paths.js";
import { readLocalEnvironment, updateEnrollment } from "./paths.js";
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
    folder = home;
    for (const part of ["Documents", "Convoy", name]) {
      folder = join(folder, part);
      if (!lstatSync(folder, { throwIfNoEntry: false })) mkdirSync(folder, { mode: 0o700 });
      if (!lstatSync(folder).isDirectory()) throw new Error("Use Change to choose a different folder.");
    }
    if (readdirSync(folder).length) throw new Error("This folder has files. Use Change to select it explicitly or choose another folder.");
  }
  if (!isAbsolute(folder) || realpathSync(folder) !== resolve(folder) || !lstatSync(folder).isDirectory() ||
      ["/", home, join(home, "Documents")].includes(resolve(folder))) throw new Error("Choose a project folder with Change.");
  accessSync(folder, constants.R_OK | constants.W_OK | constants.X_OK);
  return folder;
}

const projectSchema = z.object({ id: z.string().min(1), folder: z.string() });
const requestSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("check"), url: z.string().url() }),
  z.object({ op: z.literal("folder"), name: z.string(), picked: z.string().optional() }),
  z.object({ op: z.literal("connect"), enrollment: enrollmentSchema.omit({ scope: true }).strict(), project: projectSchema.optional() }),
  z.object({ op: z.literal("resume"), url: z.string().url(), environmentId: z.string() }),
]);

/** One bounded stdin request. The key never appears in argv or the reply. */
export async function desktopRequest(input: unknown, home = homedir()) {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) throw new Error("Invalid Desktop request. Update Convoy Desktop and the CLI.");
  const request = parsed.data;
  if (request.op === "check") return desktopPreflight(request.url, home);
  if (request.op === "folder") return { folder: desktopFolder(request.name, request.picked, home) };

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
  if (request.op === "resume") return {};
  const project = request.project;
  const profileKey = project && "desktop-" + createHash("sha256").update(JSON.stringify([url, environmentId, project.id])).digest("hex").slice(0, 32);
  let registered = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    const status = await serviceRequest(socket, { op: "status" });
    const enrollment = status.enrollments?.find(item => item.url === url && item.environmentId === environmentId);
    if (enrollment?.state === "conflict" || enrollment?.state === "deleted") throw new Error("This enrollment is no longer available.");
    if (enrollment?.state === "online") {
      if (!project || !profileKey) return {};
      if (!registered) {
        const folder = desktopFolder("", project.folder, home);
        await addProject(folder, { mode: "shared", url, apiKey: request.enrollment.apiKey, project: project.id, profileKey, nonInteractive: true },
          { ok: false, registered: false, applied: false, retrySafe: true, phase: "validation" });
        registered = true;
      } else if (status.profiles?.some(p => p.profile === profileKey && p.status === "online")) return { profileKey };
    }
    await delay(500);
  }
  throw new Error("Still waiting for this Mac to come online. Check your connection and retry.");
}
