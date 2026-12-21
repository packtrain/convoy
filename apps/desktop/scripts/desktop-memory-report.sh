#!/usr/bin/env bash
#
# Summarise a desktop-memory-sample.sh CSV by PID and concurrent sample.
#
# Usage: apps/desktop/scripts/desktop-memory-report.sh ~/convoy-memory-<timestamp>.csv

set -uo pipefail

CSV="${1:-}"
if [[ -z "$CSV" || ! -f "$CSV" ]]; then
  echo "Usage: $0 <csv from desktop-memory-sample.sh>" >&2
  exit 1
fi

awk -F',' '
  NR == 1 { next }
  {
    pid = $4; role = $6; rss = $7 + 0; vsz = $8 + 0; foot = ($9 == "" ? "" : $9 + 0)
    swap = ($12 == "" ? "" : $12 + 0)
    if (NR == 2) first = $1
    last = $1
    if (++processes[last] > peak_count) peak_count = processes[last]
    rss_sum[last] += rss
    if (rss_sum[last] > peak_total) peak_total = rss_sum[last]
    if (foot == "") missing++
    footprint_sum[last] += foot
    if (footprint_sum[last] > peak_total_foot) peak_total_foot = footprint_sum[last]
    if (++counts[role,last] > peak_counts[role]) peak_counts[role] = counts[role,last]
    by_role[role,last] += rss
    if (by_role[role,last] > max_rss[role]) max_rss[role] = by_role[role,last]
    if (foot == "") incomplete[role] = 1
    role_foot[role,last] += foot
    if (role_foot[role,last] > max_foot[role]) max_foot[role] = role_foot[role,last]
    key = role "/" pid
    if (!(key in first_seen)) {
      first_seen[key] = 1
      order[++n] = key
      first_rss[key] = rss; first_foot[key] = foot
      first_t[key] = $2 + 0
    }
    last_rss[key] = rss; last_foot[key] = foot
    last_t[key] = $2 + 0
    # Peaks matter more than endpoints: a process can balloon and be reaped
    # between samples, leaving flat first/last deltas and no trace of the spike.
    if (rss > peak_rss[key]) peak_rss[key] = rss
    if (vsz > peak_vsz[key]) peak_vsz[key] = vsz
    samples[key]++
    if (swap != "") {
      if (first_swap == "") first_swap = swap
      last_swap = swap
      if (swap > peak_swap) peak_swap = swap
    }
  }
  END {
    if (n == 0) { print "No data rows."; exit 1 }

    printf "%-24s %6s %9s %9s %9s %10s %11s\n", "ROLE/PID", "SAMP", "RSS MiB", "dRSS MiB", "dFOOT MiB", "peakRSS", "peakVSZ GiB"
    printf "%-24s %6s %9s %9s %9s %10s %11s\n", "--------", "----", "-------", "--------", "---------", "-------", "-----------"

    for (i = 1; i <= n; i++) {
      key = order[i]
      d_rss = (last_rss[key] - first_rss[key]) / 1024
      # A blank footprint means the metric was unavailable, NOT that it was
      # flat — printing 0.0 there once made a broken parse look like evidence.
      if (first_foot[key] != "" && last_foot[key] != "") {
        d_foot = (last_foot[key] - first_foot[key]) / 1024
        foot_str = sprintf("%+.1f", d_foot)
      } else {
        foot_str = "n/a"
      }
      printf "%-24s %6d %9.1f %+9.1f %9s %10.1f %11.2f\n", \
        key, samples[key], last_rss[key] / 1024, d_rss, foot_str, \
        peak_rss[key] / 1024, peak_vsz[key] / 1024 / 1024

      if (last_t[key] > max_t) max_t = last_t[key]
      if (min_t == 0 || first_t[key] < min_t) min_t = first_t[key]
    }

    print "\nBy role (first/peak/last)"
    printf "%-18s %12s %24s %24s\n", "ROLE", "PROCESSES", "RSS MiB", "FOOTPRINT MiB"
    for (role in peak_counts) {
      count_str = sprintf("%d/%d/%d", counts[role,first], peak_counts[role], counts[role,last])
      rss_str = sprintf("%.1f/%.1f/%.1f", by_role[role,first]/1024, max_rss[role]/1024, by_role[role,last]/1024)
      foot_str = incomplete[role] ? "n/a" : sprintf("%.1f/%.1f/%.1f", role_foot[role,first]/1024, max_foot[role]/1024, role_foot[role,last]/1024)
      printf "%-18s %12s %24s %24s\n", role, count_str, rss_str, foot_str
    }
    printf "\nWindow: %.1f min   Distinct role/PID pairs: %d\n", (max_t - min_t) / 60, n
    printf "Processes (first/peak/last): %d/%d/%d\n", processes[first], peak_count, processes[last]
    printf "RSS MiB (first/peak/last): %.1f/%.1f/%.1f\n", rss_sum[first]/1024, peak_total/1024, rss_sum[last]/1024
    printf "Total dRSS: %+.1f MiB\n", (rss_sum[last] - rss_sum[first])/1024
    if (missing) {
      printf "Footprint incomplete (%d missing readings). RSS excludes compressed pages.\n", missing
    } else {
      printf "Footprint MiB (first/peak/last): %.1f/%.1f/%.1f\n", footprint_sum[first]/1024, peak_total_foot/1024, footprint_sum[last]/1024
    }
    if (first_swap != "" && last_swap != "") {
      printf "System swap MiB (first/peak/last): %.0f/%.0f/%.0f\n", first_swap, peak_swap, last_swap
    }
    print "Peaks are sampled. Compare settled samples after each run. VSZ alone does not show retention."
  }
' "$CSV"
