import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { LoadSampler, type LoadSources } from "./workflow.js";
import type { LoadWorker } from "./validators.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const MB = 1024 ** 2, URL = "https://a.convex.cloud", OTHER = "https://b.convex.cloud";
const CGROUP = "sys/fs/cgroup", SLICE = `${CGROUP}/convoy.slice/convoy-projects.slice`;

/** A fake Linux root: 4 CPUs, 16,000 MB with 8,000 available, half its disk free. `tick` moves the clock and its files on. */
function machine(files: Record<string, string>, sources: Partial<LoadSources> & { workers: () => LoadWorker[] }) {
  const root = mkdtempSync(join(tmpdir(), "cv-load-")); roots.push(root);
  let now = 0;
  const write = (changes: Record<string, string>) => {
    for (const [name, text] of Object.entries(changes)) { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), text); }
  };
  write({ "proc/stat": stat(1000, 1000), "proc/meminfo": `MemTotal:       ${16_000 * 1024} kB\nMemAvailable:   ${8_000 * 1024} kB\n`, "proc/loadavg": "2.00 1.00 1.00 1/2 3\n", ...files });
  const sampler = new LoadSampler({ root, platform: "linux", kernel: "6.8.0-generic", folder: root, disk: async () => ({ used: 50_000 * MB, total: 100_000 * MB }), now: () => now, ...sources });
  return { sample: async (url = URL) => (await sampler.sample())!(url), tick: (ms: number, changes: Record<string, string>) => { now += ms; write(changes); } };
}
const stat = (busy: number, idle: number) => `cpu  ${busy} 0 0 ${idle} 0 0 0 0 0 0\ncpu0 1\ncpu1 1\ncpu2 1\ncpu3 1\nintr 5\n`;
/** One process: its name holds a space and a bracket, as a real one may. */
const process_ = (pid: number, ppid: number, megabytes: number, seconds: number) => ({
  [`proc/${pid}/stat`]: `${pid} (we ird) x) S ${ppid} 1 1 0 -1 0 0 0 0 0 ${seconds * 100} 0 0 0 20 0 1 0 5 0 0\n`,
  [`proc/${pid}/status`]: `Name:\tx\nVmRSS:\t  ${megabytes * 1024} kB\n`,
});
const cgroup = (path: string, megabytes: number, cacheMegabytes: number, seconds: number) => ({
  [`${path}/memory.current`]: `${(megabytes + cacheMegabytes) * MB}\n`, [`${path}/memory.stat`]: `anon 1\ninactive_file ${cacheMegabytes * MB / 2}\nactive_file ${cacheMegabytes * MB / 2}\n`,
  [`${path}/cpu.stat`]: `usage_usec ${seconds * 1e6}\nnr_periods ${seconds * 10}\nnr_throttled ${seconds * 9}\n`,
});

it("a plain host: its own numbers once, and each worker's process tree as a project, per backend", async () => {
  const processes = (seconds: number) => ({
    ...process_(10, 1, 100, seconds), ...process_(11, 10, 50, seconds), ...process_(12, 11, 25, 0),
    // The second worker of p1, another backend's worker, and a daemon that left the tree.
    ...process_(20, 1, 10, 0), ...process_(30, 1, 7, 0), ...process_(40, 1, 900, 500),
  });
  const { sample, tick } = machine(processes(1), { workers: () => [
    { url: `${URL}/`, projectId: "p1", pid: 10 }, { url: URL, projectId: "p1", pid: 20 }, { url: OTHER, projectId: "p2", pid: 30 }, { url: URL, projectId: "gone", pid: 99 },
  ] });
  const first = await sample();
  expect(first).toMatchObject({ level: "calm", hostKind: "machine", environment: { memory: { used: 8_000 * MB, total: 16_000 * MB }, disk: { used: 50_000 * MB, total: 100_000 * MB } }, projects: [{ projectId: "p1", memoryBytes: 185 * MB }] });
  expect(first.environment.cpu).toBeUndefined();
  expect(first).not.toHaveProperty("host");
  expect(first.projects[0]).not.toHaveProperty("cpuCores");

  // Half busy over 10 s, and 5 s of CPU in each of two processes.
  tick(10_000, { "proc/stat": stat(3000, 3000), ...processes(6) });
  const second = await sample();
  expect(second.environment.cpu).toEqual({ used: 2, total: 4 });
  expect(second.projects).toEqual([{ projectId: "p1", memoryBytes: 185 * MB, cpuCores: 1 }]);
  expect((await sample(OTHER)).projects).toEqual([{ projectId: "p2", memoryBytes: 7 * MB, cpuCores: 0 }]);
});

/** One registered project at a folder. */
const shared = (projectId: string, folder = "/work", url = URL) => ({ url, projectId, folder });

it("a limited container on a Docker VM: its own numbers beside the VM's, throttling for its level only, and one shared project is the whole container", async () => {
  const limits = { [`${CGROUP}/memory.max`]: `${1_000 * MB}\n`, [`${CGROUP}/cpu.max`]: "200000 100000\n", [`${CGROUP}/cpuset.cpus.effective`]: "0-3\n" };
  const { sample, tick } = machine({ ...cgroup(CGROUP, 970, 25, 10), ...limits }, { kernel: "7.2.12-orbstack-00394", workers: () => [{ url: URL, projectId: "p1", pid: 10 }], shared: () => [shared("p1")] });
  expect(await sample()).toMatchObject({ level: "overloaded", bottleneck: { place: "environment", resource: "memory" }, hostKind: "docker-vm" });
  tick(10_000, { "proc/stat": stat(2000, 4000), ...cgroup(CGROUP, 500, 25, 30) });
  const load = await sample();
  expect(load).toMatchObject({
    level: "overloaded", bottleneck: { place: "environment", resource: "cpu" },
    environment: { cpu: { used: 2, total: 2 }, memory: { used: 500 * MB, total: 1_000 * MB } },
    host: { cpu: { used: 1, total: 4 }, memory: { used: 8_000 * MB, total: 16_000 * MB } },
    projects: [{ projectId: "p1", memoryBytes: 500 * MB, cpuCores: 2 }],
  });
  // The share of throttled periods is no time spent waiting.
  expect(load.environment).not.toHaveProperty("stalled");
});

// Closest is the limited container above, which has no pressure files, so no disk stall to place.
it("a limited container's disk stall is its own; the machine's is the host's", async () => {
  const { sample } = machine({ ...cgroup(CGROUP, 100, 25, 10), [`${CGROUP}/memory.max`]: `${1_000 * MB}\n`,
    "proc/pressure/io": "some avg10=50.00 avg60=50.00\nfull avg10=40.00 avg60=40.00\n", [`${CGROUP}/io.pressure`]: "some avg10=1.00 avg60=1.00\nfull avg10=0.50 avg60=0.50\n" }, { workers: () => [] });
  expect(await sample()).toMatchObject({ level: "overloaded", bottleneck: { place: "host", resource: "io" }, environment: { stalled: { io: 0.5 } }, host: { stalled: { io: 40 } } });
});

// Closest is the limited container above, which serves one project throughout.
it("a container is one project's only while no other is registered, whichever workers run, and counts no CPU from before", async () => {
  let workers: LoadWorker[] = [{ url: URL, projectId: "p1", pid: 10 }, { url: OTHER, projectId: "p2", pid: 20 }];
  let registered = [shared("p1"), shared("p2", "/other", OTHER)];
  const files = (seconds: number) => ({ ...cgroup(CGROUP, 900, 25, 2000 + seconds), ...process_(10, 1, 10, 0), ...process_(20, 1, 10, 0) });
  const { sample, tick } = machine(files(0), { workers: () => workers, shared: () => registered });
  await sample();
  // The other project's worker stopped; what it left running is not this project's.
  workers = workers.slice(0, 1);
  tick(10_000, files(10));
  expect((await sample()).projects).toEqual([{ projectId: "p1", memoryBytes: 10 * MB, cpuCores: 0 }]);
  // Removed, with its counter covering the container's whole life.
  registered = registered.slice(0, 1);
  tick(10_000, files(20));
  expect((await sample()).projects).toEqual([{ projectId: "p1", memoryBytes: 900 * MB }]);
  tick(10_000, files(30));
  expect((await sample()).projects).toEqual([{ projectId: "p1", memoryBytes: 900 * MB, cpuCores: 1 }]);
});

// Closest is the test above: there another project leaves; here the only one is replaced.
it("a container's next project starts without the CPU of the one before", async () => {
  let registered = [shared("p1")];
  const { sample, tick } = machine(cgroup(CGROUP, 100, 0, 0), { workers: () => [], shared: () => registered });
  await sample();
  registered = [shared("p2")];
  tick(10_000, cgroup(CGROUP, 100, 0, 10));
  expect((await sample()).projects).toEqual([{ projectId: "p2", memoryBytes: 100 * MB }]);
  tick(10_000, cgroup(CGROUP, 100, 0, 20));
  expect((await sample()).projects).toEqual([{ projectId: "p2", memoryBytes: 100 * MB, cpuCores: 1 }]);
});

// Closest is the limited container above, whose limits stay.
it("a limit that goes away while the other stays leaves no level behind", async () => {
  const busyHost = { "proc/meminfo": `MemTotal:       ${16_000 * 1024} kB\nMemAvailable:   ${100 * 1024} kB\n`, "proc/loadavg": "40.00 1.00 1.00 1/2 3\n" };
  const calmHost = { "proc/meminfo": `MemTotal:       ${16_000 * 1024} kB\nMemAvailable:   ${8_000 * 1024} kB\n`, "proc/loadavg": "1.00 1.00 1.00 1/2 3\n" };
  const memory = { [`${CGROUP}/memory.max`]: `${1_000 * MB}\n` }, cores = { [`${CGROUP}/cpu.max`]: "200000 100000\n" };
  for (const gone of [{ [`${CGROUP}/memory.max`]: "max\n" }, { [`${CGROUP}/cpu.max`]: "max 100000\n" }]) {
    const { sample, tick } = machine({ ...cgroup(CGROUP, 100, 0, 0), ...memory, ...cores, ...busyHost }, { workers: () => [] });
    await sample();
    tick(10_000, { "proc/stat": stat(5000, 1000) });
    expect(await sample()).toMatchObject({ level: "overloaded", bottleneck: { place: "host" } });
    tick(10_000, { "proc/stat": stat(5000, 5000), ...calmHost, ...gone });
    expect(await sample()).toMatchObject({ level: "calm", host: {} });
  }
});

it("a nearly full disk is overloaded", async () => {
  const { sample } = machine({}, { workers: () => [], disk: async () => ({ used: 99_000 * MB, total: 100_000 * MB }) });
  expect(await sample()).toMatchObject({ level: "overloaded", bottleneck: { place: "environment", resource: "disk" } });
});

it("a container without limits reports one set of numbers", async () => {
  const { sample } = machine({ ...cgroup(CGROUP, 100, 0, 1), [`${CGROUP}/memory.max`]: "max\n", [`${CGROUP}/cpu.max`]: "max 100000\n", [`${CGROUP}/cpuset.cpus.effective`]: "0-3\n" }, { workers: () => [] });
  const load = await sample();
  expect(load.environment.memory).toEqual({ used: 8_000 * MB, total: 16_000 * MB });
  expect(load).not.toHaveProperty("host");
});

it("an isolated host with scopes: a project is every scope of its accounts, a restarted one from its second sample, and the slice's cap is measured", async () => {
  const scope = (uid: number, pid: number) => `${SLICE}/convoy-project-${uid}-${pid}.scope`;
  const { sample, tick } = machine({
    ...cgroup(SLICE, 990, 0, 0), [`${SLICE}/memory.max`]: `${1_000 * MB}\n`,
    ...cgroup(scope(20001, 5), 300, 50, 100), ...cgroup(scope(20002, 6), 200, 0, 10), ...cgroup(scope(20003, 7), 40, 0, 10), ...cgroup(scope(29999, 8), 7, 0, 1),
  }, { workers: () => [{ url: URL, projectId: "p1", uid: 20001 }, { url: URL, projectId: "p1", uid: 20002 }, { url: URL, projectId: "p2", uid: 20003 }] });
  const first = await sample();
  expect(first).toMatchObject({ level: "overloaded", bottleneck: { place: "agents", resource: "memory" }, agents: { memory: { used: 990 * MB, total: 1_000 * MB } } });
  expect(first.projects).toEqual([{ projectId: "p1", memoryBytes: 500 * MB }, { projectId: "p2", memoryBytes: 40 * MB }]);
  tick(10_000, { ...cgroup(scope(20001, 5), 300, 50, 110), ...cgroup(scope(20001, 9), 60, 0, 5) });
  expect((await sample()).projects[0]).toEqual({ projectId: "p1", memoryBytes: 560 * MB, cpuCores: 1 });
});

it.skipIf(process.platform === "win32")("an isolated host without scopes: every process of the account, detached ones included", async () => {
  // The fixture's files belong to this test's own account.
  const { sample } = machine({ ...process_(10, 1, 100, 1), ...process_(40, 1, 50, 1) }, { workers: () => [{ url: URL, projectId: "p1", uid: process.getuid!() }, { url: URL, projectId: "p2", uid: 1_999_999 }] });
  expect((await sample()).projects).toEqual([{ projectId: "p1", memoryBytes: 150 * MB }]);
});

it("macOS: vm_stat, the kernel's pressure level, and ps for the worker's tree", async () => {
  const output: Record<string, string> = {
    vm_stat: "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:      100.\nPages active:    9.\nPages inactive:  20.\nPages speculative:  8.\n",
    sysctl: "2\n",
    ps: "    1     0  900   1:00.00\n   10     1  2048   1:30.50\n   11    10  1024 1-02:00:00.00\n   12     1 50 0:01.00\n",
  };
  const { sample, tick } = machine({}, { platform: "darwin", processor: { cpus: () => [], loadavg: () => [0, 0, 0] }, exec: async command => output[command], workers: () => [{ url: URL, projectId: "p1", pid: 10 }] });
  const load = await sample();
  expect(load).toMatchObject({ level: "busy", bottleneck: { place: "environment", resource: "memory" }, projects: [{ projectId: "p1", memoryBytes: 3 * MB }] });
  expect(load.environment.memory!.total - load.environment.memory!.used).toBe(128 * 16384);

  // One failed reading keeps the level, and the little free memory of a Mac never counts (OS-2672).
  output.sysctl = ""; tick(10_000, {});
  expect(await sample()).toMatchObject({ level: "busy", bottleneck: { resource: "memory" } });
  output.sysctl = "1\n"; tick(10_000, {});
  expect(await sample()).toMatchObject({ level: "calm" });
});

// Closest is the nearly full disk above, which is the only one.
it("reads the disk of every registered folder, and reports the one closest to full", async () => {
  const GIB = 1024 * MB, disks: Record<string, { used: number; total: number }> = {
    "/mnt/small": { used: 5 * GIB, total: 10 * GIB }, "/mnt/full": { used: 1980 * GIB, total: 1990 * GIB }, "/workspace": { used: 0, total: 100 * GIB } };
  const disk = async (folder: string) => disks[folder];
  const { sample } = machine({}, { workers: () => [], folder: "/workspace", disk, shared: () => [shared("p1", "/mnt/small"), shared("p2", "/mnt/full")] });
  expect(await sample()).toMatchObject({ level: "busy", bottleneck: { resource: "disk" }, environment: { disk: disks["/mnt/full"] } });
  const none = machine({}, { workers: () => [], folder: "/workspace", disk, shared: () => [] });
  expect((await none.sample()).environment.disk).toEqual(disks["/workspace"]);
});

it("a sample that took too long is never used, and no second one starts beside it", async () => {
  vi.useFakeTimers();
  try {
    let answer: (disk: { used: number; total: number }) => void = () => {};
    const disk = vi.fn(() => new Promise<{ used: number; total: number }>(resolve => { answer = resolve; }));
    const sampler = new LoadSampler({ folder: "/", platform: "win32", processor: { cpus: () => [], loadavg: () => [0, 0, 0] }, workers: () => [], disk });
    const first = sampler.sample();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await first).toBeUndefined();
    const second = sampler.sample();
    await vi.advanceTimersByTimeAsync(0);
    answer({ used: 99, total: 100 });
    expect(await second).toBeUndefined();
    await vi.advanceTimersByTimeAsync(0);
    expect(disk).toHaveBeenCalledTimes(1);
    const third = sampler.sample();
    await vi.advanceTimersByTimeAsync(0);
    answer({ used: 0, total: 100 });
    expect((await third)!(URL).environment.disk).toEqual({ used: 0, total: 100 });
  } finally { vi.useRealTimers(); }
});

it("a sampler that fails answers nothing, so the heartbeat goes without", async () => {
  const sampler = new LoadSampler({ folder: tmpdir(), workers: () => { throw new Error("boom"); } });
  expect(await sampler.sample()).toBeUndefined();
});
