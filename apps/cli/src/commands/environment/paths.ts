import { setTimeout as delay } from "node:timers/promises";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { isAbsolute, join, relative, resolve } from "node:path";
import { accessSync, constants, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { verifyPrivateRecord, withRecordLock } from "../service/paths.js";
import { COMMAND_FILE_WAIT, discard, publishFile } from "../../lib/paths.js";
import { windowsUnsupported } from "../../lib/config/toml.js";
import { IMAGE_RECORD, environmentName, environmentSchema, imageRecordSchema, isolatedMounts, localEnvironmentSchema, sharedMounts, type Enrollment, type Environment, type EnvironmentMode, type LocalEnvironment } from "./validators.js";

export function environmentDirectory(name: string, home = homedir(), create = true) {
  environmentName.parse(name);
  let directory = home;
  for (const part of [".convoy", "environments", name]) {
    directory = join(directory, part);
    if (create && !existsSync(directory)) mkdirSync(directory, { mode: 0o700 });
    const info = lstatSync(directory);
    if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o077) || (process.getuid && info.uid !== process.getuid())) {
      throw new Error("Managed environment state must be private and owned by this account.");
    }
  }
  return directory;
}
export function readEnvironment(directory: string): Environment | undefined {
  const file = join(directory, "environment.json");
  if (!existsSync(file)) return undefined;
  const info = lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077)) throw new Error("Unsafe managed environment state.");
  return environmentSchema.parse(JSON.parse(readFileSync(file, "utf8")));
}
export function saveEnvironment(directory: string, value: Environment) {
  publishFile(join(directory, "environment.json"), JSON.stringify(environmentSchema.parse(value)) + "\n");
}

/** Never steal an ambiguous lock. A crashed writer needs explicit local recovery. */
export async function withEnvironmentLock<T>(directory: string, action: () => Promise<T>, waitMs = 600_000, signal?: AbortSignal): Promise<T> {
  const lock = join(directory, "lock");
  const deadline = Date.now() + waitMs;
  for (;;) {
    signal?.throwIfAborted();
    try { mkdirSync(lock, { mode: 0o700 }); break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (Date.now() >= deadline) throw new Error(`Environment is locked at ${lock}. After a crashed command, confirm its writer has exited before removing this directory.`);
      await delay(200, undefined, { signal });
    }
  }
  try { signal?.throwIfAborted(); writeFileSync(join(lock, "pid"), String(process.pid), { mode: 0o600 }); return await action(); }
  finally { rmSync(lock, { recursive: true }); }
}

/** Whether a managed environment is saved under this name. */
export function environmentExists(name: string, home = homedir()) {
  return environmentName.safeParse(name).success && existsSync(join(home, ".convoy", "environments", name, "environment.json"));
}

/** Parse errors can quote the file, which holds keys. */
function parseLocalEnvironment(file: string): LocalEnvironment {
  try { return localEnvironmentSchema.parse(JSON.parse(readFileSync(file, "utf8"))); }
  catch { throw new Error(`Cannot read the environment record at ${file}. Repair it, or delete it and enroll again.`); }
}

/** The Local target's mode record, `~/.convoy/environment.json`; owner-only, never a symlink. */
export function readLocalEnvironment(home = homedir()): LocalEnvironment | undefined {
  const file = join(home, ".convoy", "environment.json");
  // Windows: checked first, so a denied lookup or a dangling link refuses instead of reading as "not enrolled".
  if (process.platform === "win32") {
    verifyPrivateRecord(file, home);
    if (!lstatSync(file, { throwIfNoEntry: false })) return undefined;
  } else if (!existsSync(file)) return undefined;
  // Windows reports no mode bits; its rules are the service state's. Spec: docs/specs/cli-windows.md#private-records
  if (process.platform !== "win32") {
    const info = lstatSync(file);
    if (!info.isFile() || (info.mode & 0o077) || (process.getuid && info.uid !== process.getuid())) throw new Error(`Unsafe environment record at ${file}. Make it a private file owned by this account.`);
    return parseLocalEnvironment(file);
  }
  const record = parseLocalEnvironment(file);
  // Windows never writes one; a copied record must not make a shared service look enrolled.
  if (record.mode === "isolated") throw new Error(`${windowsUnsupported("An isolated machine record")} Delete ${file}, then enroll again.`);
  return record;
}
/** `~/.convoy`, made private when missing; on Windows checked before a record is written in it. */
function recordDirectory(home: string): string {
  const directory = join(home, ".convoy");
  // recursive: a concurrent first start may create it in between.
  if (!existsSync(directory)) mkdirSync(directory, { mode: 0o700, recursive: true });
  if (process.platform === "win32") verifyPrivateRecord(join(directory, "environment.json"), home);
  return directory;
}

/** Another live process's claim from `claimLocalEnvironment`; a dead holder's claim is stale. */
function liveClaim(file: string) {
  let pid: number;
  try { pid = Number(readFileSync(file, "utf8")); } catch { return undefined; }
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return undefined;
  try { process.kill(pid, 0); return pid; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM" ? pid : undefined; }
}
const claimError = (pid: number) => new Error(`Another convoy command (PID ${pid}) is installing isolated mode. Wait for it to finish, then retry.`);

/**
 * Holds the mode choice across the isolated install, sudo prompt included, so no other command saves a mode meanwhile.
 * The claim is linked into place whole. ponytail: a crashed holder's reused PID blocks until that process exits, and two
 * contenders taking over one stale claim can both win; the service's lease takeover is the upgrade if that matters.
 */
export function claimLocalEnvironment(home: string) {
  const directory = recordDirectory(home), file = join(directory, "environment.claim"), temporary = `${file}.${process.pid}`;
  writeFileSync(temporary, String(process.pid), { mode: 0o600 });
  try {
    for (;;) {
      try { linkSync(temporary, file); break; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const pid = liveClaim(file);
        if (pid) throw claimError(pid);
        rmSync(file, { force: true });
      }
    }
  } finally { rmSync(temporary, { force: true }); }
  return () => rmSync(file, { force: true });
}

/** One change to the record, while no other command makes one or is choosing the mode. */
function changeLocalEnvironment<T>(home: string, change: (file: string) => T): T {
  const directory = recordDirectory(home), file = join(directory, "environment.json"), claim = join(directory, "environment.claim");
  return withRecordLock(file, () => {
    const holder = existsSync(claim) ? liveClaim(claim) : undefined;
    if (holder) throw claimError(holder);
    return change(file);
  });
}

/** Creates the record whole and never replaces one, since the mode is fixed; returns the record now saved. */
export function saveLocalEnvironment(home: string, value: LocalEnvironment): LocalEnvironment {
  return changeLocalEnvironment(home, file => {
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(localEnvironmentSchema.parse(value)) + "\n", { mode: 0o600, flag: "wx" });
    try { linkSync(temporary, file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    finally { discard(temporary); }
    return readLocalEnvironment(home)!;
  });
}

/** Rewrite one backend's enrollment, or drop it when `update` returns undefined, keeping the record's mode (`mode` on a machine without one). */
export function updateEnrollment(home: string, mode: EnvironmentMode, url: string, update: (current?: Enrollment) => Enrollment | undefined) {
  changeLocalEnvironment(home, file => {
    const current = readLocalEnvironment(home);
    const enrollments = current?.enrollments ?? [];
    const updated = update(enrollments.find(item => item.url === url));
    const others = enrollments.filter(item => item.url !== url);
    const next = !updated ? others : others.length < enrollments.length ? enrollments.map(item => item.url === url ? updated : item) : [...enrollments, updated];
    publishFile(file, JSON.stringify(localEnvironmentSchema.parse({ schema: 1, mode: current?.mode ?? mode, enrollments: next })) + "\n", 0o600, COMMAND_FILE_WAIT);
  });
}

/** The mode and mounts baked into a managed image; undefined outside one. */
export function readImageRecord(file = IMAGE_RECORD) {
  // Off Linux the path resolves elsewhere, such as C:\etc, which any account may create.
  return process.platform === "linux" && existsSync(file) ? imageRecordSchema.parse(JSON.parse(readFileSync(file, "utf8"))) : undefined;
}

const within = (path: string, root: string) => { const step = relative(root, path); return step !== ".." && !step.startsWith("../") && !isAbsolute(step); };
const CREDENTIALS = [".ssh", ".aws", ".docker", ".gnupg", ".config", ".kube"];
const IMAGE_PATHS = [...new Set([...Object.values(isolatedMounts), ...Object.values(sharedMounts)]),
  "/usr", "/etc", "/bin", "/sbin", "/lib", "/lib64", "/boot", "/root", "/proc", "/sys", "/dev", "/run", "/tmp", "/var"];

/** A folder that exists, is no symlink and sits under none; returns its real path. */
export function realFolder(folder: string) {
  const info = lstatSync(folder, { throwIfNoEntry: false });
  if (!info) throw new Error(`Mount folder ${folder} does not exist.`);
  if (info.isSymbolicLink()) throw new Error(`Mount folder ${folder} is a symlink. Mount ${realpathSync(folder)} instead.`);
  if (!info.isDirectory()) throw new Error(`Mount folder ${folder} is not a folder.`);
  return realpathSync(folder);
}

/** A project's profile key on a Desktop computer. Its registration in config.toml is the project's folder mapping. */
export function desktopProfileKey(url: string, environmentId: string, projectId: string): string {
  return "desktop-" + createHash("sha256").update(JSON.stringify([url, environmentId, projectId])).digest("hex").slice(0, 32);
}

export const isDesktopProfileKey = (key: string) => /^desktop-[0-9a-f]{32}$/.test(key);

/** The location chosen in Settings for new project folders. */
export function desktopLocation(home: string) {
  const file = join(home, ".convoy", "desktop-location");
  return existsSync(file) ? readFileSync(file, "utf8") : undefined;
}

/** The enrollment Desktop paused. One that is gone pauses nothing, so a later one on its server starts unpaused. */
export function pausedDesktop(home: string): Pick<Enrollment, "url" | "environmentId"> | null {
  const file = join(home, ".convoy", "desktop-paused");
  const paused = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as Pick<Enrollment, "url" | "environmentId"> | null : null;
  return paused && readLocalEnvironment(home)?.enrollments?.some(item => item.url === paused.url && item.environmentId === paused.environmentId) ? paused : null;
}

export function convoyFolder(home: string): string | undefined {
  const selected = desktopLocation(home);
  if (selected && selected !== join(home, "Documents", "Convoy")) {
    if (!isProjectFolder(selected, home)) throw new Error("Choose a new default location in Settings.");
    return selected;
  }
  let folder = home;
  for (const part of ["Documents", "Convoy"]) {
    folder = join(folder, part);
    if (!lstatSync(folder, { throwIfNoEntry: false })) mkdirSync(folder, { mode: 0o700 });
    if (!lstatSync(folder).isDirectory()) return undefined;
  }
  return folder;
}

/** An existing real folder this account can work in: no link, and not a folder that holds other projects. */
export function isProjectFolder(folder: string, home: string): boolean {
  try {
    if (!isAbsolute(folder) || realpathSync(folder) !== resolve(folder) || !lstatSync(folder).isDirectory() ||
        ["/", home, join(home, "Documents"), join(home, "Documents", "Convoy")].includes(resolve(folder))) return false;
    accessSync(folder, constants.R_OK | constants.W_OK | constants.X_OK);
    return true;
  } catch { return false; }
}

/** Which folder this is, wherever it moves on its disk: inode, birth time and disk. The birth time tells a reused inode apart. */
export function folderIdentity(folder: string): string {
  const { ino, birthtimeNs, dev } = statSync(folder, { bigint: true });
  return `${ino}:${birthtimeNs}:${dev}`;
}

/**
 * Whether `now` is the folder saved as `saved`. Its birth time may have moved back: macOS does that when an older
 * modification time is set, such as by `tar` or `rsync`. A new folder that reuses the inode is always younger, but
 * only on the same disk. The disk's number can change when it is mounted again, so alone it means nothing.
 */
export function isSameFolder(now: string, saved: string): boolean {
  const [[inode, born, disk], [savedInode, savedBorn, savedDisk]] = [now.split(":"), saved.split(":")];
  return inode === savedInode && (born === savedBorn || (disk === savedDisk && BigInt(born) < BigInt(savedBorn)));
}

export type FolderProblem = "missing" | "unusable" | "replaced";
/** Why a project's saved folder can't be used now; `identity` is what `folderIdentity` was when it was saved. */
export function folderProblem(folder: string, home: string, identity?: string): FolderProblem | undefined {
  try {
    if (!lstatSync(folder, { throwIfNoEntry: false })) return "missing";
    if (!isProjectFolder(folder, home)) return "unusable";
    return identity !== undefined && !isSameFolder(folderIdentity(folder), identity) ? "replaced" : undefined;
  } catch { return "unusable"; }
}

/**
 * A new project's folder under `~/Documents/Convoy`, named after the project, then numbered. Skips links, files, folders
 * with anything in them and `inUse` ones. Spec: docs/specs/cli-user-environments.md#managed-setup
 */
export function createManagedFolder(projectName: string, inUse: (folder: string) => boolean, home = homedir()): string {
  // Another member picks the name, so it becomes one plain folder name on every system.
  const plain = [...projectName.replace(/[\\/:*?"<>|\p{Cc}]/gu, "-")].slice(0, 60).join("");
  const name = plain.replace(/^[.\s]+|[.\s]+$/g, "") || "Project";
  try {
    const parent = convoyFolder(home);
    if (!parent) throw new Error("Documents/Convoy on this computer is a link or a file, so Convoy didn't use it. Replace it with a folder, then retry.");
    for (let number = 1; number <= 100; number++) {
      const folder = join(parent, number === 1 ? name : `${name}-${number}`);
      if (inUse(folder)) continue;
      const info = lstatSync(folder, { throwIfNoEntry: false });
      // An empty one is a setup that stopped before it registered.
      if (info && !(info.isDirectory() && readdirSync(folder).length === 0)) continue;
      if (!info) mkdirSync(folder, { mode: 0o700 });
      return folder;
    }
  } catch (error) {
    // macOS answers this until the user allows the Documents folder.
    if (!["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    throw new Error("Convoy can't use the Documents folder on this computer. On a Mac, allow it in System Settings → Privacy & Security → Files and Folders, then retry.");
  }
  throw new Error(`Documents/Convoy already has too many folders named ${name}. Move some away, then retry.`);
}

/** Host folders to bind-mount at the same path, checked before Docker sees them. Spec: docs/specs/cli-shared-environments.md#host-folder-mounts */
export function resolveMounts(folders: string[], home = homedir(), real = realFolder): string[] {
  const sockets = ["/var/run/docker.sock", "/run/docker.sock", process.env.DOCKER_HOST?.match(/^unix:\/\/(\/.+)$/)?.[1]].filter(Boolean) as string[];
  const result: string[] = [];
  for (const entry of folders.map(folder => folder.trim()).filter(Boolean)) {
    const folder = resolve(entry.replace(/^~(?=$|\/)/, home));
    if (folder.includes(",")) throw new Error(`Mount folder ${folder} has a comma, which Docker cannot mount.`);
    if (within(home, folder)) throw new Error(`Mount folder ${folder} is your home folder or holds it. Mount a folder inside it, such as ~/code.`);
    if (CREDENTIALS.some(name => within(folder, join(home, name)))) throw new Error(`Mount folder ${folder} holds credentials. Mount your code folders only.`);
    if (sockets.some(socket => within(socket, folder))) throw new Error(`Mount folder ${folder} holds the Docker socket.`);
    const used = IMAGE_PATHS.find(path => within(folder, path) || within(path, folder));
    if (used) throw new Error(`Mount folder ${folder} overlaps ${used}, which the container uses.`);
    const actual = real(folder);
    if (actual !== folder) throw new Error(`Mount folder ${folder} sits under a symlink. Mount ${actual} instead.`);
    const parent = result.find(other => within(folder, other) || within(other, folder));
    if (parent) throw new Error(`Mount folders ${parent} and ${folder} overlap. Keep only the outer one.`);
    result.push(folder);
  }
  return result;
}
