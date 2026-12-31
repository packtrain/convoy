export interface AntigravityUsageWindow {
  name: string;
  label?: string;
  usedPercent?: number;
  durationMinutes?: number;
  /** Unix seconds. */
  resetsAt?: number;
}

export interface AntigravityUsageReport {
  provider: "antigravity";
  source: "reported" | "unavailable";
  account: string;
  refreshedAt: number;
  detail?: string;
  buckets: Array<{ id: string; name: string; windows: AntigravityUsageWindow[] }>;
}
