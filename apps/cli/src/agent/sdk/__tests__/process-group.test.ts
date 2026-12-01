import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { describe, expect, it, vi } from "vitest";

import { killProcessGroup, killThreadProcesses, parseDarwinPsEnvs, prepareWorkerProcess } from "../runtime/process-group.js";
import { createFakeChildProcess } from "./test-helpers.js";

describe("process group", () => {
  it("sends group SIGTERM then SIGKILL on posix", async () => {
    const child = createFakeChildProcess(1234);
    const calls: Array<{ pid: number; signal: NodeJS.Signals }> = [];

    const killImpl = (pid: number, signal: NodeJS.Signals) => {
      calls.push({ pid, signal });
      if (signal === "SIGKILL") {
        queueMicrotask(() => {
          child.emit("exit", 137, "SIGKILL");
        });
      }
    };

    await killProcessGroup(child, {
      platform: "darwin",
      terminateGraceMs: 1,
      forceKillGraceMs: 1,
      killImpl,
    });

    expect(calls[0]?.pid).toBe(-1234);
    expect(calls[0]?.signal).toBe("SIGTERM");
    expect(calls[1]?.signal).toBe("SIGKILL");
  });

  it("sweeps the group with SIGKILL once the parent exits on SIGTERM", async () => {
    const child = createFakeChildProcess(1234);
    const calls: Array<{ pid: number; signal: NodeJS.Signals }> = [];
    const killImpl = (pid: number, signal: NodeJS.Signals) => {
      calls.push({ pid, signal });
      if (signal === "SIGTERM") {
        queueMicrotask(() => child.emit("exit", 143, null));
      }
    };

    await killProcessGroup(child, { platform: "linux", terminateGraceMs: 50, forceKillGraceMs: 1, killImpl });

    expect(calls).toEqual([
      { pid: -1234, signal: "SIGTERM" },
      { pid: -1234, signal: "SIGKILL" },
    ]);
  });

  it("uses taskkill flow on win32", async () => {
    const child = createFakeChildProcess(2345);
    const calls: Array<{ pid: number; force: boolean }> = [];

    const taskkillImpl = async (pid: number, force: boolean) => {
      calls.push({ pid, force });
      queueMicrotask(() => {
        child.emit("exit", null, "SIGTERM");
      });
    };

    await killProcessGroup(child, {
      platform: "win32",
      terminateGraceMs: 1,
      forceKillGraceMs: 1,
      taskkillImpl,
    });

    expect(calls[0]?.pid).toBe(2345);
    expect(calls[0]?.force).toBe(false);
  });

  it.skipIf(process.platform === "win32")("sweeps this worker's escaped thread processes and spares another worker's", async () => {
    prepareWorkerProcess();
    const threadId = `thread_${randomUUID()}`;
    const ours = await startEscapee({ ...process.env, CONVOY_THREAD_ID: threadId });
    // Same thread, run by another worker on this host (a replaced session, say).
    const theirs = await startEscapee({ ...process.env, CONVOY_THREAD_ID: threadId, CONVOY_WORKER_ID: "other-worker" });

    try {
      await killProcessGroup(ours.child, { terminateGraceMs: 1_000, forceKillGraceMs: 1_000 });
      expect(isAlive(ours.escapedPid)).toBe(true);

      await killThreadProcesses([threadId]);
      await expect.poll(() => isAlive(ours.escapedPid), { timeout: 2_000 }).toBe(false);
      expect(isAlive(theirs.escapedPid)).toBe(true);
    } finally {
      for (const pid of [ours.escapedPid, theirs.escapedPid, theirs.child.pid!]) if (isAlive(pid)) process.kill(pid, "SIGKILL");
    }
  });

  it("reads only the environment part of macOS ps output", () => {
    const argv = [
      "  101 /usr/bin/node agent.js",
      "  102 grep CONVOY_THREAD_ID=t1",
    ].join("\n");
    const withEnv = [
      "  101 /usr/bin/node agent.js HOME=/Users/me CONVOY_THREAD_ID=t1",
      "  102 grep CONVOY_THREAD_ID=t1 HOME=/Users/me",
      "  103 /bin/sleep 5 CONVOY_THREAD_ID=t1",
    ].join("\n");

    expect(parseDarwinPsEnvs(argv, withEnv)).toEqual(new Map([
      [101, ["HOME=/Users/me", "CONVOY_THREAD_ID=t1"]],
      [102, ["HOME=/Users/me"]],
    ]));
  });

  it("drops a parent run's thread context, so a run never inherits another's attribution", () => {
    vi.stubEnv("CONVOY_THREAD_CONTEXT", "parent.context");
    try {
      prepareWorkerProcess("darwin");
      expect(process.env.CONVOY_THREAD_CONTEXT).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.runIf(process.platform === "linux")("raises the OOM score so the kernel picks agents before the service", () => {
    prepareWorkerProcess();
    expect(Number(readFileSync("/proc/self/oom_score_adj", "utf8"))).toBeGreaterThanOrEqual(300);
  });
});

/** Starts a child that spawns a setsid'd sleep (Node's detached) and stays alive. */
async function startEscapee(env: NodeJS.ProcessEnv): Promise<{ child: ChildProcess; escapedPid: number }> {
  const script = "const c=require('child_process').spawn('sleep',['300'],{detached:true,stdio:'ignore'});c.unref();console.log(c.pid);setInterval(()=>{},1e3)";
  const child = spawn(process.execPath, ["-e", script], { detached: true, env });
  const [line] = (await once(child.stdout!, "data")) as [Buffer];
  return { child, escapedPid: Number(line.toString().trim()) };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  if (process.platform !== "linux") return true;
  // A killed orphan can linger as a zombie until init reaps it.
  try {
    return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
  }
}

