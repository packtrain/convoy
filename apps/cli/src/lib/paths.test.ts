import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
/** Runs `before` once when the sweep first reads `dir`, so a test can swap it as another sweep or account could. */
const readdirHook = vi.hoisted(() => ({ dir: undefined as string | undefined, before: undefined as (() => void) | undefined }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const readdir = (async (target: string, ...rest: unknown[]) => {
    if (readdirHook.before && target === readdirHook.dir) {
      const before = readdirHook.before;
      readdirHook.before = undefined;
      before();
    }
    return (actual.readdir as (...args: unknown[]) => Promise<unknown>)(target, ...rest);
  }) as typeof actual.readdir;
  return { ...actual, default: { ...actual, readdir }, readdir };
});

/** Fails the next `failures` renames with `code`, as Windows does while another program holds the target. */
const renameHook = vi.hoisted(() => ({ failures: 0, code: "EPERM", calls: 0, held: false }));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const renameSync: typeof actual.renameSync = (from, to) => {
    renameHook.calls++;
    if (renameHook.failures-- > 0) throw Object.assign(new Error(`${renameHook.code}: rename`), { code: renameHook.code });
    actual.renameSync(from, to);
  };
  const rmSync: typeof actual.rmSync = (...args) => {
    if (renameHook.held) throw Object.assign(new Error("EBUSY: unlink"), { code: "EBUSY" });
    actual.rmSync(...args);
  };
  return { ...actual, default: { ...actual, renameSync, rmSync }, renameSync, rmSync };
});

import { stubPlatform } from "../__tests__/test-helpers.js";
import { COMMAND_FILE_WAIT, darwinAclProblem, makePrivateTempDir, publishFile, readWindowsSecurity, removeStaleTempDirs, replaceFile, windowsAccessProblem, windowsWriteProblem, type WindowsSecurity } from "./paths.js";

const USER = "S-1-5-21-1-2-3-1002";
const OTHER = "S-1-5-21-1-2-3-1003";
// Windows reads access rules through PowerShell, about 1 s idle and more under a parallel suite.
const ACL_TIMEOUT = 30_000;
// Object and container inherit (OI)(CI), as %LOCALAPPDATA%\Temp's rules carry them.
const INHERIT = 3;
const allow = (sid: string | null, type = "AccessAllowed", flags = INHERIT) => ({ type, sid, flags });
// %LOCALAPPDATA%\Temp as the VM reports it (OS-2984).
const TEMP: WindowsSecurity = { owner: USER, dacl: [allow("S-1-5-18"), allow("S-1-5-32-544"), allow(USER)] };
const withRule = (rule: { type: string; sid: string | null; flags: number }): WindowsSecurity => ({ ...TEMP, dacl: [...TEMP.dacl!, rule] });

describe("windowsAccessProblem", () => {
  it("accepts a folder only this account, SYSTEM and Administrators can open", () => {
    expect(windowsAccessProblem(TEMP, USER)).toBeUndefined();
    expect(windowsAccessProblem({ owner: "S-1-5-32-544", dacl: [...TEMP.dacl!, allow("S-1-1-0", "AccessDenied"), allow("S-1-3-0")] }, USER)).toBeUndefined();
    // The built-in Administrator is RID 500; SDDL would print it as LA, the full SID is just this account.
    const admin = "S-1-5-21-1-2-3-500";
    expect(windowsAccessProblem({ owner: admin, dacl: [allow(admin)] }, admin)).toBeUndefined();
  });

  it.each([
    ["another account owns it", { owner: OTHER, dacl: [allow(USER)] }, "is owned by another account"],
    ["it has no owner", { owner: null, dacl: [allow(USER)] }, "is owned by another account"],
    ["Everyone can read it", withRule(allow("S-1-1-0")), "grants access to Everyone (S-1-1-0)"],
    ["Users can list it", withRule(allow("S-1-5-32-545")), "grants access to Users (S-1-5-32-545)"],
    ["another account's rule only children inherit", withRule(allow(OTHER)), `grants access to ${OTHER}`],
    ["the DACL is null", { owner: USER, dacl: null }, "has no access rules"],
    // A conditional Everyone rule once read as safe behind a regex (CR1 #1).
    ["a conditional rule", withRule(allow("S-1-1-0", "AccessAllowedCallback")), "can't check (AccessAllowedCallback)"],
    ["an object rule", withRule(allow(null, "AccessAllowedObject")), "can't check (AccessAllowedObject)"],
  ])("refuses a folder when %s", (_, security, problem) => {
    expect(windowsAccessProblem(security as WindowsSecurity, USER)).toContain(problem);
  });

  // Files then get the account's default rules, which nothing checked (CR2 #2).
  it("refuses a folder for files when no rule passes on to them", () => {
    const foldersOnly = { owner: USER, dacl: [allow(USER, "AccessAllowed", 2), allow("S-1-5-18", "AccessAllowed", 0)] };
    expect(windowsAccessProblem(foldersOnly, USER)).toBeUndefined();
    expect(windowsAccessProblem(foldersOnly, USER, true)).toContain("passes no access rules to the files in it");
    expect(windowsAccessProblem(TEMP, USER, true)).toBeUndefined();
  });
});

describe("windowsWriteProblem", () => {
  const rule = (sid: string, mask: number, flags = 0) => ({ type: "AccessAllowed", sid, flags, mask });
  const FULL = 0x1F01FF, READ = 0x1200A9;
  // C:\, C:\Users and the profile as the VM reports them (OS-2986).
  const DRIVE: WindowsSecurity = { owner: "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464", dacl: [
    rule("S-1-5-11", 0x4), rule("S-1-5-11", 0xE0010000 | 0, 11), rule("S-1-5-18", FULL, 3), rule("S-1-5-32-544", FULL, 3), rule("S-1-5-32-545", READ, 3)] };
  const USERS: WindowsSecurity = { owner: "S-1-5-18", dacl: [rule("S-1-1-0", 0xA0000000 | 0, 11), rule("S-1-1-0", READ), rule("S-1-5-18", FULL, 3), rule("S-1-5-32-544", FULL, 3)] };
  const PROFILE: WindowsSecurity = { owner: "S-1-5-32-544", dacl: [rule("S-1-5-18", FULL, 3), rule("S-1-5-32-544", FULL, 3), rule(USER, FULL, 3), rule("S-1-15-3-65536-1", 0x100020)] };

  it("accepts the default drive, Users folder and profile: others may read and traverse, and create folders in C:\\", () => {
    expect(windowsWriteProblem(DRIVE, USER)).toBeUndefined();
    expect(windowsWriteProblem(USERS, USER)).toBeUndefined();
    expect(windowsWriteProblem(PROFILE, USER, true)).toBeUndefined();
  });

  it.each([
    ["another account owns it", { ...USERS, owner: OTHER }, false, "is owned by another account"],
    ["another account may delete it", { ...USERS, dacl: [...USERS.dacl!, rule(OTHER, 0x10000)] }, false, `lets ${OTHER} change it`],
    ["Users may delete what is in it", { ...USERS, dacl: [...USERS.dacl!, rule("S-1-5-32-545", 0x40)] }, false, "lets Users (S-1-5-32-545) change it"],
    ["Everyone may change its rules", { ...USERS, dacl: [...USERS.dacl!, rule("S-1-1-0", 0x40000)] }, false, "lets Everyone (S-1-1-0) change it"],
    ["Everyone has full control", { ...USERS, dacl: [...USERS.dacl!, rule("S-1-1-0", 0x10000000)] }, false, "lets Everyone (S-1-1-0) change it"],
    ["another account may create folders in the profile", { ...PROFILE, dacl: [...PROFILE.dacl!, rule(OTHER, 0x4)] }, true, `lets ${OTHER} change it`],
    ["the DACL is null", { owner: USER, dacl: null }, false, "has no access rules"],
    ["a rule carries no mask", { ...USERS, dacl: [{ type: "AccessAllowed", sid: OTHER, flags: 0 }] }, false, "can't check"],
    ["a conditional rule", { ...USERS, dacl: [{ ...rule("S-1-1-0", READ), type: "AccessAllowedCallback" }] }, false, "can't check (AccessAllowedCallback)"],
  ])("refuses a folder above service state when %s", (_, security, creates, problem) => {
    expect(windowsWriteProblem(security as WindowsSecurity, USER, creates)).toContain(problem);
  });

  it("counts creating folders only where asked, and skips rules only children inherit", () => {
    const creatable = { ...PROFILE, dacl: [...PROFILE.dacl!, rule(OTHER, 0x4)] };
    expect(windowsWriteProblem(creatable, USER)).toBeUndefined();
    expect(windowsWriteProblem({ ...USERS, dacl: [...USERS.dacl!, rule(OTHER, FULL, 11)] }, USER)).toBeUndefined();
  });
});

// Mode bits don't show a macOS ACL, which can grant another account access anyway (CR3 #2).
describe("darwinAclProblem", () => {
  const ls = (...acl: string[]) => ["drwx------  2 alice  staff  64 Dec 15 12:00 /tmp/x", ...acl].join("\n");
  it("accepts no ACL, deny entries and this account's own allow entries", () => {
    expect(darwinAclProblem(ls(), "alice")).toBeUndefined();
    expect(darwinAclProblem(ls(" 0: group:everyone deny delete", " 1: user:alice allow list,search,file_inherit,directory_inherit"), "alice")).toBeUndefined();
  });
  it.each([
    ["another user", " 0: user:bob allow list,search,file_inherit"],
    ["a group", " 0: group:staff inherited allow read"],
    ["an unresolved principal", " 0: ABCDEFAB-CDEF-ABCD-EFAB-CDEF0000000C allow read"],
  ])("refuses an allow entry for %s", (_, entry) => {
    expect(darwinAclProblem(ls(entry), "alice")).toContain("has an access rule for another account");
  });
});

/** A temp folder of the test's own, so nothing outside it is created, checked or removed. */
function ownTemp(dirs: string[], mode?: number): string {
  const dir = mkdtempSync(join(tmpdir(), "cv-paths-"));
  dirs.push(dir);
  if (mode !== undefined) chmodSync(dir, mode);
  for (const name of ["TMPDIR", "TMP", "TEMP"]) vi.stubEnv(name, dir);
  return dir;
}

describe.skipIf(process.platform === "win32")("private temp folders on POSIX", () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("creates a folder only this account can open, under the real temp folder", async () => {
    const dir = await makePrivateTempDir("convoy-test-");
    dirs.push(dir);
    expect(basename(dir)).toMatch(/^convoy-test-/);
    expect(dirname(dir)).toBe(realpathSync(tmpdir()));
    expect(lstatSync(dir).mode & 0o777).toBe(0o700);
  });

  it("accepts a sticky shared temp folder and refuses a writable one", async () => {
    const sticky = ownTemp(dirs, 0o1777);
    expect(dirname(await makePrivateTempDir("convoy-test-"))).toBe(realpathSync(sticky));
    const open = ownTemp(dirs, 0o777);
    await expect(makePrivateTempDir("convoy-test-")).rejects.toThrow(`${realpathSync(open)} is writable by other accounts. Set TMPDIR`);
    expect(readdirSync(open)).toEqual([]);
  });

  it("follows a linked temp folder to the folder it names and checks that", async () => {
    const target = ownTemp(dirs, 0o777);
    const link = join(ownTemp(dirs), "tmp");
    symlinkSync(target, link);
    vi.stubEnv("TMPDIR", link);
    await expect(makePrivateTempDir("convoy-test-")).rejects.toThrow("is writable by other accounts");
  });
});

describe("removeStaleTempDirs", () => {
  const dirs: string[] = [];
  let base: string;
  beforeEach(() => { base = ownTemp(dirs); });
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const folder = (name: string, files: string[] = []) => {
    const dir = join(base, name);
    mkdirSync(dir);
    for (const file of files) writeFileSync(join(dir, file), "x");
    return dir;
  };

  it("removes matching folders holding only the given files, never a link, its target, another name or other files", async () => {
    const stale = folder("convoy-sweep-stale", ["settings.json", "mcp.json"]);
    const empty = folder("convoy-sweep-empty");
    const backup = folder("convoy-sweep-backup", ["settings.json", "notes.txt"]);
    const other = folder("convoy-keep-other", ["settings.json"]);
    const target = folder("convoy-keep-target", ["settings.json"]);
    const link = join(base, "convoy-sweep-link");
    symlinkSync(target, link, "junction");
    const outside = mkdtempSync(join(dirname(base), "convoy-sweep-outside-"));
    dirs.push(outside);
    await removeStaleTempDirs((name) => name.startsWith("convoy-sweep-"), ["settings.json", "mcp.json"]);
    expect([stale, empty].map(existsSync)).toEqual([false, false]);
    expect(readdirSync(backup).sort()).toEqual(["notes.txt", "settings.json"]);
    expect(readdirSync(other)).toEqual(["settings.json"]);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readdirSync(target)).toEqual(["settings.json"]);
    expect(existsSync(outside)).toBe(true);
  }, ACL_TIMEOUT);

  // A second sweep removed the folder, and a link took the freed name before this sweep reached it (CR3 #1).
  it("removes nothing through a link put in a checked folder's place", async () => {
    const stale = folder("convoy-sweep-stale", ["settings.json"]);
    const outside = mkdtempSync(join(dirname(base), "convoy-sweep-outside-"));
    dirs.push(outside);
    writeFileSync(join(outside, "settings.json"), "someone's");
    readdirHook.dir = stale;
    readdirHook.before = () => {
      renameSync(stale, join(base, "removed-by-another-sweep"));
      symlinkSync(outside, stale, "junction");
    };
    await removeStaleTempDirs((name) => name === "convoy-sweep-stale", ["settings.json"]);
    expect(readdirSync(outside)).toEqual(["settings.json"]);
    expect(lstatSync(stale).isSymbolicLink()).toBe(true);
    expect(readdirSync(base).sort()).toEqual(["convoy-sweep-stale", "removed-by-another-sweep"]);
  }, ACL_TIMEOUT);

  // Another account could swap a folder for a link between the checks and the removal (CR2 #1).
  it("removes nothing from a temp folder other accounts can write to", async () => {
    const stale = folder("convoy-sweep-stale", ["settings.json"]);
    if (process.platform === "win32") execFileSync("icacls.exe", [base, "/grant", "*S-1-5-32-545:(OI)(CI)(M)"], { stdio: "ignore" });
    else chmodSync(base, 0o777);
    await removeStaleTempDirs((name) => name.startsWith("convoy-sweep-"), ["settings.json"]);
    expect(readdirSync(stale)).toEqual(["settings.json"]);
  }, ACL_TIMEOUT);
});

describe.runIf(process.platform === "darwin")("private temp folders on macOS", () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  it("refuses a temp folder whose ACL lets everyone read what is created in it, mode bits private", async () => {
    const shared = ownTemp(dirs, 0o700);
    execFileSync("/bin/chmod", ["+a", "everyone allow list,search,read,file_inherit,directory_inherit", shared]);
    await expect(makePrivateTempDir("convoy-test-")).rejects.toThrow("has an access rule for another account");
    expect(readdirSync(shared)).toEqual([]);
  });
});

describe.runIf(process.platform === "win32")("private temp folders on Windows", () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const icacls = (...args: string[]) => execFileSync("icacls.exe", args, { stdio: "ignore" });

  it("creates a folder whose files are as private as it is, after checking it and the temp folder", async () => {
    const dir = await makePrivateTempDir("convoy-test-");
    dirs.push(dir);
    expect(dirname(dir).toLowerCase()).toBe(realpathSync.native(tmpdir()).toLowerCase());
    writeFileSync(join(dir, "settings.json"), "x", { flag: "wx" });
    const { user, paths: [file] } = await readWindowsSecurity([join(dir, "settings.json")]);
    expect(file && windowsAccessProblem(file, user)).toBeUndefined();
  }, ACL_TIMEOUT);

  // Rules that reach subfolders only, or children only, leave the folder's files the account's defaults (CR2 #2).
  it.each([["subfolders only", "(CI)(F)"], ["direct children only", "(OI)(CI)(NP)(F)"]])("refuses a temp folder whose rules reach %s", async (_, rights) => {
    const shared = ownTemp(dirs);
    icacls(shared, "/inheritance:r", "/grant:r", `${process.env.USERNAME}:${rights}`, `*S-1-5-18:${rights}`);
    await expect(makePrivateTempDir("convoy-test-")).rejects.toThrow("passes no access rules to the files in it");
    expect(readdirSync(shared)).toEqual([]);
  }, ACL_TIMEOUT);

  // Paths once went into the script between ASCII quotes (CR1 #3).
  it("reads a temp folder whose name holds quotes, a typographic apostrophe and a statement", async () => {
    const parent = ownTemp(dirs);
    const odd = join(parent, "O’Connor's ü'; exit 0; '");
    mkdirSync(odd);
    for (const name of ["TMP", "TEMP"]) vi.stubEnv(name, odd);
    expect(dirname(await makePrivateTempDir("convoy-test-"))).toBe(odd);
  }, ACL_TIMEOUT);

  it("refuses a temp folder that lets Users read what Convoy creates in it, and leaves nothing there", async () => {
    const shared = ownTemp(dirs);
    icacls(shared, "/grant", "*S-1-5-32-545:(OI)(CI)(RX)");
    await expect(makePrivateTempDir("convoy-test-")).rejects.toThrow("grants access to Users (S-1-5-32-545). Set TMP and TEMP");
    expect(readdirSync(shared)).toEqual([]);
  }, ACL_TIMEOUT);

  it("refuses a temp folder with another account's rule that only children inherit", async () => {
    const shared = ownTemp(dirs);
    icacls(shared, "/grant", "*S-1-1-0:(OI)(CI)(IO)(R)");
    await expect(makePrivateTempDir("convoy-test-")).rejects.toThrow("grants access to Everyone (S-1-1-0)");
  }, ACL_TIMEOUT);

  it("refuses, creating nothing it keeps, when PowerShell can't run (CR1 #10)", async () => {
    const shared = ownTemp(dirs);
    vi.stubEnv("SystemRoot", join(shared, "missing"));
    await expect(makePrivateTempDir("convoy-test-")).rejects.toThrow("Windows PowerShell could not read the temp folder's access rules");
    expect(readdirSync(shared)).toEqual([]);
  }, ACL_TIMEOUT);

  // A pwsh 7 parent's module path breaks Get-Acl in 5.1 (CR1 #7).
  it("checks the folder when PSModulePath lists PowerShell 7's modules first", async () => {
    const modules = join(ownTemp(dirs), "Modules");
    // Stands in for 7's copy of the module Get-Acl lives in, which 5.1 can't load.
    mkdirSync(join(modules, "Microsoft.PowerShell.Security"), { recursive: true });
    writeFileSync(join(modules, "Microsoft.PowerShell.Security", "Microsoft.PowerShell.Security.psd1"), "@{ ModuleVersion = 'not a version' }");
    vi.stubEnv("PSModulePath", `${modules};${process.env.PSModulePath ?? ""}`);
    dirs.push(await makePrivateTempDir("convoy-test-"));
  }, ACL_TIMEOUT);
});

describe("replaceFile", () => {
  let folder: string, from: string, to: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "cv-replace-"));
    from = join(folder, "new"); to = join(folder, "record.json");
    writeFileSync(from, "new"); writeFileSync(to, "old");
  });
  afterEach(() => { vi.restoreAllMocks(); renameHook.failures = 0; renameHook.held = false; rmSync(folder, { recursive: true, force: true }); });
  const fail = (failures: number, code = "EPERM") => Object.assign(renameHook, { failures, code, calls: 0 });

  it.each(["EPERM", "EACCES", "EBUSY"])("on Windows, waits out a program that holds the file (%s)", (code) => {
    stubPlatform("win32");
    fail(3, code);
    replaceFile(from, to);
    expect(readFileSync(to, "utf8")).toBe("new");
    expect(renameHook.calls).toBe(4);
  });
  it("on Windows, gives up after 1.3 s, or 5.1 s for a file only commands write, and keeps the old file", () => {
    stubPlatform("win32");
    let waited = 0;
    vi.spyOn(Atomics, "wait").mockImplementation((...args: unknown[]) => { waited += args[3] as number; return "timed-out"; });
    for (const [longest, total] of [[undefined, 1270], [COMMAND_FILE_WAIT, 5110]] as const) {
      waited = 0; fail(1000);
      expect(() => replaceFile(from, to, longest)).toThrow("EPERM: rename");
      expect(waited).toBe(total);
      expect(readFileSync(to, "utf8")).toBe("old");
    }
    // Held for 2.55 s, then released.
    waited = 0; fail(8);
    replaceFile(from, to, COMMAND_FILE_WAIT);
    expect(waited).toBe(2550);
    expect(readFileSync(to, "utf8")).toBe("new");
  });
  it("publishes a file whole, and says why it couldn't even when its copy can't be deleted either", () => {
    publishFile(to, "newer");
    expect(readFileSync(to, "utf8")).toBe("newer");
    expect(readdirSync(folder).sort()).toEqual(["new", "record.json"]);
    if (process.platform !== "win32") expect(lstatSync(to).mode & 0o777).toBe(0o600);
    fail(1, "ENOSPC");
    expect(() => publishFile(to, "lost")).toThrow("ENOSPC");
    expect(readdirSync(folder).sort()).toEqual(["new", "record.json"]);
    fail(1, "ENOSPC"); renameHook.held = true;
    expect(() => publishFile(to, "lost")).toThrow("ENOSPC");
    expect(readFileSync(to, "utf8")).toBe("newer");
  });
  it("fails at once for any other error, and on any other system", () => {
    stubPlatform("win32");
    fail(1, "ENOSPC");
    expect(() => replaceFile(from, to)).toThrow("ENOSPC");
    expect(renameHook.calls).toBe(1);
    stubPlatform("linux");
    fail(1);
    expect(() => replaceFile(from, to)).toThrow("EPERM");
    expect(renameHook.calls).toBe(1);
  });
});
