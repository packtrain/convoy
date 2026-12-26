/** Text the kernel and system tools print, as numbers. Each returns undefined for text it doesn't know. */

const number = (text: string | undefined) => { const value = Number(text?.trim() || NaN); return Number.isFinite(value) ? value : undefined; };

/** One number; `max` (no limit) and anything else is undefined. */
export const parseCount = number;

/** `name value` lines: cpu.stat, memory.stat. */
export function parseStat(text: string | undefined, name: string): number | undefined {
  return number(text?.match(new RegExp(`^${name} (\\d+)$`, "m"))?.[1]);
}

/** A `/proc` kB field in bytes: meminfo's MemAvailable, status's VmRSS. */
export function parseKilobytes(text: string | undefined, name: string): number | undefined {
  const value = number(text?.match(new RegExp(`^${name}:\\s+(\\d+) kB$`, "m"))?.[1]);
  return value === undefined ? undefined : value * 1024;
}

/** A pressure file's percent, like `some avg10`. */
export function parsePressure(text: string | undefined, kind: "some" | "full", window: "avg10" | "avg60"): number | undefined {
  return number(text?.match(new RegExp(`^${kind} .*?\\b${window}=([\\d.]+)`, "m"))?.[1]);
}

/** `cpu.max`: cores the quota allows; undefined without one. */
export function parseCpuQuota(text: string | undefined): number | undefined {
  const [quota, period] = (text ?? "").trim().split(/\s+/).map(number);
  return quota && period ? quota / period : undefined;
}

/** `0-3,8`: how many CPUs. */
export function parseCpuset(text: string | undefined): number | undefined {
  if (!text?.trim()) return undefined;
  const count = text.trim().split(",").reduce((sum, range) => { const [from, to = from] = range.split("-").map(Number); return sum + to - from + 1; }, 0);
  return Number.isFinite(count) ? count : undefined;
}

/** `/proc/stat`: ticks so far, idle ones (with iowait), and the CPU count. */
export function parseProcStat(text: string | undefined): { idle: number; total: number; cpus: number } | undefined {
  const ticks = text?.match(/^cpu +([\d ]+)$/m)?.[1].split(" ").map(Number);
  // Guest time is already inside user time.
  if (!text || !ticks || ticks.length < 5) return undefined;
  return { idle: ticks[3] + ticks[4], total: ticks.slice(0, 8).reduce((sum, value) => sum + value, 0), cpus: text.match(/^cpu\d/gm)?.length ?? 1 };
}

/** `/proc/<pid>/stat`: the parent and CPU seconds, exited children included. The name may hold spaces and brackets. */
export function parseProcessStat(text: string): { ppid: number; cpuSeconds: number } | undefined {
  const fields = text.slice(text.lastIndexOf(")") + 2).split(" ").map(Number);
  const [ppid, ...ticks] = [fields[1], ...fields.slice(11, 15)];
  // Linux reports ticks to user space at 100 Hz on every architecture.
  return ticks.length === 4 && [ppid, ...ticks].every(Number.isFinite) ? { ppid, cpuSeconds: ticks.reduce((sum, value) => sum + value, 0) / 100 } : undefined;
}

export interface ProcessRow { pid: number; ppid: number; memoryBytes: number; cpuSeconds: number }

/** macOS `ps -S -axo pid=,ppid=,rss=,time=`; the time reads `[[days-]hours:]minutes:seconds.hundredths`. */
export function parsePs(text: string): ProcessRow[] {
  return text.split("\n").flatMap(line => {
    const [, pid, ppid, rss, days, clock] = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(?:(\d+)-)?([\d:.]+)\s*$/) ?? [];
    if (!clock) return [];
    const seconds = clock.split(":").reduce((sum, part) => sum * 60 + Number(part), 0) + Number(days ?? 0) * 86_400;
    return Number.isFinite(seconds) ? [{ pid: Number(pid), ppid: Number(ppid), memoryBytes: Number(rss) * 1024, cpuSeconds: seconds }] : [];
  });
}

/** macOS `vm_stat`: bytes a new process can get without swapping. */
export function parseVmStat(text: string | undefined): number | undefined {
  const pageSize = number(text?.match(/page size of (\d+) bytes/)?.[1]);
  const pages = ["free", "inactive", "speculative"].map(name => number(text?.match(new RegExp(`^Pages ${name}:\\s+(\\d+)\\.`, "m"))?.[1]));
  return pageSize && pages[0] !== undefined ? pages.reduce<number>((sum, value) => sum + (value ?? 0), 0) * pageSize : undefined;
}
