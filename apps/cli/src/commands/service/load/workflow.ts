import { execFile } from "node:child_process";
import { readFile, readdir, stat, statfs } from "node:fs/promises";
import { cpus, freemem, loadavg, release, totalmem } from "node:os";
import { join } from "node:path";
import { normalizeConvexUrl } from "../../../lib/url.js";
import { parseCount, parseCpuQuota, parseCpuset, parseKilobytes, parsePressure, parseProcStat, parseProcessStat, parsePs, parseStat, parseVmStat, type ProcessRow } from "./parsers.js";
import { fullestDisk, LoadLevels } from "./resolution.js";
import type { Amount, LoadPlace, LoadProject, LoadReading, LoadReport, LoadTotals, LoadUsage, LoadWorker, SharedProject } from "./validators.js";

const SAMPLE_TIMEOUT_MS = 5000;
/** A heartbeat a new enrollment sends early reuses the round's sample. */
const REUSE_MS = 5000;
const CGROUP = "sys/fs/cgroup";
const SLICE = `${CGROUP}/convoy.slice/convoy-projects.slice`;

type Run = (command: string, args: string[]) => Promise<string | undefined>;
const run: Run = (command, args) => new Promise(resolve => {
  execFile(command, args, { timeout: SAMPLE_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, LC_ALL: "C" } }, (error, stdout) => resolve(error ? undefined : stdout));
});

export interface LoadSources {
  /** Every worker the service runs, read at each sample. */
  workers: () => LoadWorker[];
  /** Shared mode: every registered project, its worker running or not, read at each sample. */
  shared?: () => SharedProject[];
  /** Holds the projects, or will: its disk is measured while no shared one has a folder of its own. */
  folder: string;
  disk?: (folder: string) => Promise<Amount | undefined>;
  /** CPU outside Linux. */
  processor?: { cpus: typeof cpus; loadavg: typeof loadavg };
  root?: string;
  platform?: NodeJS.Platform;
  kernel?: string;
  exec?: Run;
  now?: () => number;
}

const readDisk = async (folder: string): Promise<Amount | undefined> => {
  const disk = await statfs(folder).catch(() => undefined);
  return disk?.blocks ? { used: (disk.blocks - disk.bavail) * disk.bsize, total: disk.blocks * disk.bsize } : undefined;
};

/** CPU counters and memory of one cgroup, process tree or account, whose growth since the last sample is a project's CPU. */
interface Group { worker: LoadWorker; memoryBytes: number; cpuSeconds?: number }
interface Counters { at: number; cpus?: number; idle?: number; total?: number; usage?: number; periods?: number; throttled?: number; groups: Map<string, number> }
export type Load = (url: string) => LoadReport;

const share = (part: number, whole: number) => (whole > 0 ? Math.min(1, Math.max(0, part / whole)) : 0);
/** A cgroup's memory without its file cache, which the kernel takes back before anything waits, as `MemAvailable` counts it. */
const withoutCache = (current: number, stats: string | undefined) => Math.max(0, current - (parseStat(stats, "inactive_file") ?? 0) - (parseStat(stats, "active_file") ?? 0));
/** Growth of a counter between two samples; undefined without the first. */
const grown = (now: number | undefined, before: number | undefined) => (now === undefined || before === undefined ? undefined : Math.max(0, now - before));

/** Samples the machine once per heartbeat round. Spec: docs/specs/cli-environment-load.md#measuring */
export class LoadSampler {
  private levels = new LoadLevels();
  private before?: Counters;
  private last?: { at: number; load: Load };
  private sampling?: Promise<Load | undefined>;
  private measuring = false;
  constructor(private sources: LoadSources) {}

  /** Undefined when it fails or is slow: the heartbeat then goes without. */
  sample(): Promise<Load | undefined> {
    if (this.last && this.now() - this.last.at < REUSE_MS) return Promise.resolve(this.last.load);
    this.sampling ??= this.timed().finally(() => { this.sampling = undefined; });
    return this.sampling;
  }

  private async timed(): Promise<Load | undefined> {
    // One stuck since an earlier round, on a dead mount say, gets no company.
    if (this.measuring) return undefined;
    this.measuring = true;
    const late = new AbortController();
    const measured = this.measure(late.signal).catch(() => undefined).finally(() => { this.measuring = false; });
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<undefined>(resolve => { timer = setTimeout(() => { late.abort(); resolve(undefined); }, SAMPLE_TIMEOUT_MS); timer.unref?.(); });
    return Promise.race([measured, timeout]).finally(() => clearTimeout(timer));
  }

  private now() { return (this.sources.now ?? (() => performance.now()))(); }
  private read(path: string) { return readFile(join(this.sources.root ?? "/", path), "utf8").catch(() => undefined); }

  private async measure(late: AbortSignal): Promise<Load | undefined> {
    const at = this.now();
    const linux = (this.sources.platform ?? process.platform) === "linux";
    const counters: Counters = { at, groups: new Map() };
    const { places, host, hostKind, groups } = linux ? await this.linux(counters) : await this.desktop(counters);
    const folders = [...new Set((this.sources.shared?.() ?? []).map(({ folder }) => folder))];
    const disks = await Promise.all((folders.length ? folders : [this.sources.folder]).map(this.sources.disk ?? readDisk));
    places.environment.disk = fullestDisk(disks.filter(disk => disk !== undefined));
    // Nobody waits for it any more, so it moves no level and no counter.
    if (late.aborted) return undefined;
    const { level, bottleneck } = this.levels.next(places);
    const usage = ({ cpu, memory, disk: space, stalled }: LoadReading): LoadUsage => {
      const known = Object.entries(stalled ?? {}).filter(([, value]) => value !== undefined);
      return { ...(cpu && { cpu }), ...(memory && { memory }), ...(space && { disk: space }), ...(known.length > 0 && { stalled: Object.fromEntries(known) }) };
    };
    const totals: LoadTotals = {
      ...(bottleneck && { bottleneck }), environment: usage(places.environment), hostKind,
      ...(host && { host: usage(host) }), ...(places.agents && { agents: usage(places.agents) }),
    };
    const projects = this.projects(groups, counters);
    this.before = counters;
    const load: Load = url => ({ ...totals, ...(level && { level }), projects: projects.get(normalizeConvexUrl(url)) ?? [] });
    this.last = { at, load };
    return load;
  }

  /** Rows by backend: one project's members, accounts and restarts add up. */
  private projects(groups: Map<string, Group>, counters: Counters): Map<string, LoadProject[]> {
    const seconds = this.before && (counters.at - this.before.at) / 1000;
    const rows = new Map<string, Map<string, LoadProject>>();
    for (const [key, { worker, memoryBytes, cpuSeconds }] of groups) {
      if (cpuSeconds !== undefined) counters.groups.set(key, cpuSeconds);
      // Without an earlier sample the counter may cover the group's whole life.
      const spent = grown(cpuSeconds, this.before?.groups.get(key)), cores = seconds && spent !== undefined ? spent / seconds : undefined;
      const url = normalizeConvexUrl(worker.url);
      const backend = rows.get(url) ?? new Map<string, LoadProject>();
      rows.set(url, backend);
      const row = backend.get(worker.projectId);
      const cpuCores = cores === undefined ? row?.cpuCores : (row?.cpuCores ?? 0) + cores;
      backend.set(worker.projectId, { projectId: worker.projectId, memoryBytes: (row?.memoryBytes ?? 0) + memoryBytes, ...(cpuCores !== undefined && { cpuCores }) });
    }
    return new Map([...rows].map(([url, backend]) => [url, [...backend.values()]]));
  }

  private async linux(counters: Counters): Promise<Measured> {
    const host = await this.linuxHost(counters), container = await this.container(counters, host), agents = await this.agents();
    const workers = this.sources.workers();
    // One shared project in a container is the container, daemons included. A second one counts while its worker is stopped too.
    const projects = new Map((this.sources.shared?.() ?? []).map(project => [`${normalizeConvexUrl(project.url)} ${project.projectId}`, project]));
    const [alone] = container && projects.size === 1 ? projects : [];
    const limited = container && besideHost(host, container);
    return {
      places: { ...(limited ? { environment: limited.environment, host } : { environment: host }), ...(agents && { agents }) },
      host: limited?.host,
      // Keyed by project: the counter outlives the one it measured before.
      groups: container && alone ? new Map([[`container:${alone[0]}`, { worker: alone[1], ...container.whole }]]) : await this.linuxGroups(workers),
      hostKind: container && /orbstack|linuxkit|microsoft/i.test(this.sources.kernel ?? release()) ? "docker-vm" : "machine",
    };
  }

  /** `/proc`, which describes the host inside a container too. */
  private async linuxHost(counters: Counters): Promise<LoadReading> {
    const [stats, meminfo, average, cpu, memory, io] = await Promise.all(["stat", "meminfo", "loadavg", "pressure/cpu", "pressure/memory", "pressure/io"].map(name => this.read(`proc/${name}`)));
    const host: LoadReading = {
      stalled: { cpu: parsePressure(cpu, "some", "avg60"), memory: parsePressure(memory, "some", "avg10"), io: parsePressure(io, "full", "avg60") },
      memoryFullStall: parsePressure(memory, "full", "avg10"),
    };
    const total = parseKilobytes(meminfo, "MemTotal"), available = parseKilobytes(meminfo, "MemAvailable");
    if (total && available !== undefined) host.memory = { used: total - available, total };
    const ticks = parseProcStat(stats), load = parseCount(average?.split(" ")[0]);
    this.countHost(host, counters, ticks);
    counters.cpus = ticks?.cpus;
    if (ticks && load !== undefined) host.loadPerCpu = load / ticks.cpus;
    return host;
  }

  /** The container's own numbers for each resource it limits below the host's; undefined outside a cgroup v2 container. */
  private async container(counters: Counters, host: LoadReading): Promise<Container | undefined> {
    const [current, stats, max, memory, cpuStats, quota, cpu, cpuset, io] = await Promise.all(
      ["memory.current", "memory.stat", "memory.max", "memory.pressure", "cpu.stat", "cpu.max", "cpu.pressure", "cpuset.cpus.effective", "io.pressure"].map(name => this.read(`${CGROUP}/${name}`)));
    // Only a cgroup below the root one has this file.
    const bytes = parseCount(current), limit = parseCount(max), usage = parseStat(cpuStats, "usage_usec");
    if (bytes === undefined) return undefined;
    const memoryBytes = withoutCache(bytes, stats);
    const own: Container = { whole: { memoryBytes, cpuSeconds: usage === undefined ? undefined : usage / 1e6 }, io: parsePressure(io, "full", "avg60") };
    if (limit !== undefined && !(host.memory && limit >= host.memory.total)) {
      own.memory = { memory: { used: memoryBytes, total: limit }, memoryFullStall: parsePressure(memory, "full", "avg10"), stall: parsePressure(memory, "some", "avg10") };
    }
    const cores = Math.min(parseCpuQuota(quota) ?? Infinity, parseCpuset(cpuset) ?? Infinity);
    if (usage !== undefined && Number.isFinite(cores) && !(counters.cpus && cores >= counters.cpus)) {
      Object.assign(counters, { usage, periods: parseStat(cpuStats, "nr_periods"), throttled: parseStat(cpuStats, "nr_throttled") });
      const elapsed = this.before && counters.at - this.before.at, spent = grown(usage, this.before?.usage);
      const periods = grown(counters.periods, this.before?.periods), throttled = grown(counters.throttled, this.before?.throttled);
      own.cpu = {
        cpu: elapsed && spent !== undefined ? { used: Math.min(cores, spent / 1000 / elapsed), total: cores } : undefined, stall: parsePressure(cpu, "some", "avg60"),
        // The load average is the host's; without pressure files, throttling says whether this container waits.
        throttled: periods && throttled !== undefined ? share(throttled, periods) * 100 : undefined,
      };
    }
    return own;
  }

  /** The slice all agents of an isolated host share, when it has a memory cap (OS-2679). */
  private async agents(): Promise<LoadReading | undefined> {
    const [max, current, stats, pressure] = await Promise.all(["memory.max", "memory.current", "memory.stat", "memory.pressure"].map(name => this.read(`${SLICE}/${name}`)));
    const total = parseCount(max), used = parseCount(current);
    if (!total || used === undefined) return undefined;
    return { memory: { used: withoutCache(used, stats), total },
      stalled: { memory: parsePressure(pressure, "some", "avg10") }, memoryFullStall: parsePressure(pressure, "full", "avg10") };
  }

  private async linuxGroups(workers: LoadWorker[]): Promise<Map<string, Group>> {
    const groups = new Map<string, Group>();
    const byUid = new Map(workers.flatMap(worker => worker.uid === undefined ? [] : [[worker.uid, worker] as const]));
    const root = this.sources.root ?? "/";
    const scoped = new Set<number>();
    if (byUid.size) for (const name of await readdir(join(root, SLICE)).catch(() => [] as string[])) {
      const uid = Number(name.match(/^convoy-project-(\d+)-\d+\.scope$/)?.[1]), worker = byUid.get(uid);
      if (!worker) continue;
      const [current, stats, cpu] = await Promise.all(["memory.current", "memory.stat", "cpu.stat"].map(file => this.read(`${SLICE}/${name}/${file}`)));
      const used = parseCount(current), usage = parseStat(cpu, "usage_usec");
      if (used === undefined) continue;
      scoped.add(uid);
      groups.set(name, { worker, memoryBytes: withoutCache(used, stats), ...(usage !== undefined && { cpuSeconds: usage / 1e6 }) });
    }
    const accounts = new Map([...byUid].filter(([uid]) => !scoped.has(uid)));
    const pids = workers.filter(worker => worker.uid === undefined && worker.pid !== undefined);
    if (!accounts.size && !pids.length) return groups;

    // One at a time: a host can have thousands, and the service must stay responsive.
    const rows = new Map<number, ProcessRow>(), owners = new Map<number, number>();
    for (const name of await readdir(join(root, "proc")).catch(() => [] as string[])) {
      if (!/^\d+$/.test(name)) continue;
      const parsed = parseProcessStat(await this.read(`proc/${name}/stat`) ?? "");
      if (!parsed) continue;
      const owner = accounts.size ? await stat(join(root, "proc", name)).then(info => info.uid, () => undefined) : undefined;
      if (owner !== undefined && accounts.has(owner)) owners.set(Number(name), owner);
      rows.set(Number(name), { pid: Number(name), memoryBytes: 0, ...parsed });
    }
    const members = [
      ...[...accounts].map(([uid, worker]) => ({ key: `uid:${uid}`, worker, rows: [...rows.values()].filter(row => owners.get(row.pid) === uid) })),
      ...pids.map(worker => ({ key: `pid:${worker.pid}`, worker, rows: tree([...rows.values()], worker.pid!) })),
    ];
    for (const { key, worker, rows: own } of members) {
      if (!own.length) continue;
      let memoryBytes = 0;
      for (const { pid } of own) memoryBytes += parseKilobytes(await this.read(`proc/${pid}/status`), "VmRSS") ?? 0;
      groups.set(key, { worker, memoryBytes, cpuSeconds: own.reduce((sum, row) => sum + row.cpuSeconds, 0) });
    }
    return groups;
  }

  /** macOS and Windows: the machine's own numbers. Windows has no project rows. */
  private async desktop(counters: Counters): Promise<Measured> {
    const mac = (this.sources.platform ?? process.platform) === "darwin", exec = this.sources.exec ?? run;
    const processor = this.sources.processor ?? { cpus, loadavg }, processors = processor.cpus();
    const [vm, pressure, ps] = mac ? await Promise.all([exec("vm_stat", []), exec("sysctl", ["-n", "kern.memorystatus_vm_pressure_level"]), exec("ps", ["-S", "-axo", "pid=,ppid=,rss=,time="])]) : [];
    const available = mac ? parseVmStat(vm) : freemem(), total = totalmem();
    const environment: LoadReading = { ...(available !== undefined && { memory: { used: Math.max(0, total - available), total } }), ...(mac && { memoryPressureLevel: parseCount(pressure) ?? null }) };
    this.countHost(environment, counters, { cpus: processors.length, idle: processors.reduce((sum, { times }) => sum + times.idle, 0),
      total: processors.reduce((sum, { times }) => sum + times.user + times.nice + times.sys + times.idle + times.irq, 0) });
    // Windows always answers 0.
    if (mac && processors.length) environment.loadPerCpu = processor.loadavg()[0] / processors.length;
    const rows = parsePs(ps ?? "");
    const groups = new Map(this.sources.workers().flatMap(worker => {
      const own = worker.pid === undefined ? [] : tree(rows, worker.pid);
      return own.length ? [[`pid:${worker.pid}`, { worker, memoryBytes: own.reduce((sum, row) => sum + row.memoryBytes, 0), cpuSeconds: own.reduce((sum, row) => sum + row.cpuSeconds, 0) }] as const] : [];
    }));
    return { places: { environment }, hostKind: "machine", groups };
  }

  private countHost(reading: LoadReading, counters: Counters, ticks: { idle: number; total: number; cpus: number } | undefined) {
    if (!ticks) return;
    Object.assign(counters, { idle: ticks.idle, total: ticks.total });
    const passed = grown(ticks.total, this.before?.total), idle = grown(ticks.idle, this.before?.idle);
    if (passed && idle !== undefined) reading.cpu = { used: (1 - share(idle, passed)) * ticks.cpus, total: ticks.cpus };
  }
}

/** `places` set the level. `host` is what the report shows of it: only what differs from the environment's own. */
interface Measured {
  places: { environment: LoadReading } & Partial<Record<Exclude<LoadPlace, "environment">, LoadReading>>;
  host?: LoadReading;
  hostKind: LoadTotals["hostKind"];
  groups: Map<string, Group>;
}

interface Container {
  whole: { memoryBytes: number; cpuSeconds?: number };
  memory?: Pick<LoadReading, "memory" | "memoryFullStall"> & { stall?: number };
  cpu?: Pick<LoadReading, "cpu" | "throttled"> & { stall?: number };
  io?: number;
}

/** The container's numbers as the environment's, with the host's beside them; undefined when it limits nothing. */
function besideHost(host: LoadReading, { memory, cpu, io }: Container): { environment: LoadReading; host: LoadReading } | undefined {
  if (!memory && !cpu) return undefined;
  const hostMemory = { memory: host.memory, memoryFullStall: host.memoryFullStall }, hostCpu = { cpu: host.cpu, loadPerCpu: host.loadPerCpu };
  return {
    environment: { ...(memory ? { memory: memory.memory, memoryFullStall: memory.memoryFullStall } : hostMemory), ...(cpu ? { cpu: cpu.cpu, throttled: cpu.throttled } : hostCpu),
      stalled: { memory: memory ? memory.stall : host.stalled?.memory, cpu: cpu ? cpu.stall : host.stalled?.cpu, io } },
    // Only what the container limits differs.
    host: { ...(memory && hostMemory), ...(cpu && hostCpu), stalled: { ...(memory && { memory: host.stalled?.memory }), ...(cpu && { cpu: host.stalled?.cpu }), io: host.stalled?.io } },
  };
}

/** A process and everything below it. */
function tree(rows: ProcessRow[], pid: number): ProcessRow[] {
  const children = new Map<number, ProcessRow[]>();
  for (const row of rows) children.set(row.ppid, [...children.get(row.ppid) ?? [], row]);
  // A set, since a PID reused while the rows were read could make a loop.
  const found = new Set(rows.filter(row => row.pid === pid));
  for (const row of found) for (const child of children.get(row.pid) ?? []) found.add(child);
  return [...found];
}
