// Run by the Desktop memory workflow: node --test apps/desktop/scripts/desktop-memory-verify.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { answerOf, readServiceLog } from "./desktop-memory-verify.mjs";

const answer = { kind: "text", text: "answer to memory-run-1" };
const rows = (...events) => ({ page: events.map(event => ({ event })) });

// desktop-memory-ci.test.py covers the monitor, not what the fixture reads from Convoy and the service (CR OS-3359 round 4 #10, #11).
test("the answer is the whole final text, not a delta it replaced or another event", () => {
  assert.equal(answerOf(rows({ kind: "text-delta", text: answer.text }, answer)), "answer to memory-run-1");
  assert.equal(answerOf(rows({ kind: "metadata", otherJson: JSON.stringify({ events: [{ kind: "context-window", usedTokens: 1 }, answer] }) }, { kind: "metadata" })), "answer to memory-run-1");
  assert.equal(answerOf(rows({ kind: "text-delta", text: answer.text }, { kind: "text", text: "wrong" })), "wrong");
  assert.equal(answerOf(rows(answer, { kind: "text", text: " and more" })), "answer to memory-run-1 and more");
  assert.equal(answerOf(rows({ ...answer, source: { toolCallId: "sub" } }, { kind: "tool-output", output: answer.text }, undefined)), "");
});

const log = (...lines) => readServiceLog(lines.map((line, index) => { const [profile, message] = line.split(": "); return { ts: index, profile, message }; }));

test("one project after another is no overlap", () => {
  const { events, ...seen } = log("a: connecting", "a: online", "a: run claimed", "a: run streaming", "a: run completed", "a: run streaming", "a: run completed", "a: run released", "a: run claimed", "a: run released",
    "a: worker exited 0", "b: connecting", "b: run claimed", "b: run streaming", "b: worker exited 1", "b: connecting", "b: run claimed", "b: run streaming", "b: run failed", "b: run released");
  assert.deepEqual(seen, { starts: 3, most: 1, failures: 1, runs: { a: 2, b: 2 }, overlaps: 0 });
  assert.deepEqual(events.map(([, name]) => name), ["worker-start", "worker-online", "worker-exit", "worker-start", "worker-exit", "worker-start"]);
});

test("two at once are one, also when a third one's release comes between", () => {
  assert.ok(log("a: run claimed", "a: run streaming", "b: run claimed", "b: run streaming").overlaps > 0);
  assert.ok(log("a: run claimed", "a: run streaming", "a: run claimed", "a: run released", "a: run completed", "a: run released").overlaps > 0);
  assert.ok(log("a: run claimed", "a: run streaming", "a: run claimed", "a: run released", "a: run claimed", "a: run streaming", "a: run completed", "a: run completed").overlaps > 0);
  // Its claim is missing from the log, so what else ran is unknown.
  assert.ok(log("a: run streaming").overlaps > 0);
});
