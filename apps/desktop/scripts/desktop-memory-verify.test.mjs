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

test("counts the most workers and runs at once, and the runs of each project", () => {
  const { events, ...seen } = log("a: connecting", "a: online", "a: run claimed", "a: run streaming", "a: run completed", "a: run released", "b: connecting", "b: run claimed", "b: run streaming", "a: run claimed", "a: run claimed", "a: run released",
    "b: worker exited 1", "b: connecting", "b: run claimed", "b: run streaming", "b: run failed", "b: run released", "a: worker exited 0");
  assert.deepEqual(seen, { starts: 3, most: 2, failures: 1, runs: { a: 1, b: 2 }, mostRuns: 3 });
  assert.deepEqual(events.map(([, name, profile]) => `${profile} ${name}`), ["a worker-start", "a worker-online", "b worker-start", "b worker-exit", "b worker-start", "a worker-exit"]);
});
