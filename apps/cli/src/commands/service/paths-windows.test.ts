import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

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
  return { ...fs, default: { ...fs, mkdirSync, realpathSync }, mkdirSync, realpathSync };
});
// A pipe that never answers the connect, as a busy one can (CR3 #5).
const net = vi.hoisted(() => ({ pending: undefined as undefined | import("node:net").Socket }));
vi.mock("node:net", async (original) => {
  const actual = await original<typeof import("node:net")>();
  return { ...actual, connect: () => (net.pending = new actual.Socket()) };
});
const { leasePath, servicePaths, writePipeEndpoint } = await import("./paths.js");
const { ServiceClient, serviceEndpoint } = await import("./client.js");
const { ServiceEndpointError } = await import("./errors.js");

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const homes: string[] = [];
beforeEach(() => { Object.defineProperty(process, "platform", { value: "win32" }); reader.calls.length = 0; reader.refuse.clear(); native.fail = undefined; });
afterEach(() => { Object.defineProperty(process, "platform", platform); for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });
function home() { const dir = mkdtempSync(join(realpathSync.native(tmpdir()), "cv-win-")); homes.push(dir); return dir; }
const checked = () => reader.calls.flat();

// CR1 #5: a lease's folder holds lock files, so it is checked before the first lease path is handed out.
it("creates and checks the leases folder with the others, and hands out no lease path when it is refused", () => {
  const dir = home(), leases = join(dir, ".convoy", "service", "leases");
  servicePaths(dir);
  expect(existsSync(leases)).toBe(true);
  expect(checked()).toContain(leases);
  const refused = home(), refusedLeases = join(refused, ".convoy", "service", "leases");
  reader.refuse.add(refusedLeases);
  expect(() => leasePath("a".repeat(64), refused)).toThrow(`${refusedLeases} grants access to S-1-5-32-545`);
  // CR2 #1: the refused folder stays on disk, and a retry in the same process must refuse it again.
  expect(() => leasePath("a".repeat(64), refused)).toThrow(`${refusedLeases} grants access to S-1-5-32-545`);
  expect(() => servicePaths(refused, false)).toThrow("grants access to S-1-5-32-545");
  // A folder recreated after a passing check is refused, and stays refused.
  rmSync(refusedLeases, { recursive: true }); reader.refuse.clear();
  servicePaths(refused);
  rmSync(refusedLeases, { recursive: true }); reader.refuse.add(refusedLeases);
  expect(() => servicePaths(refused)).toThrow("grants access to S-1-5-32-545");
  expect(() => servicePaths(refused, false)).toThrow("grants access to S-1-5-32-545");
});

// CR2 #4: a folder that appears while the first batch is read is in neither scan unless the first scan decides.
it("checks a folder another start creates while the existing ones are read", () => {
  const dir = home(), convoy = join(dir, ".convoy");
  reader.during = () => { mkdirSync(convoy); reader.refuse.add(convoy); };
  expect(() => servicePaths(dir)).toThrow(`${convoy} grants access to S-1-5-32-545`);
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
  expect(() => leasePath("a".repeat(64), dir)).toThrow(`${leases} grants access to S-1-5-32-545`);
  expect(() => leasePath("a".repeat(64), dir)).toThrow(`${leases} grants access to S-1-5-32-545`);

  const other = home(), record = join(other, ".convoy", "service", "control.json");
  reader.during = () => { mkdirSync(join(other, ".convoy", "service"), { recursive: true }); writeFileSync(record, "{}"); reader.refuse.add(record); };
  expect(() => servicePaths(other)).toThrow(`${record} grants access to S-1-5-32-545`);
  expect(() => servicePaths(other)).toThrow(`${record} grants access to S-1-5-32-545`);
});

// CR2 #10: an unsafe state found at lookup is an endpoint error, which attach shows instead of retrying.
it("reports unsafe state found when looking up the endpoint as an endpoint error", () => {
  const { homedir } = process.getBuiltinModule("node:os");
  const directory = join(homedir(), ".convoy", "service");
  mkdirSync(directory, { recursive: true });
  reader.refuse.add(directory);
  expect(() => serviceEndpoint()).toThrow(ServiceEndpointError);
  expect(() => serviceEndpoint()).toThrow(`${directory} grants access to S-1-5-32-545`);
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
