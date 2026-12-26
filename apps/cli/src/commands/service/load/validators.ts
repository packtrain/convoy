/** Mirrors `environmentLoadReportValidator` in apps/web/convex/lib/contracts/validators.ts, which this package can't import. */
export type LoadLevel = "calm" | "busy" | "overloaded";
export type LoadPlace = "environment" | "host" | "agents";
export type LoadResource = "cpu" | "memory" | "io" | "disk";
export interface Amount { used: number; total: number }
export interface LoadUsage { cpu?: Amount; memory?: Amount; disk?: Amount; stalled?: { cpu?: number; memory?: number; io?: number } }
export interface LoadProject { projectId: string; memoryBytes: number; cpuCores?: number }
export interface LoadTotals {
  bottleneck?: { place: LoadPlace; resource: LoadResource };
  environment: LoadUsage;
  host?: LoadUsage;
  hostKind: "machine" | "docker-vm";
  agents?: LoadUsage;
}
export interface LoadReport extends LoadTotals { level?: LoadLevel; projects: LoadProject[] }

/** One place's sample, with what only its level needs. */
export interface LoadReading extends LoadUsage {
  /** Percent of the last 10 s in which all work waited for memory. */
  memoryFullStall?: number;
  /** Without kernel pressure files. */
  loadPerCpu?: number;
  /** Percent of the quota's periods the kernel throttled, without kernel pressure files. */
  throttled?: number;
  /** macOS: 1 normal, 2 warning, 4 critical, null when it couldn't be read. Set, it alone says how short memory is. */
  memoryPressureLevel?: number | null;
}
/** A registered project of a shared machine. */
export interface SharedProject { url: string; projectId: string; folder: string }
/** A project's worker: found by UID when isolated, else by the worker's process. */
export interface LoadWorker { url: string; projectId: string; pid?: number; uid?: number }
