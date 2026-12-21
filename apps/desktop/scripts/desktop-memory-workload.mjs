import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { createChunkFlushBuffer } from "../../cli/src/agent/app/chunk-flush-buffer.ts";
import { createScriptRunner } from "../../cli/src/agent/app/script-runner.ts";

const seconds = Number(process.argv[2]);
assert(Number.isInteger(seconds) && seconds > 0 && seconds <= 18000);

async function runScript(script, cancel) {
  const runner = createScriptRunner();
  const execution = runner.execute(process.cwd(), script, {
    cliType: "claude-code",
    threadId: "offline-memory-test",
    scriptRequest: { script, timeoutMs: 10000, env: { LC_ALL: "C" } },
  });
  try {
    const first = await execution.next();
    assert(!first.done);
    if (cancel) {
      const pid = Number(first.value.data.trim());
      assert(Number.isSafeInteger(pid) && pid > 1);
      await execution.return();
      await wait(100);
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    } else {
      let next = first;
      let bytes = 0;
      while (!next.done) {
        if (next.value.type === "convoy_script_output") bytes += Buffer.byteLength(next.value.data);
        next = await execution.next();
      }
      assert.equal(next.value.scriptResult.exitCode, 0);
      assert.equal(bytes, 1024 * 1024);
    }
  } finally {
    await runner.shutdown();
  }
}

async function exerciseTransport() {
  const stalled = Promise.withResolvers();
  const buffer = createChunkFlushBuffer({ policy: null, send: () => stalled.promise });
  for (let index = 0; index < 1024 && !buffer.failure; index++) {
    buffer.enqueue({ type: "assistant", data: Buffer.alloc(32768, 65 + (index % 26)).toString("ascii") });
  }
  stalled.resolve();
  await assert.rejects(buffer.drain(), /backlog exceeded/);

  let attempts = 0;
  const retry = createChunkFlushBuffer({
    policy: null,
    send: async () => {
      if (++attempts === 1) throw new Error("Simulated disconnect");
    },
  });
  retry.enqueue({ type: "assistant", data: "offline" });
  await retry.drain();
  assert.equal(attempts, 2);
}

const deadline = performance.now() + seconds * 1000;
console.log("epoch_ms,cycle,rss_bytes,heap_used_bytes");
for (let cycle = 1; performance.now() < deadline; cycle++) {
  await runScript("head -c 1048576 /dev/zero", false);
  await runScript("echo $$; exec sleep 5", true);
  await exerciseTransport();
  const { rss, heapUsed } = process.memoryUsage();
  console.log(`${Date.now()},${cycle},${rss},${heapUsed}`);
  await wait(Math.min(3000, Math.max(0, deadline - performance.now())));
}
