/** @vitest-environment jsdom */
import { afterEach, expect, test } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AccountUsage } from "./account-usage";
import type { CliAccountUsage } from "@/convex/lib/contracts/validators";

afterEach(cleanup);

const usage: CliAccountUsage = {
  provider: "claude-code", source: "reported", account: "user@example.com", refreshedAt: 1791547200000,
  buckets: [{ id: "claude", windows: [
    { name: "five_hour", label: "5-hour limit", usedPercent: 25 },
    { name: "weekly_opus", label: "Weekly Opus limit" },
    { name: "new", label: "New provider window", usedPercent: 0 },
  ] }],
  extraUsage: { enabled: true, usedPercent: 10 },
};

test("shows every Claude window below the warning threshold and marks unknown values", () => {
  render(<AccountUsage usage={usage} />);
  expect(screen.getByRole("region", { name: "Claude account usage" })).toBeDefined();
  expect(screen.getByText("5-hour limit")).toBeDefined();
  expect(screen.getByText("Weekly Opus limit")).toBeDefined();
  expect(screen.getByText("New provider window")).toBeDefined();
  expect(screen.getByText("75% left")).toBeDefined();
  expect(screen.getByText("100% left")).toBeDefined();
  expect(screen.getByText("Usage unavailable")).toBeDefined();
  expect(screen.queryByText(/Reported at/)).toBeNull();
  expect(screen.getByText(/Extra usage enabled/)).toBeDefined();
  expect(screen.getAllByRole("button", { name: "Account information" })).toHaveLength(1);
});

const historical: CliAccountUsage = { ...usage, source: "last-reported", extraUsage: undefined,
  account: "Historical thread data; account unverified",
  detail: "Subscription quota requires a Claude account login on this runner.",
};

test("historical snapshots lead with the reason and an age badge, even undated", () => {
  render(<AccountUsage usage={{ ...historical,
    buckets: [{ id: "weekly", windows: [{ name: "weekly", label: "Weekly limit", isUsingOverage: true }] }],
  }} />);
  expect(screen.getByText("Live quota unavailable")).toBeDefined();
  expect(screen.getByText("Subscription quota requires a Claude account login on this runner.")).toBeDefined();
  expect(screen.getByRole("button", { name: "Last seen at an unknown time" })).toBeDefined();
  expect(screen.queryByRole("button", { name: "Account information" })).toBeNull();
  expect(screen.queryByText(/Historical thread data/)).toBeNull();
  expect(screen.queryByText(/Last reported/)).toBeNull();
  expect(screen.getByText("Using extra usage")).toBeDefined();
});

// Not an extension of the undated test above: these windows carry observation times and a reset.
test("historical snapshots say when once, per row only when windows disagree", () => {
  const resetsAt = Math.round(Date.now() / 1000) + 47 * 3600;
  const seen = Date.now() - 2 * 60_000;
  const { rerender } = render(<AccountUsage usage={{ ...historical,
    buckets: [{ id: "weekly", windows: [{ name: "weekly", label: "Weekly limit", resetsAt, reportedAt: seen }] }],
  }} />);
  expect(screen.getByRole("button", { name: "Last seen 2m ago" })).toBeDefined();
  expect(screen.queryByText(/^Seen /)).toBeNull();
  expect(screen.getByText("Resets in 1d 23h")).toBeDefined();
  expect(screen.queryByText("Usage unavailable")).toBeNull();

  rerender(<AccountUsage usage={{ ...historical, buckets: [
    { id: "5h", windows: [{ name: "5h", label: "5-hour limit", usedPercent: 38, reportedAt: seen }] },
    { id: "weekly", windows: [{ name: "weekly", label: "Weekly limit", usedPercent: 71, reportedAt: seen - 3 * 3600_000 }] },
  ] }} />);
  expect(screen.getByRole("button", { name: "Last seen 2m ago" })).toBeDefined();
  expect(screen.getByText("Seen 2m ago")).toBeDefined();
  expect(screen.getByText("Seen 3h ago")).toBeDefined();
});

test("unavailable data has a readable empty state", () => {
  render(<AccountUsage usage={{ ...usage, source: "unavailable", buckets: [], extraUsage: undefined }} />);
  expect(screen.getByText("Account quota unavailable")).toBeDefined();
  expect(screen.queryByRole("progressbar")).toBeNull();
});

// The Claude test above hides group names and has no window without a reset time.
test("Antigravity shows its groups, even a single one, and an untouched window as not used yet", () => {
  const gemini = { id: "group-1", name: "Gemini Models", windows: [{ name: "gemini-5h", durationMinutes: 300, usedPercent: 25 }] };
  const report: CliAccountUsage = { provider: "antigravity", source: "reported", account: "Google account", refreshedAt: usage.refreshedAt, buckets: [gemini] };
  const { rerender } = render(<AccountUsage usage={report} />);
  expect(screen.getByText("Gemini Models")).toBeDefined();
  rerender(<AccountUsage usage={{ ...report, buckets: [
    gemini,
    { id: "group-2", name: "Claude and GPT models", windows: [{ name: "3p-weekly", durationMinutes: 10080, usedPercent: 0 }] },
  ] }} />);
  expect(screen.getByRole("region", { name: "Antigravity account usage" })).toBeDefined();
  expect(screen.getByRole("progressbar", { name: "Gemini Models · 5-hour limit" })).toBeDefined();
  expect(screen.getByRole("progressbar", { name: "Claude and GPT models · Weekly limit" })).toBeDefined();
  expect(screen.getByText("Not used yet")).toBeDefined();
  expect(screen.getByText("Reset time unavailable")).toBeDefined();
});
