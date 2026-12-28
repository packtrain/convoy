import type { Amount, LoadLevel, LoadPlace, LoadReading, LoadResource, LoadTotals } from "./validators.js";

const RANK: Record<LoadLevel, number> = { calm: 0, busy: 1, overloaded: 2 };
const GIB = 1024 ** 3;
/** A level is left later than it is entered: rising readings at 40% of the entry value, falling ones at 1.25 times it. */
const EXIT_RISING = 0.4, EXIT_FALLING = 1.25;
/** CPU counts only while less than this is idle; once busy, until this much is. */
const IDLE_ENTER = 0.1, IDLE_EXIT = 0.4;

type Previous = LoadLevel | undefined;
const held = (previous: Previous, level: LoadLevel) => previous !== undefined && RANK[previous] >= RANK[level];

function above(value: number, previous: Previous, busy: number, overloaded = Infinity): LoadLevel {
  if (value >= overloaded * (held(previous, "overloaded") ? EXIT_RISING : 1)) return "overloaded";
  return value >= busy * (held(previous, "busy") ? EXIT_RISING : 1) ? "busy" : "calm";
}

function below(value: number, previous: Previous, busy: number, overloaded: number): LoadLevel {
  if (value < overloaded * (held(previous, "overloaded") ? EXIT_FALLING : 1)) return "overloaded";
  return value < busy * (held(previous, "busy") ? EXIT_FALLING : 1) ? "busy" : "calm";
}

function cpuLevel({ cpu, stalled, throttled, loadPerCpu }: LoadReading, previous: Previous): LoadLevel | undefined {
  if (!cpu) return undefined;
  if (cpu.used <= cpu.total * (1 - (held(previous, "busy") ? IDLE_EXIT : IDLE_ENTER))) return "calm";
  const waits = stalled?.cpu ?? throttled;
  if (waits !== undefined) return above(waits, previous, 25, 60);
  // Full, with nothing that says whether work waits: never overloaded.
  return loadPerCpu === undefined ? "busy" : above(loadPerCpu, previous, 1.5, 3);
}

/** Free space under which a disk is busy. */
const diskLow = (total: number) => Math.min(20 * GIB, total * 0.15);
/** The disk closest to that, when projects live on several. */
export const fullestDisk = (disks: Amount[]): Amount | undefined =>
  [...disks].sort((a, b) => (a.total - a.used) / diskLow(a.total) - (b.total - b.used) / diskLow(b.total))[0];

type Rule = { resource: LoadResource; level: (reading: LoadReading, previous: Previous, place: LoadPlace, agents: boolean) => LoadLevel | undefined };
/** Undefined is a reading that couldn't be taken, which keeps its last level. Table: docs/specs/cli-environment-load.md#levels */
const RULES: Record<string, Rule> = {
  memoryFree: { resource: "memory", level: ({ memory, memoryPressureLevel }, previous) =>
    memoryPressureLevel !== undefined ? "calm" : memory && below((memory.total - memory.used) / memory.total, previous, 0.1, 0.04) },
  memorySome: { resource: "memory", level: ({ memory, stalled }, previous, place, agents) =>
    stalled?.memory === undefined ? undefined : place === "agents" || agentsOnly(memory, place, agents) ? "calm" : above(stalled.memory, previous, 10) },
  memoryFull: { resource: "memory", level: ({ memory, memoryFullStall }, previous, place, agents) =>
    memoryFullStall === undefined ? undefined : agentsOnly(memory, place, agents) ? "calm" : place === "agents" ? above(memoryFullStall, previous, 5, 20) : above(memoryFullStall, previous, 2, 10) },
  // Its own scale of 1, 2 and 4, so it needs no margin.
  memoryPressure: { resource: "memory", level: ({ memoryPressureLevel: level }) => level == null ? undefined : level >= 4 ? "overloaded" : level >= 2 ? "busy" : "calm" },
  cpu: { resource: "cpu", level: cpuLevel },
  io: { resource: "io", level: ({ stalled }, previous) => stalled?.io === undefined ? undefined : above(stalled.io, previous, 10, 30) },
  disk: { resource: "disk", level: ({ disk }, previous) => disk && below(disk.total - disk.used, previous, diskLow(disk.total), Math.min(5 * GIB, disk.total * 0.05)) },
};

/** Stalls inside the agents' slice show in the host's pressure too; the host itself is short only when little is free. */
function agentsOnly(memory: LoadReading["memory"], place: LoadPlace, agents: boolean) {
  return place !== "agents" && agents && memory !== undefined && (memory.total - memory.used) / memory.total >= 0.1;
}

/** The environment's level over time: the worst reading, and which one it is. */
export class LoadLevels {
  private levels = new Map<string, LoadLevel>();

  next(readings: Partial<Record<LoadPlace, LoadReading>>): { level?: LoadLevel; bottleneck?: LoadTotals["bottleneck"] } {
    let worst: { level: LoadLevel; bottleneck: NonNullable<LoadTotals["bottleneck"]> } | undefined;
    for (const place of ["environment", "agents", "host"] as const) {
      const reading = readings[place];
      for (const [name, rule] of Object.entries(RULES)) {
        const key = `${place}:${name}`;
        // A place that is gone, like the slice once every agent stopped, holds nothing up.
        if (!reading) { this.levels.delete(key); continue; }
        const previous = this.levels.get(key);
        const level = rule.level(reading, previous, place, readings.agents !== undefined) ?? previous;
        if (level === undefined) continue;
        this.levels.set(key, level);
        if (!worst || RANK[level] > RANK[worst.level]) worst = { level, bottleneck: { place, resource: rule.resource } };
      }
    }
    return !worst ? {} : worst.level === "calm" ? { level: "calm" } : worst;
  }
}
