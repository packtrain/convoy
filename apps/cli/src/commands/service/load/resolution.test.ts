import { expect, it } from "vitest";
import { LoadLevels } from "./resolution.js";
import type { LoadPlace, LoadReading } from "./validators.js";

const GIB = 1024 ** 3;
const cpu = (idle: number) => ({ used: 10 * (1 - idle), total: 10 });
const free = (share: number) => ({ used: 100 * (1 - share), total: 100 });
/** The level after each reading, fed in order. */
function levels(...readings: Array<LoadReading | Partial<Record<LoadPlace, LoadReading>>>) {
  const state = new LoadLevels();
  return readings.map(reading => state.next("environment" in reading ? reading : { environment: reading as LoadReading }).level);
}

it.each<[string, LoadReading[], Array<string | undefined>]>([
  ["nothing readable", [{}], [undefined]],
  ["free memory, left at 1.25 times the limit", [{ memory: free(0.2) }, { memory: free(0.09) }, { memory: free(0.12) }, { memory: free(0.13) }], ["calm", "busy", "busy", "calm"]],
  ["free memory running out", [{ memory: free(0.03) }, { memory: free(0.045) }, { memory: free(0.06) }], ["overloaded", "overloaded", "busy"]],
  ["memory stalls, left at 40%", [{ stalled: { memory: 11 }, memoryFullStall: 1 }, { stalled: { memory: 5 }, memoryFullStall: 0 }, { stalled: { memory: 3 }, memoryFullStall: 0 }], ["busy", "busy", "calm"]],
  ["full memory stalls", [{ memoryFullStall: 10 }, { memoryFullStall: 4 }, { memoryFullStall: 3 }], ["overloaded", "overloaded", "busy"]],
  ["CPU stalls count only on a full CPU", [{ cpu: cpu(0.2), stalled: { cpu: 90 } }, { cpu: cpu(0.05), stalled: { cpu: 60 } }, { cpu: cpu(0.3), stalled: { cpu: 60 } }, { cpu: cpu(0.4), stalled: { cpu: 60 } }], ["calm", "overloaded", "overloaded", "calm"]],
  // 1 - 9 / 10 is just under 0.1.
  ["exactly 10% idle is not full", [{ cpu: { used: 9, total: 10 }, stalled: { cpu: 90 } }], ["calm"]],
  ["load average without pressure files", [{ cpu: cpu(0.05), loadPerCpu: 1.2 }, { cpu: cpu(0.05), loadPerCpu: 1.5 }, { cpu: cpu(0.05), loadPerCpu: 3 }], ["calm", "busy", "overloaded"]],
  ["a full CPU alone is never overloaded", [{ cpu: cpu(0) }], ["busy"]],
  ["disk stalls and space", [{ stalled: { io: 30 } }, { stalled: { io: 0 }, disk: { used: 96 * GIB, total: 100 * GIB } }, { stalled: { io: 0 }, disk: { used: 85.5 * GIB, total: 100 * GIB } }], ["overloaded", "overloaded", "busy"]],
  // 5% of 2 TB is 100 GB, but 25 GB free is plenty.
  ["a large disk", [{ disk: { used: 1975 * GIB, total: 2000 * GIB } }], ["calm"]],
  ["macOS says how short memory is, whatever is free", [{ memory: free(0.01), memoryPressureLevel: 1 }, { memory: free(0.5), memoryPressureLevel: 2 }, { memory: free(0.5), memoryPressureLevel: 4 }], ["calm", "busy", "overloaded"]],
  ["a cgroup without pressure files uses throttling", [{ cpu: cpu(0.05), throttled: 90 }, { cpu: cpu(0.05), throttled: 9 }], ["overloaded", "calm"]],
  ["an unreadable value keeps its level", [{ memory: free(0.02) }, {}, { memory: free(0.5) }], ["overloaded", "overloaded", "calm"]],
])("%s", (_name, readings, expected) => {
  expect(levels(...readings)).toEqual(expected);
});

it("takes the worst place, and names what limits it", () => {
  const state = new LoadLevels();
  expect(state.next({ environment: { memory: free(0.5) }, host: { memory: free(0.02) } })).toEqual({ level: "overloaded", bottleneck: { place: "host", resource: "memory" } });
  expect(state.next({ environment: { memory: free(0.5) }, host: { memory: free(0.5) } })).toEqual({ level: "calm" });
});

it("agents stalled at their shared cap don't make the host short of memory, and a slice that is gone holds nothing up", () => {
  const state = new LoadLevels();
  const stalled = { stalled: { memory: 40 }, memoryFullStall: 25 };
  expect(state.next({ environment: { memory: free(0.5), ...stalled }, agents: { memory: free(0.2), ...stalled } })).toEqual({ level: "overloaded", bottleneck: { place: "agents", resource: "memory" } });
  expect(state.next({ environment: { memory: free(0.05), ...stalled }, agents: { memory: free(0.2), stalled: { memory: 0 }, memoryFullStall: 0 } }))
    .toEqual({ level: "overloaded", bottleneck: { place: "environment", resource: "memory" } });
  state.next({ environment: { memory: free(0.5), stalled: { memory: 0 }, memoryFullStall: 0 }, agents: { memory: free(0.01) } });
  expect(state.next({ environment: { memory: free(0.5), stalled: { memory: 0 }, memoryFullStall: 0 } })).toEqual({ level: "calm" });
});
