// What the fixture reads from Convoy and from the service's log, apart from it so that it can be tested.

/** The reply's final text: no delta, which it replaces, and nothing a subagent said. */
export function answerOf({ page }) {
  // Several events of one message arrive as one, `expandCliNormalizedEvent` in the web app.
  const events = page.flatMap(({ event }) => (event?.kind === "metadata" && JSON.parse(event.otherJson ?? "null")?.events) || [event]);
  return events.filter(event => event?.kind === "text" && !event.source).map(event => event.text).join("");
}

/**
 * Workers and runs in the order the service logged them: two at once show here even between samples. A thread holds its
 * project from "claimed" to "released", so a claim or run beside another one is an overlap, whichever thread logs it.
 */
export function readServiceLog(entries) {
  const alive = new Set(), held = new Map(), runs = {}, events = [];
  let starts = 0, most = 0, failures = 0, overlaps = 0;
  for (const { ts, profile, message } of entries) {
    const claims = [...held.values()].reduce((sum, count) => sum + count, 0), own = held.get(profile) ?? 0;
    if (message === "connecting" && !alive.has(profile)) { alive.add(profile); starts++; most = Math.max(most, alive.size); events.push([ts, "worker-start"]); }
    if (message === "run claimed") { if (claims) overlaps++; held.set(profile, own + 1); }
    if (message === "run streaming") { runs[profile] = (runs[profile] ?? 0) + 1; if (claims !== 1 || own !== 1) overlaps++; }
    if (message === "run released") held.set(profile, Math.max(0, own - 1));
    if (message === "online") events.push([ts, "worker-online"]);
    if (message.startsWith("worker exited")) { held.delete(profile); alive.delete(profile); if (!message.startsWith("worker exited 0")) failures++; events.push([ts, "worker-exit"]); }
  }
  return { starts, most, failures, runs, overlaps, events };
}
