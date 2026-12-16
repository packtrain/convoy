import { existsSync, realpathSync, type BigIntStats, type Stats } from "node:fs";
import { lstat, mkdtemp, readdir, realpath, rename, rm, rmdir } from "node:fs/promises";
import { execFile } from "node:child_process";
import { tmpdir, userInfo } from "node:os";
import { promisify } from "node:util";
import path from "node:path";
import { runPowerShell } from "../agent/sdk/runtime/process-group.js";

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

/** A security descriptor as Windows reports it: full SIDs and every DACL entry with its AceFlags; `dacl` null when there is none. */
export type WindowsSecurity = { owner: string | null; dacl: Array<{ type: string; sid: string | null; flags: number }> | null };

// SYSTEM and Administrators. Spec: docs/specs/cli-windows.md#private-settings
const TRUSTED_WINDOWS = new Set(["S-1-5-18", "S-1-5-32-544"]);
// CREATOR OWNER and OWNER RIGHTS stand for the owner, which is checked first.
const OWNER_PLACEHOLDERS = new Set(["S-1-3-0", "S-1-3-4"]);
const OBJECT_INHERIT = 1;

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
    if (!trustedOwner(ace.sid, user) && !OWNER_PLACEHOLDERS.has(ace.sid)) return `grants access to ${ace.sid}`;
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
    if ($null -ne $sd.DiscretionaryAcl) { $dacl = @($sd.DiscretionaryAcl | ForEach-Object { @{ type = [string]$_.AceType; flags = [int]$_.AceFlags; sid = $(if ($_.SecurityIdentifier) { $_.SecurityIdentifier.Value } else { $null }) } }) }
    [void]$rows.Add(@{ owner = $(if ($sd.Owner) { $sd.Owner.Value } else { $null }); dacl = $dacl })
  } catch { [void]$rows.Add($null) }
}
ConvertTo-Json -Compress -Depth 5 -InputObject @{ user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; paths = @($rows) }`;

/** The account's SID and each path's descriptor (null when unreadable), from one PowerShell call. */
export async function readWindowsSecurity(paths: string[]): Promise<{ user: string; paths: Array<WindowsSecurity | null> }> {
  try {
    const result = JSON.parse(await runPowerShell(READ_SECURITY, Buffer.from(JSON.stringify(paths)).toString("base64"))) as { user?: unknown; paths?: unknown };
    if (typeof result.user !== "string" || !Array.isArray(result.paths) || result.paths.length !== paths.length) throw new Error("unexpected output");
    return result as { user: string; paths: Array<WindowsSecurity | null> };
  } catch (error) {
    throw new Error("Windows PowerShell could not read the temp folder's access rules. Convoy needs Windows PowerShell 5.1 in Full Language mode to check them", { cause: error });
  }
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
