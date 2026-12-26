import { closeSync, existsSync, fsyncSync, openSync, realpathSync, renameSync, rmSync, writeFileSync, type BigIntStats, type Stats } from "node:fs";
import { lstat, mkdtemp, readdir, realpath, rename, rm, rmdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { tmpdir, userInfo } from "node:os";
import { promisify } from "node:util";
import path from "node:path";
import { runPowerShell, runPowerShellSync } from "../agent/sdk/runtime/process-group.js";

/** The on-disk spelling Git prints: links and case resolved through the deepest existing ancestor. Spec: docs/specs/cli-windows.md#worktrees */
export function canonicalPath(target: string): string {
  const missing: string[] = [];
  let existing = target;
  while (!existsSync(existing) && path.dirname(existing) !== existing) { missing.unshift(path.basename(existing)); existing = path.dirname(existing); }
  try {
    return path.join(realpathSync.native(existing), ...missing);
  } catch {
    return target; // A drive root that is offline or gone.
  }
}

const HELD_ERRORS = new Set(["EPERM", "EACCES", "EBUSY"]);
/** `longestWait` for a file the running service never writes: 5.1 s in all. Spec: docs/specs/cli-windows.md#private-records */
export const COMMAND_FILE_WAIT = 2560;
/**
 * Renames a finished temp file over a settings file. Windows refuses while another program, such as a virus
 * scanner, holds either one, so it tries for 1.3 s; longer would block the service past its clients' deadlines.
 */
export function replaceFile(from: string, to: string, longestWait = 640): void {
  for (let wait = 10; ; wait *= 2) {
    try { return renameSync(from, to); } catch (error) {
      if (process.platform !== "win32" || wait > longestWait || !HELD_ERRORS.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
  }
}

/** Deletes a temp file. A program that holds it keeps it, which must never hide why the write failed. */
export function discard(file: string): void {
  try { rmSync(file, { force: true }); } catch { /* left behind, as private as the file it was for */ }
}
/** Writes a settings file whole: readers see the old content or the new, and a failure keeps the old. */
export function publishFile(file: string, content: string, mode = 0o600, longestWait?: number): void {
  const temporary = `${file}.${randomUUID()}.tmp`, fd = openSync(temporary, "wx", mode);
  try {
    try { writeFileSync(fd, content); fsyncSync(fd); } finally { closeSync(fd); }
    replaceFile(temporary, file, longestWait);
  } catch (error) { discard(temporary); throw error; }
}

/** A security descriptor as Windows reports it: full SIDs and every DACL entry with its AceFlags and AccessMask; `dacl` null when there is none. */
export type WindowsSecurity = { owner: string | null; dacl: Array<{ type: string; sid: string | null; flags: number; mask?: number }> | null };

// SYSTEM and Administrators. Spec: docs/specs/cli-windows.md#private-settings
/** Built-in groups a folder is often shared with, by the names Windows shows for them. */
const GROUP_NAMES: Record<string, string> = { "S-1-1-0": "Everyone", "S-1-5-11": "Authenticated Users", "S-1-5-32-545": "Users" };
const accountName = (sid: string) => GROUP_NAMES[sid] ? `${GROUP_NAMES[sid]} (${sid})` : sid;
const TRUSTED_WINDOWS = new Set(["S-1-5-18", "S-1-5-32-544"]);
// CREATOR OWNER and OWNER RIGHTS stand for the owner, which is checked first.
const OWNER_PLACEHOLDERS = new Set(["S-1-3-0", "S-1-3-4"]);
const OBJECT_INHERIT = 1;
const INHERIT_ONLY = 8;
// TrustedInstaller owns C:\.
const TRUSTED_INSTALLER = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
// DELETE, WRITE_DAC, WRITE_OWNER, GENERIC_ALL, MAXIMUM_ALLOWED, and FILE_DELETE_CHILD: rename, replace or re-permission it or a child.
const SWAP_RIGHTS = 0x10000 | 0x40000 | 0x80000 | 0x10000000 | 0x2000000 | 0x40;
// FILE_ADD_FILE, FILE_ADD_SUBDIRECTORY, GENERIC_WRITE: put a new name in it.
const CREATE_RIGHTS = 0x2 | 0x4 | 0x40000000;

const trustedOwner = (sid: string | null, user: string) => sid === user || TRUSTED_WINDOWS.has(sid ?? "");

/**
 * Why `security` lets an account other than `user`, SYSTEM or Administrators own or open the object, or what is
 * created in it; undefined when nothing does. Every entry counts, inherit-only ones too. With `holdsFiles`, the
 * folder must also pass a rule to new files: without one Windows gives them the account's default rules.
 */
export function windowsAccessProblem(security: WindowsSecurity, user: string, holdsFiles = false): string | undefined {
  if (!trustedOwner(security.owner, user)) return "is owned by another account";
  if (!security.dacl) return "has no access rules, so anyone can open it";
  if (holdsFiles && !security.dacl.some((ace) => ace.flags & OBJECT_INHERIT)) {
    return "passes no access rules to the files in it, so Windows would give them your account's default rules";
  }
  for (const ace of security.dacl) {
    if (ace.type === "AccessDenied") continue;
    if (ace.type !== "AccessAllowed" || !ace.sid) return `has an access rule Convoy can't check (${ace.type})`;
    if (!trustedOwner(ace.sid, user) && !OWNER_PLACEHOLDERS.has(ace.sid)) return `grants access to ${accountName(ace.sid)}`;
  }
  return undefined;
}

/**
 * Why `security` lets another account rename, replace or re-permission a folder above private state, or with
 * `creates`, also put a new name in it; undefined when nothing does. Reading and traversing stay allowed. Spec: docs/specs/cli-windows.md#service-state
 */
export function windowsWriteProblem(security: WindowsSecurity, user: string, creates = false): string | undefined {
  if (!trustedOwner(security.owner, user) && security.owner !== TRUSTED_INSTALLER) return "is owned by another account";
  if (!security.dacl) return "has no access rules, so anyone can change it";
  const unsafe = SWAP_RIGHTS | (creates ? CREATE_RIGHTS : 0);
  for (const ace of security.dacl) {
    if (ace.type === "AccessDenied" || ace.flags & INHERIT_ONLY) continue;
    if (ace.type !== "AccessAllowed" || !ace.sid || ace.mask === undefined) return `has an access rule Convoy can't check (${ace.type})`;
    if (!trustedOwner(ace.sid, user) && ace.sid !== TRUSTED_INSTALLER && !OWNER_PLACEHOLDERS.has(ace.sid) && (ace.mask >>> 0) & unsafe) return `lets ${accountName(ace.sid)} change it`;
  }
  return undefined;
}

// Paths arrive on stdin as base64 UTF-8 JSON, so no name can change the script or lose characters to the console code page.
const READ_SECURITY = String.raw`
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
# 5.1's ConvertFrom-Json emits a whole array as one object: assigned, not wrapped in @(), foreach walks it.
$paths = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())) | ConvertFrom-Json
$rows = New-Object System.Collections.ArrayList
foreach ($p in $paths) {
  try {
    $sd = New-Object System.Security.AccessControl.RawSecurityDescriptor ((Get-Acl -LiteralPath $p).Sddl)
    $dacl = $null
    if ($null -ne $sd.DiscretionaryAcl) { $dacl = @($sd.DiscretionaryAcl | ForEach-Object { @{ type = [string]$_.AceType; flags = [int]$_.AceFlags; mask = [int]$_.AccessMask; sid = $(if ($_.SecurityIdentifier) { $_.SecurityIdentifier.Value } else { $null }) } }) }
    [void]$rows.Add(@{ owner = $(if ($sd.Owner) { $sd.Owner.Value } else { $null }); dacl = $dacl })
  } catch { [void]$rows.Add($null) }
}
ConvertTo-Json -Compress -Depth 5 -InputObject @{ user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; paths = @($rows) }`;

const parseSecurity = (output: string, count: number) => {
  const result = JSON.parse(output) as { user?: unknown; paths?: unknown };
  if (typeof result.user !== "string" || !Array.isArray(result.paths) || result.paths.length !== count) throw new Error("unexpected output");
  return result as { user: string; paths: Array<WindowsSecurity | null> };
};
const securityInput = (paths: string[]) => Buffer.from(JSON.stringify(paths)).toString("base64");

/** The account's SID and each path's descriptor (null when unreadable), from one PowerShell call. */
export async function readWindowsSecurity(paths: string[]): Promise<{ user: string; paths: Array<WindowsSecurity | null> }> {
  try {
    return parseSecurity(await runPowerShell(READ_SECURITY, securityInput(paths)), paths.length);
  } catch (error) {
    throw new Error("Windows PowerShell could not read the temp folder's access rules. Convoy needs Windows PowerShell 5.1 in Full Language mode to check them", { cause: error });
  }
}

/** `readWindowsSecurity` for synchronous callers; throws with `what` named. */
export function readWindowsSecuritySync(paths: string[], what: string): { user: string; paths: Array<WindowsSecurity | null> } {
  try {
    return parseSecurity(runPowerShellSync(READ_SECURITY, securityInput(paths)), paths.length);
  } catch (error) {
    throw new Error(`Windows PowerShell could not read the access rules of ${what}. Convoy needs Windows PowerShell 5.1 in Full Language mode to check them`, { cause: error });
  }
}

// Opens the pipe named on stdin with the right to change its rules (.NET derives the direction from ReadData), then
// replaces them, protected from inheritance: Everyone and Anonymous could otherwise open it to read.
const RESTRICT_PIPE = String.raw`
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
$name = [Console]::In.ReadToEnd()
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$open = [System.IO.Pipes.NamedPipeClientStream].GetConstructor([type[]]@([string], [string], [System.IO.Pipes.PipeAccessRights], [System.IO.Pipes.PipeOptions], [System.Security.Principal.TokenImpersonationLevel], [System.IO.HandleInheritability]))
$client = $open.Invoke(@('.', $name, [System.IO.Pipes.PipeAccessRights]'ReadData, ReadPermissions, ChangePermissions', [System.IO.Pipes.PipeOptions]::None, [System.Security.Principal.TokenImpersonationLevel]::None, [System.IO.HandleInheritability]::None))
try {
  $client.Connect(10000)
  $rules = $client.GetAccessControl()
  $rules.SetSecurityDescriptorSddlForm("D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GA;;;$user)", 'Access')
  $client.SetAccessControl($rules)
} finally { $client.Dispose() }`;

/**
 * Windows: gives the named pipe `\\.\pipe\<name>` only this account, SYSTEM and Administrators, so no other account
 * can open it at all. Its one connection is the caller's own server's to drop. Spec: docs/specs/cli-windows.md#service-control
 */
export async function restrictWindowsPipe(name: string): Promise<void> {
  try { await runPowerShell(RESTRICT_PIPE, name); }
  catch (error) { throw new Error("Windows PowerShell could not restrict the service pipe. Convoy needs Windows PowerShell 5.1 in Full Language mode", { cause: error }); }
}

/** Why `ls -lde`'s output shows an ACL allow entry for anyone but `user`; macOS mode bits don't reflect ACLs. */
export function darwinAclProblem(ls: string, user: string): string | undefined {
  for (const [, principal, kind] of ls.matchAll(/^\s*\d+: (\S+) (?:inherited )?(allow|deny) /gm)) {
    if (kind === "allow" && principal !== `user:${user}`) return `has an access rule for another account (${principal})`;
  }
  return undefined;
}

const execFileAsync = promisify(execFile);

// A sticky folder (/tmp) stops others from renaming or removing what this account creates in it.
const posixBaseUnsafe = (info: Stats) => (info.uid !== 0 && info.uid !== process.getuid?.()) || Boolean(info.mode & 0o022 && !(info.mode & 0o1000));

const unsafe = (dir: string, problem: string) => new Error(`${dir} ${problem}. Set ${process.platform === "win32" ? "TMP and TEMP" : "TMPDIR"} to a folder only your account can open`);

/**
 * A new folder in the temp folder that only this account (and on Windows SYSTEM and Administrators) can open.
 * The temp folder and the new one are checked on every call; on failure the new one is removed. Spec: docs/specs/cli-windows.md#private-settings
 */
export async function makePrivateTempDir(prefix: string): Promise<string> {
  // The final path, links and 8.3 short names resolved, so the check reads the folder written to.
  const base = await realpath(tmpdir());
  const baseInfo = await lstat(base);
  if (!baseInfo.isDirectory()) throw unsafe(base, "is not a folder");
  if (process.platform !== "win32" && posixBaseUnsafe(baseInfo)) throw unsafe(base, "is writable by other accounts");
  const dir = await mkdtemp(path.join(base, prefix));
  try {
    const info = await lstat(dir);
    if (!info.isDirectory()) throw unsafe(dir, "is not a folder");
    if (process.platform !== "win32") {
      // On Linux the mode bits include a POSIX ACL's mask, so 0o077 catches extended entries; macOS ACLs are read below.
      if (info.uid !== process.getuid?.() || info.mode & 0o077) throw unsafe(dir, "is not private");
      if (process.platform === "darwin") {
        for (const target of [base, dir]) {
          const problem = darwinAclProblem((await execFileAsync("/bin/ls", ["-lde", target])).stdout, userInfo().username);
          if (problem) throw unsafe(target, problem);
        }
      }
      return dir;
    }
    // Both: the base's rules decide what can reach the folder, the folder's own rules what it grants.
    const { user, paths: [baseSecurity, dirSecurity] } = await readWindowsSecurity([base, dir]);
    for (const [target, security, holdsFiles] of [[base, baseSecurity, false], [dir, dirSecurity, true]] as const) {
      if (!security) throw new Error(`Windows PowerShell could not read the access rules of ${target}`);
      const problem = windowsAccessProblem(security, user, holdsFiles);
      if (problem) throw unsafe(target, problem);
    }
    return dir;
  } catch (error) {
    // Only while empty: in a shared base another account may have put something else at this name.
    await rmdir(dir).catch(() => {});
    throw error;
  }
}

/**
 * Removes temp folders whose names `stale` accepts and that hold only `files`: real folders this account (or on
 * Windows SYSTEM or Administrators) owns. Never follows a link, keeps a folder holding anything else, and removes
 * nothing from a temp folder `makePrivateTempDir` would refuse.
 */
export async function removeStaleTempDirs(stale: (name: string) => boolean, files: string[]): Promise<void> {
  const base = await realpath(tmpdir());
  if (process.platform !== "win32" && posixBaseUnsafe(await lstat(base))) return;
  const candidates: Array<{ dir: string; info: BigIntStats }> = [];
  for (const name of await readdir(base)) {
    if (!stale(name)) continue;
    const dir = path.join(base, name);
    const info = await lstat(dir, { bigint: true }).catch(() => undefined);
    if (info?.isDirectory() && (process.platform === "win32" || info.uid === BigInt(process.getuid?.() ?? -1))) candidates.push({ dir, info });
  }
  if (candidates.length === 0) return;
  let owned = candidates;
  if (process.platform === "win32") {
    const { user, paths: [baseSecurity, ...paths] } = await readWindowsSecurity([base, ...candidates.map(({ dir }) => dir)]);
    if (!baseSecurity || windowsAccessProblem(baseSecurity, user)) return;
    owned = candidates.filter((_, index) => paths[index] && trustedOwner(paths[index].owner, user));
  }
  await Promise.all(owned.map(({ dir, info }) => removeClaimed(base, dir, info, files)));
}

/**
 * Moves `dir` into a new private folder, then empties and removes it there if it is still the folder `info`
 * describes and holds only `files`. Another sweep or account may free the name and put a link there meanwhile,
 * but nothing can swap what sits in the private folder.
 */
async function removeClaimed(base: string, dir: string, info: BigIntStats, files: string[]): Promise<void> {
  // A folder holding anything else is not one Convoy made: left whole, unmoved.
  const listed = await readdir(dir).catch(() => undefined);
  if (!listed || listed.some((name) => !files.includes(name))) return;
  const staging = await mkdtemp(path.join(base, ".convoy-sweep-")).catch(() => undefined);
  if (!staging) return;
  const claimed = path.join(staging, "dir");
  try {
    await rename(dir, claimed);
  } catch {
    await rmdir(staging).catch(() => {});
    return;
  }
  const now = await lstat(claimed, { bigint: true }).catch(() => undefined);
  const entries = now?.isDirectory() && now.dev === info.dev && now.ino === info.ino ? await readdir(claimed).catch(() => undefined) : undefined;
  let removable = Boolean(entries?.every((name) => files.includes(name)));
  for (const name of removable ? entries! : []) if (!(await lstat(path.join(claimed, name)).catch(() => undefined))?.isFile()) removable = false;
  if (removable) {
    for (const name of entries!) await rm(path.join(claimed, name), { force: true });
    await rmdir(claimed).catch(() => {});
  } else {
    // Not the folder that was checked, or no longer only its files: put back; left in the private folder if the name is taken.
    await rename(claimed, dir).catch(() => {});
  }
  await rmdir(staging).catch(() => {});
}

/** Windows: a bare command name resolves on PATH only, never in the working directory, for this process and its children. Spec: docs/specs/cli-windows.md#scripts */
export function ignoreWorkingDirectoryInCommandSearch(): void {
  // Read by NeedCurrentDirectoryForExePathW, which libuv and cmd.exe consult; otherwise a checkout's git.exe runs first.
  if (process.platform === "win32") process.env.NoDefaultCurrentDirectoryInExePath = "1";
}
