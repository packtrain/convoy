import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CredentialData } from "../../lib/config/credentials/validators.js";

// The Windows rules on any host: descriptors come from a fake reader, so each PowerShell call is counted (OS-2986).
const USER = "S-1-5-21-1-2-3-1002";
const reader = vi.hoisted(() => ({ refuse: new Set<string>(), calls: [] as string[][], during: undefined as (() => void) | undefined }));
const native = vi.hoisted(() => ({ fail: undefined as string | undefined }));
vi.mock("../../lib/paths.js", async (original) => ({ ...await original<typeof import("../../lib/paths.js")>(),
  readWindowsSecuritySync: (paths: string[]) => {
    reader.calls.push(paths);
    const during = reader.during; reader.during = undefined; during?.();
    return { user: USER, paths: paths.map(path => ({ owner: USER, dacl: [{ type: "AccessAllowed", sid: USER, flags: 3, mask: 0x1F01FF },
      ...reader.refuse.has(path) ? [{ type: "AccessAllowed", sid: "S-1-5-32-545", flags: 3, mask: 0x1200A9 }] : []] })) };
  } }));
// Runs `before` once before the next mkdir of `path`, as a second start could.
const race = vi.hoisted(() => ({ path: undefined as string | undefined, before: undefined as (() => void) | undefined }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const mkdirSync = ((path: string, ...rest: unknown[]) => {
    if (race.before && path === race.path) { const before = race.before; race.before = undefined; before(); }
    return (fs.mkdirSync as (...args: unknown[]) => unknown)(path, ...rest);
  }) as typeof fs.mkdirSync;
  const realpathSync = Object.assign((...args: Parameters<typeof fs.realpathSync>) => fs.realpathSync(...args), {
    native: (path: string) => { if (path === native.fail) throw Object.assign(new Error("UNKNOWN"), { code: "UNKNOWN" }); return fs.realpathSync.native(path); } });
  // OS-2783 CR1 #8: a rename that fails once. OS-2987: or one that fails while another program holds the target.
  // OS-2784 CR1 #1: runs `before` once, before the store's own lookup of `path` (the call without options).
  const lstatSync = ((path: string, ...rest: unknown[]) => {
    if (lookup.before && path === lookup.path && !rest.length) { const before = lookup.before; lookup.before = undefined; before(); }
    return (fs.lstatSync as (...args: unknown[]) => unknown)(path, ...rest);
  }) as typeof fs.lstatSync;
  const renameSync = ((from: string, to: string) => { if (fault.rename) { fault.rename = false; throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }); }
    if (to === fault.held && fault.failures-- > 0) throw Object.assign(new Error("EPERM: rename"), { code: "EPERM" });
    return fs.renameSync(from, to); }) as typeof fs.renameSync;
  return { ...fs, default: { ...fs, mkdirSync, realpathSync, renameSync, lstatSync }, mkdirSync, realpathSync, renameSync, lstatSync };
});
const lookup = vi.hoisted(() => ({ path: undefined as string | undefined, before: undefined as (() => void) | undefined }));
const fault = vi.hoisted(() => ({ rename: false, held: undefined as string | undefined, failures: 0 }));
// OS-2783: a fake launcher build and registry script, so their failures run on any host.
const registry = vi.hoisted(() => ({ on: false, run: new Map<string, string>(), approved: new Set<string>(), denied: false, built: 0 }));
vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof import("node:child_process")>();
  const spawnSync = ((command: string, args: string[], options: object) => registry.on && command.endsWith(".exe") ? { status: 0 }
    : actual.spawnSync(command, args, options)) as typeof actual.spawnSync;
  return { ...actual, default: { ...actual, spawnSync }, spawnSync };
});
vi.mock("../../agent/sdk/runtime/process-group.js", async (original) => ({ ...await original<typeof import("../../agent/sdk/runtime/process-group.js")>(),
  runPowerShellSync: (script: string, input: string) => {
    const decoded = Buffer.from(input, "base64").toString("utf8");
    if (script.includes("Add-Type")) {
      // CR2 #6: only ever inside a test's own temp folder.
      if (!decoded.startsWith(realpathSync.native(tmpdir()))) throw new Error(`build outside the fixture: ${decoded}`);
      registry.built++; writeFileSync(decoded, "exe"); return "";
    }
    // What the registry script does, without the registry; it reports its own failures in the result.
    const reply = (result: object) => Buffer.from(JSON.stringify(result)).toString("base64");
    if (registry.denied) return reply({ error: "delete StartupApproved: Requested registry access is not allowed." });
    const { register, name, command } = JSON.parse(decoded) as { register: boolean; name: string; command: string };
    const current = registry.run.get(name), ours = current === command;
    if (register && current !== undefined && !ours) return reply({ foreign: true });
    if (register) registry.run.set(name, command); else if (ours) registry.run.delete(name);
    if (register || ours) registry.approved.delete(name);
    return reply({ changed: register || ours });
  } }));
// A pipe that never answers the connect, as a busy one can (CR3 #5).
const net = vi.hoisted(() => ({ pending: undefined as undefined | import("node:net").Socket }));
vi.mock("node:net", async (original) => {
  const actual = await original<typeof import("node:net")>();
  return { ...actual, connect: () => (net.pending = new actual.Socket()) };
});
const login = vi.hoisted(() => vi.fn());
vi.mock("../../lib/browser-login.js", () => ({ runBrowserLogin: login, LoginStartError: class extends Error {} }));
const { leasePath, registerWindowsLogin, servicePaths, unregisterWindowsLogin, verifyPrivateRecord, writeLoginJob, writePipeEndpoint } = await import("./paths.js");
const { ServiceClient, serviceEndpoint } = await import("./client.js");
const { ServiceEndpointError } = await import("./errors.js");
const { readLocalEnvironment, updateEnrollment } = await import("../environment/paths.js");
const { environmentMode } = await import("../environment/resolution.js");
const { readRemotes, saveRemotes } = await import("../remote/paths.js");
const { enrollLocal, unenrollLocal } = await import("../environment/enroll.js");
const { sharedServiceSnapshot } = await import("./resolution.js");
const { getConfigPath, mutateConfig, readRegistrationConfig } = await import("../../lib/config/toml.js");
const { CredentialStore } = await import("../../lib/config/credentials/store.js");
const { ServiceStartupError } = await import("./errors.js");
const { mutateCredentials } = await import("../../lib/config/credentials/resolution.js");

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const homes: string[] = [];
beforeEach(() => { Object.defineProperty(process, "platform", { value: "win32" }); reader.calls.length = 0; reader.refuse.clear(); native.fail = undefined; });
afterEach(() => { Object.defineProperty(process, "platform", platform); for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });
function home() { const dir = mkdtempSync(join(realpathSync.native(tmpdir()), "cv-win-")); homes.push(dir); return dir; }
const checked = () => reader.calls.flat();
const STATE_ERROR_START = "Service state requires canonical, private control-account directories under HOME.";
// A failed record check is kept a minute (CR1 #5); a test that fixes the rules moves past it.
const afterFailure = () => { const now = Date.now() + 61_000; vi.spyOn(Date, "now").mockReturnValue(now); };
afterEach(() => { vi.restoreAllMocks(); });

// OS-2987: saved SSH targets name the host and command ssh runs, so they get a private record's rules, not mode bits.
it("keeps saved remotes in a checked record, and reads nothing when there is none", () => {
  const dir = home(), convoy = join(dir, ".convoy"), file = join(convoy, "remotes.json"), remotes = [{ name: "vm", host: "dev@vm" }];
  expect(readRemotes(dir)).toEqual([]);
  expect(reader.calls).toEqual([]);
  saveRemotes(remotes, dir);
  expect(readRemotes(dir)).toEqual(remotes);
  expect(checked()).toEqual(expect.arrayContaining([dir, convoy, file]));
  // Rules changed in place keep the file ID, so a save reads them again, and it changes what is saved then.
  const seen = reader.calls.length;
  saveRemotes(saved => [...saved, { name: "b", host: "b" }], dir);
  expect(reader.calls.length).toBeGreaterThan(seen);
  expect(readRemotes(dir).map(remote => remote.name)).toEqual(["vm", "b"]);
  // The lock files stay, as a lease's do.
  expect(readdirSync(convoy).sort()).toEqual(["remotes.json", "remotes.json.lock", "remotes.json.lock.holder"]);
  reader.refuse.add(file); expect(() => saveRemotes(remotes, dir)).toThrow(`${file} grants access to Users (S-1-5-32-545)`);
  reader.refuse.clear();
  reader.refuse.add(file); renameSync(file, `${file}.old`); writeFileSync(file, readFileSync(`${file}.old`));
  expect(() => readRemotes(dir)).toThrow(`${file} grants access to Users (S-1-5-32-545)`);
  const shared = home();
  reader.refuse.add(join(shared, ".convoy"));
  expect(() => saveRemotes(remotes, shared)).toThrow("grants access to Users (S-1-5-32-545)");
  expect(readdirSync(join(shared, ".convoy"))).toEqual([]);
});

it.each(["environment.json", "remotes.json"])("keeps trying for about 5 s to save %s, then fails with the old file kept", (name) => {
  const dir = home(), convoy = join(dir, ".convoy"), file = join(convoy, name), url = "https://a.convex.cloud";
  const save = (value: string) => name === "remotes.json" ? saveRemotes([{ name: value, host: "vm" }], dir)
    : updateEnrollment(dir, "shared", url, () => ({ url, environmentId: "env", apiKey: value }));
  save("first");
  let waited = 0;
  vi.spyOn(Atomics, "wait").mockImplementation((...args: unknown[]) => { waited += args[3] as number; return "timed-out"; });
  Object.assign(fault, { held: file, failures: 8 }); save("second");
  expect(waited).toBe(2550);
  waited = 0; fault.failures = 1000;
  expect(() => save("third")).toThrow("EPERM: rename");
  expect(waited).toBe(5110);
  expect(readFileSync(file, "utf8")).toContain("second");
  expect(readdirSync(convoy).filter(entry => entry.endsWith(".tmp"))).toEqual([]);
  fault.held = undefined;
});

// CR1 #5: a lease's folder holds lock files, so it is checked before the first lease path is handed out.
it("creates and checks the leases folder with the others, and hands out no lease path when it is refused", () => {
  const dir = home(), leases = join(dir, ".convoy", "service", "leases");
  servicePaths(dir);
  expect(existsSync(leases)).toBe(true);
  expect(checked()).toContain(leases);
  const refused = home(), refusedLeases = join(refused, ".convoy", "service", "leases");
  reader.refuse.add(refusedLeases);
  expect(() => leasePath("a".repeat(64), refused)).toThrow(`${refusedLeases} grants access to Users (S-1-5-32-545)`);
  // CR2 #1: the refused folder stays on disk, and a retry in the same process must refuse it again.
  expect(() => leasePath("a".repeat(64), refused)).toThrow(`${refusedLeases} grants access to Users (S-1-5-32-545)`);
  expect(() => servicePaths(refused, false)).toThrow("grants access to Users (S-1-5-32-545)");
  // A folder recreated after a passing check is refused, and stays refused.
  rmSync(refusedLeases, { recursive: true }); reader.refuse.clear();
  servicePaths(refused);
  rmSync(refusedLeases, { recursive: true }); reader.refuse.add(refusedLeases);
  expect(() => servicePaths(refused)).toThrow("grants access to Users (S-1-5-32-545)");
  expect(() => servicePaths(refused, false)).toThrow("grants access to Users (S-1-5-32-545)");
});

// CR2 #4: a folder that appears while the first batch is read is in neither scan unless the first scan decides.
it("checks a folder another start creates while the existing ones are read", () => {
  const dir = home(), convoy = join(dir, ".convoy");
  reader.during = () => { mkdirSync(convoy); reader.refuse.add(convoy); };
  expect(() => servicePaths(dir)).toThrow(`${convoy} grants access to Users (S-1-5-32-545)`);
});

// CR2 #5: an unresolvable native path is no proof that the path has no alias.
it("refuses a folder whose native path can't be resolved", () => {
  const dir = home();
  native.fail = dir;
  expect(() => servicePaths(dir)).toThrow(dir);
});

// CR1 #6: a folder another start created after this one looked is checked all the same, and EEXIST is no failure.
it("checks a folder a concurrent start created between the look and the mkdir", () => {
  const dir = home(), convoy = join(dir, ".convoy");
  race.path = convoy;
  race.before = () => mkdirSync(convoy);
  expect(servicePaths(dir).directory).toBe(join(convoy, "service"));
  expect(checked()).toContain(convoy);
});

// CR1 #8: each check is one PowerShell call, so a process checks a HOME once.
it("checks a complete HOME once per process, and wholly again when a folder is missing", () => {
  const dir = home();
  servicePaths(dir);
  const calls = reader.calls.length;
  servicePaths(dir, false); servicePaths(dir); leasePath("a".repeat(64), dir);
  expect(reader.calls.length).toBe(calls);
  rmSync(join(dir, ".convoy", "service", "leases"), { recursive: true });
  servicePaths(dir);
  expect(reader.calls.length).toBe(calls + 2);
});

// CR3 #1: an incomplete scan proves nothing about what appears later.
it("checks a leases folder that appeared after a read-only lookup, and the contents of a folder another start made", () => {
  const dir = home(), service = join(dir, ".convoy", "service"), leases = join(service, "leases");
  mkdirSync(service, { recursive: true });
  servicePaths(dir, false);
  mkdirSync(leases); reader.refuse.add(leases);
  expect(() => leasePath("a".repeat(64), dir)).toThrow(`${leases} grants access to Users (S-1-5-32-545)`);
  expect(() => leasePath("a".repeat(64), dir)).toThrow(`${leases} grants access to Users (S-1-5-32-545)`);

  const other = home(), record = join(other, ".convoy", "service", "control.json");
  reader.during = () => { mkdirSync(join(other, ".convoy", "service"), { recursive: true }); writeFileSync(record, "{}"); reader.refuse.add(record); };
  expect(() => servicePaths(other)).toThrow(`${record} grants access to Users (S-1-5-32-545)`);
  expect(() => servicePaths(other)).toThrow(`${record} grants access to Users (S-1-5-32-545)`);
});

// CR2 #10: an unsafe state found at lookup is an endpoint error, which attach shows instead of retrying.
it("reports unsafe state found when looking up the endpoint as an endpoint error", () => {
  const { homedir } = process.getBuiltinModule("node:os");
  const directory = join(homedir(), ".convoy", "service");
  mkdirSync(directory, { recursive: true });
  reader.refuse.add(directory);
  expect(() => serviceEndpoint()).toThrow(ServiceEndpointError);
  expect(() => serviceEndpoint()).toThrow(`${directory} grants access to Users (S-1-5-32-545)`);
});

// CR3 #5: Ctrl+C or a TUI target change ends an open still waiting for the pipe to connect.
it("aborts an open whose pipe never connects", async () => {
  const record = join(home(), "control.json");
  writePipeEndpoint(record, { pipe: `\\\\.\\pipe\\convoy-service-${"a".repeat(32)}`, key: "b".repeat(64) });
  const controller = new AbortController();
  const opened = ServiceClient.open(record, controller.signal);
  await vi.waitFor(() => expect(net.pending).toBeDefined());
  controller.abort();
  await expect(opened).rejects.toThrow("detached");
  expect(net.pending!.destroyed).toBe(true);
  const aborted = new AbortController(); aborted.abort();
  await expect(ServiceClient.open(record, aborted.signal)).rejects.toThrow("detached");
});

// OS-2782: the enrollment key and the registrations live outside the service folders, so their records pass the same rules.
describe("private records (OS-2782)", () => {
  const enrollment = { url: "https://example.convex.cloud", environmentId: "environment", apiKey: "secret", name: "pc" };
  it("writes and reads an enrollment in a checked folder, checking it once per process, and refuses a linked record", () => {
    const dir = home(), convoy = join(dir, ".convoy"), record = join(convoy, "environment.json");
    updateEnrollment(dir, "shared", enrollment.url, () => enrollment);
    expect(checked()).toEqual(expect.arrayContaining([dir, convoy]));
    expect(readLocalEnvironment(dir)).toEqual({ schema: 1, mode: "shared", enrollments: [enrollment] });
    const calls = reader.calls.length;
    readLocalEnvironment(dir);
    expect(reader.calls.length).toBe(calls);
    linkSync(record, join(dir, "copy.json"));
    expect(() => readLocalEnvironment(dir)).toThrow(record);
  });
  it("writes no enrollment into a folder another account can open, and reads none from a record it can", () => {
    const dir = home(), convoy = join(dir, ".convoy"), record = join(convoy, "environment.json");
    mkdirSync(convoy); reader.refuse.add(convoy);
    expect(() => updateEnrollment(dir, "shared", enrollment.url, () => enrollment)).toThrow(`${convoy} grants access to Users (S-1-5-32-545)`);
    expect(existsSync(record)).toBe(false);
    reader.refuse.clear();
    writeFileSync(record, JSON.stringify({ schema: 1, mode: "shared", enrollments: [enrollment] }));
    reader.refuse.add(record);
    expect(() => readLocalEnvironment(dir)).toThrow(`${record} grants access to Users (S-1-5-32-545)`);
  });
  // CR1 #9, #4: the mode is always shared, so only enrollment readers read the record, and they refuse an isolated one.
  it("reads the mode without the record, and refuses an isolated record before unenroll deletes anything", async () => {
    const dir = home(), record = join(dir, ".convoy", "environment.json");
    mkdirSync(join(dir, ".convoy"));
    writeFileSync(record, JSON.stringify({ schema: 1, mode: "isolated", enrollments: [enrollment] }));
    expect(environmentMode(dir, () => true)).toBe("shared");
    expect(reader.calls).toHaveLength(0);
    expect(() => readLocalEnvironment(dir)).toThrow(`Delete ${record}`);
    const remove = vi.fn(async () => ({ status: "ok" as const }));
    await expect(unenrollLocal({}, dir, remove)).rejects.toThrow("unsupported on Windows");
    expect(remove).not.toHaveBeenCalled();
  });
  // CR1 #3: registrations are checked before config.toml is parsed; the snapshot itself reads nothing.
  it("checks config.toml before reading registrations from it", () => {
    const config = getConfigPath(), folder = dirname(config);
    mkdirSync(folder, { recursive: true }); writeFileSync(config, "not [valid toml");
    reader.refuse.add(folder);
    expect(() => readRegistrationConfig()).toThrow(`${folder} grants access to Users (S-1-5-32-545)`);
    reader.refuse.clear(); reader.calls.length = 0; afterFailure();
    writeFileSync(config, "");
    expect(readRegistrationConfig()).toEqual({ profiles: {} });
    expect(checked()).toEqual(expect.arrayContaining([dirname(folder), folder, config]));
    const registration = { name: "A", url: "https://example.convex.cloud", api_key: "k", project_id: "p", paths: [resolve("/code/a")], project_mode: "shared" as const, project_organization: "o" };
    reader.calls.length = 0;
    expect(sharedServiceSnapshot({ profiles: { a: registration } })).toHaveLength(1);
    expect(reader.calls).toHaveLength(0);
    // CR1 #6: a sandbox Windows can't honor refuses in the snapshot too, so add and reconcile never launch it.
    expect(() => sharedServiceSnapshot({ profiles: { a: { ...registration, isolated: true } } })).toThrow("isolated sandbox");
  });
  // CR1 #2: a folder removed and recreated, or a record replaced, is checked again.
  it("checks a recreated folder and a replaced record again", () => {
    const dir = home(), convoy = join(dir, ".convoy"), record = join(convoy, "environment.json");
    updateEnrollment(dir, "shared", enrollment.url, () => enrollment);
    readLocalEnvironment(dir);
    // Moved aside, not deleted: ext4 hands a deleted inode straight back, which NTFS file IDs don't.
    const aside = home();
    renameSync(convoy, join(aside, "convoy"));
    mkdirSync(convoy); reader.refuse.add(convoy);
    expect(() => updateEnrollment(dir, "shared", enrollment.url, () => enrollment)).toThrow(`${convoy} grants access to Users (S-1-5-32-545)`);
    reader.refuse.clear(); afterFailure();
    updateEnrollment(dir, "shared", enrollment.url, () => enrollment);
    readLocalEnvironment(dir);
    renameSync(record, join(aside, "environment.json")); writeFileSync(record, JSON.stringify({ schema: 1, mode: "shared", enrollments: [enrollment] })); reader.refuse.add(record);
    expect(() => readLocalEnvironment(dir)).toThrow(`${record} grants access to Users (S-1-5-32-545)`);
  });
  // CR1 #5: a reconcile every 2 s must not rerun PowerShell for a record that keeps failing.
  it("keeps a failed check for a minute", () => {
    const dir = home(), convoy = join(dir, ".convoy");
    mkdirSync(convoy); writeFileSync(join(convoy, "environment.json"), JSON.stringify({ schema: 1, mode: "shared" })); reader.refuse.add(convoy);
    expect(() => readLocalEnvironment(dir)).toThrow("grants access");
    const calls = reader.calls.length;
    expect(() => readLocalEnvironment(dir)).toThrow("grants access");
    expect(reader.calls.length).toBe(calls);
  });
  // CR3 #1: a rewrite carries every registration forward into a file that inherits the private folder's rules, so it
  // must not turn a refused config.toml into an accepted one.
  it("refuses a config rewrite of a refused config.toml that holds registrations", () => {
    const config = getConfigPath(), folder = dirname(config);
    mkdirSync(folder, { recursive: true });
    const saved = '[profiles.a]\nname = "A"\nurl = "https://example.convex.cloud"\napi_key = "k"\nproject_id = "p"\npaths = ["/code/a"]\nproject_mode = "shared"\nproject_organization = "o"\n';
    // A new file ID, as a replaced file has: an earlier test here checked this path.
    if (existsSync(config)) renameSync(config, `${config}.old`);
    writeFileSync(config, saved); reader.refuse.add(config);
    expect(() => mutateConfig(next => { next.profiles.a!.concurrency = 2; })).toThrow(`${config} grants access`);
    expect(readFileSync(config, "utf8")).toBe(saved);
  });
  // CR4 #1: the locked read decides, so a registration written in place before the lock is checked too.
  it("checks a config.toml that gains a registration just before the writer's lock", () => {
    const config = getConfigPath(), folder = dirname(config);
    mkdirSync(folder, { recursive: true });
    if (existsSync(config)) renameSync(config, `${config}.old`);
    const plain = '[profiles.a]\nname = "A"\nurl = "https://example.convex.cloud"\napi_key = "k"\nproject_id = "p"\npaths = ["/code/a"]\n';
    const saved = `${plain}project_mode = "shared"\nproject_organization = "o"\n`;
    writeFileSync(config, plain); reader.refuse.add(config);
    race.path = `${config}.lock`; race.before = () => writeFileSync(config, saved);
    expect(() => mutateConfig(next => { next.profiles.a!.name = "B"; })).toThrow(`${config} grants access`);
    expect(readFileSync(config, "utf8")).toBe(saved);
    rmSync(config);
  });
  // CR4 #2: a record that appears or is replaced while descriptors are read is checked before anyone reads it.
  it("checks a record that appears or is replaced during its check", () => {
    const dir = home(), folder = join(dir, ".config"), file = join(folder, "config.toml");
    mkdirSync(folder);
    reader.during = () => { writeFileSync(file, "x"); reader.refuse.add(file); };
    expect(() => verifyPrivateRecord(file, dir)).toThrow(`${file} grants access`);
    reader.refuse.clear(); afterFailure();
    renameSync(file, `${file}.1`); writeFileSync(file, "y");
    reader.during = () => { renameSync(file, `${file}.2`); writeFileSync(file, "z"); reader.during = () => { reader.refuse.add(file); }; };
    expect(() => verifyPrivateRecord(file, dir)).toThrow(`${file} grants access`);
  });
  // CR2 #9: two failing records keep their own backoff, so alternating reads don't rerun PowerShell.
  it("keeps each record's failure apart", () => {
    const dir = home(), convoy = join(dir, ".convoy"), other = join(dir, ".config");
    for (const folder of [convoy, other]) { mkdirSync(folder); reader.refuse.add(folder); }
    writeFileSync(join(convoy, "environment.json"), "{}"); writeFileSync(join(other, "config.toml"), "");
    for (const file of [join(convoy, "environment.json"), join(other, "config.toml")]) expect(() => verifyPrivateRecord(file, dir)).toThrow("grants access");
    const calls = reader.calls.length;
    for (const file of [join(convoy, "environment.json"), join(other, "config.toml"), join(convoy, "environment.json")]) expect(() => verifyPrivateRecord(file, dir)).toThrow("grants access");
    expect(reader.calls.length).toBe(calls);
  });
  // CR2 #2: only a record that is really absent reads as "not enrolled"; a dangling link refuses.
  // A file symlink needs Developer Mode on Windows, so this runs on hosts that can make one.
  it.skipIf(process.platform === "win32")("refuses an enrollment record that is a dangling link", () => {
    const dir = home();
    mkdirSync(join(dir, ".convoy"));
    symlinkSync(join(dir, "gone.json"), join(dir, ".convoy", "environment.json"));
    expect(() => readLocalEnvironment(dir)).toThrow("Unsafe file");
  });
  // CR1 #11: the chain is HOME-relative, and a link in it is named before any descriptor is read.
  it("refuses a record outside HOME and one behind a link", () => {
    const dir = home(), elsewhere = home();
    expect(() => verifyPrivateRecord(join(elsewhere, "x.json"), dir)).toThrow(`is outside ${dir}`);
    mkdirSync(join(elsewhere, "real"));
    symlinkSync(join(elsewhere, "real"), join(dir, ".convoy"), "junction");
    // Resolved or not, the junction is named and refused; Windows may refuse to resolve one a standard user made.
    expect(() => verifyPrivateRecord(join(dir, ".convoy", "environment.json"), dir)).toThrow(`${STATE_ERROR_START} ${join(dir, ".convoy")}`);
    expect(reader.calls).toHaveLength(0);
  });
  // CR1 #1: enroll checks what it will write and run before the browser step.
  it("enrolls nothing when the record folder or a registration would be refused", async () => {
    const { homedir } = process.getBuiltinModule("node:os");
    // CR3 #2: no .convoy yet, so the folder enroll would create (inheriting a grant here) is made and checked first.
    const convoy = join(homedir(), ".convoy");
    rmSync(convoy, { recursive: true, force: true }); reader.refuse.add(convoy);
    await expect(enrollLocal({ url: "https://example.convex.cloud" })).rejects.toThrow(`${convoy} grants access`);
    reader.refuse.clear(); afterFailure();
    const config = getConfigPath();
    mkdirSync(dirname(config), { recursive: true });
    writeFileSync(config, '[profiles.a]\nname = "A"\nurl = "https://example.convex.cloud"\napi_key = "k"\nproject_id = "p"\npaths = ["C:\\\\a"]\nproject_isolation = { identity = "' + "a".repeat(64) + '", organization_id = "o" }\n');
    // CR4 #4: an unsupported registration refuses before .convoy is made.
    rmSync(convoy, { recursive: true, force: true });
    await expect(enrollLocal({ url: "https://example.convex.cloud" })).rejects.toThrow("unsupported on Windows");
    expect(login).not.toHaveBeenCalled();
    expect(existsSync(convoy)).toBe(false);
    // CR4 #5: so does a credential store the service couldn't read at startup.
    writeFileSync(config, "");
    writeFileSync(join(dirname(config), "credentials-v1.json.enabled"), "");
    try {
      await expect(enrollLocal({ url: "https://example.convex.cloud" })).rejects.toThrow("Cannot read managed credentials");
      expect(login).not.toHaveBeenCalled();
    } finally { rmSync(join(dirname(config), "credentials-v1.json.enabled")); }
  });
});

// OS-2784. Closest: "private records (OS-2782)", which covers the other two records that hold keys.
describe("managed credential store (OS-2784)", () => {
  const { homedir } = process.getBuiltinModule("node:os");
  const store = (name: string) => { const directory = join(homedir(), name); return { directory, file: join(directory, "credentials-v1.json"), store: new CredentialStore(directory) }; };
  const disable = (data: CredentialData) => { data.bindings["a".repeat(64)] = { mode: "disabled" }; };
  it("writes the store into a checked folder, checks each replacement on its first read, and names a refused one", () => {
    const { directory, file, store: keys } = store("keys-checked");
    keys.mutate(disable);
    expect(checked()).toContain(directory);
    // CR1 #2: even its own replacement, since the folder's rules may have changed since the process checked them.
    reader.calls.length = 0;
    expect(keys.read().generation).toBe(1);
    expect(checked()).toEqual([file]);
    keys.mutate(disable);
    reader.refuse.add(file);
    // CR1 #3: a startup error, so reconcile and startup log the reason.
    expect(() => keys.read()).toThrow(ServiceStartupError);
    expect(() => keys.read()).toThrow(`${file} grants access to Users (S-1-5-32-545)`);
  });
  // CR1 #1: the file read is the file checked, whether it appears after the lookup or is replaced after the check.
  it("reads only the store the check passed", () => {
    const { file, store: keys } = store("keys-bound");
    const planted = JSON.stringify({ version: 1, generation: 7, entries: {}, bindings: {} });
    mkdirSync(dirname(file));
    lookup.path = file; lookup.before = () => writeFileSync(file, planted);
    expect(() => keys.read()).toThrow("Cannot read managed credentials");
    keys.mutate(disable);
    lookup.path = file; lookup.before = () => { renameSync(file, `${file}.old`); writeFileSync(file, planted); };
    expect(() => keys.read()).toThrow("Cannot read managed credentials");
  });
  it("writes no key, lock or marker into a folder another account can open, made by Convoy or not", () => {
    for (const [name, made] of [["keys-created", false], ["keys-existing", true]] as const) {
      const { directory, store: keys } = store(name);
      if (made) mkdirSync(directory);
      reader.refuse.add(directory);
      expect(() => keys.mutate(disable)).toThrow(`${directory} grants access to Users (S-1-5-32-545)`);
      expect(readdirSync(directory)).toEqual([]);
    }
  });
  // CR2 #1: a grant added since the process last checked the folder keeps its ID, so the writer reads the rules afresh.
  it("checks the folder afresh before each write, so a grant added since the last check stops the key", () => {
    const { directory, file, store: keys } = store("keys-fresh");
    keys.mutate(disable);
    keys.read();
    const saved = readFileSync(file, "utf8");
    reader.refuse.add(directory);
    expect(() => keys.mutate(disable)).toThrow(`${directory} grants access to Users (S-1-5-32-545)`);
    expect(readFileSync(file, "utf8")).toBe(saved);
    expect(readdirSync(directory).sort()).toEqual(["credentials-v1.json", "credentials-v1.json.enabled"]);
    // CR3 #1: the refusal withdraws the earlier approval, so a read or a launch in this process refuses the same file too.
    expect(() => new CredentialStore(directory).read()).toThrow(`${directory} grants access to Users (S-1-5-32-545)`);
    // A repaired folder passes the next write's fresh check at once.
    reader.refuse.clear();
    keys.mutate(disable);
    expect(keys.read().generation).toBe(2);
  });
  // CR2 #2: `keys` takes the config lock first, so the store's folder is checked before that lock makes anything.
  it("refuses a linked config folder before the config lock makes anything through it", () => {
    const dotConfig = dirname(dirname(getConfigPath())), target = home();
    const aside = `${dotConfig}.aside`;
    if (existsSync(dotConfig)) renameSync(dotConfig, aside);
    try {
      symlinkSync(target, dotConfig, "junction");
      expect(() => mutateCredentials({ action: "add", name: "work", secret: "sk-x" }, "shared")).toThrow(`${STATE_ERROR_START} ${dotConfig}`);
      expect(readdirSync(target)).toEqual([]);
      // CR3 #2: with the store folder already there, the junction above it is refused before any lock or config read.
      mkdirSync(join(target, "convoy"));
      writeFileSync(join(target, "convoy", "config.toml"), "not [valid toml");
      const locks: string[] = [];
      race.path = `${getConfigPath()}.lock`; race.before = () => locks.push("config");
      expect(() => mutateCredentials({ action: "add", name: "work", secret: "sk-x" }, "shared")).toThrow(`${STATE_ERROR_START} ${dotConfig}`);
      expect(locks).toEqual([]);
      race.before = undefined;
    } finally {
      rmSync(dotConfig, { force: true, recursive: false });
      if (existsSync(aside)) renameSync(aside, dotConfig);
    }
  });
  it("refuses a hard-linked store", () => {
    const { directory, file, store: keys } = store("keys-linked");
    keys.mutate(disable);
    keys.read();
    linkSync(file, join(directory, "copy"));
    expect(() => keys.read()).toThrow(`Unsafe file ${file}: it must be a regular file with one link.`);
  });
});

// OS-2783 CR1–3. Closest: paths.test.ts' native HKCU test, which can't make the registry deny access.
describe("sign-in start in HKCU Run", () => {
  beforeEach(() => { Object.assign(registry, { on: true, denied: false, built: 0 }); registry.run.clear(); registry.approved.clear(); });
  afterEach(() => { registry.on = false; fault.rename = false; });
  // A non-ASCII profile reaches PowerShell as base64 UTF-8 (CR1 #5, CR2 #2).
  const job = () => { const dir = join(home(), "Ünï 日"); mkdirSync(dir); const file = join(dir, "login.txt"); writeFileSync(file, "x"); return { dir, file, ours: `"${join(dir, "login.exe")}"` }; };

  it("registers its launcher, turns a switched-off entry back on, and removes only its own value", () => {
    const { dir, file, ours } = job();
    registry.approved.add("Convoy");
    registerWindowsLogin(file);
    registerWindowsLogin(file);
    expect(registry.run.get("Convoy")).toBe(ours);
    expect(existsSync(join(dir, "login.exe"))).toBe(true);
    expect(registry.approved.has("Convoy")).toBe(false);
    expect(unregisterWindowsLogin(file)).toBe(true);
    expect(registry.run.has("Convoy")).toBe(false);
    expect(unregisterWindowsLogin(file)).toBe(false);
  });
  it("leaves another program's Convoy value alone, without printing its command (CR1 #4, CR3 #5)", () => {
    const { file } = job();
    registry.run.set("Convoy", "C:\\Other\\convoy.exe --token %API_TOKEN%");
    expect(() => registerWindowsLogin(file)).toThrow("already starts another program");
    expect(() => registerWindowsLogin(file)).not.toThrow("--token");
    expect(unregisterWindowsLogin(file)).toBe(false);
    expect(registry.run.get("Convoy")).toBe("C:\\Other\\convoy.exe --token %API_TOKEN%");
  });
  it("fails, rather than reporting nothing registered, when the registry refuses access (CR2 #1)", () => {
    const { file, ours } = job();
    registry.run.set("Convoy", ours); registry.denied = true;
    // CR3 #4: the step and .NET's message, not PowerShell's CLIXML stderr.
    expect(() => unregisterWindowsLogin(file)).toThrow("could not update HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\\Convoy: delete StartupApproved: Requested registry access is not allowed.");
    expect(() => registerWindowsLogin(file)).toThrow("Requested registry access is not allowed.");
    expect(registry.run.get("Convoy")).toBe(ours);
  });
  it("keeps the previous job and leaves no copy behind when publishing a new one fails (CR1 #8)", () => {
    const { dir, file } = job();
    fault.rename = true;
    expect(() => writeLoginJob("new", false, file)).toThrow("ENOSPC");
    expect(readFileSync(file, "utf8")).toBe("x");
    expect(readdirSync(dir)).toEqual(["login.txt"]);
  });
});
