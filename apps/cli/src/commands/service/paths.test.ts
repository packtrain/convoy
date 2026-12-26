import { afterEach, describe, expect, it } from "vitest";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, linkSync, readFileSync, realpathSync, statSync, chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { tsxImport } from "../../__tests__/test-helpers.js";
import { acquireLock, buildWindowsLauncher, leasePath, lockHolder, loginJobPath, registerWindowsLogin, removeLoginJob, servicePaths, privateFile, unregisterWindowsLogin, writeLoginJob } from "./paths.js";
import { windowsLoginJob } from "./formatters.js";
import { runPowerShellSync } from "../../agent/sdk/runtime/process-group.js";

const windows = process.platform === "win32";
const homes: string[] = [];
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });
// The native spelling: CI's TEMP is an 8.3 name, which servicePaths reads as a link.
function home() { const dir = mkdtempSync(join(realpathSync.native(tmpdir()), "cv-private-")); homes.push(dir); return dir; }
const PATHS = new URL("./paths.ts", import.meta.url).href;
/** A process that takes the lock, prints its result, and holds it until killed. */
function contender(file: string, holder: string) {
  const child = spawn(process.execPath, ["--import", tsxImport(), "-e",
    `import(${JSON.stringify(PATHS)}).then(({ acquireLock }) => { try { acquireLock(${JSON.stringify(file)}, ${JSON.stringify(holder)}); console.log("held"); } catch (e) { console.log(e.holder ?? e.message); } setInterval(() => {}, 1000); })`],
  { stdio: ["ignore", "pipe", "inherit"] });
  const result = new Promise<string>(resolve => { let out = ""; child.stdout.on("data", chunk => { out += chunk; if (out.includes("\n")) resolve(out.trim()); }); });
  return { child, result };
}
const killed = (child: ReturnType<typeof spawn>) => new Promise(resolve => { child.once("exit", resolve); child.kill("SIGKILL"); });
it.skipIf(windows)("rejects a shared directory and symlinked service state", () => {
  const dir = home(); mkdirSync(join(dir, ".convoy"), { mode: 0o755 });
  expect(() => servicePaths(dir)).toThrow("private control-account");
  chmodSync(join(dir, ".convoy"), 0o700);
  symlinkSync(dir, join(dir, ".convoy/service"));
  expect(() => servicePaths(dir)).toThrow("private control-account");
});
it.skipIf(windows)("rejects public log/lock files and symlinks", () => {
  const dir = home(); const file = join(dir, "file"); writeFileSync(file, "", { mode: 0o644 });
  expect(() => privateFile(file)).toThrow("Unsafe service file");
  chmodSync(file, 0o600); privateFile(file);
  symlinkSync(file, join(dir, "link"));
  expect(() => privateFile(join(dir, "link"))).toThrow();
});
it.skipIf(windows)("rejects a private HOME beneath a writable non-sticky ancestor", () => {
  const dir = home(); chmodSync(dir, 0o777);
  mkdirSync(join(dir, "home"), { mode: 0o700 });
  expect(() => servicePaths(join(dir, "home"))).toThrow("ancestor");
});

it("does not create service state directories for a read-only log lookup", () => {
  const dir = home();
  servicePaths(dir, false);
  expect(() => statSync(join(dir, ".convoy"))).toThrow();
});

describe("CLI lock", () => {
  it("is exclusive while the holder lives and names the holder", () => {
    const file = join(home(), "owner.lock");
    const release = acquireLock(file, "service");
    expect(() => acquireLock(file, "connect")).toThrow(expect.objectContaining({ holder: "service" }));
    expect(() => acquireLock(file, "connect")).toThrow("Lock held by service.");
    release();
    // Windows keeps the file: deleting it after the close could delete the next holder's.
    expect(existsSync(file)).toBe(windows);
    acquireLock(file, "connect")();
  });

  // A killed holder leaves its file behind; on Windows its kernel handle closes, elsewhere its PID is gone (OS-2986).
  it("is exclusive across processes and frees a killed holder's lock", async () => {
    const file = join(home(), "owner.lock");
    const holder = contender(file, "connect");
    try {
      expect(await holder.result).toBe("held");
      expect(() => acquireLock(file, "service")).toThrow(expect.objectContaining({ holder: "connect" }));
      expect(lockHolder(file)).toBe("connect");
    } finally { await killed(holder.child); }
    expect(lockHolder(file)).toBeUndefined();
    acquireLock(file, "service")();
  }, 30000);

  // CR1 #7: a scanner or indexer opens a file just written; that is not a holder.
  it.runIf(windows)("waits out another program's brief open of a released lock", async () => {
    const file = join(home(), "owner.lock");
    acquireLock(file, "service")();
    const scanner = spawn(process.execPath, ["-e", `const fs = require("fs"); const fd = fs.openSync(${JSON.stringify(file)}, "r"); console.log("open"); setTimeout(() => fs.closeSync(fd), 800);`],
      { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise(resolve => scanner.stdout.once("data", resolve));
    expect(lockHolder(file)).toBeUndefined();
    acquireLock(file, "connect")();
    await new Promise(resolve => scanner.once("exit", resolve));
  }, 30000);

  it("gives a lock to exactly one of several processes that start at once", async () => {
    const file = join(home(), "owner.lock");
    const contenders = Array.from({ length: 4 }, () => contender(file, "service"));
    try {
      const results = await Promise.all(contenders.map(entry => entry.result));
      expect(results.filter(result => result === "held")).toHaveLength(1);
      expect(results.filter(result => result === "service")).toHaveLength(3);
    } finally { await Promise.all(contenders.map(entry => killed(entry.child))); }
  }, 60000);

  it("takes over a lock whose PID is no longer running", () => {
    const file = join(home(), "owner.lock");
    const child = spawnSync(process.execPath, ["-e", "0"]);
    writeFileSync(file, JSON.stringify({ pid: child.pid, start: "gone", holder: "service" }), { mode: 0o600 });
    const release = acquireLock(file, "connect");
    // No other handle may open Windows' locked file, so its role is beside it.
    expect(JSON.parse(readFileSync(windows ? `${file}.holder` : file, "utf8"))).toMatchObject({ pid: process.pid, holder: "connect" });
    release();
  });

  it("treats a reused PID with a different start time, or an empty legacy flock file, as stale", () => {
    const file = join(home(), "owner.lock");
    writeFileSync(file, JSON.stringify({ pid: process.pid, start: "an earlier boot", holder: "service" }), { mode: 0o600 });
    acquireLock(file, "connect")();
    writeFileSync(file, "", { mode: 0o600 });
    acquireLock(file, "service")();
  });

  it("keeps a lease per project identity under the private service directory", () => {
    const dir = home();
    const lease = leasePath("a".repeat(64), dir);
    expect(lease).toBe(join(dir, ".convoy/service/leases", `${"a".repeat(64)}.lease`));
    if (!windows) expect(statSync(join(dir, ".convoy/service/leases")).mode & 0o777).toBe(0o700);
  });
});

describe.runIf(windows)("service state on Windows (OS-2986)", () => {
  const grant = (target: string, rule: string) => execFileSync("icacls.exe", [target, "/grant", rule], { stdio: "ignore" });
  const ACL_TIMEOUT = 30_000;

  it("accepts a profile only this account can change, and creates private folders that pass rules to files", () => {
    const dir = home();
    const paths = servicePaths(dir);
    expect(paths).toEqual({ directory: join(dir, ".convoy", "service"), socket: join(dir, ".convoy", "service", "control.json"), lock: join(dir, ".convoy", "service", "owner.lock") });
    privateFile(join(paths.directory, "operations.ndjson"));
    leasePath("a".repeat(64), dir);
    expect(servicePaths(dir, false)).toEqual(paths);
  }, ACL_TIMEOUT);

  it("refuses a rule another account inherits, a junction, a hard-linked file and an ancestor others can rename in", () => {
    // A process checks a HOME once, so each case sets up its state before the first check.
    const inherited = home();
    mkdirSync(join(inherited, ".convoy", "service"), { recursive: true });
    grant(inherited, "*S-1-5-32-545:(OI)(CI)(RX)");
    expect(() => servicePaths(inherited, false)).toThrow(/Unsafe service state: .*\.convoy grants access to Users \(S-1-5-32-545\)/);

    const junction = home(), elsewhere = home();
    mkdirSync(join(junction, ".convoy"));
    symlinkSync(elsewhere, join(junction, ".convoy", "service"), "junction");
    expect(() => servicePaths(junction)).toThrow("canonical, private");

    const linked = home(), directory = join(linked, ".convoy", "service");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(linked, "outside"), "");
    linkSync(join(linked, "outside"), join(directory, "operations.ndjson"));
    expect(() => servicePaths(linked, false)).toThrow(`Unsafe service file ${join(directory, "operations.ndjson")}`);

    const parent = home();
    mkdirSync(join(parent, "home"));
    grant(parent, "*S-1-5-32-545:(DC)");
    expect(() => servicePaths(join(parent, "home"))).toThrow(`${parent} lets Users (S-1-5-32-545) change it`);
  }, ACL_TIMEOUT * 4);

  it("refuses a profile another account can create folders in", () => {
    const dir = home();
    grant(dir, "*S-1-5-32-545:(AD)");
    expect(() => servicePaths(dir)).toThrow(`${dir} lets Users (S-1-5-32-545) change it`);
    expect(existsSync(join(dir, ".convoy"))).toBe(false);
  }, ACL_TIMEOUT);
});
// Windows reports no mode bits; its job is checked below.
it.skipIf(windows).each(["darwin", "linux"] as const)("writes the %s login job, refreshes only an existing one and removes it", (platform) => {
  const dir = home(), file = loginJobPath(dir, platform);
  expect(file).toBe(join(dir, platform === "linux" ? ".config/systemd/user/convoy.service" : "Library/LaunchAgents/build.convoy.service.plist"));
  expect(writeLoginJob("a", true, file)).toBe(false);
  expect(existsSync(file)).toBe(false);
  expect(writeLoginJob("a", false, file)).toBe(true);
  expect(statSync(file).mode & 0o777).toBe(0o644);
  expect(writeLoginJob("a", true, file)).toBe(false);
  expect(writeLoginJob("b", true, file)).toBe(true);
  expect(readFileSync(file, "utf8")).toBe("b");
  expect(removeLoginJob(file)).toBe(true);
  expect(removeLoginJob(file)).toBe(false);
});
// OS-2783, closest: the job test above, which has no Run value. The value holds only the launcher's quoted path, so it must fit the 260-character limit.
it("keeps the Windows login job in the service folder and refuses a launcher path too long for a Run value", () => {
  expect(loginJobPath("C:\\Users\\me", "win32")).toBe(join("C:\\Users\\me", ".convoy", "service", "login.txt"));
  expect(() => registerWindowsLogin(join(`C:\\${"x".repeat(250)}`, "login.txt"))).toThrow("260 characters");
});
const waitFor = (file: string) => { const deadline = Date.now() + 10000; while (!existsSync(file) && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); };
// Closest: the darwin/linux job test above, which has no launcher. No registry here (CR1 #6); a non-ASCII folder (CR1 #5).
it.runIf(windows)("builds a hidden launcher that starts the saved command with its variables, and exits 1 on a stale Node path (OS-2783)", () => {
  const dir = join(home(), "Ünï 日"), file = join(dir, "login.txt"), out = join(dir, "ran.txt");
  mkdirSync(dir);
  writeLoginJob(windowsLoginJob([process.execPath, "-e", `require("fs").writeFileSync(${JSON.stringify(out)}, process.env.CONVOY_LOGIN_PROBE)`], { CONVOY_LOGIN_PROBE: "a b" }), false, file);
  buildWindowsLauncher(file);
  expect(spawnSync(join(dir, "login.exe")).status).toBe(0);
  waitFor(out);
  expect(readFileSync(out, "utf8")).toBe("a b");
  // CR1 #7: a missing program ends the launcher quietly, not with an unhandled .NET exception.
  writeLoginJob(windowsLoginJob([join(dir, "gone", "node.exe"), "x"], {}), false, file);
  expect(spawnSync(join(dir, "login.exe")).status).toBe(1);
  writeFileSync(file, "only one line\r\n");
  expect(spawnSync(join(dir, "login.exe")).status).toBe(1);
}, 60000);
// Writes the account's real HKCU Run, so only on a disposable account: TEST_WINDOWS_HKCU=1 (CR1 #6). Only its own
// values: keys open through CreateSubKey, never New-Item -Force, which replaces a key and every app's switch in it (CR3 #1).
it.runIf(windows && process.env.TEST_WINDOWS_HKCU === "1")("registers the launcher in HKCU Run from a non-ASCII profile, and removes only its own value (OS-2783)", () => {
  const dir = join(home(), "Ünï 日"), file = join(dir, "login.txt"), name = `ConvoyTest-${process.pid}`, sentinel = `${name}-sentinel`;
  const open = (key: string) => `[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Software\\Microsoft\\Windows\\CurrentVersion\\${key}')`;
  const RUN = open("Run"), APPROVED = open("Explorer\\StartupApproved\\Run");
  // Read back through PowerShell as base64 UTF-8, not reg.exe's console code page (CR2 #2).
  const read = (key: string, value: string) => Buffer.from(runPowerShellSync(`$v = ${key}.GetValue('${value}', $null, 'DoNotExpandEnvironmentNames'); if ($null -ne $v) { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]($v -join ','))) }`).trim(), "base64").toString("utf8");
  mkdirSync(dir);
  writeLoginJob(windowsLoginJob([process.execPath, "-e", ""], {}), false, file);
  try {
    runPowerShellSync(`$a = ${APPROVED}; $a.SetValue('${name}', [byte[]](3,0,0,0,0,0,0,0,0,0,0,0), 'Binary'); $a.SetValue('${sentinel}', [byte[]](3,0,0,0,0,0,0,0,0,0,0,0), 'Binary')`);
    expect(read(APPROVED, name)).toBe("3,0,0,0,0,0,0,0,0,0,0,0");
    registerWindowsLogin(file, name);
    registerWindowsLogin(file, name);
    expect(read(RUN, name)).toBe(`"${join(dir, "login.exe")}"`);
    expect(read(APPROVED, name)).toBe("");
    expect(unregisterWindowsLogin(file, name)).toBe(true);
    expect(read(RUN, name)).toBe("");
    expect(unregisterWindowsLogin(file, name)).toBe(false);
    runPowerShellSync(`${RUN}.SetValue('${name}', 'C:\\Other\\x.exe --token %API_TOKEN%', 'ExpandString')`);
    expect(() => registerWindowsLogin(file, name)).toThrow("already starts another program");
    expect(unregisterWindowsLogin(file, name)).toBe(false);
    expect(read(RUN, name)).toBe("C:\\Other\\x.exe --token %API_TOKEN%");
    expect(read(APPROVED, sentinel)).toBe("3,0,0,0,0,0,0,0,0,0,0,0");
  } finally {
    runPowerShellSync(`${RUN}.DeleteValue('${name}', $false); $a = ${APPROVED}; $a.DeleteValue('${name}', $false); $a.DeleteValue('${sentinel}', $false)`);
  }
}, 120000);
